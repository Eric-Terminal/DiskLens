package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"syscall"
	"time"

	"github.com/Eric-Terminal/DiskLens/internal/server"
)

const appVersion = "1.0.0"

func main() {
	var (
		host        = flag.String("host", "127.0.0.1", "HTTP 监听地址（默认仅限本机环回地址以确保磁盘操作安全）")
		port        = flag.Int("port", 9480, "HTTP 监听端口（若被占用会自动顺延寻找空闲端口）")
		noOpen      = flag.Bool("no-open", false, "启动后不自动打开系统默认浏览器")
		readOnly    = flag.Bool("readonly", false, "只读安全模式，禁止移入废纸篓与永久删除操作")
		initialPath = flag.String("path", "", "启动时立即自动开始预扫描的目录或挂载点路径")
	)
	flag.Parse()

	// 非本机绑定时强制开启只读保护，防止局域网未授权清理文件
	effectiveReadOnly := *readOnly
	if *host != "127.0.0.1" && *host != "localhost" && *host != "::1" && !effectiveReadOnly {
		effectiveReadOnly = true
		fmt.Fprintln(os.Stderr, "[安全提示] 检测到监听非本机环回地址，已自动开启只读保护模式 (--readonly)。")
	}

	srv, err := server.New(server.Config{
		Version:     appVersion,
		ReadOnly:    effectiveReadOnly,
		InitialPath: *initialPath,
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "初始化 DiskLens 服务失败: %v\n", err)
		os.Exit(1)
	}

	ln, actualPort, err := bindAvailablePort(*host, *port)
	if err != nil {
		fmt.Fprintf(os.Stderr, "绑定本地端口失败: %v\n", err)
		os.Exit(1)
	}

	url := fmt.Sprintf("http://%s:%d", formatHostForURL(*host), actualPort)
	httpSrv := &http.Server{
		Handler:           srv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	fmt.Printf("✦ DiskLens v%s 已就绪\n", appVersion)
	fmt.Printf("  本地访问地址: %s\n", url)
	if effectiveReadOnly {
		fmt.Printf("  当前权限模式: 只读浏览模式\n")
	} else {
		fmt.Printf("  当前权限模式: 完整管理模式（支持移入废纸篓与空间清理）\n")
	}
	fmt.Println("  按 Ctrl+C 可随时停止服务。")

	if !*noOpen {
		go func() {
			time.Sleep(180 * time.Millisecond)
			_ = exec.Command("open", url).Start()
		}()
	}

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	go func() {
		<-sigCh
		fmt.Println("\n正在优雅关闭 DiskLens 服务...")
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = httpSrv.Shutdown(ctx)
	}()

	if err := httpSrv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		fmt.Fprintf(os.Stderr, "HTTP 服务异常退出: %v\n", err)
		os.Exit(1)
	}
}

func bindAvailablePort(host string, preferred int) (net.Listener, int, error) {
	for offset := 0; offset < 25; offset++ {
		candidate := preferred + offset
		addr := fmt.Sprintf("%s:%d", host, candidate)
		ln, err := net.Listen("tcp", addr)
		if err == nil {
			if offset > 0 {
				fmt.Fprintf(os.Stderr, "[提示] 端口 %d 已被占用，已自动切换至空闲端口 %d\n", preferred, candidate)
			}
			return ln, candidate, nil
		}
	}
	return nil, 0, fmt.Errorf("从 %d 开始连续 25 个端口均不可用", preferred)
}

func formatHostForURL(h string) string {
	if h == "0.0.0.0" || h == "" {
		return "127.0.0.1"
	}
	if h == "::1" || h == "::" {
		return "[::1]"
	}
	return h
}
