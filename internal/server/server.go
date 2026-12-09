package server

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/Eric-Terminal/DiskLens/internal/safety"
	"github.com/Eric-Terminal/DiskLens/internal/scanner"
	"github.com/Eric-Terminal/DiskLens/internal/volumes"
	"github.com/Eric-Terminal/DiskLens/internal/webdist"
)

// Config 定义本地 Web 服务运行参数。
type Config struct {
	Version     string
	ReadOnly    bool
	InitialPath string
}

// Server 封装空间扫描引擎、安全令牌校验与静态前端资源托管。
type Server struct {
	cfg          Config
	engine       *scanner.Engine
	sessionToken string
	mux          *http.ServeMux
}

// New 创建并注册完整路由的 HTTP 服务实例。
func New(cfg Config) (*Server, error) {
	tok, err := loadOrCreateLocalToken()
	if err != nil {
		return nil, fmt.Errorf("初始化安全会话令牌失败: %w", err)
	}

	s := &Server{
		cfg:          cfg,
		engine:       scanner.NewEngine(),
		sessionToken: tok,
		mux:          http.NewServeMux(),
	}
	s.registerRoutes()

	if cfg.InitialPath != "" {
		_, _ = s.engine.StartScan(cfg.InitialPath)
	}
	return s, nil
}

// loadOrCreateLocalToken 将本机 CSRF 防护令牌持久化在当前用户私有的 0600 配置文件中，
// 既阻断外部恶意网页跨站伪造请求，又避免后端服务重启后用户已打开的浏览器标签页因令牌轮换而操作失败。
func loadOrCreateLocalToken() (string, error) {
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		dir := filepath.Join(home, ".config", "disklens")
		tokFile := filepath.Join(dir, "session.token")
		if raw, rerr := os.ReadFile(tokFile); rerr == nil {
			existing := strings.TrimSpace(string(raw))
			if len(existing) >= 32 {
				return existing, nil
			}
		}
		if merr := os.MkdirAll(dir, 0o700); merr == nil {
			tokBytes := make([]byte, 24)
			if _, cerr := rand.Read(tokBytes); cerr == nil {
				tok := hex.EncodeToString(tokBytes)
				if werr := os.WriteFile(tokFile, []byte(tok+"\n"), 0o600); werr == nil {
					return tok, nil
				}
			}
		}
	}

	tokBytes := make([]byte, 24)
	if _, err := rand.Read(tokBytes); err != nil {
		return "", err
	}
	return hex.EncodeToString(tokBytes), nil
}

// Handler 返回挂载了同源防护头与异常恢复保护的根 HTTP 处理器。
func (s *Server) Handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if rec := recover(); rec != nil {
				fmt.Fprintf(os.Stderr, "[DiskLens 异常恢复] %s %s panic: %v\n", r.Method, r.URL.Path, rec)
				writeError(w, http.StatusInternalServerError, fmt.Sprintf("服务内部处理异常: %v", rec))
			}
		}()
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		s.mux.ServeHTTP(w, r)
	})
}

func (s *Server) registerRoutes() {
	s.mux.HandleFunc("GET /api/session", s.handleSession)
	s.mux.HandleFunc("GET /api/volumes", s.handleVolumes)
	s.mux.HandleFunc("GET /api/browse", s.handleBrowseDirs)
	s.mux.HandleFunc("POST /api/scans", s.requireToken(s.handleStartScan))
	s.mux.HandleFunc("POST /api/scans/cancel", s.requireToken(s.handleCancelScan))
	s.mux.HandleFunc("GET /api/scans/events", s.handleScanEvents)
	s.mux.HandleFunc("GET /api/tree", s.handleQueryTree)
	s.mux.HandleFunc("GET /api/insights", s.handleInsights)
	s.mux.HandleFunc("GET /api/search", s.handleSearch)
	s.mux.HandleFunc("POST /api/actions/reveal", s.requireToken(s.handleReveal))
	s.mux.HandleFunc("POST /api/actions/open", s.requireToken(s.handleOpenDefault))
	s.mux.HandleFunc("POST /api/actions/terminal", s.requireToken(s.handleTerminal))
	s.mux.HandleFunc("POST /api/actions/cleanup", s.requireToken(s.handleCleanup))

	distFS, err := webdist.DistFS()
	if err == nil {
		s.mux.Handle("/", spaFileHandler(distFS))
	}
}

// requireToken 强制对写操作与本地桌面动作校验会话令牌及同源 Origin，阻断跨站请求伪造。
func (s *Server) requireToken(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if origin := r.Header.Get("Origin"); origin != "" {
			u, err := url.Parse(origin)
			if err != nil || !isLocalHostname(u.Hostname()) {
				writeError(w, http.StatusForbidden, "拒绝非本机来源的跨域请求")
				return
			}
		}
		tok := r.Header.Get("X-DiskLens-Token")
		if tok == "" || tok != s.sessionToken {
			writeError(w, http.StatusUnauthorized, "无效或缺失的本地会话安全令牌")
			return
		}
		next(w, r)
	}
}

func isLocalHostname(h string) bool {
	return h == "127.0.0.1" || h == "localhost" || h == "::1"
}

type volumeView struct {
	volumes.Volume
	HasCache bool `json:"hasCache"`
}

func (s *Server) handleSession(w http.ResponseWriter, _ *http.Request) {
	active, hasActive := s.engine.CurrentProgress()
	var activePtr *scanner.ScanProgress
	if hasActive {
		activePtr = &active
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"token":       s.sessionToken,
		"version":     s.cfg.Version,
		"readOnly":    s.cfg.ReadOnly,
		"initialPath": s.cfg.InitialPath,
		"cachedRoots": s.engine.ListCachedRoots(),
		"activeScan":  activePtr,
	})
}

func (s *Server) handleVolumes(w http.ResponseWriter, _ *http.Request) {
	vols, err := volumes.Discover()
	if err != nil {
		writeError(w, http.StatusInternalServerError, fmt.Sprintf("读取磁盘卷列表失败: %v", err))
		return
	}
	cachedSet := make(map[string]bool)
	for _, r := range s.engine.ListCachedRoots() {
		cachedSet[r] = true
	}

	out := make([]volumeView, 0, len(vols))
	for _, v := range vols {
		out = append(out, volumeView{
			Volume:   v,
			HasCache: cachedSet[filepath.Clean(v.MountPoint)],
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"volumes": out})
}

func (s *Server) handleBrowseDirs(w http.ResponseWriter, r *http.Request) {
	rawPath := strings.TrimSpace(r.URL.Query().Get("path"))
	if rawPath == "" {
		rawPath = "/Volumes"
	}
	if strings.HasPrefix(rawPath, "~") {
		if home, err := os.UserHomeDir(); err == nil {
			rawPath = filepath.Join(home, strings.TrimPrefix(rawPath, "~"))
		}
	}
	clean := filepath.Clean(rawPath)
	entries, err := os.ReadDir(clean)
	if err != nil {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("无法读取目录: %v", err))
		return
	}

	type dirItem struct {
		Name string `json:"name"`
		Path string `json:"path"`
	}
	dirs := make([]dirItem, 0, len(entries))
	for _, e := range entries {
		if e.IsDir() {
			dirs = append(dirs, dirItem{
				Name: e.Name(),
				Path: filepath.Join(clean, e.Name()),
			})
		}
	}
	sort.Slice(dirs, func(i, j int) bool {
		return strings.ToLower(dirs[i].Name) < strings.ToLower(dirs[j].Name)
	})

	parent := filepath.Dir(clean)
	if clean == "/" {
		parent = ""
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"current": clean,
		"parent":  parent,
		"dirs":    dirs,
	})
}

func (s *Server) handleStartScan(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Path  string `json:"path"`
		Force bool   `json:"force"`
	}
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	target := expandHome(strings.TrimSpace(req.Path))
	if target == "" {
		writeError(w, http.StatusBadRequest, "扫描路径不能为空")
		return
	}
	clean := filepath.Clean(target)

	if !req.Force {
		if sess, ok := s.engine.GetSession(clean); ok {
			writeJSON(w, http.StatusOK, map[string]any{
				"cached": true,
				"progress": scanner.ScanProgress{
					ScanID:       sess.ScanID,
					RootPath:     sess.RootPath,
					Status:       scanner.StatusCompleted,
					FilesScanned: sess.Root.FileCount,
					DirsScanned:  sess.Root.DirCount,
					BytesScanned: sess.Root.AllocatedSize,
					ElapsedMs:    sess.DurationMs,
					CurrentPath:  sess.RootPath,
				},
			})
			return
		}
	}

	prog, err := s.engine.StartScan(clean)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]any{
		"cached":   false,
		"progress": prog,
	})
}

func (s *Server) handleCancelScan(w http.ResponseWriter, _ *http.Request) {
	cancelled := s.engine.CancelActive()
	writeJSON(w, http.StatusOK, map[string]any{"cancelled": cancelled})
}

func (s *Server) handleScanEvents(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, http.StatusInternalServerError, "当前连接不支持流式推送")
		return
	}

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	ch, unsub := s.engine.Subscribe()
	defer unsub()

	// 立即写出一帧注释握手，让浏览器 EventSource 即刻触发 onopen
	_, _ = fmt.Fprintf(w, ": connected\n\n")
	flusher.Flush()

	keepAlive := time.NewTicker(15 * time.Second)
	defer keepAlive.Stop()

	ctx := r.Context()
	for {
		select {
		case <-ctx.Done():
			return
		case <-keepAlive.C:
			_, _ = fmt.Fprintf(w, ": ping\n\n")
			flusher.Flush()
		case ev, open := <-ch:
			if !open {
				return
			}
			payload, err := json.Marshal(ev)
			if err != nil {
				continue
			}
			_, _ = fmt.Fprintf(w, "event: progress\ndata: %s\n\n", payload)
			flusher.Flush()
		}
	}
}

func (s *Server) handleQueryTree(w http.ResponseWriter, r *http.Request) {
	root := expandHome(strings.TrimSpace(r.URL.Query().Get("root")))
	if root == "" {
		writeError(w, http.StatusBadRequest, "缺少 root 参数")
		return
	}
	sess, ok := s.engine.GetSession(root)
	if !ok {
		writeError(w, http.StatusNotFound, "该路径尚未扫描，请先启动扫描")
		return
	}

	subPath := expandHome(strings.TrimSpace(r.URL.Query().Get("path")))
	depth := 2
	if dStr := r.URL.Query().Get("depth"); dStr != "" {
		if d, err := strconv.Atoi(dStr); err == nil {
			depth = d
		}
	}

	resp, err := sess.QueryTree(subPath, depth)
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleInsights(w http.ResponseWriter, r *http.Request) {
	root := expandHome(strings.TrimSpace(r.URL.Query().Get("root")))
	if root == "" {
		writeError(w, http.StatusBadRequest, "缺少 root 参数")
		return
	}
	sess, ok := s.engine.GetSession(root)
	if !ok {
		writeError(w, http.StatusNotFound, "该路径尚未扫描")
		return
	}
	writeJSON(w, http.StatusOK, sess.BuildInsights())
}

func (s *Server) handleSearch(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	root := expandHome(strings.TrimSpace(q.Get("root")))
	if root == "" {
		writeError(w, http.StatusBadRequest, "缺少 root 参数")
		return
	}
	sess, ok := s.engine.GetSession(root)
	if !ok {
		writeError(w, http.StatusNotFound, "该路径尚未扫描")
		return
	}

	var minSize int64
	if ms := q.Get("minSize"); ms != "" {
		minSize, _ = strconv.ParseInt(ms, 10, 64)
	}
	var olderTs int64
	if daysStr := q.Get("olderDays"); daysStr != "" {
		if days, err := strconv.Atoi(daysStr); err == nil && days > 0 {
			olderTs = time.Now().AddDate(0, 0, -days).Unix()
		}
	}

	results := sess.Search(scanner.SearchFilter{
		Query:       q.Get("q"),
		Category:    scanner.Category(q.Get("category")),
		MinSize:     minSize,
		OlderThanTs: olderTs,
		DirsOnly:    q.Get("type") == "dir",
		FilesOnly:   q.Get("type") == "file",
		Limit:       150,
	})
	writeJSON(w, http.StatusOK, map[string]any{"items": results})
}

func (s *Server) handleReveal(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Path string `json:"path"`
	}
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	clean := filepath.Clean(expandHome(req.Path))
	if strings.Contains(clean, "#__synthetic_tail__") {
		clean = strings.Split(clean, "#")[0]
	}
	if err := safety.RevealInFinder(clean); err != nil {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("无法在 Finder 中打开: %v", err))
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleOpenDefault(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Path string `json:"path"`
	}
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	clean := filepath.Clean(expandHome(req.Path))
	if strings.Contains(clean, "#__synthetic_tail__") {
		clean = strings.Split(clean, "#")[0]
	}
	if err := safety.OpenWithDefaultApp(clean); err != nil {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("无法打开目标文件: %v", err))
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleTerminal(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Path string `json:"path"`
	}
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	clean := filepath.Clean(expandHome(req.Path))
	if strings.Contains(clean, "#__synthetic_tail__") {
		clean = strings.Split(clean, "#")[0]
	}
	if err := safety.OpenInTerminal(clean); err != nil {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("无法在终端中打开: %v", err))
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

type cleanupErrorItem struct {
	Path  string `json:"path"`
	Error string `json:"error"`
}

func (s *Server) handleCleanup(w http.ResponseWriter, r *http.Request) {
	if s.cfg.ReadOnly {
		writeError(w, http.StatusForbidden, "当前服务运行在只读保护模式 (--readonly)，已禁用所有清理移除操作")
		return
	}

	var req struct {
		RootPath         string   `json:"rootPath"`
		Paths            []string `json:"paths"`
		Mode             string   `json:"mode"` // "trash" 或 "permanent"
		ConfirmPermanent bool     `json:"confirmPermanent"`
	}
	if err := decodeJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if len(req.Paths) == 0 {
		writeError(w, http.StatusBadRequest, "未选择任何待清理项目")
		return
	}
	if req.Mode == "" {
		req.Mode = "trash"
	}
	if req.Mode != "trash" && req.Mode != "permanent" {
		writeError(w, http.StatusBadRequest, "不支持的清理模式")
		return
	}
	if req.Mode == "permanent" && !req.ConfirmPermanent {
		writeError(w, http.StatusBadRequest, "永久删除需要显式二次确认标志")
		return
	}

	vols, _ := volumes.Discover()
	mountPoints := make([]string, 0, len(vols))
	for _, v := range vols {
		mountPoints = append(mountPoints, v.MountPoint)
	}

	deduped := safety.DeduplicatePaths(req.Paths)
	var resMu sync.Mutex
	// 显式初始化为空切片而非 nil，确保 JSON 序列化始终输出 [] 而非 null
	succeeded := make([]string, 0, len(deduped))
	failed := make([]cleanupErrorItem, 0)

	// 使用 8 路有界并发执行移入废纸篓或永久删除，支持数千项构建缓存的秒级批量清理
	sem := make(chan struct{}, 8)
	var wg sync.WaitGroup

	for _, rawP := range deduped {
		cleanP, verr := safety.ValidateCleanupPath(rawP, mountPoints)
		if verr != nil {
			resMu.Lock()
			failed = append(failed, cleanupErrorItem{Path: rawP, Error: verr.Error()})
			resMu.Unlock()
			continue
		}

		wg.Add(1)
		sem <- struct{}{}
		go func(target string) {
			defer func() {
				<-sem
				wg.Done()
			}()
			var actionErr error
			if req.Mode == "permanent" {
				actionErr = safety.RemovePermanently(target)
			} else {
				_, actionErr = safety.MoveToTrash(target)
			}

			resMu.Lock()
			if actionErr != nil {
				failed = append(failed, cleanupErrorItem{Path: target, Error: actionErr.Error()})
			} else {
				succeeded = append(succeeded, target)
			}
			resMu.Unlock()
		}(cleanP)
	}
	wg.Wait()

	var freedBytes int64
	if req.RootPath != "" {
		if sess, ok := s.engine.GetSession(expandHome(req.RootPath)); ok {
			freedBytes = sess.PruneDeletedPaths(succeeded)
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"mode":       req.Mode,
		"succeeded":  succeeded,
		"failed":     failed,
		"freedBytes": freedBytes,
	})
}

func spaFileHandler(distFS fs.FS) http.Handler {
	fileServer := http.FileServer(http.FS(distFS))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := strings.TrimPrefix(filepath.Clean(r.URL.Path), "/")
		if p == "" || p == "." {
			p = "index.html"
		}
		if f, err := distFS.Open(p); err == nil {
			_ = f.Close()
			fileServer.ServeHTTP(w, r)
			return
		}
		// 若尚未构建前端静态产物，给出清晰的构建指引而不是空白 404
		idx, err := distFS.Open("index.html")
		if err != nil {
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte("DiskLens 前端静态资源尚未构建，请在项目根目录运行 `make build`。"))
			return
		}
		defer idx.Close()
		content, _ := io.ReadAll(idx)
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write(content)
	})
}

func expandHome(p string) string {
	if p == "~" {
		if h, err := os.UserHomeDir(); err == nil {
			return h
		}
	}
	if strings.HasPrefix(p, "~/") {
		if h, err := os.UserHomeDir(); err == nil {
			return filepath.Join(h, strings.TrimPrefix(p, "~/"))
		}
	}
	return p
}

func decodeJSON(r *http.Request, dst any) error {
	defer r.Body.Close()
	dec := json.NewDecoder(io.LimitReader(r.Body, 32*1024*1024))
	if err := dec.Decode(dst); err != nil {
		return fmt.Errorf("解析请求 JSON 失败: %w", err)
	}
	return nil
}

func writeJSON(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(data)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]any{
		"error": msg,
	})
}
