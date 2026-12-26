#!/usr/bin/env node
/**
 * Hidden test of dropping files anywhere on a chat, on the real app with the FakeEngine and REAL Chromium file
 * drops (Input.dispatchDragEvent: a real File with a real path), scratch everything:
 *
 *   npm run package && npm run e2e:drop-anywhere
 *   npm run build && node scripts/e2e-drop-anywhere.mjs --dev [--exe=<Helm binary>] [--theme=light] [--no-shots]
 *
 * Steps: the overlay shows over messages and header; a drop on the messages, the header or empty space attaches once;
 * a drop right on the box still attaches once; in a split the pane under the pointer gets it and takes the focus; a
 * sidebar chat gets the split zones and no overlay, a file gets the overlay and no zones; the inbox takes no files.
 * Shots to test-output/screenshots/drop-anywhere/ at 1440x900 and 2560x1440. Never on screen, never the user's real
 * files.
 */
import './lib/forget-dist-on-exit.mjs'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { guardRun } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const shots = !argv.includes('--no-shots')
const theme = arg('theme') ?? 'dark'
const isWin = process.platform === 'win32'
const mod = isWin ? 'Control' : 'Meta'
const out = mkdtempSync(join(tmpdir(), 'helm-e2e-drop-'))
const shotDir = join(root, 'test-output', 'screenshots', 'drop-anywhere')
mkdirSync(shotDir, { recursive: true })

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const file = (name) => {
  const p = join(out, name)
  writeFileSync(p, name.endsWith('.png') ? PNG : 'hello')
  return p
}

const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[k]
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_SCALE: '1',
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

const executablePath = dev ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
if (executablePath && !existsSync(executablePath)) {
  console.error('No packaged app. Pass --exe=<Tinihero binary> or --dev.')
  process.exit(2)
}
const app = await _electron.launch({ ...(executablePath ? { executablePath, args: [] } : { args: [root] }), env, cwd: root, timeout: 60_000 })
const page = await app.firstWindow()
page.setDefaultTimeout(15_000)
page.on('pageerror', (e) => console.log('PAGE ERROR:', e.message))

const results = []
const record = (step, name, pass, detail = '') => {
  results.push({ step, name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail ? `  -- ${detail}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const cdp = await page.context().newCDPSession(page)

const fileData = (path) => ({ items: [], files: [path], dragOperationsMask: 1 })
const chatData = (id) => ({ items: [{ mimeType: 'application/x-helm-chat', data: id }], dragOperationsMask: 16 })
const dragEvent = (type, x, y, data) => cdp.send('Input.dispatchDragEvent', { type, x, y, data })
async function hover(x, y, data) {
  await dragEvent('dragEnter', x, y, data)
  await dragEvent('dragOver', x, y, data)
  await sleep(120)
}
/** On a loaded machine the first paint can take a moment. */
const overlayUp = () => overlay().waitFor({ timeout: 4000 }).catch(() => undefined)
async function dropFile(x, y, path) {
  const data = fileData(path)
  await hover(x, y, data)
  await dragEvent('drop', x, y, data)
  await sleep(250)
}
/** Lets go without dropping: the next dragOver elsewhere clears it, or the page hears the drag went away. */
async function leave(data) {
  await dragEvent('dragCancel', 1, 1, data)
  await sleep(120)
}
const center = async (loc) => {
  const b = await loc.boundingBox()
  return [b.x + b.width / 2, b.y + b.height / 2, b]
}
const tile = (name, scope = '[data-pane-focused]') => page.locator(`${scope} [data-composer] [aria-label="Remove ${name}"]`)
const tiles = (scope = '[data-pane-focused]') => page.locator(`${scope} [data-composer] [data-attachments] > *`).count()
const overlay = () => page.locator('[data-file-drop-overlay]')
const zones = () => page.locator('[data-drop-zone]')
const SIZES = [
  [1440, 900],
  [2560, 1440]
]
async function setSize(w, h) {
  await app.evaluate(({ BrowserWindow }, [cw, ch]) => BrowserWindow.getAllWindows()[0].setContentSize(cw, ch), [w, h])
  await sleep(250)
}
/** A hovered drag at fractions of an element's box, photographed at each size. */
async function shot(name, target, fx, fy, data) {
  if (!shots) return
  for (const [w, h] of SIZES) {
    await setSize(w, h)
    const b = await target().boundingBox()
    await hover(b.x + b.width * fx, b.y + b.height * fy, data)
    await sleep(100)
    await dragEvent('dragOver', b.x + b.width * fx, b.y + b.height * fy, data)
    const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
    writeFileSync(join(shotDir, `${name}-${w}x${h}${theme === 'dark' ? '' : `--${theme}`}.png`), Buffer.from(b64, 'base64'))
    await leave(data)
  }
  await setSize(1440, 900)
}

async function send(text) {
  const ta = page.locator('[data-pane-focused] textarea[aria-label="Message"]')
  await ta.fill(text)
  await ta.press('Enter')
  // Helm names the chat by itself, so it is found by the pane that shows it.
  await page.locator('[data-pane-focused]', { hasText: text }).waitFor()
  const id = await page.locator('[data-pane-focused]').getAttribute('data-pane-chat')
  await page.locator(`[data-chat-row="${id}"]`).waitFor()
  await page.locator(`[data-pane-chat="${id}"] [data-send-icon="send"]`).waitFor({ timeout: 30_000 })
  return id
}

let failed = false
try {
  await page.locator('textarea[aria-label="Message"]').waitFor()
  await page.evaluate((t) => {
    if (t === 'light') document.documentElement.dataset.theme = 'light'
  }, theme)
  await setSize(1440, 900)
  const second = await send('second chat here')
  await page.keyboard.press(`${mod}+n`)
  await page.locator('[data-pane-chat=""] textarea[aria-label="Message"]').waitFor()
  const first = await send('first chat here')

  // ---------------------------------------------------------------- one pane
  const scroller = page.locator('[data-pane-focused] [data-chat-scroller]')
  const [mx, my] = await center(scroller)
  const photo = file('photo.png')
  await hover(mx, my, fileData(photo))
  await overlayUp()
  record('o', 'dragging a file over the messages shows the overlay', (await overlay().count()) === 1 && /Drop to attach/.test((await overlay().textContent()) ?? ''))
  const cover = await overlay().boundingBox()
  const areaBox = await page.locator('[data-file-drop-area]').boundingBox()
  record('o', 'it covers the whole chat, header included', Math.abs(cover.y - areaBox.y) < 2 && Math.abs(cover.height - areaBox.height) < 2, `${Math.round(cover.height)} of ${Math.round(areaBox.height)}`)
  record('o', 'no split zones for a file', (await zones().count()) === 0)
  await setSize(1100, 760)
  await dragEvent('dragOver', mx, 400, fileData(photo))
  const fits = () => {
    const a = document.querySelector('[data-file-drop-area]')?.getBoundingClientRect()
    const o = document.querySelector('[data-file-drop-overlay]')?.getBoundingClientRect()
    return !!a && !!o && Math.abs(a.width - o.width) < 2 && Math.abs(a.height - o.height) < 2
  }
  // A held file sends dragover again and again, like a real drag.
  for (let i = 0; i < 12 && !(await page.evaluate(fits)); i++) {
    await dragEvent('dragOver', mx, 400, fileData(photo))
    await sleep(150)
  }
  record('o', 'the overlay follows the window when it is resized mid-drag', await page.evaluate(fits))
  await setSize(1440, 900)
  await dragEvent('dragOver', mx, my, fileData(photo))
  await page.waitForFunction(fits, null, { timeout: 3000 }).catch(() => undefined)
  await leave(fileData(photo))
  await sleep(1700)
  record('o', 'the overlay goes away when the drag does', (await overlay().count()) === 0)

  await dropFile(mx, my, photo)
  record('m', 'a photo dropped on the messages attaches once', (await tile('photo.png').count()) === 1 && (await tiles()) === 1)
  record('m', 'the overlay is gone after the drop', (await overlay().count()) === 0)
  await page.waitForFunction(() => !!document.querySelector('[data-pane-focused] [data-composer] img'), null, { timeout: 5000 }).catch(() => undefined)
  record('m', 'it is a real picture tile', (await page.locator('[data-pane-focused] [data-composer] img').count()) === 1)
  record('m', 'the message box takes the keyboard, like a drop on the box', await page.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Message'))

  const header = page.locator('header').first()
  const [hx, hy] = await center(header)
  await dropFile(hx, hy, file('header.txt'))
  record('h', 'a file dropped on the header attaches', (await tile('header.txt').count()) === 1 && (await tiles()) === 2)

  const s = await scroller.boundingBox()
  await dropFile(s.x + 6, s.y + s.height - 8, file('empty.txt'))
  record('e', 'a file dropped on empty space attaches', (await tile('empty.txt').count()) === 1 && (await tiles()) === 3)

  const [bx, by] = await center(page.locator('[data-pane-focused] [data-composer]'))
  await dropFile(bx, by, file('box.txt'))
  record('b', 'a drop right on the box still attaches exactly once', (await tile('box.txt').count()) === 1 && (await tiles()) === 4, `${await tiles()} tiles`)
  await dropFile(mx, my, photo)
  record('b', 'the same file twice stays one tile', (await tiles()) === 4)
  await shot('one-pane', () => scroller, 0.5, 0.45, fileData(photo))

  // ---------------------------------------------------------------- split
  await page.locator(`[data-chat-row="${second}"]`).click({ button: 'right' })
  await page.locator('[role="menu"][aria-label="Task options"] [role="menuitem"]', { hasText: 'Open to the side' }).click()
  await page.locator('[data-chat-area][data-pane-count="2"]').waitFor()
  const leftScope = `[data-pane-chat="${first}"]`
  const rightScope = `[data-pane-chat="${second}"]`
  await page.locator(`${leftScope} textarea[aria-label="Message"]`).click()
  await sleep(80)
  record('s', 'the left chat has the focus', (await page.locator('[data-pane-focused]').getAttribute('data-pane-chat')) === first)

  const [rx, ry] = await center(page.locator(`${rightScope} [data-chat-scroller]`))
  await hover(rx, ry, fileData(photo))
  await overlayUp()
  const one = await overlay().getAttribute('data-file-drop-overlay')
  const paneBox = await page.locator(rightScope).boundingBox()
  const lit = await overlay().boundingBox()
  record('s', 'over the right chat only that pane lights up', one === (await page.locator(rightScope).getAttribute('data-pane')) && Math.abs(lit.x - paneBox.x) < 2 && Math.abs(lit.width - paneBox.width) < 2)
  await leave(fileData(photo))
  await sleep(1700)

  const leftBefore = await tiles(leftScope)
  await dropFile(rx, ry, file('right.txt'))
  record('s', 'the pane under the pointer gets the file', (await tile('right.txt', rightScope).count()) === 1 && (await tiles(leftScope)) === leftBefore)
  record('s', 'and takes the focus', (await page.locator('[data-pane-focused]').getAttribute('data-pane-chat')) === second)

  const rightHeader = page.locator(`${rightScope} [data-pane-header]`)
  const [phx, phy] = await center(rightHeader)
  await dropFile(phx, phy, file('righthead.txt'))
  record('s', "a pane's own header works too", (await tile('righthead.txt', rightScope).count()) === 1)

  const [lx, ly] = await center(page.locator(`${leftScope} [data-chat-scroller]`))
  await dropFile(lx, ly, file('left.txt'))
  record('s', 'the left pane gets its own', (await tile('left.txt', leftScope).count()) === 1 && (await tile('left.txt', rightScope).count()) === 0)
  await shot('split', () => page.locator(`${rightScope} [data-chat-scroller]`), 0.5, 0.45, fileData(photo))

  // ---------------------------------------------------------------- no clash with split zones
  await page.keyboard.press(`${mod}+n`)
  await page.locator('[data-pane-chat=""] textarea[aria-label="Message"]').waitFor()
  const third = await send('third chat here')
  await page.locator(`[data-chat-row="${second}"] button`).first().click()
  await sleep(100)
  const [, zy, zb] = await center(page.locator('[data-chat-area]'))
  const zx = zb.x + zb.width * 0.25 // inside a pane: the middle of two panes is the divider
  await hover(zb.x + zb.width * 0.95, zy, chatData(third))
  record('c', 'a sidebar chat gets the split zone, not the overlay', (await zones().count()) === 1 && (await overlay().count()) === 0)
  await page.evaluate(() => window.dispatchEvent(new Event('dragend')))
  await leave(chatData(third))
  await hover(zx, zy, fileData(photo))
  await overlayUp()
  record('c', 'a file gets the overlay, not the split zones', (await overlay().count()) === 1 && (await zones().count()) === 0)
  await leave(fileData(photo))
  await sleep(1700)

  // ---------------------------------------------------------------- nothing to attach to
  await page.getByRole('button', { name: 'Needs you' }).click()
  await sleep(150)
  const [ix, iy] = await center(page.locator('[data-file-drop-area]'))
  await hover(ix, iy, fileData(photo))
  record('i', 'the Needs you page shows no overlay', (await overlay().count()) === 0)
  await leave(fileData(photo))
} catch (e) {
  failed = true
  console.error('FAILED:', e)
}
await app.close().catch(() => undefined)
rmSync(out, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
const bad = results.filter((r) => !r.pass)
console.log(`\n${results.length - bad.length}/${results.length} passed`)
process.exit(failed || bad.length ? 1 : 0)
