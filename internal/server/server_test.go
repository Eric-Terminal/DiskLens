package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestServerSecurityAndScanFlow(t *testing.T) {
	tmp := t.TempDir()
	sampleFile := filepath.Join(tmp, "sub", "archive.dmg")
	if err := os.MkdirAll(filepath.Dir(sampleFile), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(sampleFile, bytes.Repeat([]byte("X"), 64*1024), 0o644); err != nil {
		t.Fatal(err)
	}

	srv, err := New(Config{
		Version:  "test",
		ReadOnly: true,
	})
	if err != nil {
		t.Fatalf("创建测试 Server 失败: %v", err)
	}
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	// 1. 获取会话安全令牌
	res, err := http.Get(ts.URL + "/api/session")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var sess struct {
		Token    string `json:"token"`
		ReadOnly bool   `json:"readOnly"`
	}
	if err := json.NewDecoder(res.Body).Decode(&sess); err != nil {
		t.Fatal(err)
	}
	if sess.Token == "" || !sess.ReadOnly {
		t.Fatalf("会话握手信息异常: %+v", sess)
	}

	// 2. 未携带安全令牌发起 POST 应返回 401
	unauthReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/scans", bytes.NewBufferString(`{"path":"/"}`))
	unauthRes, err := http.DefaultClient.Do(unauthReq)
	if err != nil {
		t.Fatal(err)
	}
	unauthRes.Body.Close()
	if unauthRes.StatusCode != http.StatusUnauthorized {
		t.Errorf("预期未授权请求返回 401，实际返回 %d", unauthRes.StatusCode)
	}

	// 3. 伪造外部站点 Origin 发起 POST 应返回 403
	csrfReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/scans", bytes.NewBufferString(`{"path":"/"}`))
	csrfReq.Header.Set("X-DiskLens-Token", sess.Token)
	csrfReq.Header.Set("Origin", "https://malicious.example.com")
	csrfRes, err := http.DefaultClient.Do(csrfReq)
	if err != nil {
		t.Fatal(err)
	}
	csrfRes.Body.Close()
	if csrfRes.StatusCode != http.StatusForbidden {
		t.Errorf("预期跨站 Origin 请求返回 403，实际返回 %d", csrfRes.StatusCode)
	}

	// 4. 只读模式下调用清理接口应被 403 拦截
	cleanBody, _ := json.Marshal(map[string]any{
		"rootPath": tmp,
		"paths":    []string{sampleFile},
		"mode":     "trash",
	})
	cleanReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/actions/cleanup", bytes.NewReader(cleanBody))
	cleanReq.Header.Set("X-DiskLens-Token", sess.Token)
	cleanRes, err := http.DefaultClient.Do(cleanReq)
	if err != nil {
		t.Fatal(err)
	}
	cleanRes.Body.Close()
	if cleanRes.StatusCode != http.StatusForbidden {
		t.Errorf("预期只读模式下清理操作返回 403，实际返回 %d", cleanRes.StatusCode)
	}

	// 5. 合法令牌触发临时目录扫描并轮询查询树结果
	scanBody, _ := json.Marshal(map[string]any{"path": tmp})
	scanReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/scans", bytes.NewReader(scanBody))
	scanReq.Header.Set("X-DiskLens-Token", sess.Token)
	scanRes, err := http.DefaultClient.Do(scanReq)
	if err != nil {
		t.Fatal(err)
	}
	scanRes.Body.Close()
	if scanRes.StatusCode != http.StatusAccepted && scanRes.StatusCode != http.StatusOK {
		t.Fatalf("启动扫描请求状态码异常: %d", scanRes.StatusCode)
	}

	var treeOK bool
	for i := 0; i < 40; i++ {
		trRes, err := http.Get(ts.URL + "/api/tree?root=" + tmp)
		if err == nil && trRes.StatusCode == http.StatusOK {
			trRes.Body.Close()
			treeOK = true
			break
		}
		if trRes != nil {
			trRes.Body.Close()
		}
		time.Sleep(50 * time.Millisecond)
	}
	if !treeOK {
		t.Fatal("扫描未在预期时间内完成并开放树查询")
	}
}

func TestCleanupExecutionAndTokenPersistence(t *testing.T) {
	tmp := t.TempDir()
	fileA := filepath.Join(tmp, "cache", "a.bin")
	fileB := filepath.Join(tmp, "cache", "b.bin")
	if err := os.MkdirAll(filepath.Dir(fileA), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(fileA, bytes.Repeat([]byte("A"), 16*1024), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(fileB, bytes.Repeat([]byte("B"), 16*1024), 0o644); err != nil {
		t.Fatal(err)
	}

	srv1, err := New(Config{Version: "test", ReadOnly: false})
	if err != nil {
		t.Fatal(err)
	}
	srv2, err := New(Config{Version: "test", ReadOnly: false})
	if err != nil {
		t.Fatal(err)
	}
	if srv1.sessionToken != srv2.sessionToken {
		t.Fatalf("预期重启服务后复用持久化本机安全令牌，实际不一致: %s != %s", srv1.sessionToken, srv2.sessionToken)
	}

	ts := httptest.NewServer(srv2.Handler())
	defer ts.Close()

	body, _ := json.Marshal(map[string]any{
		"rootPath":         tmp,
		"paths":            []string{fileA, fileB},
		"mode":             "permanent",
		"confirmPermanent": true,
	})
	req, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/actions/cleanup", bytes.NewReader(body))
	req.Header.Set("X-DiskLens-Token", srv1.sessionToken)

	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("预期清理接口返回 200，实际返回 %d", res.StatusCode)
	}

	var out struct {
		Succeeded []string `json:"succeeded"`
	}
	if err := json.NewDecoder(res.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	if len(out.Succeeded) != 2 {
		t.Fatalf("预期成功清理 2 个文件，实际: %+v", out.Succeeded)
	}
	if _, err := os.Lstat(fileA); !os.IsNotExist(err) {
		t.Errorf("预期 fileA 已被删除，实际仍存在")
	}

	// 验证当全部目标删除失败（例如文件已不存在）时，succeeded 序列化为 [] 而非 JSON null，防止前端迭代异常
	failBody, _ := json.Marshal(map[string]any{
		"rootPath":         tmp,
		"paths":            []string{filepath.Join(tmp, "non-existent.dat")},
		"mode":             "permanent",
		"confirmPermanent": true,
	})
	failReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/actions/cleanup", bytes.NewReader(failBody))
	failReq.Header.Set("X-DiskLens-Token", srv1.sessionToken)
	failRes, err := http.DefaultClient.Do(failReq)
	if err != nil {
		t.Fatal(err)
	}
	defer failRes.Body.Close()
	var rawMap map[string]json.RawMessage
	if err := json.NewDecoder(failRes.Body).Decode(&rawMap); err != nil {
		t.Fatal(err)
	}
	if string(rawMap["succeeded"]) != "[]" {
		t.Errorf("预期空 succeeded 序列化为 []，实际为 %s", string(rawMap["succeeded"]))
	}
}
