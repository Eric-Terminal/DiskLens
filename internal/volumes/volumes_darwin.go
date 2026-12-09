//go:build darwin

package volumes

import (
	"os"
	"path/filepath"
	"sort"
	"strings"
	"syscall"
)

// VolumeKind 标识存储卷的物理与逻辑归属，用于前端分组展示与默认推荐策略。
type VolumeKind string

const (
	KindExternal VolumeKind = "external" // 外置物理硬盘、SSD、U 盘
	KindBuiltin  VolumeKind = "builtin"  // macOS 内置系统与数据盘
	KindHome     VolumeKind = "home"     // 当前用户主目录快捷扫描入口
	KindNetwork  VolumeKind = "network"  // SMB/NFS/云盘挂载卷
	KindVirtual  VolumeKind = "virtual"  // 模拟器运行时、磁盘映像等虚拟挂载点
)

// macOS <sys/mount.h> ABI 固定标志位（标准库 syscall 未导出该组常量）
const (
	mntReadOnly = 0x00000001
	mntLocal    = 0x00001000
	mntNoWait   = 2
)

// Volume 描述一个可扫描的磁盘卷或快捷入口。
type Volume struct {
	ID          string     `json:"id"`
	Name        string     `json:"name"`
	MountPoint  string     `json:"mountPoint"`
	Device      string     `json:"device"`
	FSType      string     `json:"fsType"`
	Kind        VolumeKind `json:"kind"`
	TotalBytes  uint64     `json:"totalBytes"`
	UsedBytes   uint64     `json:"usedBytes"`
	FreeBytes   uint64     `json:"freeBytes"`
	UsedPercent float64    `json:"usedPercent"`
	TotalInodes uint64     `json:"totalInodes"`
	UsedInodes  uint64     `json:"usedInodes"`
	IsReadOnly  bool       `json:"isReadOnly"`
	IsNetwork   bool       `json:"isNetwork"`
}

// MountEntry 保存原始挂载表项，供扫描器做跨文件系统与 Firmlink 边界判断。
type MountEntry struct {
	MountPoint string
	Device     string
	FSType     string
	DevID      int32
	IsLocal    bool
}

// RawMounts 通过 macOS 原生 getfsstat 系统调用获取当前所有挂载点，避免解析 df 文本时因含空格路径出错。
func RawMounts() ([]syscall.Statfs_t, error) {
	count, err := syscall.Getfsstat(nil, mntNoWait)
	if err != nil {
		return nil, err
	}
	if count <= 0 {
		return nil, nil
	}
	// 预留少量余量应对并发挂载变化
	buf := make([]syscall.Statfs_t, count+8)
	n, err := syscall.Getfsstat(buf, mntNoWait)
	if err != nil {
		return nil, err
	}
	return buf[:n], nil
}

// ListMountEntries 提取结构化挂载表，供扫描边界守卫使用。
func ListMountEntries() ([]MountEntry, error) {
	raw, err := RawMounts()
	if err != nil {
		return nil, err
	}
	entries := make([]MountEntry, 0, len(raw))
	for i := range raw {
		st := &raw[i]
		mp := int8SliceToString(st.Mntonname[:])
		if mp == "" {
			continue
		}
		entries = append(entries, MountEntry{
			MountPoint: mp,
			Device:     int8SliceToString(st.Mntfromname[:]),
			FSType:     int8SliceToString(st.Fstypename[:]),
			DevID:      st.Fsid.Val[0],
			IsLocal:    (st.Flags & mntLocal) != 0,
		})
	}
	return entries, nil
}

// Discover 枚举并分类当前 Mac 上所有可用的内置盘、外置盘、网络盘与虚拟挂载卷。
func Discover() ([]Volume, error) {
	raw, err := RawMounts()
	if err != nil {
		return nil, err
	}

	var (
		list       []Volume
		rootStat   *syscall.Statfs_t
		dataStat   *syscall.Statfs_t
		seenMounts = make(map[string]bool)
	)

	for i := range raw {
		st := &raw[i]
		mp := int8SliceToString(st.Mntonname[:])
		if mp == "" || seenMounts[mp] {
			continue
		}
		seenMounts[mp] = true

		if mp == "/" {
			rootStat = st
			continue
		}
		if mp == "/System/Volumes/Data" {
			dataStat = st
			continue
		}
		if shouldIgnoreSystemHelperMount(mp, int8SliceToString(st.Fstypename[:])) {
			continue
		}

		vol, ok := buildVolumeFromStatfs(st, mp)
		if !ok {
			continue
		}
		list = append(list, vol)
	}

	// macOS APFS 将只读系统快照挂载在 /，用户可写数据挂载在 /System/Volumes/Data，两者共享同一 APFS 容器配额。
	// 优先采用 Data 卷的容量与 Inode 指标呈现「Macintosh HD」，扫描入口设为 / 并由扫描守卫跳过 /System/Volumes/Data 以免双重统计。
	primaryBuiltin := dataStat
	if primaryBuiltin == nil {
		primaryBuiltin = rootStat
	}
	if primaryBuiltin != nil {
		builtinName := detectRootVolumeName()
		vol := makeStatVolume(primaryBuiltin, "/", builtinName, KindBuiltin)
		// 根快照本身带 MNT_RDONLY，但内置盘用户目录是可写的，因此以 Data 卷的读写属性为准
		if dataStat != nil {
			vol.IsReadOnly = (dataStat.Flags & mntReadOnly) != 0
		}
		list = append(list, vol)

		// 提供个人主目录快捷入口，方便用户无需遍历系统目录即可秒扫个人空间
		if homeDir, err := os.UserHomeDir(); err == nil && homeDir != "" {
			homeVol := vol
			homeVol.ID = "home:" + homeDir
			homeVol.Name = "个人主目录 (~/" + filepath.Base(homeDir) + ")"
			homeVol.MountPoint = homeDir
			homeVol.Kind = KindHome
			list = append(list, homeVol)
		}
	}

	// 排序优先级：外置硬盘（占用率高者优先，直击外置盘爆满痛点） -> 内置磁盘 -> 个人主目录 -> 网络盘 -> 虚拟映像
	sort.Slice(list, func(i, j int) bool {
		ri, rj := kindRank(list[i].Kind), kindRank(list[j].Kind)
		if ri != rj {
			return ri < rj
		}
		if list[i].UsedPercent != list[j].UsedPercent {
			return list[i].UsedPercent > list[j].UsedPercent
		}
		return list[i].Name < list[j].Name
	})

	return list, nil
}

func kindRank(k VolumeKind) int {
	switch k {
	case KindExternal:
		return 0
	case KindBuiltin:
		return 1
	case KindHome:
		return 2
	case KindNetwork:
		return 3
	default:
		return 4
	}
}

func shouldIgnoreSystemHelperMount(mp, fsType string) bool {
	if fsType == "devfs" || fsType == "autofs" {
		return true
	}
	// 忽略 APFS 系统辅助卷与 Time Machine 本地快照挂载点
	ignoredPrefixes := []string{
		"/System/Volumes/",
		"/Volumes/.timemachine",
		"/Volumes/com.apple.TimeMachine.localsnapshots",
		"/private/var/vm",
	}
	for _, p := range ignoredPrefixes {
		if strings.HasPrefix(mp, p) {
			return true
		}
	}
	return false
}

func buildVolumeFromStatfs(st *syscall.Statfs_t, mp string) (Volume, bool) {
	total := st.Blocks * uint64(st.Bsize)
	if total == 0 {
		return Volume{}, false
	}

	fsType := int8SliceToString(st.Fstypename[:])
	device := int8SliceToString(st.Mntfromname[:])
	isLocal := (st.Flags & mntLocal) != 0

	var kind VolumeKind
	switch {
	case !isLocal || strings.Contains(device, ":/") || strings.HasPrefix(device, "//") || fsType == "smbfs" || fsType == "nfs" || fsType == "webdav":
		kind = KindNetwork
	case strings.HasPrefix(mp, "/private/var/run/") || strings.HasPrefix(mp, "/Library/Developer/"):
		kind = KindVirtual
	case strings.HasPrefix(mp, "/Volumes/"):
		// 跳过 /Volumes 下指向根分区 / 的符号链接
		if fi, err := os.Lstat(mp); err == nil && fi.Mode()&os.ModeSymlink != 0 {
			return Volume{}, false
		}
		kind = KindExternal
	default:
		kind = KindVirtual
	}

	name := filepath.Base(mp)
	return makeStatVolume(st, mp, name, kind), true
}

func makeStatVolume(st *syscall.Statfs_t, mountPoint, name string, kind VolumeKind) Volume {
	bsize := uint64(st.Bsize)
	total := st.Blocks * bsize
	free := st.Bavail * bsize
	if free > total {
		free = total
	}
	// 使用 Total - Bavail 计算已占用空间，真实反映含同容器共享卷与快照后实际剩余可用容量，与 Finder 状态栏一致
	used := total - free
	var pct float64
	if total > 0 {
		pct = float64(used) / float64(total) * 100
	}

	var usedInodes uint64
	if st.Files >= st.Ffree {
		usedInodes = st.Files - st.Ffree
	}

	return Volume{
		ID:          string(kind) + ":" + mountPoint,
		Name:        name,
		MountPoint:  mountPoint,
		Device:      int8SliceToString(st.Mntfromname[:]),
		FSType:      int8SliceToString(st.Fstypename[:]),
		Kind:        kind,
		TotalBytes:  total,
		UsedBytes:   used,
		FreeBytes:   free,
		UsedPercent: pct,
		TotalInodes: st.Files,
		UsedInodes:  usedInodes,
		IsReadOnly:  (st.Flags & mntReadOnly) != 0,
		IsNetwork:   kind == KindNetwork,
	}
}

func detectRootVolumeName() string {
	entries, err := os.ReadDir("/Volumes")
	if err != nil {
		return "Macintosh HD"
	}
	for _, e := range entries {
		full := filepath.Join("/Volumes", e.Name())
		target, err := os.Readlink(full)
		if err == nil && target == "/" {
			return e.Name()
		}
	}
	return "Macintosh HD"
}

func int8SliceToString(arr []int8) string {
	b := make([]byte, 0, len(arr))
	for _, v := range arr {
		if v == 0 {
			break
		}
		b = append(b, byte(v))
	}
	return string(b)
}
