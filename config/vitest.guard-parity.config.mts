// Every shell guard test, with each decision also made by the Rust port and compared. npm run test:guard-parity
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { alias: { '@shared': fileURLToPath(new URL('../src/shared', import.meta.url)), '@renderer': fileURLToPath(new URL('../src/renderer/src', import.meta.url)) } },
  test: { include: ['src/main/shell-guard/*.test.ts'], environment: 'node', setupFiles: ['src/main/shell-guard/parity-setup.ts'], fileParallelism: false }
})
