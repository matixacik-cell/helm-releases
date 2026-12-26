#!/usr/bin/env node
/**
 * node src/main/browser/e2e/run.mjs <e2e|shots|live-claude|live-pi> [--no-build]
 * Builds the harness and runs it in Electron HIDDEN (offscreen, no dock icon, muted).
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildHarness, OUT } from './build.mjs'
import { guardRun } from '../../../../scripts/lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')
const mode = process.argv[2] ?? 'e2e'
if (!['e2e', 'shots', 'live-claude', 'live-pi'].includes(mode)) {
  console.error('usage: run.mjs <e2e|shots|live-claude|live-pi> [--no-build]')
  process.exit(2)
}
const env = { ...process.env, HARNESS_MODE: mode, HARNESS_ROOT: root }
// The no-real-files rule: the live modes start a real brain, and that only ever runs caged.
if (mode.startsWith('live')) {
  const scratch = mkdtempSync(join(tmpdir(), 'helm-harness-'))
  env.HELM_USER_DATA = join(scratch, 'userData')
  guardRun(env, { scratch, cwd: root, realModel: true })
}
if (!process.argv.includes('--no-build')) await buildHarness()

const electron = createRequire(import.meta.url)('electron')
// Never let a test bill an API key; never run Electron as plain Node.
delete env.ANTHROPIC_API_KEY
delete env.ANTHROPIC_AUTH_TOKEN
delete env.ELECTRON_RUN_AS_NODE
const r = spawnSync(electron, [join(OUT, 'harness-main.cjs')], { cwd: root, env, stdio: 'inherit', timeout: 420_000 })
process.exit(r.status ?? 1)
