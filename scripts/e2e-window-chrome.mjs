#!/usr/bin/env node
/**
 * The buttons at the top left of the window (sidebar, Back, Forward) with REAL macOS mouse events, because Chromium's own
 * test input skips the macOS window handling that broke them.
 *
 *   npm run package && npm run e2e:window-chrome
 *   --dev (out/ instead of the packaged app)   --only=c,s,n,f,o,p,d   --counterfactual   --keep
 *
 * Steps: c = control (a real click on a sidebar row); s = hide + show the sidebar; n = Back + Forward between chats;
 * f = Back on a feature page; o = Back in Settings; p = Back + Forward in a split view; d = the drag strip is still a drag strip.
 * --counterfactual moves the buttons after the sidebar in the page (no other change) before anything is clicked.
 *
 * How far this is from the user's hand: a real Helm window with the real title bar, and real macOS mouse events, sent to Helm's
 * process only (the helper from `e2e:pointer`). The window is parked outside every display and is never active, so the
 * events do not come through the window server's own routing, and acceptFirstMouse is on so an inactive window takes them.
 * Never on the user's screen, the user's pointer never moves, no real files (guardRun), FakeEngine (no AI usage).
 */
import './lib/forget-dist-on-exit.mjs'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { guardRun } from './lib/safe-run.mjs'

if (process.platform !== 'darwin') {
  console.log('Mac only: Windows has no parked window or pid-aimed mouse events.')
  process.exit(0)
}
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const keep = argv.includes('--keep')
const counterfactual = argv.includes('--counterfactual')
const only = argv.find((a) => a.startsWith('--only='))?.slice(7).split(',') ?? null
const want = (s) => !only || only.includes(s)
const out = mkdtempSync(join(tmpdir(), 'helm-e2e-chrome-'))

const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[k]
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_TEST_PARKED_WINDOW: '1',
  HELM_FAKE_ENGINE: '1',
  HELM_USER_DATA: join(out, 'userData'),
  HELM_ENV_FILE: join(out, 'empty.env'),
  HELM_CHATS_DIR: join(out, 'chats'),
  HELM_WORKTREES_DIR: join(out, 'worktrees'),
  HELM_HOME: join(out, 'Helm'),
  HELM_SKILLS_DIR: join(out, 'skills'),
  HELM_CLAUDE_DIR: join(out, 'claude'),
  HELM_AUTOMATIONS_OS: 'off'
})
guardRun(env, { scratch: out, cwd: root })

const executablePath = dev ? undefined : join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm')
if (executablePath && !existsSync(executablePath)) {
  console.error('No packaged app. Run `npm run package` first (or pass --dev).')
  process.exit(2)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
const record = (step, name, pass, detail = '') => {
  results.push(pass)
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail ? `  -- ${detail}` : ''}`)
}

// The helper from e2e:pointer: real mouse events aimed at one process, the system pointer never involved.
const HELPER = join(root, 'build/computer/Tinihero Computer.app/Contents/MacOS/tinihero-computer')
const helper = spawn(HELPER, [], {
  env: { PATH: '/usr/bin:/bin', HOME: env.HOME, CFFIXED_USER_HOME: env.HOME, HELM_COMPUTER_NO_DISCLAIM: '1', HELM_COMPUTER_NO_ACTIVATE: '1', HELM_COMPUTER_NO_WARP: '1' },
  stdio: ['pipe', 'pipe', 'ignore']
})
const seen = new Map()
let ready
const helperReady = new Promise((r) => (ready = r))
createInterface({ input: helper.stdout }).on('line', (l) => {
  try {
    const o = JSON.parse(l)
    if (o.event === 'ready') ready()
    if (o.id) seen.get(o.id)?.(o)
  } catch {
    /* not ours */
  }
})
let nextId = 1
function call(cmd, args) {
  const id = nextId++
  helper.stdin.write(`${JSON.stringify({ id, cmd, ...args })}\n`)
  return new Promise((done, fail) => {
    const t = setTimeout(() => fail(new Error(`helper ${cmd} timed out`)), 15_000)
    seen.set(id, (o) => (clearTimeout(t), o.ok ? done(o.result) : fail(new Error(JSON.stringify(o).slice(0, 200)))))
  })
}

const app = await _electron.launch({ ...(executablePath ? { executablePath, args: [] } : { args: [root] }), env, cwd: root, timeout: 60_000 })
const pid = app.process().pid
const page = await app.firstWindow()
page.setDefaultTimeout(15_000)
page.on('pageerror', (e) => console.log('PAGE ERROR:', e.message))

/** Where a point of the page is on the (virtual) desktop. */
const contentOrigin = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getContentBounds())

/** One real click at a page point. Returns how many mousedowns the page saw: 0 = macOS kept the press for itself. */
async function realClickAt(x, y) {
  const b = await contentOrigin()
  await page.evaluate(() => ((window.__downs = 0), undefined))
  const r = await call('act', { app: String(pid), settle_ms: 40, actions: [{ do: 'click', x: b.x + x, y: b.y + y }] })
  if (r.failed) throw new Error(`click failed: ${JSON.stringify(r.failed)}`)
  await sleep(350) // the sidebar's 200 ms slide, React, the drag region update
  return page.evaluate(() => window.__downs)
}
async function realClick(locator) {
  const box = await locator.boundingBox()
  if (!box) throw new Error('nothing to click')
  return realClickAt(box.x + box.width / 2, box.y + box.height / 2)
}
const btn = (name) => page.getByRole('button', { name, exact: true })
const focusedChat = () => page.locator('[data-pane-focused]').getAttribute('data-pane-chat')
const openChats = () => page.locator('[data-pane]').evaluateAll((els) => els.map((e) => e.getAttribute('data-pane-chat')))
const row = (id) => page.locator(`[data-chat-row="${id}"]`)
const composer = page.locator('[data-pane-focused] textarea[aria-label="Message"]')

async function send(text) {
  await composer.fill(text)
  await composer.press('Enter')
  const r = page.locator(`[data-chat-row]:has-text("${text.slice(0, 18)}")`).first()
  await r.waitFor()
  const id = await r.getAttribute('data-chat-row')
  await page.locator(`[data-pane-chat="${id}"] [data-send-icon="send"]`).waitFor({ timeout: 30_000 })
  return id
}

let crashed = false
try {
  await helperReady
  await composer.waitFor()
  await sleep(800) // the window server and the compositor learn about the window
  await page.evaluate(() => {
    window.__downs = 0
    window.addEventListener('mousedown', () => (window.__downs += 1), true)
  })
  const b = await contentOrigin()
  console.log(`window parked at ${b.x},${b.y} (${b.width}x${b.height}), visible: ${await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())}`)
  if (counterfactual) {
    await btn('Hide sidebar').evaluate((el) => el.parentElement.parentElement.append(el.parentElement))
    await sleep(300)
    console.log('COUNTERFACTUAL: the buttons now come after the sidebar in the page')
  }

  const a = await send('alpha hello there')
  await page.keyboard.press('Meta+n')
  await page.locator('[data-pane-chat=""] textarea[aria-label="Message"]').waitFor()
  const bravo = await send('bravo hello there')
  await page.keyboard.press('Meta+n')
  await page.locator('[data-pane-chat=""] textarea[aria-label="Message"]').waitFor()
  const c = await send('charlie hello there')

  if (want('c')) {
    const downs = await realClick(row(bravo))
    record('c', 'control: a real click on a sidebar row reaches the page and opens the chat', downs === 1 && (await focusedChat()) === bravo, `downs ${downs}`)
    await realClick(row(c))
  }

  if (want('s')) {
    const downs = await realClick(btn('Hide sidebar'))
    record('s', 'Hide sidebar (sidebar open) hides it', downs === 1 && (await btn('Show sidebar').count()) === 1, `downs ${downs}`)
    if ((await btn('Show sidebar').count()) === 0) await btn('Hide sidebar').click() // Chromium's own click, so the next check still starts closed
    const shown = await realClick(btn('Show sidebar'))
    record('s', 'Show sidebar (sidebar closed, over the top bar) shows it', shown === 1 && (await btn('Hide sidebar').count()) === 1, `downs ${shown}`)
    if ((await btn('Hide sidebar').count()) === 0) await btn('Show sidebar').click()
  }

  /** Real click on Back/Forward; if macOS ate it, move on with Chromium's own click so later steps stay meaningful. */
  async function nav(name) {
    const before = await focusedChat()
    const downs = await realClick(btn(name))
    const moved = (await focusedChat()) !== before
    if (!moved && downs === 0) await btn(name).click()
    return { downs, moved }
  }

  if (want('n')) {
    await row(c).click()
    await sleep(100)
    let r = await nav('Back')
    record('n', 'Back goes to the chat opened before', r.downs === 1 && (await focusedChat()) !== c, JSON.stringify(r))
    r = await nav('Forward')
    record('n', 'Forward comes back', r.downs === 1 && (await focusedChat()) === c, JSON.stringify(r))
    r = await nav('Back')
    await sleep(50)
    r = await nav('Forward')
    record('n', 'Back and Forward again', r.downs === 1 && (await focusedChat()) === c, JSON.stringify(r))
  }

  if (want('f')) {
    await row(bravo).click()
    await row(c).click()
    await page.locator('[data-sidebar-nav] button', { hasText: 'Automations' }).first().click()
    await composer.waitFor({ state: 'detached' })
    const downs = await realClick(btn('Back'))
    if (downs === 0) await btn('Back').click()
    await composer.waitFor({ timeout: 2000 }).catch(() => {})
    record('f', 'Back on a feature page leaves it and opens the chat', downs === 1 && (await composer.count()) === 1 && (await focusedChat()) === bravo, `downs ${downs}, chat ${await focusedChat().catch(() => 'none')}`)
  }

  if (want('o')) {
    await row(c).click()
    await page.keyboard.press('Meta+,')
    await page.locator('[data-settings-nav], aside nav').first().waitFor()
    await sleep(200)
    const downs = await realClick(btn('Back'))
    if (downs === 0) await btn('Back').click()
    await composer.waitFor({ timeout: 2000 }).catch(() => {})
    record('o', 'Back in Settings leaves it and opens the chat', downs === 1 && (await composer.count()) === 1, `downs ${downs}`)
  }

  if (want('p')) {
    await row(c).click()
    await page.keyboard.press('Meta+d')
    await page.locator('[data-chat-area][data-pane-count="2"]').waitFor()
    await row(a).click()
    await sleep(150)
    record('p', 'split: two chats open, the new one focused', (await focusedChat()) === a && (await openChats()).includes(c), JSON.stringify(await openChats()))
    let r = await nav('Back')
    record('p', 'split: Back to a chat already open in the other pane focuses that pane, opens nothing twice', r.downs === 1 && (await focusedChat()) === c && new Set(await openChats()).size === 2, JSON.stringify({ ...r, open: await openChats() }))
    r = await nav('Forward')
    record('p', 'split: Forward focuses the first chat again', r.downs === 1 && (await focusedChat()) === a, JSON.stringify(r))
    r = await nav('Back')
    r = await nav('Back')
    const open = await openChats()
    record('p', 'split: Back to a chat in no pane opens it in the focused pane', r.downs === 1 && open.includes(await focusedChat()) && (await focusedChat()) !== c && (await focusedChat()) !== a, JSON.stringify({ ...r, open }))
  }

  if (want('d')) {
    // Empty title-bar strip, right of the buttons: still the window's drag area, so macOS keeps the press and the page sees nothing.
    const hide = await btn('Hide sidebar').count()
    if (!hide) await btn('Show sidebar').click()
    await sleep(300)
    const f = await btn('Forward').boundingBox()
    const downs = await realClickAt(f.x + f.width + 30, 20)
    record('d', 'the empty strip next to the buttons still drags the window', downs === 0, `downs ${downs}`)
  }
} catch (e) {
  crashed = true
  console.log('CRASH:', e?.stack ?? e)
} finally {
  await app.close().catch(() => {})
  try {
    process.kill(pid, 0)
    process.kill(pid, 'SIGKILL')
  } catch {
    /* gone */
  }
  helper.kill('SIGKILL')
  if (!keep) rmSync(out, { recursive: true, force: true })
}
const pass = results.filter(Boolean).length
console.log(`${pass}/${results.length} passed`)
process.exitCode = crashed || pass !== results.length || results.length === 0 ? 1 : 0
setTimeout(() => process.exit(), 50)
