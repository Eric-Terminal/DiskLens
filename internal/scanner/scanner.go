//go:build darwin

package scanner

import (
	"container/heap"
	"context"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

const (
	// 单目录内联保留的最大普通文件节点数；超出部分计入目录精确聚合统计并在直接点入该层时按需实时补齐，保障数百万文件下内存平稳。
	maxInlineFilesPerDir = 160
	// 全局大文件榜单容量上限
	maxLargeFilesKeep = 300
	// 进入全局大文件榜单的最低物理体积门槛 (512 KiB)
	minLargeFileThreshold = 512 * 1024
)

// ScanSession 保存单次扫描完成的完整内存目录树与预聚合洞察缓存。
type ScanSession struct {
	mu                sync.RWMutex
	ScanID            string
	RootPath          string
	ScannedAt         time.Time
	DurationMs        int64
	Root              *FileTreeNode
	PathIndex         map[string]*FileTreeNode
	LargeFiles        []LargeFileItem
	CleanupCandidates []CleanupCandidate
}

// ProgressCallback 用于向 SSE 广播器实时投递扫描进度快照。
type ProgressCallback func(ScanProgress)

// Engine 管理多卷扫描会话缓存与当前活跃扫描任务。
type Engine struct {
	mu          sync.RWMutex
	sessions    map[string]*ScanSession
	activeMu    sync.Mutex
	activeScan  *activeJob
	subscribers map[chan ScanProgress]struct{}
	subMu       sync.Mutex
}

type activeJob struct {
	id       string
	rootPath string
	cancel   context.CancelFunc
	latest   atomic.Value // 存储 ScanProgress
}

// NewEngine 创建空间扫描引擎实例。
func NewEngine() *Engine {
	return &Engine{
		sessions:    make(map[string]*ScanSession),
		subscribers: make(map[chan ScanProgress]struct{}),
	}
}

// Subscribe 订阅扫描进度事件流，返回事件通道与取消订阅函数。
func (e *Engine) Subscribe() (<-chan ScanProgress, func()) {
	ch := make(chan ScanProgress, 16)
	e.subMu.Lock()
	e.subscribers[ch] = struct{}{}
	e.subMu.Unlock()

	// 订阅建立时立即推送一次当前活跃状态（若有）
	if snap, ok := e.CurrentProgress(); ok {
		select {
		case ch <- snap:
		default:
		}
	}

	unsub := func() {
		e.subMu.Lock()
		if _, exists := e.subscribers[ch]; exists {
			delete(e.subscribers, ch)
			close(ch)
		}
		e.subMu.Unlock()
	}
	return ch, unsub
}

func (e *Engine) broadcast(p ScanProgress) {
	e.subMu.Lock()
	for ch := range e.subscribers {
		select {
		case ch <- p:
		default:
			// 若慢客户端通道满，丢弃旧帧写入最新帧，防止阻塞扫描主循环
			select {
			case <-ch:
			default:
			}
			select {
			case ch <- p:
			default:
			}
		}
	}
	e.subMu.Unlock()
}

// CurrentProgress 获取当前活跃扫描任务的最新快照。
func (e *Engine) CurrentProgress() (ScanProgress, bool) {
	e.activeMu.Lock()
	job := e.activeScan
	e.activeMu.Unlock()
	if job == nil {
		return ScanProgress{Status: StatusIdle}, false
	}
	if v := job.latest.Load(); v != nil {
		return v.(ScanProgress), true
	}
	return ScanProgress{ScanID: job.id, RootPath: job.rootPath, Status: StatusRunning}, true
}

// GetSession 读取已缓存的目录扫描会话。
func (e *Engine) GetSession(rootPath string) (*ScanSession, bool) {
	clean := filepath.Clean(rootPath)
	e.mu.RLock()
	sess, ok := e.sessions[clean]
	e.mu.RUnlock()
	return sess, ok
}

// ListCachedRoots 返回当前已在内存中缓存就绪的所有根路径。
func (e *Engine) ListCachedRoots() []string {
	e.mu.RLock()
	defer e.mu.RUnlock()
	roots := make([]string, 0, len(e.sessions))
	for k := range e.sessions {
		roots = append(roots, k)
	}
	sort.Strings(roots)
	return roots
}

// CancelActive 终止当前正在执行的扫描任务。
func (e *Engine) CancelActive() bool {
	e.activeMu.Lock()
	job := e.activeScan
	e.activeMu.Unlock()
	if job == nil {
		return false
	}
	job.cancel()
	return true
}

// StartScan 异步启动指定根路径的并发扫描（若已有运行中的任务会先将其安全取消）。
func (e *Engine) StartScan(rootPath string) (ScanProgress, error) {
	cleanRoot := filepath.Clean(rootPath)
	fi, err := os.Lstat(cleanRoot)
	if err != nil {
		return ScanProgress{}, fmt.Errorf("无法访问路径 %s: %w", cleanRoot, err)
	}
	if !fi.IsDir() {
		return ScanProgress{}, fmt.Errorf("目标路径不是目录: %s", cleanRoot)
	}

	guard, err := NewMountGuard(cleanRoot)
	if err != nil {
		return ScanProgress{}, fmt.Errorf("初始化挂载边界守卫失败: %w", err)
	}

	// 若存在未完成的前序扫描任务，先取消前序任务
	e.CancelActive()

	ctx, cancel := context.WithCancel(context.Background())
	scanID := fmt.Sprintf("scan-%d", time.Now().UnixNano())
	initial := ScanProgress{
		ScanID:      scanID,
		RootPath:    cleanRoot,
		Status:      StatusRunning,
		CurrentPath: cleanRoot,
	}

	job := &activeJob{
		id:       scanID,
		rootPath: cleanRoot,
		cancel:   cancel,
	}
	job.latest.Store(initial)

	e.activeMu.Lock()
	e.activeScan = job
	e.activeMu.Unlock()

	e.broadcast(initial)

	go e.runScanWorker(ctx, job, cleanRoot, fi, guard)
	return initial, nil
}

type scanRunState struct {
	ctx          context.Context
	guard        *MountGuard
	hardlinks    *HardlinkTracker
	ioSem        chan struct{}
	workerSem    chan struct{}
	filesScanned atomic.Int64
	dirsScanned  atomic.Int64
	bytesScanned atomic.Int64
	errorsCount  atomic.Int64
	samplePath   atomic.Value

	largeShards [16]largeHeapShard
	cleanupMu   sync.Mutex
	cleanups    []CleanupCandidate
}

type largeHeapShard struct {
	mu sync.Mutex
	h  largeFileMinHeap
}

func (e *Engine) runScanWorker(ctx context.Context, job *activeJob, cleanRoot string, rootInfo os.FileInfo, guard *MountGuard) {
	startTime := time.Now()
	numCPU := runtime.NumCPU()
	if numCPU < 4 {
		numCPU = 4
	}

	state := &scanRunState{
		ctx:       ctx,
		guard:     guard,
		hardlinks: NewHardlinkTracker(),
		ioSem:     make(chan struct{}, numCPU*4),
		workerSem: make(chan struct{}, numCPU*6),
	}
	state.samplePath.Store(cleanRoot)

	// 独立遥测协程：每 120ms 采集一次原子计数器并广播给前端，完全不阻塞扫描热路径
	tickerDone := make(chan struct{})
	go func() {
		ticker := time.NewTicker(120 * time.Millisecond)
		defer ticker.Stop()
		for {
			select {
			case <-tickerDone:
				return
			case <-ticker.C:
				snap := buildProgressSnapshot(job.id, cleanRoot, StatusRunning, startTime, state, "")
				job.latest.Store(snap)
				e.broadcast(snap)
			}
		}
	}()

	rootName := filepath.Base(cleanRoot)
	if cleanRoot == "/" {
		rootName = "Macintosh HD"
	}
	rootNode := &FileTreeNode{
		Name:          rootName,
		Path:          cleanRoot,
		IsDir:         true,
		Category:      CatOther,
		ModTime:       rootInfo.ModTime().Unix(),
		CategorySizes: make(map[Category]int64),
	}

	state.scanDirectory(rootNode, false, false)
	close(tickerDone)

	// 清理活跃任务句柄
	e.activeMu.Lock()
	if e.activeScan == job {
		e.activeScan = nil
	}
	e.activeMu.Unlock()

	if ctx.Err() != nil {
		snap := buildProgressSnapshot(job.id, cleanRoot, StatusCancelled, startTime, state, "扫描已取消")
		job.latest.Store(snap)
		e.broadcast(snap)
		return
	}

	// 构建路径快速检索字典并汇总 16 分片 Top 大文件榜单
	pathIndex := make(map[string]*FileTreeNode, int(state.dirsScanned.Load())+1024)
	indexTreePaths(rootNode, pathIndex)

	largeFiles := state.mergeLargeFiles()
	sort.Slice(state.cleanups, func(i, j int) bool {
		return state.cleanups[i].AllocatedSize > state.cleanups[j].AllocatedSize
	})

	elapsedMs := time.Since(startTime).Milliseconds()
	session := &ScanSession{
		ScanID:            job.id,
		RootPath:          cleanRoot,
		ScannedAt:         time.Now(),
		DurationMs:        elapsedMs,
		Root:              rootNode,
		PathIndex:         pathIndex,
		LargeFiles:        largeFiles,
		CleanupCandidates: state.cleanups,
	}

	e.mu.Lock()
	e.sessions[cleanRoot] = session
	e.mu.Unlock()

	finalSnap := buildProgressSnapshot(job.id, cleanRoot, StatusCompleted, startTime, state, "")
	finalSnap.BytesScanned = rootNode.AllocatedSize
	job.latest.Store(finalSnap)
	e.broadcast(finalSnap)
}

func buildProgressSnapshot(id, root string, status ScanStatus, start time.Time, st *scanRunState, errMsg string) ScanProgress {
	elapsed := time.Since(start)
	files := st.filesScanned.Load()
	var fps float64
	if sec := elapsed.Seconds(); sec > 0.02 {
		fps = float64(files) / sec
	}
	curPath, _ := st.samplePath.Load().(string)
	return ScanProgress{
		ScanID:       id,
		RootPath:     root,
		Status:       status,
		FilesScanned: files,
		DirsScanned:  st.dirsScanned.Load(),
		BytesScanned: st.bytesScanned.Load(),
		ErrorsCount:  st.errorsCount.Load(),
		FilesPerSec:  fps,
		ElapsedMs:    elapsed.Milliseconds(),
		CurrentPath:  curPath,
		ErrorMessage: errMsg,
	}
}

func (s *scanRunState) scanDirectory(dirNode *FileTreeNode, inDevTree, inCleanupCluster bool) {
	if s.ctx.Err() != nil {
		return
	}

	dirIdx := s.dirsScanned.Add(1)
	if dirIdx&63 == 0 {
		s.samplePath.Store(dirNode.Path)
	}

	// 仅在目录读取与当前层元数据提取阶段持有 ioSem，确保在递归进入子目录前释放文件描述符并发槽位，从根源上杜绝信号量死锁。
	select {
	case s.ioSem <- struct{}{}:
	case <-s.ctx.Done():
		return
	}

	entries, err := os.ReadDir(dirNode.Path)
	if err != nil {
		<-s.ioSem
		dirNode.PermDenied = true
		s.errorsCount.Add(1)
		return
	}

	var (
		subDirs      []*FileTreeNode
		subDevFlags  []bool
		subCleanFlag []bool
		fileNodes    []*FileTreeNode

		directAlloc   int64
		directLogical int64
		directFiles   int64
		latestMod     = dirNode.ModTime
	)

	if dirNode.CategorySizes == nil {
		dirNode.CategorySizes = make(map[Category]int64)
	}

	for _, entry := range entries {
		if s.ctx.Err() != nil {
			break
		}
		name := entry.Name()
		typ := entry.Type()

		// 绝不穿透符号链接，防止循环软链死循环以及跨盘软链（如 ~/Dev/Rust -> /Volumes/nvme0n1/...）污染空间统计
		if typ&os.ModeSymlink != 0 {
			s.filesScanned.Add(1)
			continue
		}

		info, ierr := entry.Info()
		if ierr != nil {
			s.errorsCount.Add(1)
			continue
		}

		var st *syscall.Stat_t
		if raw, ok := info.Sys().(*syscall.Stat_t); ok {
			st = raw
		}

		fullPath := filepath.Join(dirNode.Path, name)
		modSec := info.ModTime().Unix()
		if modSec > latestMod {
			latestMod = modSec
		}

		if info.IsDir() {
			if !s.guard.AllowDir(fullPath, st) {
				continue
			}

			nextCleanup := inCleanupCluster
			nextDev := inDevTree
			var ruleKind CleanupRuleKind
			if !inCleanupCluster {
				if rk, _, matched := DetectCleanupDirectory(name, fullPath); matched {
					ruleKind = rk
					nextCleanup = true
					if rk != RuleVolumeTrash {
						nextDev = true
					}
				}
			}

			childDir := &FileTreeNode{
				Name:          name,
				Path:          fullPath,
				IsDir:         true,
				Category:      CatOther,
				CleanupKind:   ruleKind,
				ModTime:       modSec,
				CategorySizes: make(map[Category]int64),
				Parent:        dirNode,
			}
			if nextDev {
				childDir.Category = CatDevArtifact
			}

			subDirs = append(subDirs, childDir)
			subDevFlags = append(subDevFlags, nextDev)
			subCleanFlag = append(subCleanFlag, nextCleanup)
			continue
		}

		// 仅统计普通文件的字节占用，忽略 FIFO/Socket/设备节点假大小
		if !info.Mode().IsRegular() {
			continue
		}

		fIdx := s.filesScanned.Add(1)
		logical := info.Size()
		allocated := logical
		if st != nil {
			allocated = st.Blocks * 512
			if !s.hardlinks.MarkFirstSeen(st.Dev, st.Ino, st.Nlink) {
				allocated = 0
			}
		}

		cat := ClassifyFile(name, fullPath, allocated, inDevTree)
		directAlloc += allocated
		directLogical += logical
		directFiles++
		dirNode.CategorySizes[cat] += allocated

		if allocated > 0 {
			s.bytesScanned.Add(allocated)
		}

		if allocated >= minLargeFileThreshold {
			s.recordLargeFile(uint64(fIdx), LargeFileItem{
				Name:          name,
				Path:          fullPath,
				Category:      cat,
				AllocatedSize: allocated,
				LogicalSize:   logical,
				ModTime:       modSec,
			})
		}

		fileNodes = append(fileNodes, &FileTreeNode{
			Name:          name,
			Path:          fullPath,
			IsDir:         false,
			Category:      cat,
			AllocatedSize: allocated,
			LogicalSize:   logical,
			FileCount:     1,
			ModTime:       modSec,
			Parent:        dirNode,
		})
	}

	// 释放 ioSem 令牌后再进入子目录并行派发阶段
	<-s.ioSem

	if s.ctx.Err() != nil {
		return
	}

	// 对单目录超量文件截断保留体积最大的前 maxInlineFilesPerDir 项，降低深层数百万碎文件的指针内存开销
	if len(fileNodes) > maxInlineFilesPerDir {
		sortNodesBySize(fileNodes)
		for _, omitted := range fileNodes[maxInlineFilesPerDir:] {
			dirNode.OmittedFiles++
			dirNode.OmittedSize += omitted.AllocatedSize
		}
		fileNodes = fileNodes[:maxInlineFilesPerDir]
	}

	// 非阻塞有界并发调度子目录：若有空闲 worker 槽位则并行派生，槽位满时直接在当前协程深度优先执行，永不死锁
	var wg sync.WaitGroup
	for i, childDir := range subDirs {
		if s.ctx.Err() != nil {
			break
		}
		devFlag := subDevFlags[i]
		cleanFlag := subCleanFlag[i]

		select {
		case s.workerSem <- struct{}{}:
			wg.Add(1)
			go func(cd *FileTreeNode, df, cf bool) {
				defer func() {
					<-s.workerSem
					wg.Done()
				}()
				s.scanDirectory(cd, df, cf)
			}(childDir, devFlag, cleanFlag)
		default:
			s.scanDirectory(childDir, devFlag, cleanFlag)
		}
	}
	wg.Wait()

	// 自底向上无锁归并当前目录总指标
	totalAlloc := directAlloc
	totalLogical := directLogical
	totalFiles := directFiles
	var totalDirs int64

	for _, childDir := range subDirs {
		totalAlloc += childDir.AllocatedSize
		totalLogical += childDir.LogicalSize
		totalFiles += childDir.FileCount
		totalDirs += 1 + childDir.DirCount
		if childDir.ModTime > latestMod {
			latestMod = childDir.ModTime
		}
		for cat, sz := range childDir.CategorySizes {
			dirNode.CategorySizes[cat] += sz
		}
	}

	dirNode.AllocatedSize = totalAlloc
	dirNode.LogicalSize = totalLogical
	dirNode.FileCount = totalFiles
	dirNode.DirCount = totalDirs
	dirNode.ModTime = latestMod

	// 目录主导类别取内部占比最大的语义类别，便于气泡透镜展示直观色彩提示
	if dirNode.CleanupKind == "" {
		dirNode.Category = dominantCategory(dirNode.CategorySizes)
	}

	children := make([]*FileTreeNode, 0, len(subDirs)+len(fileNodes))
	children = append(children, subDirs...)
	children = append(children, fileNodes...)
	sortNodesBySize(children)
	dirNode.Children = children

	// 若该目录被标记为顶层可清理聚落且确实占用了物理磁盘空间，加入候选榜单
	if dirNode.CleanupKind != "" && dirNode.AllocatedSize > 0 {
		_, reason, _ := DetectCleanupDirectory(dirNode.Name, dirNode.Path)
		s.cleanupMu.Lock()
		s.cleanups = append(s.cleanups, CleanupCandidate{
			Name:          dirNode.Name,
			Path:          dirNode.Path,
			Kind:          dirNode.CleanupKind,
			Reason:        reason,
			AllocatedSize: dirNode.AllocatedSize,
			FileCount:     dirNode.FileCount,
			ModTime:       dirNode.ModTime,
		})
		s.cleanupMu.Unlock()
	}
}

func dominantCategory(m map[Category]int64) Category {
	var bestCat = CatOther
	var bestSize int64
	for cat, sz := range m {
		if sz > bestSize {
			bestSize = sz
			bestCat = cat
		}
	}
	return bestCat
}

func sortNodesBySize(nodes []*FileTreeNode) {
	sort.Slice(nodes, func(i, j int) bool {
		if nodes[i].AllocatedSize != nodes[j].AllocatedSize {
			return nodes[i].AllocatedSize > nodes[j].AllocatedSize
		}
		if nodes[i].LogicalSize != nodes[j].LogicalSize {
			return nodes[i].LogicalSize > nodes[j].LogicalSize
		}
		return nodes[i].Name < nodes[j].Name
	})
}

func indexTreePaths(node *FileTreeNode, index map[string]*FileTreeNode) {
	index[node.Path] = node
	for _, child := range node.Children {
		if child.IsDir {
			indexTreePaths(child, index)
		}
	}
}

func (s *scanRunState) recordLargeFile(hashSeed uint64, item LargeFileItem) {
	sh := &s.largeShards[hashSeed&15]
	sh.mu.Lock()
	if len(sh.h) < maxLargeFilesKeep {
		heap.Push(&sh.h, item)
	} else if item.AllocatedSize > sh.h[0].AllocatedSize {
		sh.h[0] = item
		heap.Fix(&sh.h, 0)
	}
	sh.mu.Unlock()
}

func (s *scanRunState) mergeLargeFiles() []LargeFileItem {
	var merged largeFileMinHeap
	for i := range s.largeShards {
		sh := &s.largeShards[i]
		for _, item := range sh.h {
			if len(merged) < maxLargeFilesKeep {
				heap.Push(&merged, item)
			} else if item.AllocatedSize > merged[0].AllocatedSize {
				merged[0] = item
				heap.Fix(&merged, 0)
			}
		}
	}
	res := make([]LargeFileItem, len(merged))
	copy(res, merged)
	sort.Slice(res, func(i, j int) bool {
		return res[i].AllocatedSize > res[j].AllocatedSize
	})
	return res
}

type largeFileMinHeap []LargeFileItem

func (h largeFileMinHeap) Len() int           { return len(h) }
func (h largeFileMinHeap) Less(i, j int) bool { return h[i].AllocatedSize < h[j].AllocatedSize }
func (h largeFileMinHeap) Swap(i, j int)      { h[i], h[j] = h[j], h[i] }
func (h *largeFileMinHeap) Push(x any)        { *h = append(*h, x.(LargeFileItem)) }
func (h *largeFileMinHeap) Pop() any {
	old := *h
	n := len(old)
	item := old[n-1]
	*h = old[:n-1]
	return item
}
