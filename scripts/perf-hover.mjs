#!/usr/bin/env node
/**
 * Does hovering or fast clicking make Helm stall? Hidden, FakeEngine, scratch everything, no AI usage:
 *
 *   npm run package && node scripts/perf-hover.mjs [--label=after]      (dist/mac-arm64/Helm.app)
 *   npm run build && node scripts/perf-hover.mjs --dev
 *   node scripts/perf-hover.mjs --exe=C:\...\Helm.exe                   (Windows: a portable win-unpacked copy)
 *
 * Seeds a few real-sized chats, then on each screen (a chat, every nav page, every Settings page):
 *   hover : every visible clickable thing gets a burst of 8 fast hover in/out moves, then 600 ms so tooltips show
 *   sweep : the pointer runs over the sidebar, the top bar and the composer toolbar like a fast real mouse
 *   click : the safe controls (chat rows, nav, panel toggles, menus, Settings pages) clicked 6 times as fast as possible
 * and records, per control: long tasks (> 50 ms) in the page, long animation frames with the script that ran,
 * event timing (input -> next paint), main-process stalls (event-loop lag) and every IPC call the page made.
 * Fails (exit 1) if any interaction causes a long task > 100 ms, a main-process stall > 100 ms, or a hover that
 * calls main more than once per burst. --quick: the chat screen only. Results: test-output/perf-hover-<label>.json. Never on screen (HELM_HIDDEN), no sound.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir, platform } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { guardRun } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const dev = argv.includes('--dev')
const label = arg('label') ?? 'run'
const LIMIT = Number(arg('limit') ?? 100)
/** --quick: only the chat screen (sidebar, top bar, composer, menus); the full run also does every nav page and Settings page. */
const quick = argv.includes('--quick')
const out = mkdtempSync(join(tmpdir(), 'helm-e2e-hover-'))

const site = join(out, 'harbor-bakery')
mkdirSync(site)
writeFileSync(join(site, 'index.html'), '<!doctype html><title>Harbor</title><h1>Harbor</h1>')

// ---------------------------------------------------------------- fixtures (same shape as perf-switch)
const CODE = Array.from({ length: 20 }, (_, i) => `  const step${i} = await load('/api/items/${i}') // item ${i}`).join('\n')
const answer = (n) =>
  [`## Step ${n}`, `I updated **the header** and the \`Hero\` component. [docs](https://react.dev/)`, '- one\n- two', '```tsx\nexport async function loadAll() {\n' + CODE + '\n}\n```', '| File | Lines |\n| --- | --- |\n| a.tsx | 4 |'].join('\n\n')
function timeline(turns, salt) {
  const items = []
  const t0 = Date.now() - turns * 60_000
  for (let t = 0; t < turns; t++) {
    const at = t0 + t * 60_000
    items.push({ kind: 'user', id: `u${salt}-${t}`, text: `Please improve part ${t} of the bakery site.`, at })
    items.push({
      kind: 'tools',
      id: `tl${salt}-${t}`,
      startedAt: at + 1000,
      endedAt: at + 6000,
      steps: Array.from({ length: 4 }, (_, s) => ({ id: `s${salt}-${t}-${s}`, kind: ['read', 'search', 'edit', 'bash'][s], title: ['Read Hero.tsx', 'Searched for "menu"', 'Edited Menu.tsx', 'Ran the build'][s], status: 'ok', startedAt: at + 1000 + s * 1000, endedAt: at + 1800 + s * 1000 }))
    })
    items.push({ kind: 'text', id: `x${salt}-${t}`, text: answer(t), done: true })
    items.push({ kind: 'changes', id: `c${salt}-${t}`, saved: true, files: [{ path: 'src/Hero.tsx', name: 'src/Hero.tsx', status: 'modified', adds: 12, dels: 4 }] })
    items.push({ kind: 'worked', id: `w${salt}-${t}`, ms: 6000 })
  }
  return items
}
const project = { id: 'proj_hover', name: 'harbor-bakery', path: site, color: '#5b9cf5' }
const now = Date.now()
const chats = {}
;[6, 30, 12, 3, 20, 8].forEach((turns, i) => {
  const id = `chat_hover_${i}`
  chats[id] = {
    id,
    projectId: i % 2 ? project.id : null,
    ...(i % 2 ? {} : { dir: join(out, 'chats', id) }),
    title: `Hover chat ${i + 1}`,
    brain: i % 3 === 2 ? 'deepseek' : 'claude',
    access: 'full',
    timeline: timeline(turns, i),
    running: false,
    needsYou: false,
    usage: { usedTokens: 40_000 + i * 9000, limitTokens: 200_000 },
    createdAt: now - (10 - i) * 3600_000,
    updatedAt: now - (10 - i) * 3600_000
  }
})
const chatIds = Object.keys(chats)
const seed = JSON.stringify({ projects: [project], chats, draft: { brain: 'claude', access: 'full' }, activeProjectId: project.id, selectedChatId: chatIds[1], helpers: {} })

// ---------------------------------------------------------------- launch hidden
const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[k]
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_FAKE_ENGINE: '1',
  HELM_SCALE: '1',
  HELM_USER_DATA: join(out, 'userData'),
  HELM_ENV_FILE: join(out, 'empty.env'),
  HELM_TEST_FOLDER: site,
  HELM_CHATS_DIR: join(out, 'chats'),
  HELM_HOME: join(out, 'Helm'),
  HELM_KNOWLEDGE_DIR: join(out, 'Helm', 'Knowledge'),
  HELM_SKILLS_DIR: join(out, 'skills'),
  HELM_CLAUDE_DIR: join(out, 'claude'),
  HELM_WORKTREES_DIR: join(out, 'worktrees'),
  HELM_UPDATE_DELAY_MS: '600000000',
  HELM_AUTOMATIONS_OS: 'off'
})
writeFileSync(env.HELM_ENV_FILE, '')
// The no-real-files rule: a fresh temp HOME (USERPROFILE on Windows), nothing pointing at the user's real folders.
guardRun(env, { scratch: out, cwd: dev ? root : out })
const executablePath = dev ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
if (executablePath && !existsSync(executablePath)) {
  console.error('No packaged app. Run `npm run package` first (or pass --dev / --exe=).')
  process.exit(2)
}
const launch = () => _electron.launch({ frameRate: 60, ...(executablePath ? { executablePath, args: [] } : { args: [root] }), env, cwd: dev ? root : out, timeout: 90_000 })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** In main: an event-loop lag meter + a count of every IPC message and invoke (by channel) with its handler time. */
async function instrumentMain(app) {
  await app.evaluate(({ ipcMain }) => {
    if (globalThis.__hoverProbe) return
    const probe = { lagMax: 0, ipc: {}, slowIpc: [] }
    globalThis.__hoverProbe = probe
    let last = performance.now()
    setInterval(() => {
      const t = performance.now()
      probe.lagMax = Math.max(probe.lagMax, t - last - 10)
      last = t
    }, 10).unref?.()
    const bump = (ch, ms) => {
      const e = (probe.ipc[ch] ??= { n: 0, ms: 0 })
      e.n++
      e.ms += ms
      if (ms > 30) probe.slowIpc.push({ ch, ms: Math.round(ms) })
    }
    const handlers = ipcMain._invokeHandlers
    if (handlers instanceof Map) {
      for (const [ch, fn] of handlers) {
        handlers.set(ch, async (...a) => {
          const t = performance.now()
          try {
            return await fn(...a)
          } finally {
            bump(ch, performance.now() - t)
          }
        })
      }
    }
    const emit = ipcMain.emit.bind(ipcMain)
    ipcMain.emit = (ch, ...a) => {
      const t = performance.now()
      const r = emit(ch, ...a)
      bump(`send:${String(ch)}`, performance.now() - t)
      return r
    }
  })
}
const mainReset = (app) => app.evaluate(() => Object.assign(globalThis.__hoverProbe, { lagMax: 0, ipc: {}, slowIpc: [] }))
const mainRead = (app) => app.evaluate(() => JSON.parse(JSON.stringify(globalThis.__hoverProbe)))

/** In the page: long tasks, long animation frames (with scripts) and slow events, all kept with their times. */
const PAGE_PROBE = () => {
  if (window.__hoverProbe) return
  const p = { long: [], loaf: [], events: [] }
  window.__hoverProbe = p
  const watch = (type, fn, extra = {}) => {
    try {
      new PerformanceObserver((l) => l.getEntries().forEach(fn)).observe({ type, buffered: false, ...extra })
    } catch {
      /* not supported here */
    }
  }
  watch('longtask', (e) => p.long.push({ at: e.startTime, ms: e.duration }))
  watch('long-animation-frame', (e) =>
    p.loaf.push({
      at: e.startTime,
      ms: e.duration,
      block: e.blockingDuration,
      render: e.renderStart ? e.startTime + e.duration - e.renderStart : 0,
      style: e.styleAndLayoutStart ? e.startTime + e.duration - e.styleAndLayoutStart : 0,
      scripts: (e.scripts ?? []).map((s) => ({ ms: Math.round(s.duration), inv: s.invoker, fn: s.sourceFunctionName, src: (s.sourceURL ?? '').split('/').pop() + ':' + s.sourceCharPosition, layout: Math.round(s.forcedStyleAndLayoutDuration) }))
    })
  )
  watch('event', (e) => p.events.push({ at: e.startTime, ms: e.duration, type: e.name, proc: e.processingEnd - e.processingStart, wait: e.processingStart - e.startTime }), { durationThreshold: 16 })
}

let app = await launch()
let page = await app.firstWindow()
page.setDefaultTimeout(30_000)
const results = []
const failures = []
/** IPC channels the page calls on its own timers (health polls, the warm-up poke): not caused by a hover. */
const background = new Set()
/** The page's own timers (engine health poll, warm-up poke, a settings page loading its info): never caused by a hover. */
const POLLS = /^helm:(engine:health|chat:warm|settings:system-info)$/

/** Runs `act`, then waits `settle` ms, returns everything the page and main saw meanwhile. */
async function measure(kind, name, act, settle = 600) {
  await mainReset(app)
  const t0 = await page.evaluate(() => performance.now())
  const wall = Date.now()
  await act()
  // How long until the page answers a frame after the burst (a stalled renderer shows here).
  const frameAfter = await page.evaluate(
    () =>
      new Promise((r) => {
        const t = performance.now()
        requestAnimationFrame(() => {
          const ch = new MessageChannel()
          ch.port1.onmessage = () => r(performance.now() - t)
          ch.port2.postMessage(0)
        })
      })
  )
  const actMs = Date.now() - wall
  await sleep(settle)
  const pg = await page.evaluate((t0) => {
    const p = window.__hoverProbe
    const after = (xs) => xs.filter((x) => x.at >= t0)
    return { long: after(p.long), loaf: after(p.loaf), events: after(p.events) }
  }, t0)
  const mn = await mainRead(app)
  const longMax = Math.max(0, ...pg.long.map((x) => x.ms))
  const loafMax = Math.max(0, ...pg.loaf.map((x) => x.ms))
  const eventMax = Math.max(0, ...pg.events.map((x) => x.ms))
  const ipc = Object.entries(mn.ipc).filter(([ch]) => !background.has(ch)).map(([ch, v]) => `${ch}x${v.n}`)
  const row = { kind, name, actMs, frameAfter: +frameAfter.toFixed(1), longMax: +longMax.toFixed(0), longN: pg.long.length, loafMax: +loafMax.toFixed(0), eventMax: +eventMax.toFixed(0), mainLag: +mn.lagMax.toFixed(0), ipc, slowIpc: mn.slowIpc }
  // The worst frames' scripts, for the culprit.
  row.top = pg.loaf
    .sort((a, b) => b.ms - a.ms)
    .slice(0, 2)
    .map((f) => ({ ms: Math.round(f.ms), style: Math.round(f.style), scripts: f.scripts.sort((a, b) => b.ms - a.ms).slice(0, 3) }))
  row.slowEvents = pg.events.sort((a, b) => b.ms - a.ms).slice(0, 3).map((e) => `${e.type} ${Math.round(e.ms)}ms (wait ${Math.round(e.wait)}, run ${Math.round(e.proc)})`)
  results.push(row)
  const bad = []
  if (longMax > LIMIT) bad.push(`long task ${Math.round(longMax)} ms`)
  if (mn.lagMax > LIMIT) bad.push(`main stalled ${Math.round(mn.lagMax)} ms`)
  // A hover may warm something once (async); talking to main on EVERY hover in/out is the bug this guards.
  const chatty = Object.entries(mn.ipc).filter(([ch, v]) => !background.has(ch) && !POLLS.test(ch) && v.n > 1)
  if (kind !== 'click' && chatty.length) bad.push(`IPC on every hover: ${chatty.map(([ch, v]) => `${ch}x${v.n}`).join(', ')}`)
  if (bad.length) failures.push(`${kind} ${name}: ${bad.join('; ')}`)
  const flag = bad.length ? '  <-- ' + bad.join('; ') : ''
  console.log(
    `${kind.padEnd(5)} ${name.slice(0, 44).padEnd(44)} long ${String(row.longMax).padStart(4)} (${row.longN})  loaf ${String(row.loafMax).padStart(4)}  event ${String(row.eventMax).padStart(4)}  frame ${String(Math.round(row.frameAfter)).padStart(4)}  main ${String(row.mainLag).padStart(4)}${ipc.length ? '  ipc ' + ipc.join(',') : ''}${flag}`
  )
  return row
}

/** Every visible, reachable clickable thing on screen: tags it with data-hover-i and returns its name + centre. */
async function targets(scope = 'body') {
  return page.evaluate((scope) => {
    document.querySelectorAll('[data-hover-i]').forEach((e) => e.removeAttribute('data-hover-i'))
    const root = document.querySelector(scope) ?? document.body
    const all = [...root.querySelectorAll('button, a[href], [role="button"], [role="menuitem"], [role="tab"], [role="switch"], [role="checkbox"], [data-chat-row], [data-nav-item], select, input, textarea')]
    const seen = new Set()
    const res = []
    for (const el of all) {
      const r = el.getBoundingClientRect()
      if (r.width < 4 || r.height < 4 || r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth) continue
      const x = Math.round(Math.min(innerWidth - 2, Math.max(1, r.left + r.width / 2)))
      const y = Math.round(Math.min(innerHeight - 2, Math.max(1, r.top + r.height / 2)))
      const hit = document.elementFromPoint(x, y)
      if (!hit || !(el === hit || el.contains(hit))) continue
      const key = `${x},${y}`
      if (seen.has(key)) continue
      seen.add(key)
      const i = res.length
      el.setAttribute('data-hover-i', String(i))
      const name = (el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 40)
      res.push({ i, name, x, y, w: r.width, h: r.height })
    }
    return res
  }, scope)
}

/** A quiet spot to move the pointer to between hovers (the chat column's empty top area). */
async function quietSpot() {
  return page.evaluate(() => {
    for (const [x, y] of [
      [innerWidth * 0.62, innerHeight * 0.5],
      [innerWidth * 0.5, innerHeight * 0.4],
      [innerWidth - 20, innerHeight * 0.6]
    ]) {
      const el = document.elementFromPoint(x, y)
      if (el && !el.closest('button, a, [role="button"], [role="menuitem"], input, textarea')) return { x: Math.round(x), y: Math.round(y) }
    }
    return { x: Math.round(innerWidth * 0.62), y: 6 }
  })
}

async function hoverSweep(screen) {
  const ts = await targets()
  const q = await quietSpot()
  for (const t of ts) {
    await measure('hover', `${screen}: ${t.name}`, async () => {
      for (let k = 0; k < 8; k++) {
        await page.mouse.move(t.x, t.y)
        await page.mouse.move(q.x, q.y)
      }
      // End ON the control so its tooltip (450 ms) mounts inside the settle window.
      await page.mouse.move(t.x, t.y)
    })
    await page.mouse.move(q.x, q.y)
  }
}

/** A fast real mouse running over a strip of controls: 4 px steps, no waiting. */
async function pathSweep(screen, scope) {
  const box = await page.evaluate((s) => {
    const el = document.querySelector(s)
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: r.left, y: r.top, w: r.width, h: r.height }
  }, scope)
  if (!box || box.w < 4) return
  await measure('sweep', `${screen}: ${scope}`, async () => {
    for (let pass = 0; pass < 3; pass++) {
      if (box.h > box.w) for (let y = box.y + 2; y < box.y + box.h - 2; y += 4) await page.mouse.move(box.x + box.w / 2, y)
      else for (let x = box.x + 2; x < box.x + box.w - 2; x += 4) await page.mouse.move(x, box.y + box.h / 2)
    }
  })
}

/** Click a tagged target n times as fast as possible (a real double/triple click storm). */
async function clickStorm(screen, sel, n = 6, name) {
  const at = await page.evaluate((s) => {
    const el = document.querySelector(s)
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), name: (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40) }
  }, sel)
  if (!at) return console.log(`click ${screen}: nothing at ${sel}`)
  await measure('click', `${screen}: ${name ?? at.name} x${n}`, async () => {
    for (let k = 0; k < n; k++) await page.mouse.click(at.x, at.y)
  })
}

const isMac = platform() === 'darwin'
try {
  await page.getByLabel('Message').waitFor()
  await page.evaluate((s) => localStorage.setItem('helm.state.v1', s), seed)
  await app.close()
  app = await launch()
  page = await app.firstWindow()
  page.setDefaultTimeout(30_000)
  await page.locator(`[data-chat-row="${chatIds[1]}"]`).waitFor()
  await page.setViewportSize({ width: 1440, height: 900 }).catch(() => undefined)
  await sleep(3000) // startup settles
  await instrumentMain(app)
  await page.evaluate(PAGE_PROBE)
  // 8 s with nobody touching anything: whatever IPC happens now is background, not a hover.
  await page.mouse.move(1, 1)
  await mainReset(app)
  await sleep(8000)
  for (const ch of Object.keys((await mainRead(app)).ipc)) background.add(ch)
  console.log(`background IPC (ignored for hovers): ${[...background].join(', ') || 'none'}`)
  const ua = await page.evaluate(() => navigator.userAgent)
  console.log(`hidden Tinihero up (${ua.match(/Electron\/\S+/)?.[0]}, ${platform()})`)

  // ---- 1. the chat screen: every control hovered, the strips swept, the safe controls clicked fast
  await page.locator(`[data-chat-row="${chatIds[1]}"] button`).first().click()
  await sleep(800)
  await hoverSweep('chat')
  await pathSweep('chat', 'aside')
  await pathSweep('chat', '[data-main-panel] header')
  await pathSweep('chat', '[data-composer-toolbar], form[aria-label="Composer"], [data-composer]')

  // chat rows, fast: A B A B ... (switches) and the same row 6x
  for (const id of [chatIds[0], chatIds[1]]) await clickStorm('chat', `[data-chat-row="${id}"] button`, 6, `row ${id}`)
  await measure('click', 'chat: rows A/B/C alternating x9', async () => {
    for (let k = 0; k < 9; k++) await page.locator(`[data-chat-row="${chatIds[k % 3]}"] button`).first().click({ delay: 0 })
  })
  // every icon button / menu trigger in the top bar and the composer toolbar, 6x (even = ends where it started)
  const safe = /^(?!.*(delete|remove|archive|quit|send|stop|undo|restart|install|update|sign|clear|reset|uninstall|disconnect|apply|merge|share|join|reveal|show in|copy|dictat|hold|attach|upload|close window|minimi|maximi)).+/i
  for (const scope of ['[data-main-panel] header', 'form[aria-label="Composer"], [data-composer]']) {
    const ts = await targets(scope)
    for (const t of ts.filter((t) => safe.test(t.name) && t.name !== 'TEXTAREA')) {
      await clickStorm('chat', `[data-hover-i="${t.i}"]`, 6, t.name)
      await page.keyboard.press('Escape')
      await sleep(150)
      await page.keyboard.press('Escape')
    }
  }
  // the model menu and the access menu: open, hover every item, close
  for (const t of (await targets('form[aria-label="Composer"], [data-composer]')).filter((t) => /model|access|haiku|sonnet|opus|deepseek|claude|full|ask me/i.test(t.name))) {
    await page.mouse.click(t.x, t.y)
    await sleep(250)
    if (await page.locator('[role="menu"]').count()) await hoverSweep(`menu ${t.name}`)
    await page.keyboard.press('Escape')
    await sleep(200)
  }
  // New task, fast
  await clickStorm('chat', '[data-nav-item="new"], button[aria-label="New task"], [data-new-task]', 6, 'New task')

  // ---- 2. every nav page
  for (const key of quick ? [] : ['automations', 'sites', 'knowledge', 'skills']) {
    const sel = `[data-nav-item="${key}"]`
    if (!(await page.locator(sel).count())) continue
    await clickStorm('nav', sel, 6, key)
    await sleep(500)
    await hoverSweep(key)
  }
  await page.locator(`[data-chat-row="${chatIds[1]}"] button`).first().click()
  await sleep(400)

  // ---- 3. Settings: every page clicked fast and hovered
  await page.keyboard.press(isMac ? 'Meta+,' : 'Control+,')
  await page.locator('main[aria-label="Settings"]').waitFor()
  const pages = (await page.locator('nav[aria-label="Settings pages"] button').allTextContents()).map((s) => s.trim())
  for (const name of quick ? pages.slice(0, 2) : pages) {
    await page.evaluate((n) => {
      document.querySelectorAll('[data-perf-settings]').forEach((e) => e.removeAttribute('data-perf-settings'))
      ;[...document.querySelectorAll('nav[aria-label="Settings pages"] button')].find((e) => e.textContent?.trim() === n)?.setAttribute('data-perf-settings', '')
    }, name)
    await clickStorm('settings', '[data-perf-settings]', 4, `page ${name}`)
    await sleep(300)
    await hoverSweep(`settings ${name}`)
  }
  await page.keyboard.press('Escape')

  const worst = [...results].sort((a, b) => b.longMax - a.longMax).slice(0, 12)
  console.log(`\n${results.length} interactions. Worst long tasks:`)
  for (const r of worst) console.log(`  ${String(r.longMax).padStart(4)} ms  ${r.kind} ${r.name}  ${JSON.stringify(r.top?.[0]?.scripts?.[0] ?? {})}`)
  const hoverIpc = results.filter((r) => r.kind !== 'click' && r.ipc.length)
  console.log(`hovers that called main: ${hoverIpc.length}${hoverIpc.length ? ' -> ' + hoverIpc.map((r) => `${r.name} [${r.ipc}]`).join(' | ') : ''}`)
  mkdirSync(join(root, 'test-output'), { recursive: true })
  const file = arg('out') ?? join(root, 'test-output', `perf-hover-${label}.json`)
  writeFileSync(file, JSON.stringify({ label, at: new Date().toISOString(), platform: platform(), packaged: !dev, limit: LIMIT, failures, results }, null, 2) + '\n')
  console.log(`wrote ${file}`)
  if (failures.length) {
    console.log(`\nFAIL (${failures.length}):\n  ${failures.join('\n  ')}`)
    process.exitCode = 1
  } else console.log('\nPASS: no interaction caused a long task or a main stall over the limit, and no hover talks to main on every move')
} finally {
  await app.close().catch(() => undefined)
  rmSync(out, { recursive: true, force: true })
}
