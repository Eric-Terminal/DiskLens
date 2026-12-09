package scanner

import "time"

// Category 表示文件空间归属的语义类别，用于光谱统计与气泡着色。
type Category string

const (
	CatVideo       Category = "video"
	CatAIModel     Category = "ai_model"
	CatDevArtifact Category = "dev_artifact"
	CatArchive     Category = "archive"
	CatImage       Category = "image"
	CatAudio       Category = "audio"
	CatDocument    Category = "document"
	CatOther       Category = "other"
)

// AllCategories 定义固定的分类遍历顺序，保证 API 输出顺序稳定。
var AllCategories = []Category{
	CatVideo,
	CatAIModel,
	CatDevArtifact,
	CatArchive,
	CatImage,
	CatAudio,
	CatDocument,
	CatOther,
}

// CleanupRuleKind 标识自动识别出的高价值可清理聚落类型。
type CleanupRuleKind string

const (
	RuleVolumeTrash CleanupRuleKind = "trash"        // 废纸篓残留（尤其是外置盘隐藏的 .Trashes）
	RuleNodeModules CleanupRuleKind = "node_deps"    // Node.js 依赖目录 (node_modules / .pnpm-store)
	RuleBuildTarget CleanupRuleKind = "build_target" // Rust / Maven / CMake / Swift 构建产物目录
	RuleXcodeCache  CleanupRuleKind = "xcode_cache"  // Xcode DerivedData / Archives / 设备符号
	RulePythonEnv   CleanupRuleKind = "python_env"   // Python 虚拟环境与字节码缓存
	RuleAppCache    CleanupRuleKind = "app_cache"    // 应用与工具链运行缓存
)

// FileTreeNode 是驻留在内存中的紧凑目录树节点。
// 所有子目录均完整保留；单层目录下包含超量碎文件时，仅内联保留体积靠前的文件节点，其余计入聚合统计，兼顾百万级 Inode 低内存占用与统计零误差。
type FileTreeNode struct {
	Name          string              `json:"name"`
	Path          string              `json:"path"`
	IsDir         bool                `json:"isDir"`
	Category      Category            `json:"category"`
	CleanupKind   CleanupRuleKind     `json:"cleanupKind,omitempty"`
	AllocatedSize int64               `json:"allocatedSize"` // 实际占用磁盘物理字节 (stat.Blocks * 512)
	LogicalSize   int64               `json:"logicalSize"`   // 文件逻辑字节数 (stat.Size)
	FileCount     int64               `json:"fileCount"`
	DirCount      int64               `json:"dirCount"`
	ModTime       int64               `json:"modTime"` // Unix 秒级时间戳
	PermDenied    bool                `json:"permDenied,omitempty"`
	OmittedFiles  int64               `json:"omittedFiles,omitempty"`
	OmittedSize   int64               `json:"omittedSize,omitempty"`
	CategorySizes map[Category]int64  `json:"categorySizes,omitempty"`
	Children      []*FileTreeNode     `json:"-"`
	Parent        *FileTreeNode       `json:"-"`
}

// NodeView 是面向前端渲染的轻量节点传输视图，支持携带下一层 Top 子节点以绘制双层透视气泡透镜。
type NodeView struct {
	Name          string             `json:"name"`
	Path          string             `json:"path"`
	IsDir         bool               `json:"isDir"`
	IsSynthetic   bool               `json:"isSynthetic,omitempty"` // 标识聚合小文件虚拟气泡
	Category      Category           `json:"category"`
	CleanupKind   CleanupRuleKind    `json:"cleanupKind,omitempty"`
	AllocatedSize int64              `json:"allocatedSize"`
	LogicalSize   int64              `json:"logicalSize"`
	FileCount     int64              `json:"fileCount"`
	DirCount      int64              `json:"dirCount"`
	ModTime       int64              `json:"modTime"`
	PermDenied    bool               `json:"permDenied,omitempty"`
	ShareRatio    float64            `json:"shareRatio"` // 在当前父目录中的物理空间占比 (0~1)
	CategorySizes map[Category]int64 `json:"categorySizes,omitempty"`
	Children      []NodeView         `json:"children,omitempty"`
}

// BreadcrumbItem 用于前端路径面包屑快速回跳与各层级体积参考。
type BreadcrumbItem struct {
	Name          string `json:"name"`
	Path          string `json:"path"`
	AllocatedSize int64  `json:"allocatedSize"`
}

// TreeQueryResponse 是查询指定目录层级的响应负载。
type TreeQueryResponse struct {
	RootPath    string           `json:"rootPath"`
	ScannedAt   time.Time        `json:"scannedAt"`
	Current     NodeView         `json:"current"`
	Breadcrumbs []BreadcrumbItem `json:"breadcrumbs"`
	Items       []NodeView       `json:"items"`
}

// LargeFileItem 描述全局大文件与冷数据榜单条目。
type LargeFileItem struct {
	Name          string   `json:"name"`
	Path          string   `json:"path"`
	Category      Category `json:"category"`
	AllocatedSize int64    `json:"allocatedSize"`
	LogicalSize   int64    `json:"logicalSize"`
	ModTime       int64    `json:"modTime"`
}

// CleanupCandidate 描述自动检测出的可清理缓存或隐藏废纸篓目录。
type CleanupCandidate struct {
	Name          string          `json:"name"`
	Path          string          `json:"path"`
	Kind          CleanupRuleKind `json:"kind"`
	Reason        string          `json:"reason"`
	AllocatedSize int64           `json:"allocatedSize"`
	FileCount     int64           `json:"fileCount"`
	ModTime       int64           `json:"modTime"`
}

// CategoryStat 描述单个文件类别的全盘空间汇总。
type CategoryStat struct {
	Category      Category `json:"category"`
	Label         string   `json:"label"`
	AllocatedSize int64    `json:"allocatedSize"`
	FileCount     int64    `json:"fileCount"`
	Ratio         float64  `json:"ratio"`
}

// InsightsResponse 汇总全盘多维空间洞察数据。
type InsightsResponse struct {
	RootPath          string             `json:"rootPath"`
	TotalAllocated    int64              `json:"totalAllocated"`
	TotalLogical      int64              `json:"totalLogical"`
	TotalFiles        int64              `json:"totalFiles"`
	TotalDirs         int64              `json:"totalDirs"`
	DurationMs        int64              `json:"durationMs"`
	Categories        []CategoryStat     `json:"categories"`
	LargeFiles        []LargeFileItem    `json:"largeFiles"`
	CleanupCandidates []CleanupCandidate `json:"cleanupCandidates"`
}

// ScanStatus 标识扫描任务生命周期状态。
type ScanStatus string

const (
	StatusIdle      ScanStatus = "idle"
	StatusRunning   ScanStatus = "running"
	StatusCompleted ScanStatus = "completed"
	StatusCancelled ScanStatus = "cancelled"
	StatusFailed    ScanStatus = "failed"
)

// ScanProgress 是通过 SSE 实时流式推送给前端的扫描遥测快照。
type ScanProgress struct {
	ScanID         string     `json:"scanId"`
	RootPath       string     `json:"rootPath"`
	Status         ScanStatus `json:"status"`
	FilesScanned   int64      `json:"filesScanned"`
	DirsScanned    int64      `json:"dirsScanned"`
	BytesScanned   int64      `json:"bytesScanned"`
	ErrorsCount    int64      `json:"errorsCount"`
	FilesPerSec    float64    `json:"filesPerSec"`
	ElapsedMs      int64      `json:"elapsedMs"`
	CurrentPath    string     `json:"currentPath"`
	ErrorMessage   string     `json:"errorMessage,omitempty"`
}
