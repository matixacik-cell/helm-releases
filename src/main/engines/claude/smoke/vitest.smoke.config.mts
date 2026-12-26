/**
 * `npm run smoke:claude`: ONE real, tiny Claude turn (uses the user's Max usage).
 * Not part of `npm test`.
 */
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const root = fileURLToPath(new URL('../../../../../', import.meta.url))

export default defineConfig({
  root,
  resolve: {
    alias: { '@shared': fileURLToPath(new URL('./src/shared', `file://${root}`)) }
  },
  test: {
    include: ['src/main/engines/claude/smoke/*.smoke.ts'],
    environment: 'node',
    silent: false,
    testTimeout: 180_000
  }
})
