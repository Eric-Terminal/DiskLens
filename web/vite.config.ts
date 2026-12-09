import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 构建产物直接输出到 internal/webdist/dist，便于 Go 单二进制通过 embed 打包分发
export default defineConfig({
  plugins: [react()],
  build: {
    outDir: '../internal/webdist/dist',
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:9480',
        changeOrigin: true,
      },
    },
  },
});
