#!/usr/bin/env node
/**
 * Does the sidebar footer's character cost anything? The packaged app, hidden, scratch profile,
 * FakeEngine, doing nothing for N minutes with its character alive (a hidden window counts as
 * unfocused, so the script tells the page it has focus). Then one minute with it paused.
 * Samples every 10 s: CPU % and memory of every Helm process (Electron's own numbers).
 *
 *   npm run package && node scripts/measure-footer-idle.mjs [--minutes=10] [--json=<file>]
 */
import './lib/forget-dist-on-exit.mjs'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const minutes = Number(arg('minutes') ?? 10)
const out = mkdtempSync(join(tmpdir(), 'helm-measure-idle-'))
const empty = join(out, 'empty.env')
writeFileSync(empty, '')
const env = { ...process.env }
for (const k of Object.keys(env)) if (/^(HELM_|DEEPSEEK_GATE|ANTHROPIC_|OPENAI_API|ELECTRON_RUN)/.test(k)) delete env[k]
Object.assign(env, { HELM_HIDDEN: '1', HELM_FAKE_ENGINE: '1', HELM_USER_DATA: join(out, 'profile'), HELM_ENV_FILE: empty, HELM_CHATS_DIR: join(out, 'chats'), HELM_WORKTREES_DIR: join(out, 'worktrees'), HELM_HOME: join(out, 'home'), HELM_KNOWLEDGE_DIR: join(out, 'kb'), HELM_SKILLS_DIR: join(out, 'skills'), HELM_CLAUDE_DIR: join(out, 'claude'), HELM_AUTOMATIONS_OS: 'off', HELM_UPDATE_DELAY_MS: '600000000' })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const app = await _electron.launch({ executablePath: arg('exe') ? resolve(arg('exe')) : join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'), args: [], env, cwd: out, timeout: 90_000 })
const page = await app.firstWindow()
page.setDefaultTimeout(30_000)
await page.waitForFunction(() => !!window.helm)
await page.evaluate(() => window.helm.onboarding.finish({ name: 'Morgan', about: '' }))
await page.reload()
await page.locator('[data-sidebar-footer] [data-character-eye]').first().waitFor()
await sleep(20_000) // past the app's own launch work

/** Pretends the window is focused and visible, and counts the character's real moves. */
await page.evaluate(() => {
  document.hasFocus = () => true
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
  window.__moves = 0
  const eyes = document.querySelector('[data-sidebar-footer] [data-character-eye]')
  new MutationObserver(() => (window.__moves += 1)).observe(eyes, { attributes: true, attributeFilter: ['style'] })
  window.dispatchEvent(new Event('focus'))
})

const metrics = () => app.evaluate(({ app }) => app.getAppMetrics().map((m) => ({ type: m.type, cpu: m.cpu.percentCPUUsage, mem: m.memory.workingSetSize })))
const sum = (a) => a.reduce((x, y) => x + y, 0)
const avg = (a) => (a.length ? sum(a) / a.length : 0)
async function sample(ms) {
  const rows = []
  const end = Date.now() + ms
  await metrics()
  while (Date.now() < end) {
    await sleep(10_000)
    const m = await metrics()
    rows.push({ cpu: sum(m.map((p) => p.cpu)), renderer: sum(m.filter((p) => p.type === 'Tab').map((p) => p.cpu)), memMB: sum(m.map((p) => p.mem)) / 1024, rendererMB: sum(m.filter((p) => p.type === 'Tab').map((p) => p.mem)) / 1024 })
  }
  return rows
}

const perMinute = []
for (let i = 0; i < minutes; i++) {
  const rows = await sample(60_000)
  const heapMB = await page.evaluate(() => performance.memory.usedJSHeapSize / 1048576)
  const row = { minute: i + 1, cpu: avg(rows.map((r) => r.cpu)), renderer: avg(rows.map((r) => r.renderer)), memMB: avg(rows.map((r) => r.memMB)), rendererMB: avg(rows.map((r) => r.rendererMB)), heapMB }
  perMinute.push(row)
  console.log(`min ${row.minute}: cpu ${row.cpu.toFixed(2)}% (renderer ${row.renderer.toFixed(2)}%)  memory ${row.memMB.toFixed(0)} MB (renderer ${row.rendererMB.toFixed(0)} MB)  js heap ${row.heapMB.toFixed(1)} MB`)
}
const moves = await page.evaluate(() => window.__moves)

// The same app with the character paused (unfocused).
await page.evaluate(() => {
  document.hasFocus = () => false
  window.dispatchEvent(new Event('blur'))
})
await sleep(2_000)
const movesBefore = await page.evaluate(() => window.__moves)
const pausedRows = await sample(60_000)
const movesPaused = (await page.evaluate(() => window.__moves)) - movesBefore
const pausedCpu = avg(pausedRows.map((r) => r.cpu))
console.log(`paused minute: cpu ${pausedCpu.toFixed(2)}% (renderer ${avg(pausedRows.map((r) => r.renderer)).toFixed(2)}%), moves while paused ${movesPaused}`)
const first = perMinute[0]
const last = perMinute[perMinute.length - 1]
const summary = { minutes, moves, movesPaused, cpuAvg: avg(perMinute.map((r) => r.cpu)), rendererCpuAvg: avg(perMinute.map((r) => r.renderer)), pausedCpu, memStartMB: first.memMB, memEndMB: last.memMB, heapStartMB: first.heapMB, heapEndMB: last.heapMB, perMinute }
console.log(JSON.stringify({ ...summary, perMinute: undefined }))
const json = arg('json')
if (json) {
  mkdirSync(dirname(resolve(json)), { recursive: true })
  writeFileSync(resolve(json), JSON.stringify(summary, null, 1))
}
await app.close().catch(() => undefined)
process.exit(0)
