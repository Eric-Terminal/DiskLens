//go:build darwin

package scanner

import (
	"os"
	"path/filepath"
	"sync"
	"syscall"

	"github.com/Eric-Terminal/DiskLens/internal/volumes"
)

// MountGuard 负责约束目录遍历的文件系统边界：
// 1. 扫描外置硬盘或普通目录时锁定 st_dev，严禁跨入子挂载点（如用户目录下的网络云盘挂载点）。
// 2. 扫描 macOS 根分区 / 时允许穿越同属内置 APFS 容器的 Firmlink（如 /Users），但严格阻断 /System/Volumes/Data 根入口以免双重计算，并阻断 /Volumes 下所有外置盘。
type MountGuard struct {
	rootPath     string
	allowedDevs  map[int32]bool
	blockedPaths map[string]bool
}

// NewMountGuard 根据扫描起始路径与当前内核挂载表构造边界守卫。
func NewMountGuard(rootPath string) (*MountGuard, error) {
	cleanRoot := filepath.Clean(rootPath)
	fi, err := os.Lstat(cleanRoot)
	if err != nil {
		return nil, err
	}

	allowed := make(map[int32]bool)
	if st, ok := fi.Sys().(*syscall.Stat_t); ok {
		allowed[st.Dev] = true
	}

	blocked := map[string]bool{
		"/dev": true,
	}

	mounts, err := volumes.ListMountEntries()
	if err == nil {
		for _, m := range mounts {
			mp := filepath.Clean(m.MountPoint)
			if mp == cleanRoot {
				continue
			}
			// 扫描内置根分区 / 时，允许进入 /System/Volumes/Data 所在的同容器设备号（供 /Users 等 Firmlink 正常通行），
			// 但必须把 /System/Volumes/Data 挂载路径本身拉黑，防止从 /Users 和 /System/Volumes/Data/Users 重复统计两遍。
			if cleanRoot == "/" && mp == "/System/Volumes/Data" {
				if dfi, derr := os.Lstat(mp); derr == nil {
					if dst, ok := dfi.Sys().(*syscall.Stat_t); ok {
						allowed[dst.Dev] = true
					}
				}
				blocked[mp] = true
				continue
			}
			// 任何其他独立挂载点（如 /Volumes/nvme0n1、/Users/Eric/Cloud、SimulatorRuntime 等）一律作为边界阻断
			blocked[mp] = true
		}
	}

	if cleanRoot == "/" {
		blocked["/Volumes"] = true
		blocked["/System/Volumes/Data"] = true
		blocked["/System/Volumes/VM"] = true
		blocked["/System/Volumes/Preboot"] = true
		blocked["/System/Volumes/Update"] = true
	}

	return &MountGuard{
		rootPath:     cleanRoot,
		allowedDevs:  allowed,
		blockedPaths: blocked,
	}, nil
}

// AllowDir 判断子目录是否允许递归进入。
func (g *MountGuard) AllowDir(fullPath string, st *syscall.Stat_t) bool {
	if g.blockedPaths[fullPath] {
		return false
	}
	if st != nil && len(g.allowedDevs) > 0 && !g.allowedDevs[st.Dev] {
		return false
	}
	return true
}

const inodeShards = 64

type devInode struct {
	dev int32
	ino uint64
}

type inodeShard struct {
	mu  sync.Mutex
	set map[devInode]struct{}
}

// HardlinkTracker 对 Nlink > 1 的多硬链接文件按 (st_dev, st_ino) 去重，
// 避免 pnpm 硬链接仓库、Git 本地克隆或快照硬链接导致物理占用空间被翻倍虚报。
// Nlink <= 1 的绝大多数常规文件直接零锁跳过，不占用任何哈希表内存。
type HardlinkTracker struct {
	shards [inodeShards]inodeShard
}

// NewHardlinkTracker 初始化 64 分片并发安全硬链接追踪器。
func NewHardlinkTracker() *HardlinkTracker {
	t := &HardlinkTracker{}
	for i := range t.shards {
		t.shards[i].set = make(map[devInode]struct{})
	}
	return t
}

// MarkFirstSeen 若该硬链接 Inode 首次出现则返回 true（应计入物理空间），否则返回 false（物理块已统计过）。
func (t *HardlinkTracker) MarkFirstSeen(dev int32, ino uint64, nlink uint16) bool {
	if nlink <= 1 {
		return true
	}
	idx := (uint64(uint32(dev))*31 + ino) & (inodeShards - 1)
	sh := &t.shards[idx]
	key := devInode{dev: dev, ino: ino}

	sh.mu.Lock()
	_, exists := sh.set[key]
	if !exists {
		sh.set[key] = struct{}{}
	}
	sh.mu.Unlock()
	return !exists
}
