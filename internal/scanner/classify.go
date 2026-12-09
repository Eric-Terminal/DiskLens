package scanner

import (
	"os"
	"path/filepath"
	"strings"
)

var categoryLabels = map[Category]string{
	CatVideo:       "视频媒体",
	CatAIModel:     "AI 模型与数据集",
	CatDevArtifact: "开发构建与依赖",
	CatArchive:     "压缩包与磁盘镜像",
	CatImage:       "图像与设计源文件",
	CatAudio:       "音频与音乐工程",
	CatDocument:    "文档、数据库与源码",
	CatOther:       "系统与其他文件",
}

// CategoryLabel 返回文件类别的中文显示名称。
func CategoryLabel(c Category) string {
	if l, ok := categoryLabels[c]; ok {
		return l
	}
	return "系统与其他文件"
}

var extCategoryMap = map[string]Category{
	// 视频媒体
	".mp4": CatVideo, ".mkv": CatVideo, ".mov": CatVideo, ".avi": CatVideo,
	".webm": CatVideo, ".flv": CatVideo, ".m4v": CatVideo, ".wmv": CatVideo,
	".mpg": CatVideo, ".mpeg": CatVideo, ".m2ts": CatVideo, ".mts": CatVideo,
	".braw": CatVideo, ".r3d": CatVideo, ".prores": CatVideo,

	// AI 模型权重与大规模数据集
	".safetensors": CatAIModel, ".gguf": CatAIModel, ".ggml": CatAIModel,
	".pt": CatAIModel, ".pth": CatAIModel, ".ckpt": CatAIModel,
	".onnx": CatAIModel, ".tflite": CatAIModel, ".mlx": CatAIModel,
	".h5": CatAIModel, ".hdf5": CatAIModel, ".parquet": CatAIModel,
	".arrow": CatAIModel, ".feather": CatAIModel, ".mindir": CatAIModel,

	// 开发构建产物与符号
	".o": CatDevArtifact, ".a": CatDevArtifact, ".rlib": CatDevArtifact,
	".rmeta": CatDevArtifact, ".dylib": CatDevArtifact, ".so": CatDevArtifact,
	".dll": CatDevArtifact, ".class": CatDevArtifact, ".jar": CatDevArtifact,
	".war": CatDevArtifact, ".pyc": CatDevArtifact, ".pyo": CatDevArtifact,
	".whl": CatDevArtifact, ".ipa": CatDevArtifact, ".apk": CatDevArtifact,
	".aab": CatDevArtifact, ".map": CatDevArtifact, ".pch": CatDevArtifact,

	// 压缩包与磁盘/虚拟机镜像
	".zip": CatArchive, ".tar": CatArchive, ".gz": CatArchive, ".tgz": CatArchive,
	".bz2": CatArchive, ".tbz2": CatArchive, ".xz": CatArchive, ".txz": CatArchive,
	".zst": CatArchive, ".7z": CatArchive, ".rar": CatArchive, ".dmg": CatArchive,
	".iso": CatArchive, ".pkg": CatArchive, ".sparseimage": CatArchive,
	".sparsebundle": CatArchive, ".cdr": CatArchive, ".qcow2": CatArchive,
	".vmdk": CatArchive, ".vdi": CatArchive, ".vhd": CatArchive, ".vhdx": CatArchive,
	".raw": CatArchive, ".ipsw": CatArchive,

	// 图像与设计源文件
	".png": CatImage, ".jpg": CatImage, ".jpeg": CatImage, ".webp": CatImage,
	".gif": CatImage, ".heic": CatImage, ".heif": CatImage, ".avif": CatImage,
	".bmp": CatImage, ".tiff": CatImage, ".tif": CatImage, ".svg": CatImage,
	".ico": CatImage, ".icns": CatImage, ".psd": CatImage, ".psb": CatImage,
	".ai": CatImage, ".sketch": CatImage, ".fig": CatImage, ".xd": CatImage,
	".blend": CatImage, ".exr": CatImage, ".hdr": CatImage, ".dng": CatImage,
	".cr2": CatImage, ".cr3": CatImage, ".arw": CatImage, ".nef": CatImage,

	// 音频与音乐工程
	".mp3": CatAudio, ".flac": CatAudio, ".wav": CatAudio, ".aac": CatAudio,
	".m4a": CatAudio, ".ogg": CatAudio, ".opus": CatAudio, ".aiff": CatAudio,
	".aif": CatAudio, ".alac": CatAudio, ".wma": CatAudio, ".mid": CatAudio,

	// 文档、数据库与源代码
	".pdf": CatDocument, ".doc": CatDocument, ".docx": CatDocument,
	".xls": CatDocument, ".xlsx": CatDocument, ".ppt": CatDocument,
	".pptx": CatDocument, ".pages": CatDocument, ".numbers": CatDocument,
	".key": CatDocument, ".epub": CatDocument, ".mobi": CatDocument,
	".md": CatDocument, ".txt": CatDocument, ".rtf": CatDocument,
	".csv": CatDocument, ".tsv": CatDocument, ".json": CatDocument,
	".jsonl": CatDocument, ".yaml": CatDocument, ".yml": CatDocument,
	".toml": CatDocument, ".xml": CatDocument, ".sqlite": CatDocument,
	".sqlite3": CatDocument, ".db": CatDocument, ".go": CatDocument,
	".rs": CatDocument, ".py": CatDocument, ".js": CatDocument,
	".ts": CatDocument, ".tsx": CatDocument, ".jsx": CatDocument,
	".c": CatDocument, ".cc": CatDocument, ".cpp": CatDocument,
	".h": CatDocument, ".hpp": CatDocument, ".swift": CatDocument,
	".m": CatDocument, ".mm": CatDocument, ".java": CatDocument,
	".kt": CatDocument, ".dart": CatDocument, ".html": CatDocument,
	".css": CatDocument, ".scss": CatDocument, ".sh": CatDocument,
	".sql": CatDocument,
}

// ClassifyFile 结合所在目录上下文、扩展名与体积判定文件语义类别。
// 若父级已经处于可清理的开发依赖/构建缓存聚落内，则优先归入开发构建类别，让用户直观看出构建缓存吃掉了多少空间。
func ClassifyFile(name, fullPath string, size int64, inDevArtifactTree bool) Category {
	if inDevArtifactTree {
		return CatDevArtifact
	}

	ext := strings.ToLower(filepath.Ext(name))
	if cat, ok := extCategoryMap[ext]; ok {
		return cat
	}

	// .bin 扩展名兼具普通固件与 PyTorch/HuggingFace 权重两种常见场景，按体积与路径关键词消歧
	if ext == ".bin" {
		lowerPath := strings.ToLower(fullPath)
		if size >= 64*1024*1024 ||
			strings.Contains(lowerPath, "huggingface") ||
			strings.Contains(lowerPath, "models") ||
			strings.Contains(lowerPath, "lora") ||
			strings.Contains(lowerPath, "ollama") {
			return CatAIModel
		}
	}

	return CatOther
}

// DetectCleanupDirectory 判断当前目录是否属于高价值可清理聚落根。
// 为避免把用户正常命名为 target 或 build 的业务目录误判为编译缓存，对通用名称强制检查同级项目清单文件（如 Cargo.toml）。
func DetectCleanupDirectory(name, fullPath string) (CleanupRuleKind, string, bool) {
	switch name {
	case ".Trashes", ".Trash":
		return RuleVolumeTrash, "磁盘废纸篓残留（外置盘删除文件后未清空废纸篓会持续占用物理空间）", true
	case "node_modules":
		return RuleNodeModules, "Node.js 依赖包目录，可通过 npm/pnpm/yarn install 重新安装", true
	case ".pnpm-store":
		return RuleNodeModules, "pnpm 全局内容寻址缓存仓库", true
	case "DerivedData":
		if strings.Contains(fullPath, "Xcode") {
			return RuleXcodeCache, "Xcode 编译中间产物与索引缓存，清理后下次编译会自动重建", true
		}
	case "Archives":
		if strings.Contains(fullPath, "Xcode") {
			return RuleXcodeCache, "Xcode 历史打包归档 (.xcarchive)", true
		}
	case "iOS DeviceSupport", "watchOS DeviceSupport", "macOS DeviceSupport":
		if strings.Contains(fullPath, "Xcode") {
			return RuleXcodeCache, "Xcode 历史真机调试符号缓存", true
		}
	case "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache":
		return RulePythonEnv, "Python 字节码与工具链缓存", true
	case ".venv", "venv":
		if fileExists(filepath.Join(fullPath, "pyvenv.cfg")) {
			return RulePythonEnv, "Python 本地虚拟环境，可依据 requirements/pyproject 重建", true
		}
	case "target":
		parent := filepath.Dir(fullPath)
		if fileExists(filepath.Join(parent, "Cargo.toml")) {
			return RuleBuildTarget, "Rust Cargo 编译输出目录，可执行 cargo clean 释放", true
		}
		if fileExists(filepath.Join(parent, "pom.xml")) {
			return RuleBuildTarget, "Maven 编译输出目录", true
		}
	case ".build":
		parent := filepath.Dir(fullPath)
		if fileExists(filepath.Join(parent, "Package.swift")) {
			return RuleBuildTarget, "Swift Package Manager 编译缓存目录", true
		}
	case ".gradle":
		return RuleBuildTarget, "Gradle 构建缓存目录", true
	case "Caches", ".cache":
		if strings.HasSuffix(fullPath, "/Library/Caches") || name == ".cache" {
			return RuleAppCache, "应用程序与命令行工具本地运行缓存", true
		}
	}
	return "", "", false
}

func fileExists(p string) bool {
	fi, err := os.Lstat(p)
	return err == nil && !fi.IsDir()
}
