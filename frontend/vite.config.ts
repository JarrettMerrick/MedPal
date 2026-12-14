import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import svgr from 'vite-plugin-svgr' 

export default defineConfig({
  plugins: [react(), svgr()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          const p = id.replace(/\\/g, '/');
          if (!p.includes('node_modules')) return;
          if (/node_modules\/(react|react-dom|scheduler|react-router|react-router-dom)\//.test(p)) {
            return 'vendor-react';
          }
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
      '/public': {
        target: 'http://localhost:5000',
        changeOrigin: true,
      },
    },
  },
})
