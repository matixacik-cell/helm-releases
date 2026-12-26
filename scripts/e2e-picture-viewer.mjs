#!/usr/bin/env node
/**
 * Hidden end-to-end check of the in-app picture viewer on the REAL app, FakeEngine (no AI
 * usage), scratch profile, a seeded chat whose pictures are scratch PNG files made here:
 *
 *   npm run package && node scripts/safe-run.mjs node scripts/e2e-picture-viewer.mjs
 *   npm run build && node scripts/safe-run.mjs node scripts/e2e-picture-viewer.mjs --dev [--theme=light] [--no-shots] [--shots=<dir>]
 *
 * Opens the viewer from a generated picture and from an attached one, steps with the arrow
 * keys and buttons ("2 / 3"), zooms (+, pinch, double-click), drags a zoomed picture, Copy
 * picture (a test clipboard: the user's real one is never touched), Save as (the save sheet is
 * answered by HELM_TEST_SAVE_AS), Show in Finder (recorded, never opened), focus stays inside,
 * Esc closes and focus goes back to the picture, a click outside closes, Esc never reaches the chat.
 * Never on screen (HELM_HIDDEN), never the user's real profile.
 */
import './lib/forget-dist-on-exit.mjs'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32, deflateSync } from 'node:zlib'
import { _electron } from './lib/hidden-app.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const shots = !argv.includes('--no-shots')
const theme = arg('theme') ?? 'dark'
const out = mkdtempSync(join(tmpdir(), 'helm-e2e-pictures-'))
const shotDir = arg('shots') ?? join(root, 'test-output', 'screenshots', 'picture-viewer')
if (shots) mkdirSync(shotDir, { recursive: true })
const SIZES = [[2560, 1440], [1440, 900], [1000, 700]]

/* ------------------------------------------------------------ scratch pictures */
/** A real PNG: flat bands of colour plus a block, so a zoom or a pan is visible. */
function png(w, h, paint) {
  const raw = Buffer.alloc((w * 3 + 1) * h)
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0
    for (let x = 0; x < w; x++) {
      const [r, g, b] = paint(x, y)
      const i = y * (w * 3 + 1) + 1 + x * 3
      raw[i] = r
      raw[i + 1] = g
      raw[i + 2] = b
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const td = Buffer.concat([Buffer.from(type), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(td) >>> 0)
    return Buffer.concat([len, td, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}
const pics = join(out, 'pictures')
mkdirSync(join(pics, 'generated_images'), { recursive: true })
mkdirSync(join(pics, 'attachments'), { recursive: true })
const ATTACHED = join(pics, 'attachments', 'Pasted image 14.02.11.png')
const BOAT = join(pics, 'generated_images', 'boat.png')
const SUNSET = join(pics, 'generated_images', 'boat-sunset.png')
writeFileSync(ATTACHED, png(1600, 1000, (x, y) => (y < 120 ? [27, 29, 28] : x > 900 && x < 1500 && y > 200 && y < 800 ? [192, 83, 63] : [246, 244, 239])))
writeFileSync(BOAT, png(1024, 1024, (x, y) => (Math.abs(x - 512) < 300 - (y - 380) && y > 380 && y < 600 ? [222, 38, 38] : y > 640 ? [28, 120, 220] : [26, 158, 247])))
writeFileSync(SUNSET, png(1536, 1024, (x, y) => (y > 640 ? [190, 92, 60] : [242, 160, 110])))
const SAVED = join(out, 'saved', 'my boat.png')
mkdirSync(dirname(SAVED), { recursive: true })

const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[k]
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_SCALE: '1',
  HELM_FAKE_ENGINE: '1',
  HELM_USER_DATA: env.HELM_USER_DATA || join(out, 'userData'),
  HELM_ENV_FILE: join(out, 'empty.env'),
  HELM_CHATS_DIR: join(out, 'chats'),
  HELM_HOME: join(out, 'Helm'),
  HELM_SKILLS_DIR: join(out, 'skills'),
  HELM_CLAUDE_DIR: join(out, 'claude'),
  HELM_WORKTREES_DIR: join(out, 'worktrees'),
  HELM_AUTOMATIONS_OS: 'off',
  HELM_UPDATE_DELAY_MS: '600000000',
  HELM_TEST_SAVE_AS: SAVED
})
writeFileSync(env.HELM_ENV_FILE, '')
const executablePath = dev ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
if (executablePath && !existsSync(executablePath)) {
  console.error('No packaged app. Run `npm run package` first (or pass --dev).')
  process.exit(2)
}

/* ------------------------------------------------------------ the seeded chat */
const NOW = Date.now()
const chat = {
  id: 'c_pics',
  projectId: null,
  dir: join(out, 'chats', 'boat-pictures'),
  title: 'Paper boat pictures',
  brain: 'claude',
  access: 'full',
  timeline: [
    { kind: 'user', id: 'u1', text: 'This is my site. Draw me a red paper boat that fits its style.', attachments: [ATTACHED], at: NOW - 240_000 },
    { kind: 'generated-image', id: 'g1', path: BOAT },
    { kind: 'text', id: 't1', text: 'Here it is: a red paper boat on calm water.', done: true },
    { kind: 'user', id: 'u2', text: 'Now one at sunset.', at: NOW - 120_000 },
    { kind: 'generated-image', id: 'g2', path: SUNSET },
    { kind: 'text', id: 't2', text: 'Same boat, warmer light.', done: true }
  ],
  running: false,
  needsYou: false,
  createdAt: NOW - 240_000,
  updatedAt: NOW
}
const seed = JSON.stringify({ projects: [], chats: { c_pics: chat }, draft: { brain: 'claude', access: 'full' }, activeProjectId: null, helpers: {} })

const app = await _electron.launch({ ...(executablePath ? { executablePath, args: [] } : { args: [root] }), env, cwd: root, timeout: 60_000 })
const page = await app.firstWindow()
page.setDefaultTimeout(15_000)

const results = []
const record = (step, name, pass, detail = '') => {
  results.push({ step, name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail ? `  -- ${detail}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (fn, ms = 4000) => {
  const start = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() - start > ms) return v
    await sleep(40)
  }
}
async function shot(name) {
  if (!shots) return
  for (const [w, h] of SIZES) {
    await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [w, h])
    await sleep(500)
    const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
    writeFileSync(join(shotDir, `${name}-${w}x${h}${theme === 'dark' ? '' : `--${theme}`}.png`), Buffer.from(b64, 'base64'))
  }
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), SIZES[1])
  await sleep(300)
}

const viewer = () => page.locator('[data-picture-viewer]')
const open = async () => (await viewer().count()) > 0
const counter = async () => ((await page.locator('[data-picture-counter]').textContent().catch(() => '')) ?? '').trim()
const name = async () => ((await page.locator('[data-picture-name]').textContent().catch(() => '')) ?? '').trim()
const zoom = async () => Number((await viewer().getAttribute('data-picture-zoom')) ?? '0')
const transform = () => page.locator('[data-picture-image]').evaluate((el) => el.style.transform)
const focusInside = () => page.evaluate(() => !!document.activeElement?.closest('[data-picture-viewer]'))
const sink = () => app.evaluate(() => ({ pictures: [...globalThis.__helmTest.testSink.pictures], revealed: [...globalThis.__helmTest.testSink.revealed] }))
const settled = () => until(async () => (await viewer().getAttribute('data-picture-full').catch(() => null)) === 'yes', 6000)
const closed = () => until(async () => !(await open()), 3000)

try {
  await page.locator('textarea[aria-label="Message"]').waitFor()
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), SIZES[1])
  await page.evaluate(async (theme) => {
    const s = await window.helm.settings.get()
    await window.helm.settings.save({ ...s, appearance: { ...s.appearance, theme }, profile: { ...s.profile, onboarded: true } })
  }, theme)
  await page.evaluate((s) => localStorage.setItem('helm.state.v1', s), seed)
  await page.reload()
  await page.locator('textarea[aria-label="Message"]').waitFor()
  await page.locator('[title="Paper boat pictures"]').first().click()
  await page.locator('[data-generated-image="shown"]').first().waitFor()
  await page.locator('[data-attachment-image] img').first().waitFor()
  await sleep(300)
  await shot('picture-viewer-chat')

  // ------------------------------------------------------------ open from a generated picture
  const boatThumb = page.locator('[data-picture-key="gen:g1"]')
  await boatThumb.click()
  await viewer().waitFor({ timeout: 3000 })
  await settled()
  record('open', 'clicking a generated picture opens the viewer inside Tinihero', await open())
  record('open', 'it shows where it is in the chat: "2 / 3" and the file name', (await counter()) === '2 / 3' && (await name()) === 'boat.png', `${await counter()} ${await name()}`)
  record('open', 'the full picture loaded (not the chat thumbnail)', (await viewer().getAttribute('data-picture-full')) === 'yes' && (await page.locator('[data-picture-image]').evaluate((el) => el.naturalWidth)) === 1024)
  record('open', 'focus moved into the viewer', await focusInside())
  await sleep(400)
  await shot('picture-viewer')

  // ------------------------------------------------------------ arrows
  await page.keyboard.press('ArrowRight')
  await settled()
  record('arrows', '→ goes to the next picture: "3 / 3"', (await counter()) === '3 / 3' && (await name()) === 'boat-sunset.png', await counter())
  record('arrows', 'the last picture has no Next', await page.locator('[data-viewer-action="next"]').isDisabled())
  await page.keyboard.press('ArrowRight')
  record('arrows', 'no wrap-around at the end', (await counter()) === '3 / 3')
  await page.locator('[data-viewer-action="prev"]').click()
  await page.keyboard.press('ArrowLeft')
  await settled()
  record('arrows', 'the Previous button and ← walk back to the user\'s attached picture "1 / 3"', (await counter()) === '1 / 3' && (await name()) === 'Pasted image 14.02.11.png', `${await counter()} ${await name()}`)
  await page.keyboard.press('ArrowRight')
  await settled()

  // ------------------------------------------------------------ zoom + pan
  await page.keyboard.press('+')
  await until(async () => (await zoom()) > 1.4)
  record('zoom', '+ zooms in', (await zoom()) > 1.4, `zoom ${await zoom()}`)
  await page.keyboard.press('0')
  await until(async () => (await zoom()) === 1)
  record('zoom', '0 fits it back', (await zoom()) === 1)
  const box = await page.locator('[data-picture-image]').boundingBox()
  const cx = box.x + box.width * 0.3
  const cy = box.y + box.height * 0.4
  await page.mouse.move(cx, cy)
  await page.keyboard.down('Control')
  for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -40)
  await page.keyboard.up('Control')
  await until(async () => (await zoom()) > 1.5)
  record('zoom', 'a pinch (ctrl + wheel) zooms in around the pointer', (await zoom()) > 1.5 && /translate\((?!0px, 0px)/.test(await transform()), `zoom ${await zoom()}, ${await transform()}`)
  const t1 = await transform()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2 + 60, { steps: 6 })
  await page.mouse.up()
  await sleep(120)
  record('zoom', 'dragging moves a zoomed picture', (await transform()) !== t1 && (await open()), `${t1} -> ${await transform()}`)
  await shot('picture-viewer-zoom')
  // The zoomed picture is far bigger than the window: double-click the middle of what is on screen.
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2)
  await until(async () => (await zoom()) === 1)
  record('zoom', 'double-click on a zoomed picture fits it again', (await zoom()) === 1)
  await page.locator('[data-picture-image]').dblclick()
  await until(async () => (await zoom()) > 1)
  record('zoom', 'double-click at fit zooms in', (await zoom()) > 1, `zoom ${await zoom()}`)
  await page.locator('[data-viewer-action="fit"]').click()
  await until(async () => (await zoom()) === 1)

  // ------------------------------------------------------------ actions
  await page.locator('[data-viewer-action="copy"]').click()
  // The button says Copied for 1.5 s: look right away.
  const said = await until(async () => (await page.locator('[data-viewer-action="copy"]').getAttribute('aria-label')) === 'Copied', 1200)
  const copied = await until(async () => (await sink()).pictures.includes(BOAT))
  record('copy', 'Copy picture puts the picture on the (test) clipboard', !!copied, JSON.stringify((await sink()).pictures))
  record('copy', 'the button says Copied', !!said)
  await page.keyboard.press(`${process.platform === 'darwin' ? 'Meta' : 'Control'}+c`)
  record('copy', '⌘C copies it too', await until(async () => (await sink()).pictures.filter((p) => p === BOAT).length === 2))

  await page.locator('[data-viewer-action="save"]').click()
  const saved = await until(async () => existsSync(SAVED))
  record('save', 'Save as writes the very same file where the user chose', !!saved && readFileSync(SAVED).equals(readFileSync(BOAT)))
  record('save', 'it says where it went', /Saved as my boat\.png/.test((await page.locator('[data-picture-notice]').textContent().catch(() => '')) ?? ''))

  await page.locator('[data-viewer-action="reveal"]').click()
  record('reveal', 'Show in Finder points at the file (recorded, never opened)', !!(await until(async () => (await sink()).revealed.includes(BOAT))))

  // ------------------------------------------------------------ keyboard + close
  for (let i = 0; i < 12; i++) await page.keyboard.press('Tab')
  record('a11y', 'Tab never leaves the viewer', await focusInside())
  for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+Tab')
  record('a11y', 'Shift+Tab never leaves it either', await focusInside())
  record('a11y', 'it is a labelled modal dialog', (await viewer().getAttribute('role')) === 'dialog' && (await viewer().getAttribute('aria-modal')) === 'true')
  await page.locator('textarea[aria-label="Message"]').evaluate((el) => (el.dataset.e2eMark = 'before-esc'))
  await page.keyboard.press('Escape')
  record('close', 'Esc closes it', !!(await closed()))
  await sleep(150)
  record('close', 'focus goes back to the picture the user was looking at', await page.evaluate(() => document.activeElement?.getAttribute('data-picture-key') === 'gen:g1'))
  record('close', 'the chat is still open and untouched', (await page.locator('[data-picture-key="gen:g2"]').count()) === 1 && (await page.locator('textarea[aria-label="Message"]').getAttribute('data-e2e-mark')) === 'before-esc')

  // ------------------------------------------------------------ open from the user's attached picture
  await page.locator('[data-picture-key^="att:u1:"]').click()
  await viewer().waitFor({ timeout: 3000 })
  await settled()
  record('attached', 'clicking the user\'s attached picture opens it at "1 / 3"', (await counter()) === '1 / 3' && (await name()) === 'Pasted image 14.02.11.png')
  record('attached', 'the first picture has no Previous', await page.locator('[data-viewer-action="prev"]').isDisabled())
  await sleep(400)
  await shot('picture-viewer-attached')
  const vp = page.viewportSize() ?? { width: 1440, height: 900 }
  await page.mouse.click(vp.width / 2, vp.height - 6)
  record('attached', 'a click outside the picture closes it', !!(await closed()))

  // ------------------------------------------------------------ Open full size
  await page.locator('[data-generated-image-card]').last().hover()
  await page.locator('[data-generated-image-actions] button[aria-label="Open full size"]').last().click()
  await viewer().waitFor({ timeout: 3000 })
  await settled()
  record('full-size', '"Open full size" opens the viewer too (not a window outside Tinihero)', (await counter()) === '3 / 3' && (await sink()).revealed.length === 1)
  await page.locator('[data-viewer-action="close"]').click()
  record('full-size', 'the X closes it', !!(await closed()))
} catch (err) {
  record('crash', String(err?.stack ?? err).split('\n').slice(0, 4).join(' | '), false)
} finally {
  await app.close().catch(() => undefined)
}

const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} passed${shots ? `, shots in ${shotDir}` : ''}`)
process.exit(failed.length ? 1 : 0)
