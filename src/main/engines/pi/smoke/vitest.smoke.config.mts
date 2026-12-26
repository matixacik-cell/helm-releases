// Live smoke run for the DeepSeek (Pi) engine. NOT part of `npm test`.
// Run: set -a; . <file with DEEPSEEK_GATE_TOKEN>; set +a; npm run smoke:pi
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const root = fileURLToPath(new URL('../../../../../', import.meta.url))

export default defineConfig({
  root,
  resolve: {
    alias: {
      '@shared': fileURLToPath(new URL('../../../../shared', import.meta.url))
    }
  },
  test: {
    include: ['src/main/engines/pi/smoke/*.smoke.ts'],
    environment: 'node',
    testTimeout: 180_000,
    disableConsoleIntercept: true
  }
})
