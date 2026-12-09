//go:build darwin

package scanner

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func writeSizedFile(t *testing.T, p string, size int) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatalf("创建测试目录失败: %v", err)
	}
	data := bytes.Repeat([]byte("A"), size)
	if err := os.WriteFile(p, data, 0o644); err != nil {
		t.Fatalf("写入测试文件失败: %v", err)
	}
}

func TestScannerAccuracyHardlinksSymlinksAndPrune(t *testing.T) {
	root := t.TempDir()

	// 1. 视频大文件与 AI 模型权重
	videoPath := filepath.Join(root, "media", "clip.mp4")
	modelPath := filepath.Join(root, "models", "lora.safetensors")
	writeSizedFile(t, videoPath, 700*1024)
	writeSizedFile(t, modelPath, 900*1024)

	// 2. 硬链接文件：物理块只应计入一次
	hardA := filepath.Join(root, "hardlinks", "origin.zip")
	hardB := filepath.Join(root, "hardlinks", "linked_copy.zip")
	writeSizedFile(t, hardA, 512*1024)
	if err := os.Link(hardA, hardB); err != nil {
		t.Fatalf("创建硬链接失败: %v", err)
	}

	// 3. 循环符号链接：绝不能引发无限递归或双倍统计
	if err := os.Symlink(root, filepath.Join(root, "media", "loop_link")); err != nil {
		t.Fatalf("创建循环软链失败: %v", err)
	}

	// 4. Rust 项目构建目录（带 Cargo.toml 应识别） vs 普通同名 target 目录（无清单文件不应误报）
	writeSizedFile(t, filepath.Join(root, "rust-app", "Cargo.toml"), 128)
	rustTargetDir := filepath.Join(root, "rust-app", "target")
	writeSizedFile(t, filepath.Join(rustTargetDir, "debug", "deps.rlib"), 300*1024)

	bizTargetDir := filepath.Join(root, "marketing", "target")
	writeSizedFile(t, filepath.Join(bizTargetDir, "plan.pdf"), 64*1024)

	// 5. 嵌套 node_modules：仅应上报顶层 node_modules 聚落
	topNM := filepath.Join(root, "web-app", "node_modules")
	writeSizedFile(t, filepath.Join(topNM, "pkg-a", "node_modules", "pkg-b", "bundle.js"), 256*1024)

	eng := NewEngine()
	events, unsub := eng.Subscribe()
	defer unsub()

	if _, err := eng.StartScan(root); err != nil {
		t.Fatalf("启动扫描失败: %v", err)
	}

	deadline := time.After(10 * time.Second)
	completed := false
	for !completed {
		select {
		case ev := <-events:
			if ev.Status == StatusCompleted {
				completed = true
			} else if ev.Status == StatusFailed {
				t.Fatalf("扫描失败: %s", ev.ErrorMessage)
			}
		case <-deadline:
			t.Fatal("等待扫描完成超时")
		}
	}

	sess, ok := eng.GetSession(root)
	if !ok {
		t.Fatal("扫描完成后未找到缓存会话")
	}

	// 校验硬链接目录：逻辑大小应约为两份之和 (1024 KiB)，而物理占用只算一份 (~512 KiB)
	hlTree, err := sess.QueryTree(filepath.Join(root, "hardlinks"), 1)
	if err != nil {
		t.Fatalf("查询 hardlinks 子树失败: %v", err)
	}
	if hlTree.Current.LogicalSize != 2*512*1024 {
		t.Errorf("预期硬链接目录逻辑大小为 %d，实际为 %d", 2*512*1024, hlTree.Current.LogicalSize)
	}
	if hlTree.Current.AllocatedSize >= hlTree.Current.LogicalSize {
		t.Errorf("硬链接去重未生效：物理占用 (%d) 不应大于等于双份逻辑大小 (%d)",
			hlTree.Current.AllocatedSize, hlTree.Current.LogicalSize)
	}

	// 校验洞察：可清理聚落必须精准包含 rust-app/target 与顶层 web-app/node_modules，且不包含 marketing/target 与内层 node_modules
	ins := sess.BuildInsights()
	foundPaths := make(map[string]CleanupRuleKind)
	for _, c := range ins.CleanupCandidates {
		foundPaths[c.Path] = c.Kind
	}

	if foundPaths[rustTargetDir] != RuleBuildTarget {
		t.Errorf("未识别出带 Cargo.toml 的 Rust target 目录: %v", foundPaths)
	}
	if foundPaths[topNM] != RuleNodeModules {
		t.Errorf("未识别出顶层 node_modules 目录: %v", foundPaths)
	}
	if _, exists := foundPaths[bizTargetDir]; exists {
		t.Error("误将无构建清单文件的普通业务目录 marketing/target 判定为了编译缓存")
	}
	if len(foundPaths) != 2 {
		t.Errorf("预期恰好识别 2 处顶层可清理聚落（不重复上报嵌套 node_modules），实际识别 %d 处: %v", len(foundPaths), foundPaths)
	}

	// 校验搜索功能
	matches := sess.Search(SearchFilter{Query: "safetensors"})
	if len(matches) != 1 || matches[0].Category != CatAIModel {
		t.Errorf("检索 safetensors 模型文件结果不符: %+v", matches)
	}

	// 校验清理后的增量内存树扣减
	beforeRootSize := sess.Root.AllocatedSize
	targetTree, _ := sess.QueryTree(rustTargetDir, 1)
	expectedDelta := targetTree.Current.AllocatedSize

	freed := sess.PruneDeletedPaths([]string{rustTargetDir})
	if freed != expectedDelta {
		t.Errorf("增量摘除释放字节不符: got %d, want %d", freed, expectedDelta)
	}
	if sess.Root.AllocatedSize != beforeRootSize-expectedDelta {
		t.Errorf("根节点物理占用未同步扣减: got %d, want %d", sess.Root.AllocatedSize, beforeRootSize-expectedDelta)
	}
}
