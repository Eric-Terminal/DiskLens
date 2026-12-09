//go:build darwin

package volumes

import (
	"os"
	"testing"
)

func TestDiscoverVolumes(t *testing.T) {
	vols, err := Discover()
	if err != nil {
		t.Fatalf("枚举磁盘卷失败: %v", err)
	}
	if len(vols) == 0 {
		t.Fatal("预期至少发现内置磁盘与主目录入口，实际为空")
	}

	var hasBuiltin, hasHome bool
	for _, v := range vols {
		if v.TotalBytes == 0 {
			t.Errorf("卷 %s (%s) 总容量不应为 0", v.Name, v.MountPoint)
		}
		if v.UsedPercent < 0 || v.UsedPercent > 100.1 {
			t.Errorf("卷 %s 占用百分比异常: %f", v.Name, v.UsedPercent)
		}
		if v.Kind == KindBuiltin && v.MountPoint == "/" {
			hasBuiltin = true
		}
		if v.Kind == KindHome {
			hasHome = true
		}
	}

	if !hasBuiltin {
		t.Error("未发现内置根磁盘入口 (/)")
	}
	if !hasHome {
		t.Error("未发现个人主目录快捷入口")
	}

	// 若当前机器挂载了 /Volumes/nvme0n1 外置硬盘，验证其被识别为外置卷并排在列表前列
	if fi, err := os.Lstat("/Volumes/nvme0n1"); err == nil && fi.IsDir() {
		foundExternal := false
		for _, v := range vols {
			if v.MountPoint == "/Volumes/nvme0n1" {
				foundExternal = true
				if v.Kind != KindExternal {
					t.Errorf("预期 /Volumes/nvme0n1 类别为 external，实际为 %s", v.Kind)
				}
				break
			}
		}
		if !foundExternal {
			t.Error("当前已挂载 /Volumes/nvme0n1，但未出现在 Discover 结果中")
		}
		if vols[0].Kind != KindExternal {
			t.Errorf("存在外置存储时应优先置顶，实际首位类别为 %s", vols[0].Kind)
		}
	}
}
