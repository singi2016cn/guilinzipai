import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// 版本信息（构建时注入界面右下角）：
// 版本号 v<major>.<minor>.<patch> —— major / minor 取 package.json 的 version，
// patch 自动取 git 提交数：每完成一个功能 / 修复提交一次，补丁版本自动 +1；
// 后面再附上当前提交的短哈希，方便确认部署的是哪一次提交。
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf-8')) as { version: string };
const rootDir = fileURLToPath(new URL('.', import.meta.url));
let commit = '';
let commitCount = 0;
try {
  commit = execSync('git rev-parse --short HEAD', { cwd: rootDir }).toString().trim();
  commitCount = Number(execSync('git rev-list --count HEAD', { cwd: rootDir }).toString().trim()) || 0;
} catch { /* 没有 git 信息（如打包源码）时退化为 package.json 版本 */ }
const [major = 0, minor = 0, basePatch = 0] = pkg.version.split('.').map(Number);
// 提交数从 0 起算时至少保留 package.json 里的 patch；有 git 历史时用提交数自动递增
const patch = commitCount > 0 ? commitCount : basePatch;
const appVersion = commit ? `${major}.${minor}.${patch} · ${commit}` : `${major}.${minor}.${patch}`;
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
