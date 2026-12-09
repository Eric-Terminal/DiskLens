//go:build darwin

package safety

/*
#cgo CFLAGS: -x objective-c
#cgo LDFLAGS: -framework Foundation
#import <Foundation/Foundation.h>
#include <stdlib.h>

static int movePathToTrash(const char *cpath, char **trashedOut, char **errOut) {
    @autoreleasepool {
        NSString *path = [NSString stringWithUTF8String:cpath];
        if (path == nil) {
            *errOut = strdup("无效的 UTF-8 文件路径");
            return -1;
        }
        NSURL *url = [NSURL fileURLWithPath:path];
        NSURL *resultingURL = nil;
        NSError *error = nil;
        // 使用独立分配的 NSFileManager 实例而非共享 defaultManager，确保多线程并发批量移入废纸篓时的线程安全
        NSFileManager *fm = [[NSFileManager alloc] init];
        BOOL ok = [fm trashItemAtURL:url
                    resultingItemURL:&resultingURL
                               error:&error];
        if (!ok) {
            NSString *desc = error ? [error localizedDescription] : @"移入废纸篓失败";
            *errOut = strdup([desc UTF8String]);
            return -1;
        }
        if (resultingURL != nil && [resultingURL path] != nil) {
            *trashedOut = strdup([[resultingURL path] UTF8String]);
        }
        return 0;
    }
}
*/
import "C"

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"unsafe"
)

// MoveToTrash 调用 macOS Foundation 原生 NSFileManager trashItemAtURL 将文件或目录安全移入对应卷的废纸篓。
// 外置硬盘上的文件会直接移入该外置卷自身的 .Trashes，无需跨盘拷贝且支持在 Finder 中「放回原处」。
func MoveToTrash(cleanPath string) (string, error) {
	if IsTrashContainer(cleanPath) || IsInsideTrash(cleanPath) {
		return "", fmt.Errorf("该项目已位于废纸篓中，若需释放磁盘空间请选择「永久删除」将其清空")
	}
	if _, err := os.Lstat(cleanPath); err != nil {
		return "", err
	}

	cPath := C.CString(cleanPath)
	defer C.free(unsafe.Pointer(cPath))

	var cTrashed *C.char
	var cErr *C.char
	rc := C.movePathToTrash(cPath, &cTrashed, &cErr)
	if cTrashed != nil {
		defer C.free(unsafe.Pointer(cTrashed))
	}
	if cErr != nil {
		defer C.free(unsafe.Pointer(cErr))
	}

	if rc != 0 {
		msg := "无法移入废纸篓"
		if cErr != nil {
			msg = C.GoString(cErr)
		}
		return "", fmt.Errorf("%s", msg)
	}

	var dest string
	if cTrashed != nil {
		dest = C.GoString(cTrashed)
	}
	return dest, nil
}

// RemovePermanently 永久移除目标文件或目录以立即释放物理空间。
// 若目标本身是 .Trash / .Trashes 废纸篓容器外壳，仅清空其内部子项而保留容器目录本身；
// 若目录内部含有 0555 只读子目录（常见于 Xcode 沙盒、App Bundle 或 Go 模块缓存），自动补齐用户写权限后重试移除。
func RemovePermanently(cleanPath string) error {
	fi, err := os.Lstat(cleanPath)
	if err != nil {
		return err
	}
	if fi.IsDir() && IsTrashContainer(cleanPath) {
		entries, err := os.ReadDir(cleanPath)
		if err != nil {
			return err
		}
		var firstErr error
		for _, entry := range entries {
			sub := filepath.Join(cleanPath, entry.Name())
			if entry.IsDir() && filepath.Base(cleanPath) == ".Trashes" {
				inner, ierr := os.ReadDir(sub)
				if ierr != nil {
					if firstErr == nil {
						firstErr = ierr
					}
					continue
				}
				for _, ie := range inner {
					if rerr := forceRemoveAll(filepath.Join(sub, ie.Name())); rerr != nil && firstErr == nil {
						firstErr = rerr
					}
				}
				continue
			}
			if rerr := forceRemoveAll(sub); rerr != nil && firstErr == nil {
				firstErr = rerr
			}
		}
		return firstErr
	}
	return forceRemoveAll(cleanPath)
}

func forceRemoveAll(target string) error {
	err := os.RemoveAll(target)
	if err == nil {
		return nil
	}
	// 若目录树中包含无写权限的只读子目录导致 unlink EACCES，为当前用户补齐 rwx 权限后重试一次
	if os.IsPermission(err) {
		_ = filepath.WalkDir(target, func(p string, d fs.DirEntry, werr error) error {
			if werr != nil {
				return nil
			}
			if d.IsDir() {
				if info, ierr := d.Info(); ierr == nil && info.Mode().Perm()&0o200 == 0 {
					_ = os.Chmod(p, info.Mode().Perm()|0o700)
				}
			}
			return nil
		})
		err = os.RemoveAll(target)
	}
	if err != nil && errors.Is(err, syscall.EPERM) {
		return fmt.Errorf("受 macOS 系统完整性保护 (SIP) 限制无法直接移除: %w", err)
	}
	return err
}

// RevealInFinder 调用 macOS open -R 在 Finder 中打开并高亮选中目标路径。
func RevealInFinder(cleanPath string) error {
	if _, err := os.Lstat(cleanPath); err != nil {
		return err
	}
	return exec.Command("open", "-R", cleanPath).Start()
}

// OpenWithDefaultApp 调用 macOS 系统默认关联应用打开指定文件或目录（便于清理前快速预览视频、图像或文档）。
func OpenWithDefaultApp(cleanPath string) error {
	if _, err := os.Lstat(cleanPath); err != nil {
		return err
	}
	return exec.Command("open", cleanPath).Start()
}

// OpenInTerminal 在 macOS 终端应用中打开目标目录（若传入文件路径则打开其所在父目录）。
func OpenInTerminal(cleanPath string) error {
	fi, err := os.Lstat(cleanPath)
	if err != nil {
		return err
	}
	dir := cleanPath
	if !fi.IsDir() {
		dir = filepath.Dir(cleanPath)
	}
	return exec.Command("open", "-a", "Terminal", dir).Start()
}
