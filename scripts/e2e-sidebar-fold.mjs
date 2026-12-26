#!/usr/bin/env node
/**
 * The sidebar folds and unfolds in one calm movement. The REAL app, hidden, FakeEngine, a long chat
 * open, no usage. Every frame's boxes are read in the page: the sidebar, the main panel, the chat's text and scroll place.
 *
 *   npm run build && node scripts/safe-run.mjs node scripts/e2e-sidebar-fold.mjs
 *     --exe=<Helm.exe>  the packaged app instead of out/      --app=<folder>  another built copy ("before")
 *     --out=<folder>    report.json; with --frames also every painted frame (JPEG) and its time
 *     --size=WxH        window (default 1320x800)             --slow=<n>      processor n times slower
 *     --look=<look>     codex (default), standard, helm-outline, classic
 *     --reduce=app|system  reduce motion: Tinihero's own switch or the system's
 *     --label=<words>   printed on the page, for a side-by-side clip
 *     --observe         never fail, only report
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { guardRun } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const has = (name) => process.argv.includes(`--${name}`)
const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
const appRoot = resolve(arg('app') ?? root)
const exe = arg('exe')
const out = arg('out') ? resolve(arg('out')) : undefined
const [width, height] = (arg('size') ?? '1320x800').split('x').map(Number)
const look = arg('look') ?? 'codex'
const reduce = arg('reduce')
if (out) mkdirSync(out, { recursive: true })

const answer = (n) => [
  `## Part ${n}: what changed`,
  'The header and the opening picture load first now, so the page is ready sooner. The menu opens on a tap and closes when you tap beside it, and the opening hours sit right under the address where people look for them.',
  '- The menu fits a phone screen without scrolling sideways\n- Pictures below the first screen load when you get to them\n- The footer keeps its old look',
  '```ts\n' + Array.from({ length: 14 }, (_, i) => `const part${i} = await load('/api/parts/${i}')`).join('\n') + '\n```',
  '| File | Lines | Why |\n| --- | --- | --- |\n| Hero.tsx | 42 | pictures |\n| Menu.tsx | 18 | taps |'
].join('\n\n')
const timeline = Array.from({ length: 60 }, (_, n) => [
  { kind: 'user', id: `u${n}`, text: `Please improve part ${n} of the bakery site: make it faster and fix the menu on phones.`, at: Date.now() - (61 - n) * 60_000 },
  { kind: 'text', id: `a${n}`, text: answer(n), done: true }
]).flat()

const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-fold-'))
const profile = join(scratch, 'user-data')
const tmp = join(scratch, 'tmp')
for (const dir of [profile, tmp, join(scratch, 'Chats', 'zz')]) mkdirSync(dir, { recursive: true })
writeFileSync(join(scratch, 'empty.env'), '')
writeFileSync(join(profile, 'settings.json'), JSON.stringify({
  appearance: { sidebarWidth: 252, palette: 'mint', colorway: 'codex', layout: look === 'classic' ? 'classic' : 'codex', look: look === 'classic' ? 'codex' : look, theme: 'dark', compact: false, textSize: 'default', ...(reduce === 'app' ? { reduceMotion: true } : {}) },
  profile: { onboarded: true, name: 'ZZ-TEST' }
}))
const env = { ...process.env }
for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete env[key]
Object.assign(env, {
  HELM_USER_DATA: profile, HELM_HIDDEN: '1', HELM_SCALE: '1', HELM_FAKE_ENGINE: '1', HELM_ENV_FILE: join(scratch, 'empty.env'),
  HELM_HOME: join(scratch, 'Helm'), HELM_CHATS_DIR: join(scratch, 'Chats'), HELM_CLAUDE_DIR: join(scratch, 'Claude'),
  HELM_SKILLS_DIR: join(scratch, 'Skills'), HELM_WORKTREES_DIR: join(scratch, 'Worktrees'),
  HELM_AUTOMATIONS_OS: 'off', HELM_UPDATE_DELAY_MS: '600000000', HELM_GITHUB_API: 'http://127.0.0.1:9', HELM_GITHUB_RAW: 'http://127.0.0.1:9',
  ...(process.platform === 'win32' ? {} : { TMPDIR: `${tmp}/` })
})
guardRun(env, { scratch, cwd: root })

/** In the page: `presses` = the ms at which the sidebar is toggled; answers with every frame's boxes for `ms`. */
const watch = ({ presses, ms, key }) => new Promise((done) => {
  const panel = document.querySelector('[data-main-panel]')
  const box = document.querySelector('[data-chat-scroller]')
  const list = document.querySelector('[data-codex-sidebar], [data-code-sidebar], aside')
  const text = [...box.querySelectorAll('[data-answer-text] p')].find((p) => p.getBoundingClientRect().bottom > box.getBoundingClientRect().top + 40)
  const frames = []
  const long = []
  const seen = new PerformanceObserver((l) => l.getEntries().forEach((e) => long.push(Math.round(e.duration))))
  seen.observe({ entryTypes: ['longtask'] })
  const left = [...presses]
  let t0 = 0
  const read = () => {
    const p = panel.getBoundingClientRect()
    const t = text.getBoundingClientRect()
    const s = list.isConnected ? list.getBoundingClientRect() : p
    return { left: p.left, top: p.top, text: t.left, wrap: t.width, tall: t.height, list: s.right, fade: Number(getComputedStyle(list.closest('[data-sidebar-fold] > div') ?? list).opacity), scroll: box.scrollTop }
  }
  const tick = (now) => {
    t0 ||= now
    // Read before the press: the frame on screen. Then press, as his key or click would between two frames.
    frames.push({ at: now - t0, ...read() })
    while (left.length && now - t0 >= left[0]) {
      left.shift()
      frames.at(-1).press = true
      if (key) window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', bubbles: true, cancelable: true, ...(navigator.platform.startsWith('Mac') ? { metaKey: true } : { ctrlKey: true }) }))
      else document.querySelector('[aria-label="Hide sidebar"], [aria-label="Show sidebar"]').click()
    }
    if (now - t0 < ms) requestAnimationFrame(tick)
    else { seen.disconnect(); done({ frames, long }) }
  }
  requestAnimationFrame(tick)
})

const round = (n) => Math.round(n * 10) / 10
function read({ frames, long }) {
  const pressAt = frames.findIndex((f) => f.press)
  const from = frames[pressAt]
  const end = frames.at(-1)
  const last = frames.findLastIndex((f) => Math.abs(f.left - end.left) > 0.5 || Math.abs(f.top - end.top) > 0.5)
  const moving = frames.slice(pressAt, last + 2)
  const gaps = moving.slice(1).map((f, i) => f.at - moving[i].at).sort((a, b) => a - b)
  const biggest = (k) => Math.max(0, ...moving.slice(1).map((f, i) => Math.abs(f[k] - moving[i][k])))
  return {
    ms: round((frames[last + 1] ?? end).at - from.at), frames: moving.length - 1,
    middle: round(gaps[gaps.length >> 1] ?? 0), worst: round(gaps.at(-1) ?? 0), longTasks: long,
    biggestStep: { left: round(biggest('left')), top: round(biggest('top')), text: round(biggest('text')) },
    wraps: new Set(moving.map((f) => round(f.wrap))).size, apart: round(Math.max(...moving.map((f) => Math.abs(f.list - f.left)))),
    scrollMoved: round(Math.abs(end.scroll - from.scroll)), from: round(from.left), to: round(end.left),
    path: moving.map((f) => [round(f.at - from.at), round(f.left), round(f.top), round(f.text), round(f.fade)])
  }
}

let failed = false
const check = (ok, words) => { console.log(`${ok ? 'GOOD' : 'BAD '} ${words}`); if (!ok) failed = true }
const report = {}
let app
try {
  app = await _electron.launch({ frameRate: 60, ...(exe ? { executablePath: exe, args: [] } : { args: [appRoot] }), env, cwd: exe ? dirname(exe) : appRoot, timeout: 60_000 })
  const page = await app.firstWindow()
  page.setDefaultTimeout(15_000)
  await app.evaluate(({ BrowserWindow }, [w, h]) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (win.isVisible()) throw new Error('the test window must stay hidden')
    win.setContentSize(w, h)
  }, [width, height])
  await page.getByLabel('Message').first().waitFor()
  await page.evaluate(({ timeline, dir }) => {
    const chat = (id, title, items) => ({ id, title, createdAt: Date.now(), updatedAt: Date.now(), projectId: null, dir, brain: 'claude', access: 'full', running: false, needsYou: false, timeline: items })
    const chats = { zz: chat('zz', 'Bakery site on phones', timeline) }
    ;['Opening hours page', 'Order form', 'Photos for the menu', 'Newsletter text', 'Map and directions'].forEach((t, i) => (chats[`c${i}`] = chat(`c${i}`, t, timeline.slice(0, 2))))
    localStorage.setItem('helm.state.v1', JSON.stringify({ projects: [], chats, activeProjectId: null, selectedChatId: 'zz', draft: { brain: 'claude', access: 'full' } }))
  }, { timeline, dir: join(scratch, 'Chats', 'zz') })
  await page.reload()
  await page.waitForTimeout(1200)
  if (!(await page.locator('[data-chat-id="zz"]').count())) await page.locator('[data-chat-row="zz"] button').first().click()
  await page.locator('[data-chat-id="zz"] [data-answer-text]').first().waitFor()
  // Reading back, in the middle of the chat: the place must stay.
  await page.evaluate(() => {
    const box = document.querySelector('[data-chat-scroller]')
    box.dispatchEvent(new WheelEvent('wheel', { deltaY: -400, bubbles: true }))
    box.scrollTop -= 2600
  })
  await page.waitForTimeout(900)
  const cdp = await page.context().newCDPSession(page)
  if (reduce === 'system') await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  if (reduce) check(await page.evaluate((app) => app ? document.documentElement.dataset.motion === 'reduce' : matchMedia('(prefers-reduced-motion: reduce)').matches, reduce === 'app'), `reduce motion is on (${reduce})`)
  if (arg('slow')) await cdp.send('Emulation.setCPUThrottlingRate', { rate: Number(arg('slow')) })
  if (arg('label')) await page.evaluate((words) => {
    const tag = document.body.appendChild(document.createElement('div'))
    tag.textContent = words
    tag.style.cssText = 'position:fixed;right:24px;bottom:24px;z-index:99999;padding:6px 14px;border-radius:8px;background:#f2f2f2;color:#111;font:600 20px/26px Inter,sans-serif;pointer-events:none'
  }, arg('label'))
  if (has('frames')) {
    const dir = join(out, 'frames')
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    await app.evaluate(({ BrowserWindow }, dir) => {
      const { writeFile } = process.getBuiltinModule('node:fs')
      globalThis.__times = []
      BrowserWindow.getAllWindows()[0].webContents.on('paint', (_e, _dirty, image) => {
        const n = globalThis.__times.push(Date.now()) - 1
        writeFile(`${dir}/${String(n).padStart(5, '0')}.jpg`, image.toJPEG(92), () => {})
      })
    }, dir)
  }
  const runs = { fold: { presses: [100], ms: 900 }, unfold: { presses: [100], ms: 900 }, double: { presses: [100, 200], ms: 1000 }, key: { presses: [100], ms: 900, key: true }, keyBack: { presses: [100], ms: 900, key: true } }
  for (const [name, run] of Object.entries(runs)) {
    const at = Date.now()
    report[name] = { at, ...read(await page.evaluate(watch, run)) }
    await page.waitForTimeout(250)
  }
  if (has('frames')) writeFileSync(join(out, 'times.json'), JSON.stringify(await app.evaluate(() => globalThis.__times)))
  for (const [name, r] of Object.entries(report)) {
    const { path, at, ...short } = r
    console.log(name, JSON.stringify(short))
  }
  const workspace = await page.evaluate(() => document.documentElement.hasAttribute('data-workspace-look'))
  if (workspace && !reduce) {
    for (const [name, r] of Object.entries(report)) {
      if (name !== 'double') check(r.frames >= 8 && r.ms >= 180 && r.ms <= 340, `${name}: one movement of ${r.ms} ms over ${r.frames} frames`)
      check(r.apart < 1.5, `${name}: the sidebar's edge stays on the panel's edge`)
      check(r.wraps <= 2, `${name}: the text wraps at most once (${r.wraps} widths)`)
    }
    check(report.double.from === report.double.to, 'double press: turns around and ends where it began')
    check(Math.max(...report.double.path.map((p) => p[1])) - Math.min(...report.double.path.map((p) => p[1])) > 40, 'double press: it had set off')
  } else if (workspace) for (const [name, r] of Object.entries(report)) if (name !== 'double') check(r.frames <= 2, `${name}: reduce motion, there at once (${r.frames} frames)`)
  // Dragged by its edge past the fold point and back out: the width follows the pointer, the fold itself moves.
  if (workspace) {
    const edge = async () => page.evaluate(() => { const r = document.querySelector('[data-sidebar-edge]').getBoundingClientRect(); return [r.left + 4, r.top + 300] })
    const left = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(document.querySelector('[data-main-panel]').getBoundingClientRect().left))))
    const [x, y] = await edge()
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 60, y)
    const wide = await left()
    check(Math.abs(wide - (x + 60)) < 2, `drag: the edge is under the pointer at once (${round(wide - x - 60)} pt off)`)
    await page.mouse.move(60, y)
    const mid = await left()
    await page.waitForTimeout(500)
    const folded = await left()
    if (!reduce) check(mid > folded + 20, `drag past the fold point: it folds in a movement (${round(mid)}, then ${round(folded)})`)
    await page.mouse.move(x, y)
    await page.waitForTimeout(500)
    check(Math.abs((await left()) - x) < 2, 'drag back out: the sidebar is back under the pointer')
    await page.mouse.up()
    report.drag = { wide, mid, folded }
  }
  if (out) {
    writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 1))
    for (const name of ['shown', 'folded']) {
      const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'))
      writeFileSync(join(out, `${name}.png`), Buffer.from(png, 'base64'))
      await page.locator('[aria-label="Hide sidebar"], [aria-label="Show sidebar"]').first().click()
      await page.waitForTimeout(600)
    }
  }
} finally {
  await app?.close().catch(() => undefined)
  rmSync(scratch, { recursive: true, force: true })
}
if (failed && !has('observe')) process.exit(1)
