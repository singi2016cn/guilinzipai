/// <reference types="vite/client" />

// 构建时注入的环境变量（Vite 只暴露 VITE_ 前缀，值来自 .env.local 或 CI Secret）
interface ImportMetaEnv {
  readonly VITE_GITHUB_BUG_TOKEN?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

// 构建时由 vite.config.ts 注入（package.json 版本 + git 短哈希 / 构建日期）
declare const __APP_VERSION__: string;
declare const __APP_BUILD_DATE__: string;