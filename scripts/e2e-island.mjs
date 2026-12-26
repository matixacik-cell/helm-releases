#!/usr/bin/env node
/**
 * Hidden end-to-end check of the Dynamic Island on the
 * REAL app, FakeEngine (no AI usage), scratch profile / chats / ~/Helm. The island
 * windows are made offscreen (HELM_HIDDEN): nothing ever shows on the user's screen.
 *
 *   npm run package && node scripts/e2e-island.mjs     (dist/mac-arm64/Helm.app)
 *   npm run build && node scripts/e2e-island.mjs --dev [--theme=light] [--no-shots] [--only=s,i,w,n,g,p,o,l,x]
 *
 * Steps: s = Settings > Appearance > Dynamic Island (search finds it): the switch makes the window and
 * removes it again (live, no restart), its option is locked while it is off; i = idle "hi", a display without
 * a notch; w = Working, 2 working, hover -> the card (timed; the window never resizes,
 * it only takes the mouse over the visible shape), leave -> back, Done;
 * n = an "Ask for approval" approval opens the island by itself, Allow on the island ->
 * the chat goes on; g = Helm's own shell-guard card answered from the island in the background, then a
 * message sent while one waits answers it (Deny + reason); p = a plan approved from the island builds; o = clicking a row
 * opens that chat; l = leaving: the fold starts within 100 ms on a slow exit, a flick and past the
 * window's edge, reverses if the pointer comes back, and the pointer check only runs while open;
 * x = turning it off destroys the window. Shots (each state over a
 * drawn menu bar + notch) to test-output/screenshots/island/.
 */
import './lib/forget-dist-on-exit.mjs'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, FRAME_RATE, memoryOf, setFrames } from './lib/hidden-app.mjs'
import { guardRun } from './lib/safe-run.mjs'
import { failurePicture } from './lib/failure-picture.mjs'
import { MOD } from './lib/windows.mjs'
import { installProbe, measureExit, measureReverse, summarize } from './lib/island-leave.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const shots = !argv.includes('--no-shots')
const theme = arg('theme') ?? 'dark'
const only = arg('only')?.split(',') ?? null
const want = (s) => !only || only.includes(s)
const out = mkdtempSync(join(tmpdir(), 'helm-e2e-island-'))
const shotDir = arg('shots') ?? join(root, 'test-output', 'screenshots', 'island')
mkdirSync(shotDir, { recursive: true })

const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[k]
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_SCALE: '2',
  HELM_FAKE_ENGINE: '1',
  // A MacBook-style notch (185 x 32 pt) on every display, so the shots are the same on any machine.
  HELM_ISLAND_NOTCH: '185x32',
  HELM_USER_DATA: join(out, 'userData'),
  HELM_ENV_FILE: join(out, 'empty.env'),
  HELM_CHATS_DIR: join(out, 'chats'),
  HELM_HOME: join(out, 'Helm'),
  HELM_SKILLS_DIR: join(out, 'skills'),
  HELM_CLAUDE_DIR: join(out, 'claude'),
  HELM_WORKTREES_DIR: join(out, 'worktrees'),
  HELM_AUTOMATIONS_OS: 'off',
  HELM_UPDATE_DELAY_MS: '600000000'
})
writeFileSync(env.HELM_ENV_FILE, '')
guardRun(env, { scratch: out })
const executablePath = dev ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
if (executablePath && !existsSync(executablePath)) {
  console.error('No packaged app. Run `npm run package` first (or pass --dev).')
  process.exit(2)
}
const app = await _electron.launch({ ...(executablePath ? { executablePath, args: [] } : { args: [root] }), env, cwd: root, timeout: 60_000 })
const page = await app.firstWindow()
page.setDefaultTimeout(15_000)

const results = []
const timings = {}
const record = (step, name, pass, detail = '') => {
  results.push({ step, name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail ? `  -- ${detail}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const suffix = theme === 'dark' ? '' : `--${theme}`

const islandTest = (fn, a) => app.evaluate((_e, [src, a]) => new Function('t', 'a', `return (${src})(t, a)`)(globalThis.__helmTest.island.test, a), [fn.toString(), a])
const wins = () => islandTest((t) => t.windows())
const machine = () => islandTest((t) => t.machine())
/** The pointer: hidden runs have no real one, so main is told where it is too. */
const pointerAt = async (ip, x, y) => {
  const b = (await wins())[0].bounds
  await islandTest((t, p) => t.setCursor(p), { x: b.x + x, y: b.y + y })
  await ip.mouse.move(x, y)
}
/** Off the island and out of its window. */
const pointerAway = async (ip) => {
  const w = (await wins())[0]
  await islandTest((t, p) => t.setCursor(p), { x: w.bounds.x + w.bounds.width / 2, y: w.bounds.y + w.bounds.height + 80 })
  await ip.evaluate(() => document.documentElement.dispatchEvent(new MouseEvent('mouseleave')))
}

/** The island window's page (a new one after the setting went off and on). */
async function islandPage(timeout = 5000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const p = app.windows().find((w) => w.url().includes('island.html') && !w.isClosed())
    if (p) {
      await p.waitForSelector('[data-island]', { timeout: Math.max(500, end - Date.now()) }).catch(() => undefined)
      if (await p.locator('[data-island]').count()) return p
    }
    await sleep(25)
  }
  return null
}
const status = async (ip) => (await ip.locator('[data-island-status]').first().getAttribute('data-island-status').catch(() => null)) ?? null
const waitStatus = async (ip, s, timeout = 15_000) => {
  await ip.waitForSelector(`[data-island-status="${s}"]`, { timeout }).catch(() => undefined)
  return (await status(ip)) === s
}
const expanded = (ip) => ip.evaluate(() => document.querySelector('[data-island]')?.dataset.expanded === 'true')

/**
 * The island window's own pixels drawn over a made-up menu bar with the camera notch,
 * so a shot reads like the user's screen (the window itself is transparent).
 */
async function islandShot(name) {
  if (!shots) return
  await sleep(380)
  // The window is the card's full size; the shot shows down to the bottom of what is visible.
  const ipNow = await islandPage(1000)
  const visible = ipNow
    ? await ipNow.evaluate(() => {
        const root = document.querySelector('[data-island]')
        const head = document.querySelector('[data-island-head]').getBoundingClientRect()
        return root?.dataset.expanded === 'true' ? document.querySelector('[data-island-shape]').getBoundingClientRect().bottom : head.bottom
      })
    : 600
  const b64 = await app.evaluate(
    async ({ nativeImage }, [dark, visible]) => {
      const t = globalThis.__helmTest.island.test
      const w = t.windows()[0]
      const png = await t.capture()
      if (!w || !png) return null
      const img = nativeImage.createFromBuffer(Buffer.from(png, 'base64'))
      const { width: iw, height: fullH } = img.getSize()
      const src = img.toBitmap()
      const scale = iw / w.bounds.width
      const ih = Math.min(fullH, Math.ceil((visible + 2) * scale))
      const pad = Math.round(150 * scale)
      const W = iw + 2 * pad
      const H = Math.max(ih + Math.round(36 * scale), Math.round(120 * scale))
      const outBuf = Buffer.alloc(W * H * 4)
      const bar = Math.round((w.geometry.notch?.height ?? 24) * scale)
      // BGRA. Desktop + menu bar in the app theme's spirit; the island is black either way.
      const desk = dark ? [0x3a, 0x33, 0x2c] : [0xe6, 0xdc, 0xd2]
      const menu = dark ? [0x22, 0x1f, 0x1c] : [0xf6, 0xf3, 0xf0]
      for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
          const c = y < bar ? menu : desk
          const i = (y * W + x) * 4
          outBuf[i] = c[0]
          outBuf[i + 1] = c[1]
          outBuf[i + 2] = c[2]
          outBuf[i + 3] = 255
        }
      // The camera housing itself.
      if (w.geometry.notch) {
        const nw = Math.round(w.geometry.notch.width * scale)
        const x0 = Math.round((W - nw) / 2)
        for (let y = 0; y < bar; y++) for (let x = x0; x < x0 + nw; x++) outBuf.fill(0, (y * W + x) * 4, (y * W + x) * 4 + 3)
      }
      // The island on top (premultiplied alpha).
      for (let y = 0; y < ih; y++)
        for (let x = 0; x < iw; x++) {
          const s = (y * iw + x) * 4
          const a = src[s + 3] / 255
          if (a === 0) continue
          const d = (y * W + x + pad) * 4
          for (let k = 0; k < 3; k++) outBuf[d + k] = Math.min(255, Math.round(src[s + k] + outBuf[d + k] * (1 - a)))
        }
      return nativeImage.createFromBitmap(outBuf, { width: W, height: H }).toPNG().toString('base64')
    },
    [theme === 'dark', visible]
  )
  if (b64) writeFileSync(join(shotDir, `${name}${suffix}.png`), Buffer.from(b64, 'base64'))
}
async function appShot(name) {
  if (!shots) return
  await sleep(350)
  const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
  writeFileSync(join(shotDir, `${name}${suffix}.png`), Buffer.from(b64, 'base64'))
}

const box = () => page.locator('textarea[aria-label="Message"]')
async function sendTask(text) {
  await box().fill(text)
  await page.locator('button[aria-label="Send"]').click()
}
async function newTask() {
  await page.keyboard.press(`${MOD}+n`)
  await box().waitFor()
}
// The window saves its own settings 250 ms after a change (the switch above): let that land first, or its older copy
// would overwrite what this writes behind its back.
const saveSettings = (patch) =>
  sleep(320).then(() => page.evaluate(async (patch) => {
    const s = await window.helm.settings.get()
    const next = { ...s }
    for (const [k, v] of Object.entries(patch)) next[k] = { ...s[k], ...v }
    await window.helm.settings.save(next)
  }, patch))
const idleAll = () => page.waitForFunction(() => !document.querySelector('button[aria-label="Stop"]'), null, { timeout: 40_000 })

async function openIslandSettings() {
  if ((await page.locator('[data-settings-nav]').count()) === 0) await page.keyboard.press(`${MOD}+,`)
  await page.locator('[data-settings-nav] button', { hasText: 'Appearance' }).first().click()
  await page.locator('[data-setting="island-on"]').waitFor()
}
const islandSwitch = () => page.locator('[data-setting="island-on"] button[role="switch"]')

try {
  await box().waitFor()
  if (theme !== 'dark') {
    await saveSettings({ appearance: { theme } })
    await page.reload()
    await box().waitFor()
  }

  // ------------------------------------------------------------ s: the setting
  await page.keyboard.press(`${MOD}+,`)
  await page.locator('[data-settings-nav]').waitFor()
  record('s', 'it has no page of its own', (await page.locator('[data-settings-nav] button', { hasText: 'Dynamic Island' }).count()) === 0)
  await page.locator('input[aria-label="Search settings"]').fill('notch')
  await page.locator('[data-settings-results] button').first().click()
  await page.locator('[data-setting="island-on"]').waitFor({ timeout: 3000 }).catch(() => undefined)
  record('s', 'searching "notch" finds it and opens its page', (await page.locator('[data-setting="island-on"]').count()) === 1)
  await page.locator('input[aria-label="Search settings"]').fill('')
  await openIslandSettings()
  record('s', 'off by default: no island window', (await wins()).length === 0)
  record('s', 'Appearance has its two settings, the switch first', (await page.locator('[data-setting^="island-"]').count()) === 2 && (await page.locator('[data-setting^="island-"]').first().getAttribute('data-setting')) === 'island-on')
  record('s', 'while off, Show when idle cannot be changed', await page.locator('[data-setting="island-idle"] button[role="switch"]').isDisabled())
  await sleep(1300) // the search result's flash has finished
  await appShot('settings-off')
  let t0 = Date.now()
  await islandSwitch().click()
  let ip = await islandPage()
  timings.toggleOnMs = Date.now() - t0
  record('s', 'Show Dynamic Island on: the island window is made (no restart)', !!ip && (await wins()).length === 1, `${timings.toggleOnMs} ms to a drawn island`)
  const w0 = (await wins())[0]
  record('s', 'it sits at the top of the display, centered on the notch', !!w0 && w0.bounds.y === w0.geometry.window.y && Math.abs(w0.bounds.x + w0.bounds.width / 2 - (w0.geometry.window.x + w0.geometry.window.width / 2)) < 1)
  record('s', 'the window is the card\'s full size from the start (never resized later) and lets clicks through', !!w0 && w0.bounds.height === w0.geometry.card.maxHeight && !w0.interactive, JSON.stringify(w0?.bounds))
  record('s', 'turned on: Show when idle can be changed', await page.locator('[data-setting="island-idle"] button[role="switch"]').isEnabled())
  await appShot('settings')
  await islandSwitch().click()
  await page.waitForFunction(() => true)
  let gone = false
  for (let i = 0; i < 60 && !gone; i++) {
    gone = (await wins()).length === 0 && !app.windows().some((w) => w.url().includes('island.html') && !w.isClosed())
    if (!gone) await sleep(50)
  }
  record('s', 'Show Dynamic Island off: the window is destroyed', gone)
  await islandSwitch().click()
  ip = await islandPage()
  record('s', 'on again: a new island', !!ip)
  await page.keyboard.press('Escape')
  await box().waitFor()

  // ------------------------------------------------------------ i: idle, no notch
  if (want('i')) {
    record('i', 'idle: "hi" right of the notch', await waitStatus(ip, 'idle', 4000), await status(ip))
    const sides = await ip.evaluate(() => {
      const head = document.querySelector('[data-island-head]').getBoundingClientRect()
      const logo = document.querySelector('[data-helm-logo]').getBoundingClientRect()
      const hi = document.querySelector('[data-island-status]').getBoundingClientRect()
      const mid = head.left + head.width / 2
      return { logoRight: logo.right < mid - 185 / 2, hiLeft: hi.left > mid + 185 / 2 }
    })
    record('i', 'the mark sits left of the notch, the word right of it (nothing under the camera)', sides.logoRight && sides.hiLeft, JSON.stringify(sides))
    await islandShot('idle')
    await islandTest((t) => t.setNotch('none'))
    await sleep(500)
    const plain = (await wins())[0]
    record('i', 'a display without a notch: a centered pill under the top edge', !!plain && plain.geometry.notch === null && plain.geometry.pill.height === 32, JSON.stringify(plain?.geometry.pill))
    await islandShot('idle-no-notch')
    await islandTest((t) => t.setNotch('185x32'))
    await sleep(400)
    await saveSettings({ island: { showIdle: false } })
    await sleep(400)
    record('i', 'Show when idle off: hidden while nothing runs', (await machine()).mode === 'hidden' && !(await wins())[0].visible)
    await saveSettings({ island: { showIdle: true } })
    await sleep(300)
  }

  // ------------------------------------------------------------ w: working, 2 working, hover, done
  if (want('w')) {
    await sendTask('Look at the header, take your time')
    record('w', 'a task runs: "Working" with the step ring', await waitStatus(ip, 'working'))
    record('w', 'the ring and the shimmer are Tinihero\'s own working glyphs', (await ip.locator('[data-island-status="working"] [data-step-ring]').count()) === 1 && (await ip.locator('[data-island-status="working"] [data-shimmer]').count()) === 1)
    await islandShot('working')
    await newTask()
    await sendTask('Check the footer too, take your time')
    await ip.waitForFunction(() => document.querySelector('[data-island-status="working"]')?.textContent?.includes('2 working'), null, { timeout: 8000 }).catch(() => undefined)
    record('w', 'two tasks: "2 working"', ((await ip.locator('[data-island-status="working"]').textContent()) ?? '').includes('2 working'))
    await islandShot('working-2')

    // Hover: the card opens. Timed from the pointer reaching the pill (it opens at once).
    const wb = (await wins())[0]
    const target = { x: wb.bounds.width / 2 - 185 / 2 - 30, y: 14 }
    const boundsBefore = await islandTest((t) => t.boundsLog.length)
    await pointerAt(ip, wb.bounds.width / 2, 300)
    await sleep(120)
    record('w', 'pointer over the transparent part: clicks still go through', !(await wins())[0].interactive && !(await expanded(ip)))
    t0 = Date.now()
    await pointerAt(ip, target.x, target.y)
    await ip.waitForFunction(() => document.querySelector('[data-island]')?.dataset.expanded === 'true', null, { polling: 'raf', timeout: 3000 }).catch(() => undefined)
    timings.hoverToExpandedMs = Date.now() - t0
    let taken = false
    for (let i = 0; i < 100 && !taken; i++) {
      const w = (await wins())[0]
      taken = w.expanded && w.interactive
      if (!taken) await sleep(5)
    }
    timings.hoverToWindowMs = Date.now() - t0
    record('w', 'hover: the card opens and the window takes the mouse', (await expanded(ip)) && taken, `card ${timings.hoverToExpandedMs} ms, window ${timings.hoverToWindowMs} ms`)
    const rows = await ip.locator('[data-island-row]').count()
    record('w', 'one row per running task, with its calm step line', rows === 2 && (await ip.locator('[data-island-step]').first().textContent()).length > 3, `${rows} rows`)
    await islandShot('working-2-expanded')
    await pointerAway(ip)
    await ip.waitForFunction(() => document.querySelector('[data-island]')?.dataset.expanded === 'false', null, { timeout: 2000 }).catch(() => undefined)
    await sleep(400)
    const back = (await wins())[0]
    record('w', 'leave: it folds back and lets clicks through again', !(await expanded(ip)) && !back.interactive)
    const resized = await islandTest((t, n) => t.boundsLog.slice(n), boundsBefore)
    record('w', 'the window was never moved or resized during the hover', resized.length === 0, JSON.stringify(resized))

    await idleAll()
    record('w', 'both finished: "Done" with a check', await waitStatus(ip, 'done', 3000))
    await islandShot('done')
    record('w', '...then back to idle after ~3 s', await waitStatus(ip, 'idle', 5000))
  }

  // ------------------------------------------------------------ n: needs you, answered from the island
  if (want('n')) {
    await sleep(700)
    await saveSettings({ general: { defaultAccess: 'ask' } })
    await page.reload()
    await box().waitFor()
    await newTask()
    await sendTask('Fix the build, ask before you run the tests')
    record('n', 'an approval waits: amber "Needs you"', await waitStatus(ip, 'needs-you'))
    await ip.waitForFunction(() => document.querySelector('[data-island]')?.dataset.expanded === 'true', null, { timeout: 3000 }).catch(() => undefined)
    record('n', 'it opens once on its own (no hover) to show the request', await expanded(ip))
    record('n', 'the request with its real Deny / Allow', (await ip.locator('[data-island-approval] [data-island-allow]').count()) === 1 && (await ip.locator('[data-island-approval] [data-island-deny]').count()) === 1)
    await islandShot('needs-you-expanded')
    await page.locator('[data-approval="waiting"]').waitFor({ timeout: 3000 }).catch(() => undefined)
    record('n', 'the chat shows the same request', (await page.locator('[data-approval="waiting"]').count()) === 1)
    await pointerAt(ip, 200, 20)
    const shownAtAsk = await app.evaluate(() => globalThis.__helmTest.testSink.shown)
    t0 = Date.now()
    await ip.locator('[data-island-allow]').click()
    await ip.locator('[data-island-confirm="allowed"]').waitFor({ timeout: 2000 }).catch(() => undefined)
    timings.allowToConfirmMs = Date.now() - t0
    record('n', 'Allow on the island: "Allowed" right where the buttons were', (await ip.locator('[data-island-confirm="allowed"]').count()) === 1, `${timings.allowToConfirmMs} ms`)
    record('n', 'Allow on the island never pulled Tinihero forward', (await app.evaluate(() => globalThis.__helmTest.testSink.shown)) === shownAtAsk)
    await islandShot('allowed')
    await page.waitForFunction(() => [...document.querySelectorAll('[data-chat-scroller] .md')].some((m) => m.textContent.includes('All 12 tests pass')), null, { timeout: 15_000 }).catch(() => undefined)
    record('n', 'the chat goes on (the brain got the OK and finished)', (await page.locator('[data-chat-scroller] .md', { hasText: 'All 12 tests pass' }).count()) > 0)
    record('n', 'the chat\'s card says allowed', (await page.locator('[data-approval="allowed"]').count()) === 1)
    await idleAll()
    await pointerAway(ip)
    await sleep(700) // the finished chat is saved (400 ms debounce) before the reload
    await saveSettings({ general: { defaultAccess: 'full' } })
    await page.reload()
    await box().waitFor()
  }

  // ------------------------------------------------------------ g: Helm's own card (the shell guard's) from the island, then a message instead
  if (want('g')) {
    await newTask()
    await sendTask('Look at the header again, take your time')
    await waitStatus(ip, 'working')
    const id = await ip.locator('[data-island-row][data-status="working"]').first().getAttribute('data-island-row')
    const askGuard = (n) =>
      app.evaluate((_e, [chatId, key]) => {
        globalThis[key] = 'waiting'
        const svc = globalThis.__helmTest.computer?.service
        if (!svc) globalThis[key] = 'no computer service'
        else void svc.askShell(chatId, { title: 'Delete ~/old?', detail: 'rm -rf ~/old' }).then((v) => (globalThis[key] = v))
      }, [id, n])
    const answerOf = async (key) => {
      for (let i = 0; i < 80; i++) {
        const v = await app.evaluate((_e, k) => globalThis[k], key)
        if (v !== 'waiting') return v
        await sleep(25)
      }
      return 'waiting'
    }
    await askGuard('__guard1')
    await ip.waitForSelector('[data-island-approval] [data-island-allow]', { timeout: 5000 }).catch(() => undefined)
    await ip.waitForFunction(() => document.querySelector('[data-island]')?.dataset.expanded === 'true', null, { timeout: 3000 }).catch(() => undefined)
    await pointerAt(ip, 200, 20)
    const shown = await app.evaluate(() => globalThis.__helmTest.testSink.shown)
    await ip.locator('[data-island-allow]').first().click()
    const a1 = await answerOf('__guard1')
    record('g', "Allow on the island answers Tinihero's own card (the shell guard's), not only the brain's", a1 === true, String(a1))
    record('g', '...in the background: Tinihero is not brought forward', (await app.evaluate(() => globalThis.__helmTest.testSink.shown)) === shown)
    await pointerAway(ip)
    // A message typed while a card waits answers it (Deny, with a reason that points at the message).
    await page.locator(`[data-chat-scroller]`).first().waitFor().catch(() => undefined)
    // The user is typing when the card appears: the card must not take the user's Enter (it would become Allow).
    await box().fill('No, leave ~/old alone and carry on')
    await askGuard('__guard2')
    await page.locator('[data-approval="waiting"]').first().waitFor({ timeout: 3000 }).catch(() => undefined)
    await sleep(150)
    await page.keyboard.press('Enter')
    const a2 = await answerOf('__guard2')
    record('g', 'a message sent while the card waits answers it as Deny, with the reason for the brain', typeof a2 === 'string' && a2.includes('sent you a message'), String(a2).slice(0, 60))
    await page.waitForFunction(() => !document.querySelector('[data-approval="waiting"]'), null, { timeout: 3000 }).catch(() => undefined)
    const cards = await page.locator('[data-approval]').evaluateAll((els) => els.map((e) => e.getAttribute('data-approval')))
    record('g', 'the card closes (no card left waiting)', !cards.includes('waiting'), cards.join(','))
    record('g', 'the message says it went in place of Allow / Deny, not that it waits', (await page.getByText('Sent instead of Allow or Deny').count()) > 0 && (await page.getByText('Steering: it reads this after its current step').count()) === 0)
    await idleAll()
  }

  // ------------------------------------------------------------ p: a plan approved from the island
  if (want('p')) {
    await newTask()
    await box().click()
    await page.keyboard.press('Shift+Tab')
    await sendTask('Plan a dark mode toggle')
    await ip.waitForSelector('[data-island-plan]', { timeout: 15_000 }).catch(() => undefined)
    record('p', 'a plan waiting: the island opens with Revise / Approve', (await ip.locator('[data-island-plan] [data-island-approve]').count()) === 1 && (await expanded(ip)))
    await islandShot('plan')
    await page.evaluate(() => {
      globalThis.__sent = []
    })
    await app.evaluate(() => {
      const cm = globalThis.__helmTest.chats
      const sent = (globalThis.__islandSent = [])
      const orig = cm.send.bind(cm)
      cm.send = (chatId, message) => (sent.push(message?.text ?? ''), orig(chatId, message))
    })
    await ip.locator('[data-island-approve]').click()
    await page.locator('[data-chat-scroller]').waitFor()
    let building = false
    for (let i = 0; i < 60 && !building; i++) {
      building = (await app.evaluate(() => globalThis.__islandSent.length)) > 0
      if (!building) await sleep(50)
    }
    const shownBefore = await app.evaluate(() => globalThis.__helmTest.testSink.shown)
    record('p', 'Approve on the island: the chat builds the plan (in the background)', building, (await app.evaluate(() => globalThis.__islandSent[0] ?? '')).slice(0, 40))
    await idleAll()
    record('p', 'Approve never pulled Tinihero forward', (await app.evaluate(() => globalThis.__helmTest.testSink.shown)) === shownBefore)
  }

  // ------------------------------------------------------------ o: open a chat from the island
  if (want('o')) {
    // Open the first task's row: the window comes forward on that chat.
    await page.locator('button[aria-label="Send"]').waitFor()
    await newTask()
    await sendTask('Look at the header again, take your time')
    await waitStatus(ip, 'working')
    await newTask() // the user is on the new-task screen
    const wb = (await wins())[0]
    await pointerAt(ip, wb.bounds.width / 2 - 140, 14)
    await ip.waitForFunction(() => document.querySelector('[data-island]')?.dataset.expanded === 'true', null, { timeout: 3000 }).catch(() => undefined)
    const shown = await app.evaluate(() => globalThis.__helmTest.testSink.shown)
    const row = ip.locator('[data-island-row][data-status="working"]').first()
    const id = await row.getAttribute('data-island-row')
    t0 = Date.now()
    await row.click()
    let opened = false
    for (let i = 0; i < 60 && !opened; i++) {
      opened = (await page.locator('[data-chat-scroller] .md', { hasText: 'look around first' }).count()) > 0
      if (!opened) await sleep(25)
    }
    timings.rowToChatMs = Date.now() - t0
    record('o', 'clicking a row brings Tinihero forward on that chat', opened && (await app.evaluate(() => globalThis.__helmTest.testSink.shown)) === shown + 1, `${id}, ${timings.rowToChatMs} ms`)
    await pointerAway(ip)
    await idleAll()
  }

  // ------------------------------------------------------------ l: leaving
  if (want('l')) {
    await sleep(700)
    const ip = await islandPage()
    await pointerAway(ip)
    await sleep(320)
    record('l', 'closed: no pointer check is running', (await islandTest((t) => t.pointerChecks())) === 0)
    await setFrames(app, 'island.html', 60) // only the small island window, only while its folding is timed
    await installProbe(ip)
    const boundsBefore = await islandTest((t) => t.boundsLog.length)
    for (const [key, what] of [['slow', 'a slow exit'], ['flick', 'a fast flick'], ['top', 'through the top edge, no event past it'], ['side', 'sideways out of the window, no event past it']]) {
      const r = []
      for (let i = 0; i < 3; i++) r.push(await measureExit(app, ip, key))
      const v = summarize(r, 'visibleMs')
      timings[`leave-${key}-visibleMs`] = v
      record('l', `${what}: visible fold within 100 ms`, v.neverFolded === 0 && v.max <= 100, `median ${v.median} ms, worst ${v.max} ms`)
    }
    record('l', 'the window was never moved or resized by leaving', (await islandTest((t, n) => t.boundsLog.slice(n), boundsBefore)).length === 0)
    record('l', 'folded: the pointer check has stopped', (await islandTest((t) => t.pointerChecks())) === 0)
    const back = await measureReverse(app, ip)
    timings.reverse = { turnedAtMs: back.turnedAtMs, peakShare: back.peakShare, maxFrameJump: back.maxFrameJump }
    record('l', 'coming back mid-fold turns it around from where it is (no snap open)', back.reversed && back.endsOpen && back.peakShare > 0.05 && back.peakShare < 0.97 && back.maxFrameJump < 0.5, JSON.stringify(timings.reverse))
    await setFrames(app, 'island.html', FRAME_RATE)
    await pointerAway(ip)
    await sleep(320)
  }

  // ------------------------------------------------------------ x: off
  if (want('x')) {
    await saveSettings({ island: { enabled: false } })
    let off = false
    for (let i = 0; i < 60 && !off; i++) {
      off = (await wins()).length === 0
      if (!off) await sleep(50)
    }
    record('x', 'turned off: no island window left', off)
  }
} catch (err) {
  record('!', 'unexpected error', false, err instanceof Error ? err.stack : String(err))
  await failurePicture(app, page, 'island')
} finally {
  await app.close().catch(() => undefined)
}

const failed = results.filter((r) => !r.pass)
writeFileSync(join(shotDir, `results${suffix}.json`), JSON.stringify({ results, timings }, null, 2))
console.log(`\n${results.length - failed.length}/${results.length} passed`, JSON.stringify({ ...timings, peakMb: memoryOf(app).peak }))
process.exit(failed.length ? 1 : 0)
