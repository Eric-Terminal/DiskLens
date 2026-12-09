package webdist

import (
	"embed"
	"io/fs"
)

//go:embed all:dist
var rawDist embed.FS

// DistFS 返回内嵌的前端静态资源子文件系统；若尚未构建前端，仅包含占位文件，由服务端返回提示。
func DistFS() (fs.FS, error) {
	return fs.Sub(rawDist, "dist")
}
