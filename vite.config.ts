import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// 版本信息：package.json 的 version + git 短哈希（构建时注入界面右下角）
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf-8')) as { version: string };
let commit = '';
try {
  commit = execSync('git rev-parse --short HEAD', { cwd: fileURLToPath(new URL('.', import.meta.url)) })
    .toString().trim();
} catch { commit = ''; }
const appVersion = commit ? `${pkg.version} · ${commit}` : pkg.version;
const buildDate = new Date().toISOString().slice(0, 10);

// 本地 dev / build 使用根路径；GitHub Pages 部署在 /guilinzipai/ 子路径下，
// 由 CI 构建时显式传入 --base=/guilinzipai/（见 .github/workflows/deploy-pages.yml），
// 这样本地 npm run preview 不受影响。
export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
    __APP_BUILD_DATE__: JSON.stringify(buildDate),
  },
  server: { host: '0.0.0.0', port: 5173 },
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
