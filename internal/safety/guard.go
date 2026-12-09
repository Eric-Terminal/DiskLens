package safety

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

var protectedExactPaths = map[string]bool{
	"/":                    true,
	"/System":              true,
	"/Library":             true,
	"/Applications":        true,
	"/Users":               true,
	"/Volumes":             true,
	"/bin":                 true,
	"/sbin":                true,
	"/usr":                 true,
	"/usr/bin":             true,
	"/usr/sbin":            true,
	"/usr/lib":             true,
	"/usr/libexec":         true,
	"/etc":                 true,
	"/var":                 true,
	"/private":             true,
	"/private/etc":         true,
	"/private/var":         true,
	"/dev":                 true,
	"/cores":               true,
	"/opt":                 true,
	"/System/Volumes":      true,
	"/System/Volumes/Data": true,
}

// ValidateCleanupPath 校验待清理目标路径是否安全合法，从底层硬拦截系统目录、挂载点根与用户主目录根。
func ValidateCleanupPath(rawPath string, volumeMounts []string) (string, error) {
	if strings.TrimSpace(rawPath) == "" {
		return "", fmt.Errorf("路径不能为空")
	}
	if strings.Contains(rawPath, "#__synthetic_tail__") {
		return "", fmt.Errorf("聚合预览虚拟项不支持直接删除，请点进具体文件操作")
	}
	if !filepath.IsAbs(rawPath) {
		return "", fmt.Errorf("仅接受绝对路径: %s", rawPath)
	}

	clean := filepath.Clean(rawPath)
	if protectedExactPaths[clean] {
		return "", fmt.Errorf("系统核心目录受安全锁保护，禁止移除: %s", clean)
	}
	if strings.HasPrefix(clean, "/System/") {
		return "", fmt.Errorf("macOS 系统完整性保护区域禁止移除: %s", clean)
	}

	// 严禁移除任何已挂载磁盘卷的挂载根目录本身（如 /Volumes/nvme0n1）
	for _, mp := range volumeMounts {
		if clean == filepath.Clean(mp) {
			return "", fmt.Errorf("禁止直接移除磁盘挂载根目录: %s", clean)
		}
	}
	if filepath.Dir(clean) == "/Volumes" {
		return "", fmt.Errorf("禁止直接移除 /Volumes 下的卷入口: %s", clean)
	}

	// 保护当前用户主目录本身及一级核心系统文件夹外壳（其内部的具体子项可正常清理）
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		cleanHome := filepath.Clean(home)
		switch clean {
		case cleanHome,
			filepath.Join(cleanHome, "Desktop"),
			filepath.Join(cleanHome, "Documents"),
			filepath.Join(cleanHome, "Downloads"),
			filepath.Join(cleanHome, "Library"),
			filepath.Join(cleanHome, "Pictures"),
			filepath.Join(cleanHome, "Movies"),
			filepath.Join(cleanHome, "Music"):
			return "", fmt.Errorf("个人主目录顶层系统文件夹受保护（可进入其内部清理具体文件）: %s", clean)
		}
	}

	return clean, nil
}

// DeduplicatePaths 对批量清理路径去重并按 O(N log N) 折叠父子包含关系：
// 将路径分隔符 '/' 映射为 '\x00' 参与排序，确保任何目录的后代路径严格紧邻其后（避免被 /dir-other 隔断），单次线性扫描即可完成折叠。
func DeduplicatePaths(paths []string) []string {
	cleaned := make([]string, 0, len(paths))
	seen := make(map[string]bool, len(paths))
	for _, p := range paths {
		if strings.TrimSpace(p) == "" {
			continue
		}
		c := filepath.Clean(p)
		if !seen[c] {
			seen[c] = true
			cleaned = append(cleaned, c)
		}
	}

	sort.Slice(cleaned, func(i, j int) bool {
		ki := strings.ReplaceAll(cleaned[i], "/", "\x00")
		kj := strings.ReplaceAll(cleaned[j], "/", "\x00")
		return ki < kj
	})

	result := make([]string, 0, len(cleaned))
	var lastKeptPrefix string
	for _, p := range cleaned {
		if lastKeptPrefix != "" && (lastKeptPrefix == "/" || strings.HasPrefix(p, lastKeptPrefix)) {
			continue
		}
		result = append(result, p)
		if p == "/" {
			lastKeptPrefix = "/"
		} else {
			lastKeptPrefix = p + "/"
		}
	}
	return result
}

// IsTrashContainer 判断路径本身是否为磁盘或用户的废纸篓容器目录（.Trash / .Trashes）。
func IsTrashContainer(cleanPath string) bool {
	base := filepath.Base(cleanPath)
	return base == ".Trash" || base == ".Trashes"
}

// IsInsideTrash 判断路径是否已经位于某个废纸篓目录内部。
func IsInsideTrash(cleanPath string) bool {
	parts := strings.Split(cleanPath, string(filepath.Separator))
	for _, part := range parts {
		if part == ".Trash" || part == ".Trashes" {
			return true
		}
	}
	return false
}
