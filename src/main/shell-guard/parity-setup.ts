/**
 * Test setup (config/vitest.guard-parity.config.mts): judgeShell keeps its TypeScript answer, and the same
 * command goes through helm-tools with exactly what TypeScript was told about the disk.
 * Any difference, any "not sure" and any question TypeScript never asked fails the test.
 */
import { spawnSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { vi } from 'vitest'
import type { ShellContext, ShellVerdict } from './rules'
import { replayRequest, sameVerdict } from './parity'

const exe = process.env.GUARD_PARITY_BIN ?? join(process.cwd(), 'native', 'helm-tools', 'target', 'release', process.platform === 'win32' ? 'helm-tools.exe' : 'helm-tools')

vi.mock('./rules', async (original) => {
  const real = await original<typeof import('./rules')>()
  return {
    ...real,
    judgeShell(command: string, ctx: ShellContext, depth = 0, dialect: 'posix' | 'ps' | 'cmd' = 'posix'): ShellVerdict {
      const { recorded, request } = replayRequest(command, ctx, dialect)
      const ts = real.judgeShell(command, recorded, depth, dialect)
      const run = spawnSync(exe, ['guard-eval'], { input: `${JSON.stringify(request())}\n`, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 })
      if (run.status !== 0) throw new Error(`helm-tools guard-eval failed: ${run.status} ${run.stderr}`)
      const rust = JSON.parse(run.stdout) as Record<string, unknown>
      if (process.env.GUARD_PARITY_LOG) appendFileSync(process.env.GUARD_PARITY_LOG, `${rust.kind}\n`)
      const diff = sameVerdict(ts, rust)
      if (diff) throw new Error(`Rust guard differs on ${JSON.stringify(command)} (${dialect}): ${diff}`)
      return ts
    }
  }
})
