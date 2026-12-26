#!/usr/bin/env node
/**
 * Tab switching on a real-sized profile, fresh and after Helm sat in the background.
 *
 *   npm run build && node scripts/safe-run.mjs node scripts/perf-tabs.mjs --dev --profile=<userData copy> [--idle=360] [--rounds=3] [--label=x]
 *
 * Hidden (offscreen), FakeEngine, no AI usage. The profile is COPIED into a scratch folder first
 * (never a real one: build it with secrets left out and paths moved into scratch). Background
 * throttling is switched on like the user's real window. Then:
 *   fresh : every dock tab in turn (Home, the pinned areas, Settings), `rounds` times, then 15 chat rows
 *   idle  : the page loses focus and is frozen for `idle` seconds (worse than Chromium's background
 *           throttling: no timer runs); no window is ever shown, hidden or focused
 *   back  : focus comes back (as events), the page wakes and the same switches run at once
 *   --brains: Claude/Pi chats run a stand-in brain (the fake Claude CLI) whose every start is counted:
 *           warm-ups while browsing (browse: 10 chats, 2 s each) and on coming back.
 * Per switch: click -> new view painted (ms). Per phase: renderer long tasks (> 50 ms) and main
 * process stalls (> 50 ms event-loop delay). Results to test-output/perf-tabs-<label>.json. --check fails on
 * a switch >= 100 ms, a long task > 50 ms while switching, or a tab that starts a brain program.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { guardRun } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const flag = (n, d) => argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d
const dev = argv.includes('--dev')
const profile = flag('profile', null)
const idleS = Number(flag('idle', '360'))
const rounds = Number(flag('rounds', '3'))
const label = flag('label', 'run')
const out = mkdtempSync(join(tmpdir(), 'helm-perf-tabs-'))
const userData = join(out, 'userData')
if (profile) cpSync(resolve(profile), userData, { recursive: true })
else mkdirSync(userData, { recursive: true })

// --brains: Claude and Pi chats start a stand-in brain (the fake Claude CLI, no model, no usage) through
// a wrapper that logs each start, so warm-ups (a brain started ahead of the user's first message) are counted.
const brains = argv.includes('--brains')
const startLog = join(out, 'brain-starts.log')
const keepLog = flag('starts', null)
const wrapper = join(out, 'brain.sh')
if (brains) {
  writeFileSync(startLog, '')
  writeFileSync(wrapper, `#!/bin/sh\necho "$(/bin/date +%s) start $*" >> '${startLog}'\nexec /opt/homebrew/bin/node '${join(root, 'scripts/lib/fake-claude.mjs')}' "$@"\n`, { mode: 0o755 })
}
const starts = () => (brains ? readFileSync(startLog, 'utf8').split('\n').filter(Boolean).length : 0)
const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[k]
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_TEST_LAYOUT: 'codex',
  ...(brains ? { HELM_CLAUDE_PATH: wrapper, HELM_PI_PATH: wrapper, HELM_FAKE_CLAUDE_LOG: join(out, 'fake-claude.jsonl') } : { HELM_FAKE_ENGINE: '1' }),
  HELM_USER_DATA: userData,
  HELM_ENV_FILE: join(out, 'empty.env'),
  HELM_CHATS_DIR: join(out, 'chats'),
  HELM_HOME: join(out, 'Helm'),
  HELM_SKILLS_DIR: join(out, 'skills'),
  HELM_CLAUDE_DIR: join(out, 'claude'),
  HELM_WORKTREES_DIR: join(out, 'worktrees'),
  HELM_UPDATE_DELAY_MS: '600000000',
  HELM_AUTOMATIONS_OS: 'off'
})
writeFileSync(env.HELM_ENV_FILE, '')
guardRun(env, { scratch: out, cwd: root })
const executablePath = dev ? undefined : join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm')
if (executablePath && !existsSync(executablePath)) {
  console.error('No packaged app. Run `npm run package` first (or pass --dev).')
  process.exit(2)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const app = await _electron.launch({ frameRate: 60, ...(executablePath ? { executablePath, args: [] } : { args: [root] }), env, cwd: root, timeout: 60_000 })
const page = await app.firstWindow()
page.setDefaultTimeout(30_000)

// Main process: event-loop stalls (a 10 ms timer that fires late), kept per phase.
await app.evaluate(({ BrowserWindow }) => {
  const g = globalThis
  g.__stalls = []
  let last = performance.now()
  setInterval(() => {
    const now = performance.now()
    const late = now - last - 10
    if (late > 50) g.__stalls.push({ at: Math.round(now), ms: Math.round(late) })
    last = now
  }, 10)
  // The user's real window throttles in the background; hidden test windows do not by default.
  for (const w of BrowserWindow.getAllWindows()) w.webContents.setBackgroundThrottling(true)
})
// Renderer: long tasks.
const watchLongTasks = () =>
  page.evaluate(() => {
    const g = window
    g.__long = []
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) g.__long.push({ at: Math.round(e.startTime), ms: Math.round(e.duration) })
    }).observe({ type: 'longtask', buffered: false })
  })
const takePhase = async () => {
  const long = await page.evaluate(() => {
    const l = window.__long ?? []
    window.__long = []
    return l
  })
  const stalls = await app.evaluate(() => {
    const s = globalThis.__stalls
    globalThis.__stalls = []
    return s
  })
  return { long, stalls }
}

/** Click, wait until `ready` (source of a predicate), then one painted frame: ms. */
async function timed(click, ready) {
  return page.evaluate(
    async ({ click, ready }) => {
      const frame = () => new Promise((r) => requestAnimationFrame(() => r()))
      const isReady = new Function(`return (${ready})`)
      const t0 = performance.now()
      const el = document.querySelector(click)
      if (!el) return -1
      el.click()
      while (!isReady()) {
        if (performance.now() - t0 > 15_000) return 15_000
        await frame()
      }
      await new Promise((r) => requestAnimationFrame(() => {
        const ch = new MessageChannel()
        ch.port1.onmessage = () => r()
        ch.port2.postMessage(0)
      }))
      return performance.now() - t0
    },
    { click, ready }
  )
}

async function switches(tag) {
  const tabs = await page.evaluate(() =>
    [...document.querySelectorAll('[data-dock] [data-dock-item]')].map((e) => e.getAttribute('data-dock-item')).filter((id) => !['new', 'more', 'usage'].includes(id))
  )
  const rows = []
  for (let r = 0; r < rounds; r++) {
    for (const id of tabs) {
      const sel = `[data-dock] [data-dock-item="${id}"]`
      const n0 = starts()
      const ms = await timed(sel, `document.querySelector('${sel}')?.getAttribute('aria-current') === 'page'`)
      if (brains) await sleep(600)
      rows.push({ tag, kind: 'tab', id, ms: Math.round(ms), ...(brains ? { brainStarts: starts() - n0 } : {}) })
    }
  }
  // Back home, then chats from the sidebar.
  await timed('[data-dock] [data-dock-item="home"]', "document.querySelector('[data-dock] [data-dock-item=\"home\"]')?.getAttribute('aria-current') === 'page'")
  const chats = await page.evaluate(() => [...document.querySelectorAll('[data-chat-row]')].map((e) => e.getAttribute('data-chat-row')).slice(0, 15))
  for (const id of chats) {
    const sel = `[data-chat-row="${id}"] > button`
    const ms = await timed(sel, `!!document.querySelector('[data-chat-id="${id}"]')`)
    rows.push({ tag, kind: 'chat', id, ms: Math.round(ms) })
  }
  return rows
}

const stats = (xs) => {
  if (!xs.length) return { n: 0 }
  const s = [...xs].sort((a, b) => a - b)
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))]
  return { n: s.length, median: q(0.5), p90: q(0.9), max: s[s.length - 1] }
}
const summary = (rows, phase) => ({
  tabs: stats(rows.filter((r) => r.kind === 'tab').map((r) => r.ms)),
  chats: stats(rows.filter((r) => r.kind === 'chat').map((r) => r.ms)),
  longTasks: { n: phase.long.length, totalMs: phase.long.reduce((a, b) => a + b.ms, 0), max: Math.max(0, ...phase.long.map((l) => l.ms)) },
  mainStalls: { n: phase.stalls.length, totalMs: phase.stalls.reduce((a, b) => a + b.ms, 0), max: Math.max(0, ...phase.stalls.map((l) => l.ms)) },
  raw: phase
})

const result = { label, profileChats: null, phases: {} }
try {
  await page.locator('[data-dock]').waitFor()
  await sleep(4000)
  result.profileChats = await page.evaluate(() => document.querySelectorAll('[data-chat-row]').length)
  await watchLongTasks()
  await takePhase()
  const memory = async () => app.evaluate(({ app: a }) => {
    const m = process.memoryUsage()
    return { main: { rssMB: Math.round(m.rss / 1048576), heapMB: Math.round(m.heapUsed / 1048576) }, procs: a.getAppMetrics().map((p) => ({ type: p.type, privMB: Math.round((p.memory?.privateBytes ?? 0) / 1024), wsMB: Math.round((p.memory?.workingSetSize ?? 0) / 1024) })) }
  })
  const heap = () => page.evaluate(() => Math.round((performance.memory?.usedJSHeapSize ?? 0) / 1048576))
  result.memory = { start: await memory(), rendererHeapMB: { start: await heap() } }
  let before = starts()
  const fresh = await switches('fresh')
  result.memory.afterFresh = await memory()
  result.memory.rendererHeapMB.afterFresh = await heap()
  result.phases.fresh = { ...summary(fresh, await takePhase()), rows: fresh, brainStarts: starts() - before }
  // Browsing slowly: 10 chats, 2 s on each (the user reads, then moves on).
  before = starts()
  const browse = []
  const ids = await page.evaluate(() => [...document.querySelectorAll('[data-chat-row]')].map((e) => e.getAttribute('data-chat-row')).slice(0, 10))
  for (const id of ids) {
    const ms = await timed(`[data-chat-row="${id}"] > button`, `!!document.querySelector('[data-chat-id="${id}"]')`)
    browse.push({ tag: 'browse', kind: 'chat', id, ms: Math.round(ms) })
    await sleep(2000)
  }
  result.phases.browse = { ...summary(browse, await takePhase()), rows: browse, brainStarts: starts() - before }

  // The background: hidden (occluded) for `idle` seconds.
  before = starts()
  // Never show, hide or focus a real window (a hidden test window shown lands on the user's screen).
  // Away = the page loses focus and is frozen (Chromium's worst background throttling: no timer runs).
  const cdp = await page.context().newCDPSession(page)
  await page.evaluate(() => window.dispatchEvent(new FocusEvent('blur')))
  await app.evaluate(({ BrowserWindow, app: a }) => { const w = BrowserWindow.getAllWindows()[0]; if (w) a.emit('browser-window-blur', {}, w) })
  await cdp.send('Page.setWebLifecycleState', { state: 'frozen' })
  console.log(`background for ${idleS} s ...`)
  const cpuOut = flag('cpu', null)
  if (cpuOut) {
    const cpuAfter = Number(flag('cpu-after', '0'))
    await sleep(cpuAfter * 1000)
    // A CPU profile of the main process over 40 s away (after `--cpu-after` seconds).
    await app.evaluate(async () => {
      const { Session } = process.getBuiltinModule('node:inspector')
      const s = new Session()
      s.connect()
      const post = (m, p = {}) => new Promise((res, rej) => s.post(m, p, (e, r) => (e ? rej(e) : res(r))))
      await post('Profiler.enable')
      await post('Profiler.setSamplingInterval', { interval: 1000 })
      await post('Profiler.start')
      globalThis.__cpu = { s, post }
    })
    await sleep(Math.min(40, idleS) * 1000)
    const prof = await app.evaluate(async () => {
      const { post, s } = globalThis.__cpu
      const { profile } = await post('Profiler.stop')
      s.disconnect()
      return JSON.stringify(profile)
    })
    writeFileSync(resolve(cpuOut), prof)
    await sleep(Math.max(0, idleS - 40 - cpuAfter) * 1000)
  } else await sleep(idleS * 1000)
  await cdp.send('Page.setWebLifecycleState', { state: 'active' })
  result.phases.idle = { ...summary([], await takePhase()), brainStarts: starts() - before }
  before = starts()
  // Back to the front the way the user comes back: the window shows and takes focus (focus handlers run).
  await page.evaluate(() => {
    window.__focusCount = 0
    window.addEventListener('focus', () => { window.__focusCount++ })
    document.addEventListener('visibilitychange', () => { (window.__vis ??= []).push(document.visibilityState) })
  })
  // Back: focus as events only (the window stays hidden), to the app and to the page.
  await app.evaluate(({ BrowserWindow, app: a }) => {
    const w = BrowserWindow.getAllWindows()[0]
    if (!w) return
    a.emit('browser-window-focus', {}, w)
    w.emit('focus')
  })
  await page.evaluate(() => window.dispatchEvent(new FocusEvent('focus')))
  const t0 = Date.now()
  const back = await switches('back')
  // The return's own work keeps landing for a while: watch 8 s more.
  await sleep(8000)
  const seen = await page.evaluate(() => ({ focus: window.__focusCount, vis: window.__vis ?? [] }))
  result.phases.back = { ...summary(back, await takePhase()), rows: back, firstSwitchMs: back[0]?.ms, wallMs: Date.now() - t0, seen, brainStarts: starts() - before }
  result.memory.afterBack = await memory()
  result.memory.rendererHeapMB.afterBack = await heap()
} finally {
  await app.close().catch(() => undefined)
}
if (keepLog && brains) writeFileSync(resolve(keepLog), readFileSync(startLog))
console.log('memory', JSON.stringify(result.memory))
for (const [k, v] of Object.entries(result.phases)) {
  const { rows: _r, ...s } = v
  console.log(k.padEnd(6), JSON.stringify(s))
}
// --check: the targets: every switch paints in < 100 ms, no renderer long task
// while switching, and no tab starts a brain program (each one is a whole Claude Code or Pi).
let bad = []
if (argv.includes('--check')) {
  for (const [k, v] of Object.entries(result.phases)) {
    for (const r of v.rows ?? []) {
      if (r.ms >= 100) bad.push(`${k} ${r.kind} ${r.id}: ${r.ms} ms`)
      if (r.brainStarts) bad.push(`${k} tab ${r.id} started ${r.brainStarts} brain program(s)`)
    }
    if (k !== 'idle' && v.longTasks?.max > 50) bad.push(`${k}: a ${v.longTasks.max} ms long task`)
  }
  console.log(bad.length ? `FAIL\n  ${bad.join('\n  ')}` : 'PASS  every switch < 100 ms, no long task, no brain started by a tab')
}
mkdirSync(join(root, 'test-output'), { recursive: true })
writeFileSync(join(root, 'test-output', `perf-tabs-${label}.json`), JSON.stringify(result, null, 2))
console.log(`test-output/perf-tabs-${label}.json`)
process.exit(bad.length ? 1 : 0)
