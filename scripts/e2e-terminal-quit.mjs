#!/usr/bin/env node
/**
 * Helm quits cleanly right after its shells were closed: hidden, FakeEngine, free, the packaged app, again and again.
 * On Windows node-pty reports a shell's end from its own thread, and a Helm already shutting down then crashed
 * (0xc0000409): the quit waits a moment for it (`TerminalManager.whenEnded`).
 *
 *   node scripts/safe-run.mjs node scripts/e2e-terminal-quit.mjs [--exe=<Helm>] [--rounds=10]
 *   --no-wait   the same without the wait, to see the crash
 */
import './lib/forget-dist-on-exit.mjs'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { guardRun } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const isWin = process.platform === 'win32'
const exe = arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm')
const rounds = Number(arg('rounds') ?? 10)
const noWait = process.argv.includes('--no-wait')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const bad = []
const times = []
for (let i = 0; i < rounds; i++) {
  const dir = mkdtempSync(join(tmpdir(), 'helm-e2e-quit-shells-'))
  mkdirSync(join(dir, 'work'))
  writeFileSync(join(dir, 'empty.env'), '')
  const env = { ...process.env }
  for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[k]
  Object.assign(env, { HELM_HIDDEN: '1', HELM_FAKE_ENGINE: '1', HELM_USER_DATA: join(dir, 'profile'), HELM_ENV_FILE: join(dir, 'empty.env'), HELM_CHATS_DIR: join(dir, 'Chats'), HELM_HOME: join(dir, 'Helm'), HELM_SKILLS_DIR: join(dir, 'skills'), HELM_CLAUDE_DIR: join(dir, 'claude'), HELM_WORKTREES_DIR: join(dir, 'worktrees'), HELM_AUTOMATIONS_OS: 'off' })
  guardRun(env, { scratch: dir, cwd: root })
  const app = await _electron.launch({ executablePath: exe, args: [], env, timeout: 90_000 })
  const child = app.process()
  let log = ''
  child.stderr.on('data', (d) => (log += d))
  const ended = new Promise((r) => child.once('exit', (code) => r(code)))
  const page = await app.firstWindow()
  await page.waitForFunction(() => !!window.helm)
  if (noWait) await app.evaluate(() => (globalThis.__helmTest.terminal.manager.whenEnded = () => Promise.resolve()))
  // Three shells with their prompts; one is closed right before the quit, the others by it.
  const ids = await page.evaluate(async ([cwd, shell]) => {
    const seen = {}
    window.helm.terminal.onData(({ id, data }) => (seen[id] = (seen[id] ?? '') + data))
    const all = await Promise.all([0, 1, 2].map(() => window.helm.terminal.create({ cwd, shell, cols: 80, rows: 24 })))
    for (let n = 0; n < 150 && !all.every((t) => (seen[t.id] ?? '').length > 20); n++) await new Promise((r) => setTimeout(r, 100))
    return all.map((t) => t.id)
  }, [join(dir, 'work'), isWin ? 'cmd' : 'bash'])
  await page.evaluate((id) => window.helm.terminal.kill(id), ids[0])
  const t0 = Date.now()
  await app.evaluate(({ app: a }) => void setTimeout(() => a.quit(), 0)).catch(() => {})
  const code = await Promise.race([ended, sleep(20_000).then(() => 'still running after 20 s')])
  times.push(Date.now() - t0)
  if (code !== 0) {
    bad.push(`round ${i + 1}: ${typeof code === 'number' ? `0x${(code >>> 0).toString(16)}` : code} ${log.split('\n').filter((l) => /fatal|check|assert/i.test(l)).join(' ').slice(0, 300)}`)
    if (typeof code !== 'number') child.kill('SIGKILL')
  }
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
  } catch {
    // Windows still holds the folder of a Helm that crashed
  }
}
console.log(`${bad.length ? 'FAIL' : 'PASS'}  ${rounds} quits right after closing shells${noWait ? ', without the wait' : ''}, every one clean  -- ${bad.length ? `${bad.length} not clean: ${bad.join('; ')}; ` : ''}took ${Math.min(...times)} to ${Math.max(...times)} ms`)
process.exit(bad.length ? 1 : 0)
