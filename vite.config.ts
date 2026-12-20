import { defineConfig } from 'vite';

// 本地 dev / build 使用根路径；GitHub Pages 部署在 /guilinzipai/ 子路径下，
// 由 CI 构建时显式传入 --base=/guilinzipai/（见 .github/workflows/deploy-pages.yml），
// 这样本地 npm run preview 不受影响。
export default defineConfig({
  server: { host: '0.0.0.0', port: 5173 },
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
