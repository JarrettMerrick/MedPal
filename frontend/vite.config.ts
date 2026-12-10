import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import svgr from 'vite-plugin-svgr' // [改进] 支持 SVG 作为 React 组件导入（?react，备用图标能力）

export default defineConfig({
  plugins: [react(), svgr()],
  // [修复 2026-09-02] P1: 添加构建分包优化，拆分 vendor 依赖提升缓存命中率
  // [优化 2026-10-17] 由对象形式改为函数形式，让 antd 按「谁引用」自动归组：
  // 原写法 manualChunks: { 'vendor-antd': ['antd', ...] } 会把整个 antd 模块图
  // 强行绑进同一个 chunk，于是只被懒加载页面使用的重组件（Table 52 KB、
  // DatePicker 29+71 KB、Tree 38 KB、ColorPicker、Transfer、Upload 等）也被算作
  // 首屏同步依赖，必须跟入口一起下载。实测 antd 生态体积构成：组件本体 666 KB、
  // rc-* 底层 482 KB、图标 89 KB —— tree-shaking 已到实际用量的下限，
  // 能动的只有「加载时机」，故改为按真实引用边界自动分组：
  //   - 首屏壳层（Layout/Login）引用的基础组件 → 跟随入口；
  //   - 仅业务页引用的组件 → 自然落入对应异步 chunk，首屏不再下载。
  // react 基座仍固定命名，避免散落进各页面 chunk 造成重复下载。
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          const p = id.replace(/\\/g, '/');
          if (!p.includes('node_modules')) return;
          if (/node_modules\/(react|react-dom|scheduler|react-router|react-router-dom)\//.test(p)) {
            return 'vendor-react';
          }
          // 富文本与图表体积大且只被少数页面引用，固定命名以利长期缓存；
          // 由于只被懒加载页面引用，它们不会进入首屏关键路径。
          if (p.includes('node_modules/@wangeditor/')) return 'vendor-editor';
          if (p.includes('node_modules/recharts/')
            || p.includes('node_modules/victory-vendor/')
            || /node_modules\/d3-/.test(p)) {
            return 'vendor-charts';
          }
        },
      },
    },
    cssCodeSplit: true,
  },
  server: {
    host: '0.0.0.0',
    allowedHosts: true,
    port: 5173,
    // [修复 2026-12-10] 端口被占用时直接报错退出，而不是静默 +1 换端口：
    // 否则本地会悄悄跑在 5174/5176 上，前端代理、书签与后端 CORS 白名单都按 5173 配置，
    // 排查时容易误以为是配置或缓存问题（实际是上一次 dev server 的 node 子进程没退出）。
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://localhost:5000',
        changeOrigin: true,
      },
      '/uploads': {
        target: 'http://localhost:5000',
        changeOrigin: true,
      },
      // [新增 2026-09-10] 公开品牌资源（单位 Logo）：
      // 后端将 data/public 挂载为 /public，需与 /api、/uploads 一样代理到后端，
      // 否则本地开发时 <img src="/public/brand/..."> 会落到 Vite 自身而 404。
      '/public': {
        target: 'http://localhost:5000',
        changeOrigin: true,
      },
    },
  },
})
