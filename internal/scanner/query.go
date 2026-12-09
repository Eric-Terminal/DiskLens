package scanner

import (
	"fmt"
	"path/filepath"
	"sort"
	"strings"
)

const (
	// 单层气泡视图默认展示的最大独立节点数，尾部长尾零碎项自动聚合成虚拟气泡保持 120fps 流畅渲染
	maxBubbleItemsPerLevel = 64
	// 每个父气泡内嵌预览的子气泡上限，用于渲染双层透视透镜效果
	maxNestedPreviewChildren = 10
)

// SearchFilter 定义全局内存树检索与过滤条件。
type SearchFilter struct {
	Query       string
	Category    Category
	MinSize     int64
	OlderThanTs int64 // 仅匹配修改时间早于该 Unix 时间戳的冷数据（0 表示不限）
	DirsOnly    bool
	FilesOnly   bool
	Limit       int
}

// QueryTree 提取指定路径层级的目录快照、祖先面包屑以及包含嵌套预览的子气泡序列。
func (s *ScanSession) QueryTree(targetPath string, previewDepth int) (TreeQueryResponse, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	if targetPath == "" {
		targetPath = s.RootPath
	} else {
		targetPath = filepath.Clean(targetPath)
	}

	node, ok := s.PathIndex[targetPath]
	if !ok {
		return TreeQueryResponse{}, fmt.Errorf("未在已扫描树中找到目录: %s", targetPath)
	}

	if previewDepth < 1 {
		previewDepth = 1
	}
	if previewDepth > 3 {
		previewDepth = 3
	}

	breadcrumbs := buildBreadcrumbs(node)
	currentView := toNodeView(node, node.AllocatedSize, 0)
	items := buildChildrenViews(node, previewDepth)

	return TreeQueryResponse{
		RootPath:    s.RootPath,
		ScannedAt:   s.ScannedAt,
		Current:     currentView,
		Breadcrumbs: breadcrumbs,
		Items:       items,
	}, nil
}

func buildBreadcrumbs(node *FileTreeNode) []BreadcrumbItem {
	var chain []BreadcrumbItem
	for cur := node; cur != nil; cur = cur.Parent {
		chain = append(chain, BreadcrumbItem{
			Name:          cur.Name,
			Path:          cur.Path,
			AllocatedSize: cur.AllocatedSize,
		})
	}
	// 反转为从根到当前目录的顺序
	for i, j := 0, len(chain)-1; i < j; i, j = i+1, j-1 {
		chain[i], chain[j] = chain[j], chain[i]
	}
	return chain
}

func toNodeView(n *FileTreeNode, parentSize int64, nestedDepth int) NodeView {
	var ratio float64
	if parentSize > 0 && n.AllocatedSize > 0 {
		ratio = float64(n.AllocatedSize) / float64(parentSize)
	}
	view := NodeView{
		Name:          n.Name,
		Path:          n.Path,
		IsDir:         n.IsDir,
		Category:      n.Category,
		CleanupKind:   n.CleanupKind,
		AllocatedSize: n.AllocatedSize,
		LogicalSize:   n.LogicalSize,
		FileCount:     n.FileCount,
		DirCount:      n.DirCount,
		ModTime:       n.ModTime,
		PermDenied:    n.PermDenied,
		ShareRatio:    ratio,
	}
	if len(n.CategorySizes) > 0 {
		copied := make(map[Category]int64, len(n.CategorySizes))
		for k, v := range n.CategorySizes {
			if v > 0 {
				copied[k] = v
			}
		}
		view.CategorySizes = copied
	}

	if nestedDepth > 0 && n.IsDir && len(n.Children) > 0 {
		limit := len(n.Children)
		if limit > maxNestedPreviewChildren {
			limit = maxNestedPreviewChildren
		}
		nested := make([]NodeView, 0, limit)
		for i := 0; i < limit; i++ {
			nested = append(nested, toNodeView(n.Children[i], n.AllocatedSize, nestedDepth-1))
		}
		view.Children = nested
	}
	return view
}

func buildChildrenViews(parent *FileTreeNode, depth int) []NodeView {
	total := len(parent.Children)
	keep := total
	if keep > maxBubbleItemsPerLevel {
		keep = maxBubbleItemsPerLevel
	}

	items := make([]NodeView, 0, keep+1)
	for i := 0; i < keep; i++ {
		items = append(items, toNodeView(parent.Children[i], parent.AllocatedSize, depth-1))
	}

	// 将超长尾碎项目与扫描阶段截断的极小文件合并为一个「其他较小项目」合成节点，确保视觉清爽且字节总和 100% 闭合
	var tailCount = parent.OmittedFiles
	var tailAlloc = parent.OmittedSize
	var tailLogical = parent.OmittedSize
	var tailDirs int64

	for i := keep; i < total; i++ {
		c := parent.Children[i]
		tailAlloc += c.AllocatedSize
		tailLogical += c.LogicalSize
		if c.IsDir {
			tailDirs++
			tailCount += c.FileCount
		} else {
			tailCount++
		}
	}

	extraEntries := int64(total-keep) + parent.OmittedFiles
	if extraEntries > 0 && (tailAlloc > 0 || tailLogical > 0) {
		var ratio float64
		if parent.AllocatedSize > 0 {
			ratio = float64(tailAlloc) / float64(parent.AllocatedSize)
		}
		items = append(items, NodeView{
			Name:          fmt.Sprintf("其他 %d 个较小项目", extraEntries),
			Path:          parent.Path + "#__synthetic_tail__",
			IsDir:         false,
			IsSynthetic:   true,
			Category:      CatOther,
			AllocatedSize: tailAlloc,
			LogicalSize:   tailLogical,
			FileCount:     tailCount,
			DirCount:      tailDirs,
			ModTime:       parent.ModTime,
			ShareRatio:    ratio,
		})
	}

	return items
}

// BuildInsights 输出全盘分类光谱、大文件与可清理缓存汇总视图。
func (s *ScanSession) BuildInsights() InsightsResponse {
	s.mu.RLock()
	defer s.mu.RUnlock()

	root := s.Root
	cats := make([]CategoryStat, 0, len(AllCategories))
	for _, cat := range AllCategories {
		sz := root.CategorySizes[cat]
		var ratio float64
		if root.AllocatedSize > 0 && sz > 0 {
			ratio = float64(sz) / float64(root.AllocatedSize)
		}
		cats = append(cats, CategoryStat{
			Category:      cat,
			Label:         CategoryLabel(cat),
			AllocatedSize: sz,
			Ratio:         ratio,
		})
	}
	sort.Slice(cats, func(i, j int) bool {
		return cats[i].AllocatedSize > cats[j].AllocatedSize
	})

	large := make([]LargeFileItem, len(s.LargeFiles))
	copy(large, s.LargeFiles)

	cleanups := make([]CleanupCandidate, len(s.CleanupCandidates))
	copy(cleanups, s.CleanupCandidates)

	return InsightsResponse{
		RootPath:          s.RootPath,
		TotalAllocated:    root.AllocatedSize,
		TotalLogical:      root.LogicalSize,
		TotalFiles:        root.FileCount,
		TotalDirs:         root.DirCount,
		DurationMs:        s.DurationMs,
		Categories:        cats,
		LargeFiles:        large,
		CleanupCandidates: cleanups,
	}
}

// Search 在内存目录树中执行多条件过滤检索，按物理占用降序返回匹配项。
func (s *ScanSession) Search(filter SearchFilter) []NodeView {
	s.mu.RLock()
	defer s.mu.RUnlock()

	if filter.Limit <= 0 || filter.Limit > 300 {
		filter.Limit = 120
	}
	qLower := strings.ToLower(strings.TrimSpace(filter.Query))

	var matches []*FileTreeNode
	var walk func(n *FileTreeNode)
	walk = func(n *FileTreeNode) {
		if n != s.Root {
			if matchNode(n, qLower, filter) {
				matches = append(matches, n)
			}
		}
		for _, c := range n.Children {
			// 剪枝：由于树中父目录 AllocatedSize >= 任意子节点 AllocatedSize，若当前子树总大小已小于 MinSize，可直接跳过整棵子树
			if filter.MinSize > 0 && c.AllocatedSize < filter.MinSize {
				continue
			}
			walk(c)
		}
	}
	walk(s.Root)

	sortNodesBySize(matches)
	if len(matches) > filter.Limit {
		matches = matches[:filter.Limit]
	}

	res := make([]NodeView, 0, len(matches))
	for _, m := range matches {
		res = append(res, toNodeView(m, s.Root.AllocatedSize, 0))
	}
	return res
}

func matchNode(n *FileTreeNode, qLower string, f SearchFilter) bool {
	if f.DirsOnly && !n.IsDir {
		return false
	}
	if f.FilesOnly && n.IsDir {
		return false
	}
	if f.MinSize > 0 && n.AllocatedSize < f.MinSize {
		return false
	}
	if f.Category != "" && n.Category != f.Category {
		return false
	}
	if f.OlderThanTs > 0 && n.ModTime > f.OlderThanTs {
		return false
	}
	if qLower != "" && !strings.Contains(strings.ToLower(n.Name), qLower) {
		return false
	}
	return true
}

// PruneDeletedPaths 在安全清理完成后，直接从内存树中摘除已删除节点并沿祖先链精确扣减体积与计数，实现毫秒级无重扫视图刷新。
func (s *ScanSession) PruneDeletedPaths(deletedPaths []string) int64 {
	if len(deletedPaths) == 0 {
		return 0
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	var freedTotal int64
	deletedPrefixes := make([]string, 0, len(deletedPaths))

	for _, rawPath := range deletedPaths {
		clean := filepath.Clean(rawPath)
		if clean == s.RootPath {
			continue
		}
		target := s.findNodeLocked(clean)
		if target == nil || target.Parent == nil {
			continue
		}

		parent := target.Parent
		removed := false
		for i, ch := range parent.Children {
			if ch == target {
				parent.Children = append(parent.Children[:i], parent.Children[i+1:]...)
				removed = true
				break
			}
		}
		if !removed {
			continue
		}

		freedTotal += target.AllocatedSize
		deletedPrefixes = append(deletedPrefixes, clean)

		// 沿父链回溯扣减物理体积、逻辑体积、文件/目录计数与分类体积，并对受影响父级的子节点重新维持降序
		dirDelta := int64(0)
		if target.IsDir {
			dirDelta = 1 + target.DirCount
			purgeIndexSubtree(target, s.PathIndex)
		}

		for anc := parent; anc != nil; anc = anc.Parent {
			anc.AllocatedSize = maxInt64(0, anc.AllocatedSize-target.AllocatedSize)
			anc.LogicalSize = maxInt64(0, anc.LogicalSize-target.LogicalSize)
			anc.FileCount = maxInt64(0, anc.FileCount-target.FileCount)
			anc.DirCount = maxInt64(0, anc.DirCount-dirDelta)

			if target.IsDir {
				for cat, sz := range target.CategorySizes {
					anc.CategorySizes[cat] = maxInt64(0, anc.CategorySizes[cat]-sz)
				}
			} else {
				anc.CategorySizes[target.Category] = maxInt64(0, anc.CategorySizes[target.Category]-target.AllocatedSize)
			}
			sortNodesBySize(anc.Children)
		}
	}

	if len(deletedPrefixes) > 0 {
		// 同步清理大文件榜单与可清理候选列表中的失效路径
		filteredLarge := s.LargeFiles[:0]
		for _, lf := range s.LargeFiles {
			if !hasAnyPathPrefix(lf.Path, deletedPrefixes) {
				filteredLarge = append(filteredLarge, lf)
			}
		}
		s.LargeFiles = filteredLarge

		filteredCleanups := s.CleanupCandidates[:0]
		for _, cc := range s.CleanupCandidates {
			if !hasAnyPathPrefix(cc.Path, deletedPrefixes) {
				// 若候选聚落内部的子文件被局部删除，同步更新其最新体积
				if node, ok := s.PathIndex[cc.Path]; ok {
					cc.AllocatedSize = node.AllocatedSize
					cc.FileCount = node.FileCount
				}
				if cc.AllocatedSize > 0 {
					filteredCleanups = append(filteredCleanups, cc)
				}
			}
		}
		sort.Slice(filteredCleanups, func(i, j int) bool {
			return filteredCleanups[i].AllocatedSize > filteredCleanups[j].AllocatedSize
		})
		s.CleanupCandidates = filteredCleanups
	}

	return freedTotal
}

func (s *ScanSession) findNodeLocked(cleanPath string) *FileTreeNode {
	if dirNode, ok := s.PathIndex[cleanPath]; ok {
		return dirNode
	}
	parentDir := filepath.Dir(cleanPath)
	parentNode, ok := s.PathIndex[parentDir]
	if !ok {
		return nil
	}
	base := filepath.Base(cleanPath)
	for _, ch := range parentNode.Children {
		if !ch.IsDir && ch.Name == base {
			return ch
		}
	}
	return nil
}

func purgeIndexSubtree(n *FileTreeNode, index map[string]*FileTreeNode) {
	delete(index, n.Path)
	for _, c := range n.Children {
		if c.IsDir {
			purgeIndexSubtree(c, index)
		}
	}
}

func hasAnyPathPrefix(p string, prefixes []string) bool {
	for _, pre := range prefixes {
		if p == pre || strings.HasPrefix(p, pre+"/") {
			return true
		}
	}
	return false
}

func maxInt64(a, b int64) int64 {
	if a > b {
		return a
	}
	return b
}
