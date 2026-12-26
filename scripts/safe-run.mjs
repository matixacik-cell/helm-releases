#!/usr/bin/env node
/**
 * Runs a test command under the no-real-files rule (scripts/lib/safe-run.mjs): a fresh temp HOME, a scratch
 * HELM_USER_DATA, an environment with nothing pointing at the user's real folders; refuses otherwise.
 *   node scripts/safe-run.mjs node scripts/e2e-ux.mjs --exe=...
 *   node scripts/safe-run.mjs npx vitest run --config config/vitest.config.mts
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assertSafeRun, freshHome, sanitizeEnv } from './lib/safe-run.mjs'

const cmd = process.argv.slice(2)
if (!cmd.length) {
  process.stderr.write('usage: node scripts/safe-run.mjs <command...>\n')
  process.exit(2)
}
const home = freshHome()
const data = mkdtempSync(join(tmpdir(), 'helm-test-profile-'))
const { env } = sanitizeEnv({ ...process.env, HOME: home, HELM_USER_DATA: data })
assertSafeRun({ env })
const r = spawnSync(cmd[0], cmd.slice(1), { stdio: 'inherit', env })
rmSync(home, { recursive: true, force: true })
rmSync(data, { recursive: true, force: true })
process.exit(r.status ?? 1)
