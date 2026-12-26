#!/usr/bin/env node
/**
 * Hidden end-to-end test of split view on the real app with the FakeEngine (no AI usage), scratch everything:
 *
 *   npm run package && npm run e2e:split
 *   npm run build && node scripts/e2e-split.mjs --dev
 *   --only=d,m,x,r,f,g,e,s,p,c,z   --keep (leave the scratch folder)
 *
 * Steps: d = ⌘D split + ⌘W back to one; m = the sidebar row's own dragstart (press and move on the real row):
 * a chat not on screen splits in every zone, a chat already on screen says so and only takes the focus;
 * x = drag a sidebar chat to the right edge (hand-built drag data); r = "Open to the side";
 * f = the 4th chat makes a 2x2, a 5th says "Up to 4 chats at once"; g = focus moves (⌘⌥ arrows, clicks, a chat
 * already open is focused, never opened twice); e = dividers (drag, double-click); s = two panes streaming at once;
 * p = four panes streaming: the focused pane does not re-render and typing stays smooth; c = close back to one;
 * t = drafts (type, switch, come back: text, cursor, file, chip; sending clears); z = restart restores the
 * layout and the drafts.
 * Never on screen (HELM_HIDDEN), never the user's real files (guardRun: fresh HOME, scratch profile).
 */
import './lib/forget-dist-on-exit.mjs'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { guardRun } from './lib/safe-run.mjs'
import { failurePicture } from './lib/failure-picture.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const only = arg('only')?.split(',') ?? null
const want = (s) => !only || only.includes(s)
const isWin = process.platform === 'win32'
const mod = isWin ? 'Control' : 'Meta'
const out = mkdtempSync(join(tmpdir(), 'helm-e2e-split-'))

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
  HELM_AUTOMATIONS_OS: 'off',
  HELM_TEST_FILES: join(out, 'note.txt')
})
writeFileSync(join(out, 'note.txt'), 'hello')
guardRun(env, { scratch: out, cwd: root })

const executablePath = dev ? undefined : arg('exe') ?? (isWin ? undefined : join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
if (executablePath && !existsSync(executablePath)) {
  console.error('No packaged app. Run `npm run package` first (or pass --dev).')
  process.exit(2)
}

const launch = () => _electron.launch({ frameRate: 60, ...(executablePath ? { executablePath, args: [] } : { args: [root] }), env, cwd: root, timeout: 60_000 })
let app = await launch()
let page = await app.firstWindow()
page.setDefaultTimeout(15_000)
const watch = (p) => p.on('pageerror', (e) => console.log('PAGE ERROR:', e.message))
watch(page)

const results = []
const record = (step, name, pass, detail = '') => {
  results.push({ step, name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail ? `  -- ${detail}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const paneCount = async () => Number(await page.locator('[data-chat-area]').getAttribute('data-pane-count'))
const waitPanes = (n) => page.locator(`[data-chat-area][data-pane-count="${n}"]`).waitFor()
const focusedChat = () => page.locator('[data-pane-focused]').getAttribute('data-pane-chat')
const openChats = () => page.locator('[data-pane]').evaluateAll((els) => els.map((e) => e.getAttribute('data-pane-chat')))
const toast = async () => (await page.locator('[data-toast="shown"]').textContent().catch(() => '')) ?? ''
const box = async (chatId) => page.locator(`[data-pane-chat="${chatId}"]`).boundingBox()

/** A message in the focused pane; returns the chat's id once its reply is done. */
async function send(text) {
  const ta = page.locator('[data-pane-focused] textarea[aria-label="Message"]')
  await ta.fill(text)
  await ta.press('Enter')
  // Helm names the chat by itself, so it is found by the pane that shows it.
  await page.locator('[data-pane-focused]', { hasText: text }).waitFor()
  const id = await focusedChat()
  await page.locator(`[data-chat-row="${id}"]`).waitFor()
  return id
}
const idle = (id) => page.locator(`[data-pane-chat="${id}"] [data-send-icon="send"]`).waitFor({ timeout: 30_000 })
const row = (id) => page.locator(`[data-chat-row="${id}"]`)

const cdp = await page.context().newCDPSession(page)
/** Chromium's own drag events, carrying a chat from the sidebar. */
async function dragChatTo(chatId, x, y, drop = true) {
  const data = { items: [{ mimeType: 'application/x-helm-chat', data: chatId }], dragOperationsMask: 16 }
  await cdp.send('Input.dispatchDragEvent', { type: 'dragEnter', x, y, data })
  await cdp.send('Input.dispatchDragEvent', { type: 'dragOver', x, y, data })
  await sleep(60)
  if (drop) await cdp.send('Input.dispatchDragEvent', { type: 'drop', x, y, data })
  await sleep(120)
}

/**
 * A drag the way a mouse starts it: press and move on the real sidebar row, so Chromium runs the row's own
 * dragstart (Input.setInterceptDrags hands back the data it set), then enter, over and drop at real coordinates.
 * Closest hidden path there is. Still not the OS drag session: macOS's NSDraggingSession, the drag image and the
 * operation it negotiates are skipped, because an offscreen window has no native drag.
 */
async function mouseDrag(chatId, x, y, drop = true) {
  const r = await row(chatId).boundingBox()
  const sx = r.x + 40
  const sy = r.y + r.height / 2
  const mouse = (type, px, py) => cdp.send('Input.dispatchMouseEvent', { type, x: px, y: py, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 })
  await cdp.send('Input.setInterceptDrags', { enabled: true })
  try {
    const intercepted = new Promise((res) => cdp.once('Input.dragIntercepted', (e) => res(e.data)))
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: sx, y: sy })
    await mouse('mousePressed', sx, sy)
    for (let i = 1; i <= 6; i++) await mouse('mouseMoved', sx + i * 4, sy)
    const data = await Promise.race([intercepted, sleep(3000).then(() => null)])
    if (!data) {
      await mouse('mouseReleased', sx + 24, sy)
      return { data: null }
    }
    await cdp.send('Input.dispatchDragEvent', { type: 'dragEnter', x, y, data })
    await cdp.send('Input.dispatchDragEvent', { type: 'dragOver', x, y, data })
    await sleep(60)
    const preview = page.locator('[data-drop-zone]')
    const shown = (await preview.count()) === 1
    const result = {
      data,
      zone: shown ? await preview.getAttribute('data-drop-zone') : null,
      blocked: shown && (await preview.getAttribute('data-drop-blocked')) !== null,
      note: shown ? await preview.locator('span').textContent() : null
    }
    if (drop) await cdp.send('Input.dispatchDragEvent', { type: 'drop', x, y, data })
    else await cdp.send('Input.dispatchDragEvent', { type: 'dragCancel', x, y, data })
    await mouse('mouseReleased', x, y)
    await sleep(160)
    return result
  } finally {
    await cdp.send('Input.setInterceptDrags', { enabled: false })
  }
}

let failed = false
const ids = {}
try {
  await page.getByLabel('Message').waitFor()
  // Four finished chats in the sidebar, and one on screen.
  for (const name of ['alpha', 'bravo', 'charlie', 'delta', 'echo']) {
    ids[name] = await send(`${name} hello there`)
    await idle(ids[name])
    await page.keyboard.press(`${mod}+n`)
    await page.locator('[data-pane-chat=""] textarea[aria-label="Message"]').waitFor()
  }
  await row(ids.alpha).locator('button').first().click()
  await page.locator(`[data-pane-chat="${ids.alpha}"]`).waitFor()
  record('setup', 'five chats made, one open in a single pane', (await paneCount()) === 1)

  if (want('d')) {
    await page.keyboard.press(`${mod}+d`)
    await waitPanes(2)
    const chats = await openChats()
    record('d', '⌘D splits to the right with a New Task', chats.includes(ids.alpha) && chats.includes(''), chats.join(','))
    record('d', 'the new pane has the focus and its message box the keyboard', (await focusedChat()) === '' && (await page.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Message' && !!document.activeElement.closest('[data-pane-focused]'))))
    record('d', 'each pane has its header with a model chip', (await page.locator('[data-pane-header]').count()) === 2 && (await page.locator('[data-pane-model]').count()) === 2)
    record('d', 'the focused pane alone has the accent hairline', (await page.locator('[data-pane-accent]').count()) === 1)
    await page.keyboard.press(`${mod}+Shift+d`)
    await waitPanes(3)
    const a = await page.locator('[data-pane-focused]').boundingBox()
    record('d', '⇧⌘D splits downward', a.y > 100, `y=${Math.round(a.y)}`)
    await page.keyboard.press(`${mod}+w`)
    await waitPanes(2)
    record('d', '⌘W closes one pane, the window stays', await page.evaluate(() => document.visibilityState !== undefined))
    await page.keyboard.press(`${mod}+w`)
    await waitPanes(1)
    record('d', 'closing the last split: back to one pane, the normal top bar', (await page.locator('[data-pane-header]').count()) === 0 && (await openChats())[0] === ids.alpha)
  }

  const area = () => page.locator('[data-chat-area]').boundingBox()

  if (want('m')) {
    const oneChat = async (id) => {
      while ((await paneCount()) > 1) await page.keyboard.press(`${mod}+w`), await sleep(60)
      await row(id).locator('button').first().click()
      await page.locator(`[data-pane-focused][data-pane-chat="${id}"]`).waitFor()
      await sleep(60)
    }
    const at = async (fx, fy, paneChat) => {
      const b = paneChat === undefined ? await area() : await box(paneChat)
      return [b.x + b.width * fx, b.y + b.height * fy]
    }
    const has = (id, text) => page.locator(`[data-pane-chat="${id}"] [data-chat-scroller]`).evaluate((e, t) => e.textContent.includes(t), text)
    const ZONES = { left: [0.04, 0.5], right: [0.96, 0.5], top: [0.5, 0.04], bottom: [0.5, 0.96] }

    await oneChat(ids.alpha)
    const first = await mouseDrag(ids.bravo, ...(await at(...ZONES.right)))
    record('m', "the row's own dragstart carries the chat", first.data?.items?.[0]?.mimeType === 'application/x-helm-chat' && first.data?.items?.[0]?.data === ids.bravo, JSON.stringify(first.data?.items ?? null))
    record('m', 'a chat not on screen: the preview offers the split', first.zone === 'right' && !first.blocked && first.note === 'Open on the right', `${first.zone} ${first.note}`)
    await waitPanes(2)
    record('m', 'letting go splits the screen, the dragged chat has the focus', (await openChats()).includes(ids.alpha) && (await focusedChat()) === ids.bravo)
    record('m', 'the new pane shows the chat with its messages', await has(ids.bravo, 'bravo hello there'))

    for (const [zone, p] of Object.entries(ZONES)) {
      await oneChat(ids.alpha)
      const d = await mouseDrag(ids.charlie, ...(await at(...p)))
      await waitPanes(2)
      const a = await box(ids.alpha)
      const c = await box(ids.charlie)
      const placed = zone === 'left' ? c.x < a.x : zone === 'right' ? c.x > a.x : zone === 'top' ? c.y < a.y : c.y > a.y
      record('m', `dropped on the ${zone}: it opens there`, d.zone === zone && !d.blocked && placed, `${d.zone} ${d.note}`)
    }
    await oneChat(ids.alpha)
    const mid = await mouseDrag(ids.bravo, ...(await at(0.5, 0.5)))
    await page.locator(`[data-pane-focused][data-pane-chat="${ids.bravo}"]`).waitFor()
    record('m', 'dropped in the middle: it replaces the open chat', mid.zone === 'center' && mid.note === 'Open here' && (await paneCount()) === 1)

    await oneChat(ids.alpha)
    await mouseDrag(ids.bravo, ...(await at(...ZONES.right)))
    await waitPanes(2)
    const three = await mouseDrag(ids.charlie, ...(await at(0.5, 0.96, ids.alpha)))
    await waitPanes(3)
    record('m', 'two panes become three', three.zone === 'bottom' && (await openChats()).includes(ids.charlie))
    const four = await mouseDrag(ids.delta, ...(await at(0.96, 0.5, ids.bravo)))
    await waitPanes(4)
    record('m', 'three panes become four', four.zone === 'right' && !four.blocked && (await focusedChat()) === ids.delta)

    await oneChat(ids.alpha)
    await mouseDrag(ids.bravo, ...(await at(...ZONES.right)))
    await waitPanes(2)
    const head = await page.locator(`[data-pane-chat="${ids.alpha}"] [data-pane-header]`).boundingBox()
    await mouseDrag(ids.charlie, head.x + head.width / 2, head.y + head.height / 2)
    await waitPanes(3)
    record('m', 'a drop on a pane header works too', (await openChats()).includes(ids.charlie))

    await oneChat(ids.alpha)
    await page.keyboard.press(`${mod}+n`)
    await page.locator('[data-pane-chat=""] textarea[aria-label="Message"]').waitFor()
    await sleep(80)
    const fromNew = await mouseDrag(ids.bravo, ...(await at(...ZONES.right)))
    await waitPanes(2)
    record('m', 'from the New Task screen it splits as well', fromNew.zone === 'right' && (await openChats()).includes('') && (await focusedChat()) === ids.bravo)

    // The chat already on screen: the preview must not promise a split.
    await oneChat(ids.alpha)
    const edge = await mouseDrag(ids.alpha, ...(await at(...ZONES.right)))
    record('m', 'the open chat at the edge: "Already on screen", neutral', edge.zone === 'right' && edge.blocked && edge.note === 'Already on screen', `${edge.zone} blocked=${edge.blocked} ${edge.note}`)
    record('m', 'letting go keeps one pane and the chat', (await paneCount()) === 1 && (await focusedChat()) === ids.alpha)
    const centre = await mouseDrag(ids.alpha, ...(await at(0.5, 0.5)))
    record('m', 'the open chat in the middle says the same', centre.zone === 'center' && centre.blocked && centre.note === 'Already on screen', `${centre.zone} blocked=${centre.blocked} ${centre.note}`)
    await mouseDrag(ids.bravo, ...(await at(...ZONES.right)))
    await waitPanes(2)
    const other = await mouseDrag(ids.alpha, ...(await at(0.5, 0.96, ids.bravo)))
    record('m', 'in a split, a chat in the other pane says the same', other.blocked && other.note === 'Already on screen', `${other.zone} blocked=${other.blocked} ${other.note}`)
    record('m', 'and letting go moves the focus to it, no new pane', (await paneCount()) === 2 && (await focusedChat()) === ids.alpha)
    const held = await mouseDrag(ids.charlie, ...(await at(0.5, 0.96, ids.bravo)), false)
    record('m', 'a chat not on screen still gets the normal offer', !held.blocked && held.note === 'Open below', `blocked=${held.blocked} ${held.note}`)
    await sleep(100)
    await oneChat(ids.alpha)
  }

  if (want('x')) {
    const a = await area()
    // Over the right edge: the drop zone shows first.
    await dragChatTo(ids.bravo, a.x + a.width * 0.95, a.y + a.height / 2, false)
    record('x', 'dragging a chat over the right edge shows that half as the drop zone', (await page.locator('[data-drop-zone="right"]').count()) === 1)
    await dragChatTo(ids.bravo, a.x + a.width * 0.95, a.y + a.height / 2)
    await waitPanes(2)
    const l = await box(ids.alpha)
    const r = await box(ids.bravo)
    record('x', 'dropping opens it on the right, half and half', l.x < r.x && Math.abs(l.width - r.width) < 3, `${Math.round(l.width)} / ${Math.round(r.width)}`)
    record('x', 'the dragged chat has the focus', (await focusedChat()) === ids.bravo)
    record('x', 'the zones are gone after the drop', (await page.locator('[data-drop-zone]').count()) === 0)
    await dragChatTo(ids.bravo, a.x + a.width * 0.25, a.y + a.height / 2)
    record('x', 'dropping a chat that is already open only focuses it', (await paneCount()) === 2 && (await openChats()).filter((c) => c === ids.bravo).length === 1 && (await focusedChat()) === ids.bravo)
  }

  if (want('r')) {
    await row(ids.charlie).click({ button: 'right' })
    await page.locator('[role="menu"][aria-label="Task options"] [role="menuitem"]', { hasText: 'Open to the side' }).click()
    await waitPanes(3)
    record('r', 'right-click > Open to the side adds a pane', (await openChats()).includes(ids.charlie) && (await focusedChat()) === ids.charlie)
    const rects = await Promise.all([ids.alpha, ids.bravo, ids.charlie].map(box))
    record('r', 'three columns even out at 1440 wide (each at least 360)', rects.every((b) => b.width >= 360), rects.map((b) => Math.round(b.width)).join(' / '))
    await row(ids.alpha).hover()
    await row(ids.alpha).click({ button: 'right' })
    await sleep(150)
    record('r', 'a chat already open has no "Open to the side"', (await page.locator('[role="menu"][aria-label="Task options"] [role="menuitem"]', { hasText: 'Open to the side' }).count()) === 0)
    await page.keyboard.press('Escape')
    await sleep(150)
  }

  if (want('f')) {
    const a = await area()
    await dragChatTo(ids.delta, a.x + a.width * 0.15, a.y + a.height * 0.95)
    await waitPanes(4)
    const b = await Promise.all((await openChats()).map(box))
    const xs = new Set(b.map((r) => Math.round(r.x)))
    const ys = new Set(b.map((r) => Math.round(r.y)))
    record('f', 'four panes make a 2x2', xs.size === 2 && ys.size === 2, `xs ${[...xs]} ys ${[...ys]}`)
    await page.keyboard.press(`${mod}+d`)
    await sleep(150)
    record('f', 'a 5th explains itself', (await toast()).includes('Up to 4 chats at once') && (await paneCount()) === 4, await toast())
    await row(ids.echo).click({ button: 'right' })
    await page.locator('[role="menu"][aria-label="Task options"] [role="menuitem"]', { hasText: 'Open to the side' }).click()
    await sleep(150)
    record('f', 'Open to the side says the same past 4', (await paneCount()) === 4 && (await toast()).includes('Up to 4'))
    const a2 = await area()
    await dragChatTo(ids.echo, a2.x + a2.width * 0.02, a2.y + a2.height * 0.2, false)
    record('f', 'at 4 an edge drop zone says so instead of offering a split', (await page.locator('[data-drop-blocked]').count()) === 1)
    await cdp.send('Input.dispatchDragEvent', { type: 'dragCancel', x: 10, y: 10, data: { items: [], dragOperationsMask: 16 } })
    await page.evaluate(() => window.dispatchEvent(new Event('dragend')))
    await sleep(100)
    record('f', 'the zones go away when the drag ends', (await page.locator('[data-drop-zone]').count()) === 0)
  }

  if (want('g')) {
    const panes = await openChats()
    if (panes.length === 4) {
      const pos = new Map()
      for (const c of panes) pos.set(c, await box(c))
      const at = (dx, dy) => [...pos.entries()].find(([, r]) => (dx ? r.x > 300 + 300 : r.x < 600) && (dy ? r.y > 300 : r.y < 300))[0]
      await page.locator(`[data-pane-chat="${at(0, 0)}"] textarea[aria-label="Message"]`).click()
      record('g', 'clicking a pane focuses it', (await focusedChat()) === at(0, 0))
      await page.keyboard.press(`${mod}+Alt+ArrowRight`)
      await sleep(80)
      record('g', '⌘⌥ right moves the focus', (await focusedChat()) === at(1, 0))
      record('g', 'the message box follows the focus', await page.evaluate(() => !!document.activeElement?.closest('[data-pane-focused]')))
      await page.keyboard.press(`${mod}+Alt+ArrowDown`)
      await sleep(80)
      record('g', '⌘⌥ down moves the focus', (await focusedChat()) === at(1, 1))
      await page.keyboard.press(`${mod}+Alt+ArrowDown`)
      await sleep(80)
      record('g', 'with nothing that way it stays', (await focusedChat()) === at(1, 1))
      await row(at(0, 0)).locator('button').first().click()
      await sleep(80)
      record('g', 'clicking a chat that is already open focuses its pane', (await focusedChat()) === at(0, 0) && (await paneCount()) === 4)
      const before = (await openChats()).slice().sort().join()
      await row(ids.echo).locator('button').first().click()
      await sleep(120)
      const now = await openChats()
      record('g', 'clicking another chat opens it in the focused pane', (await focusedChat()) === ids.echo && now.includes(ids.echo) && now.length === 4, before)
      await page.keyboard.press(`${mod}+i`)
      await sleep(120)
      record('g', '⌘I floats the task monitor over the focused pane', (await page.locator('[data-pane-focused] [data-task-monitor="floating"]').count()) === 1)
      await page.keyboard.press(`${mod}+i`)
      await sleep(350)
    } else record('g', 'skipped (needs the 4-pane step)', true)
  }

  if (want('e')) {
    while ((await paneCount()) > 2) await page.keyboard.press(`${mod}+w`), await sleep(60)
    const panes = (await openChats()).filter(Boolean)
    const [a, b] = await Promise.all(panes.map(box))
    const left = a.x < b.x ? panes[0] : panes[1]
    const right = left === panes[0] ? panes[1] : panes[0]
    const div = page.locator('[data-divider]').first()
    const d = await div.boundingBox()
    const y = d.y + d.height / 2
    await page.mouse.move(d.x + 4, y)
    await page.mouse.down()
    await page.mouse.move(d.x + 4 + 120, y, { steps: 8 })
    await page.mouse.up()
    await sleep(120)
    const grown = await box(left)
    const lessRight = await box(right)
    record('e', 'dragging the divider resizes both panes', Math.abs(grown.width - lessRight.width) > 180, `${Math.round(grown.width)} / ${Math.round(lessRight.width)}`)
    const d2 = await page.locator('[data-divider]').first().boundingBox()
    await page.mouse.move(d2.x + 4, y)
    await page.mouse.down()
    await page.mouse.move(100, y, { steps: 6 })
    await page.mouse.up()
    await sleep(120)
    record('e', 'a pane stops at its minimum width', Math.round((await box(left)).width) >= 359, `${Math.round((await box(left)).width)}`)
    await page.locator('[data-divider]').first().dblclick()
    await sleep(120)
    const l = await box(left)
    const r = await box(right)
    record('e', 'double-click equalises', Math.abs(l.width - r.width) < 3, `${Math.round(l.width)} / ${Math.round(r.width)}`)
  }

  const textLen = (id) => page.locator(`[data-pane-chat="${id}"] [data-chat-scroller]`).evaluate((e) => e.textContent.length)

  if (want('s')) {
    while ((await paneCount()) > 2) await page.keyboard.press(`${mod}+w`), await sleep(60)
    const panes = (await openChats()).filter(Boolean)
    for (const id of panes) {
      await page.locator(`[data-pane-chat="${id}"] textarea[aria-label="Message"]`).fill('please stream a long answer')
      await page.locator(`[data-pane-chat="${id}"] textarea[aria-label="Message"]`).press('Enter')
    }
    await sleep(1200)
    const a = await Promise.all(panes.map(textLen))
    await sleep(800)
    const b = await Promise.all(panes.map(textLen))
    record('s', 'two panes stream at once', a.every((n, i) => b[i] > n + 40), `${a} -> ${b}`)
    for (const id of panes) await page.locator(`[data-pane-chat="${id}"] button[aria-label="Stop"]`).click() // one mouse: one after the other
    await Promise.all(panes.map(idle))
  }

  if (want('p')) {
    // Four panes: the focused one idle, three streaming.
    while ((await paneCount()) > 1) await page.keyboard.press(`${mod}+w`), await sleep(60)
    await row(ids.alpha).locator('button').first().click()
    await sleep(100)
    for (const name of ['bravo', 'charlie', 'delta']) {
      if ((await openChats()).includes(ids[name])) continue
      await row(ids[name]).click({ button: 'right' })
      await page.locator('[role="menu"][aria-label="Task options"] [role="menuitem"]', { hasText: 'Open to the side' }).click()
      await sleep(120)
    }
    await waitPanes(4)
    const streamers = [ids.bravo, ids.charlie, ids.delta]
    for (const id of streamers) {
      await page.locator(`[data-pane-chat="${id}"] textarea[aria-label="Message"]`).fill('please stream a long answer')
      await page.locator(`[data-pane-chat="${id}"] textarea[aria-label="Message"]`).press('Enter')
    }
    await page.locator(`[data-pane-chat="${ids.alpha}"] textarea[aria-label="Message"]`).click()
    await sleep(500)
    const stats = await page.evaluate(() => {
      globalThis.__helmChatRenders = {}
      window.__gaps = []
      window.__long = 0
      let last = performance.now()
      window.__on = true
      const tick = (t) => {
        if (!window.__on) return
        window.__gaps.push(t - last)
        last = t
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
      new PerformanceObserver((l) => (window.__long += l.getEntries().filter((e) => e.duration > 50).length)).observe({ entryTypes: ['longtask'] })
      return true
    })
    void stats
    await page.keyboard.type('typing while three other chats stream their answers', { delay: 35 })
    await sleep(1500)
    const r = await page.evaluate(() => {
      window.__on = false
      const g = window.__gaps.slice(2).sort((a, b) => a - b)
      return { frames: g.length, p50: g[Math.floor(g.length / 2)], p95: g[Math.floor(g.length * 0.95)], max: g[g.length - 1], long: window.__long, renders: globalThis.__helmChatRenders, text: document.activeElement?.value }
    })
    const lensA = await Promise.all(streamers.map(textLen))
    await sleep(500)
    const lensB = await Promise.all(streamers.map(textLen))
    record('p', 'typing went into the focused composer', r.text === 'typing while three other chats stream their answers', r.text ?? '')
    record('p', 'the three others are still streaming', lensA.every((n, i) => lensB[i] > n), `${lensA} -> ${lensB}`)
    // Not zero on the dot: the 30-second brain health check can land inside the window and redraw every pane once.
    record('p', 'the focused pane did not re-render for the others', (r.renders[ids.alpha] ?? 0) <= 2, `focused ${r.renders[ids.alpha] ?? 0}; others ${streamers.map((s) => r.renders[s] ?? 0)}`)
    record('p', 'each streaming pane re-rendered for its own text', streamers.every((s) => (r.renders[s] ?? 0) > 10))
    record('p', 'frames stayed smooth while typing (60 Hz budget: p95 under 34 ms, no gap over 120 ms)', r.p95 < 34 && r.max < 120, `frames ${r.frames}, p50 ${r.p50?.toFixed(1)} ms, p95 ${r.p95?.toFixed(1)} ms, max ${r.max?.toFixed(1)} ms, long tasks ${r.long}`)
    await page.locator('[data-pane-focused] textarea[aria-label="Message"]').fill('')
    for (const id of streamers) await page.locator(`[data-pane-chat="${id}"] button[aria-label="Stop"]`).click().catch(() => undefined)
    await sleep(300)
    await Promise.all(streamers.map(idle))
  }

  if (want('c')) {
    await sleep(100)
    const before = await paneCount()
    await page.locator('[data-pane-focused] [data-pane-close]').click()
    await sleep(120)
    record('c', 'the X closes the pane; its chat stays in the sidebar', (await paneCount()) === before - 1 && (await page.locator('[data-chat-row]').count()) >= 5)
  }

  const box2 = () => page.locator('[data-pane-focused] textarea[aria-label="Message"]')
  const open1 = async (id) => {
    await row(id).locator('button').first().click()
    await page.locator(`[data-pane-focused][data-pane-chat="${id}"]`).waitFor()
    await sleep(60)
  }
  const DRAFT = 'please fix the header on the phone'

  if (want('t')) {
    while ((await paneCount()) > 1) await page.keyboard.press(`${mod}+w`), await sleep(60)
    await open1(ids.alpha)
    await box2().fill(DRAFT)
    for (let i = 0; i < 6; i++) await box2().press('ArrowLeft')
    await page.getByLabel('Attach files').first().click()
    await page.locator('[data-pane-focused] [data-composer]', { hasText: 'note.txt' }).waitFor()
    await open1(ids.bravo)
    record('t', 'another chat has its own empty box', (await box2().inputValue()) === '')
    await open1(ids.alpha)
    record('t', 'coming back: the text is there', (await box2().inputValue()) === DRAFT)
    const caret = await box2().evaluate((e) => [e.selectionStart, document.activeElement === e])
    record('t', 'the cursor is where the user left it, in a focused box', caret[0] === DRAFT.length - 6 && caret[1], String(caret))
    record('t', 'the attached file is back', (await page.locator('[data-pane-focused] [data-composer]', { hasText: 'note.txt' }).count()) === 1)
    // New Task keeps its own, with its intent chip.
    await page.keyboard.press(`${mod}+n`)
    await page.locator('[data-pane-chat=""] textarea[aria-label="Message"]').waitFor()
    await page.locator('[data-pane-focused] button[aria-label="Add"]').click()
    await page.locator('[role="menu"][aria-label="Add"] [role^="menuitem"]', { hasText: 'Sites' }).click()
    await page.locator('[data-pane-focused] [data-intent-chip="sites"]').waitFor()
    await box2().fill('an idea for a new task')
    await sleep(80)
    await open1(ids.alpha)
    await page.keyboard.press(`${mod}+n`)
    await page.locator('[data-pane-chat=""] textarea[aria-label="Message"]').waitFor()
    record('t', 'New Task keeps its own draft', (await box2().inputValue()) === 'an idea for a new task')
    record('t', 'and its intent chip', (await page.locator('[data-pane-focused] [data-composer] [data-intent-chip], [data-pane-focused] [data-composer] [aria-label^="Remove"]').count()) >= 1)
    // Sending clears; a draft in another chat stays.
    await open1(ids.charlie)
    await box2().fill('send this one')
    await box2().press('Enter')
    await idle(ids.charlie)
    await open1(ids.delta)
    await open1(ids.charlie)
    record('t', 'sending clears the draft', (await box2().inputValue()) === '')
    await open1(ids.alpha)
    record('t', 'the other chat still has its draft', (await box2().inputValue()) === DRAFT)
  }

  if (want('z')) {
    while ((await paneCount()) > 3) await page.keyboard.press(`${mod}+w`), await sleep(60)
    if (want('t')) await open1(ids.alpha)
    // At least two chats open, so there is a split to bring back.
    if ((await openChats()).filter(Boolean).length < 2) {
      await row(ids.bravo).click({ button: 'right' })
      await page.locator('[role="menu"][aria-label="Task options"] [role="menuitem"]', { hasText: 'Open to the side' }).click()
      await sleep(120)
    }
    await page.keyboard.press(`${mod}+d`)
    await sleep(120)
    const has = await paneCount()
    const chats = (await openChats()).filter(Boolean).sort()
    const focus = await focusedChat()
    await page.waitForTimeout(800)
    await app.close()
    app = await launch()
    page = await app.firstWindow()
    page.setDefaultTimeout(15_000)
    await page.locator('[data-chat-area]').waitFor()
    await sleep(300)
    const back = (await openChats()).filter(Boolean).sort()
    record('z', 'restart brings the panes and chats back (an empty pane is not saved)', JSON.stringify(back) === JSON.stringify(chats) && back.length >= 2, `${has} panes, ${chats.length} chats -> ${back.length}`)
    record('z', 'a chat pane has the focus after restart', !!(await focusedChat()), String(focus))
    if (want('t')) {
      await page.locator(`[data-pane-chat="${ids.alpha}"] textarea[aria-label="Message"]`).waitFor()
      const box3 = page.locator(`[data-pane-chat="${ids.alpha}"] textarea[aria-label="Message"]`)
      record('z', 'the draft survives the restart', (await box3.inputValue()) === DRAFT)
      record('z', 'the cursor too', (await box3.evaluate((e) => e.selectionStart)) === DRAFT.length - 6)
      record('z', 'and the attached file', (await page.locator(`[data-pane-chat="${ids.alpha}"] [data-composer]`, { hasText: 'note.txt' }).count()) === 1)
      await page.keyboard.press(`${mod}+n`)
      await sleep(100)
      record('z', 'New Task kept its draft too', (await page.locator('[data-pane-chat=""] textarea[aria-label="Message"]').first().inputValue()) === 'an idea for a new task')
    }
  }
} catch (e) {
  failed = true
  console.error('FAILED:', e)
  await failurePicture(app, page, 'split-view')
}
await app.close().catch(() => undefined)
if (!argv.includes('--keep')) rmSync(out, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
const bad = results.filter((r) => !r.pass)
console.log(`\n${results.length - bad.length}/${results.length} passed`)
process.exit(failed || bad.length ? 1 : 0)
