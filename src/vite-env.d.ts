/// <reference types="vite/client" />

// 构建时注入的环境变量（Vite 只暴露 VITE_ 前缀，值来自 .env.local 或 CI Secret）
interface ImportMetaEnv {
  readonly VITE_GITHUB_BUG_TOKEN?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}