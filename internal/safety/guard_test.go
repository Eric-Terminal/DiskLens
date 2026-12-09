package safety

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func TestValidateCleanupPathBlocksProtectedTargets(t *testing.T) {
	home, _ := os.UserHomeDir()
	mounts := []string{"/", "/Volumes/nvme0n1"}

	forbidden := []string{
		"",
		"relative/path",
		"/",
		"/System",
		"/System/Library/CoreServices",
		"/Applications",
		"/Volumes",
		"/Volumes/nvme0n1",
		"/usr/bin",
		"/Volumes/nvme0n1/dir#__synthetic_tail__",
	}
	if home != "" {
		forbidden = append(forbidden, home, filepath.Join(home, "Desktop"), filepath.Join(home, "Library"))
	}

	for _, p := range forbidden {
		if _, err := ValidateCleanupPath(p, mounts); err == nil {
			t.Errorf("预期危险路径 %q 被安全护栏拦截，但校验通过了", p)
		}
	}

	allowed := []string{
		"/Volumes/nvme0n1/Project/node_modules",
		"/Volumes/nvme0n1/.Trashes",
	}
	if home != "" {
		allowed = append(allowed, filepath.Join(home, "Downloads", "old-archive.dmg"))
	}

	for _, p := range allowed {
		clean, err := ValidateCleanupPath(p, mounts)
		if err != nil {
			t.Errorf("预期合法清理路径 %q 通过校验，实际报错: %v", p, err)
		}
		if clean != filepath.Clean(p) {
			t.Errorf("路径规范化结果不符: %s != %s", clean, filepath.Clean(p))
		}
	}
}

func TestDeduplicatePathsFoldsAncestors(t *testing.T) {
	input := []string{
		"/Volumes/ext/proj/node_modules/pkg-a/index.js",
		"/Volumes/ext/proj/node_modules-cache/item.js",
		"/Volumes/ext/proj/node_modules",
		"/Volumes/ext/proj/node_modules/",
		"/Volumes/ext/proj/node_modules_backup/file.txt",
		"/Volumes/ext/video.mp4",
	}

	got := DeduplicatePaths(input)
	want := []string{
		"/Volumes/ext/proj/node_modules",
		"/Volumes/ext/proj/node_modules-cache/item.js",
		"/Volumes/ext/proj/node_modules_backup/file.txt",
		"/Volumes/ext/video.mp4",
	}

	if !reflect.DeepEqual(got, want) {
		t.Fatalf("父子折叠去重结果不符合预期:\ngot:  %v\nwant: %v", got, want)
	}
}

func TestTrashDetection(t *testing.T) {
	if !IsTrashContainer("/Volumes/nvme0n1/.Trashes") {
		t.Error("应识别 .Trashes 为废纸篓容器")
	}
	if !IsInsideTrash("/Volumes/nvme0n1/.Trashes/501/old.zip") {
		t.Error("应识别位于 .Trashes 内部的子路径")
	}
	if IsTrashContainer("/Volumes/nvme0n1/normal") || IsInsideTrash("/Volumes/nvme0n1/normal") {
		t.Error("普通目录不应被误判为废纸篓")
	}
}

func TestRemovePermanentlyHandlesReadOnlySubdirs(t *testing.T) {
	tmp := t.TempDir()
	roDir := filepath.Join(tmp, "sandbox", "readonly-pkg")
	if err := os.MkdirAll(roDir, 0o755); err != nil {
		t.Fatal(err)
	}
	innerFile := filepath.Join(roDir, "locked.txt")
	if err := os.WriteFile(innerFile, []byte("hello"), 0o444); err != nil {
		t.Fatal(err)
	}
	// 模拟 .pkg 沙盒或模块缓存中的 0555 只读目录
	if err := os.Chmod(roDir, 0o555); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = os.Chmod(roDir, 0o755)
	})

	targetRoot := filepath.Join(tmp, "sandbox")
	if err := RemovePermanently(targetRoot); err != nil {
		t.Fatalf("预期自动补齐权限并移除只读子目录成功，实际失败: %v", err)
	}
	if _, err := os.Lstat(targetRoot); !os.IsNotExist(err) {
		t.Error("目标只读目录树未被彻底移除")
	}
}
