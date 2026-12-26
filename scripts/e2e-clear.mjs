#!/usr/bin/env node
/**
 * Hidden end-to-end check of /clear on the REAL app, FakeEngine (no AI usage),
 * scratch profile / chats / ~/Helm, typing into the real message box.
 *
 *   npm run package && node scripts/safe-run.mjs node scripts/e2e-clear.mjs
 *   npm run build && node scripts/safe-run.mjs node scripts/e2e-clear.mjs --dev [--theme=light] [--no-shots] [--only=c,t,s,r]
 *
 * Steps: c = the screen goes empty, the goal ends, nothing is lost, Show, next message, /clear twice;
 * t = /clear while a turn runs; s = only that split pane's chat; r = still cleared after a restart.
 * Shots to test-output/screenshots/clear/. Never on screen (HELM_HIDDEN), never the user's real profile.
 */
import './lib/forget-dist-on-exit.mjs'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const shots = !argv.includes('--no-shots')
const theme = arg('theme') ?? 'dark'
const only = arg('only')?.split(',')
const want = (s) => !only || only.includes(s)
const mod = process.platform === 'win32' ? 'Control' : 'Meta'
const out = mkdtempSync(join(tmpdir(), 'helm-e2e-clear-'))
const shotDir = arg('shots') ?? join(root, 'test-output', 'screenshots', 'clear')
mkdirSync(shotDir, { recursive: true })

const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[k]
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_SCALE: '2',
  HELM_FAKE_ENGINE: '1',
  HELM_USER_DATA: join(out, 'userData'),
  HELM_ENV_FILE: join(out, 'empty.env'),
  HELM_CHATS_DIR: join(out, 'chats'),
  HELM_HOME: join(out, 'Helm'),
  HELM_SKILLS_DIR: join(out, 'skills'),
  HELM_CLAUDE_DIR: join(out, 'claude'),
  HELM_WORKTREES_DIR: join(out, 'worktrees'),
  HELM_AUTOMATIONS_OS: 'off',
  HELM_UPDATE_DELAY_MS: '600000000',
  HELM_TEST_NOTIFY_LOG: join(out, 'notify.log')
})
writeFileSync(env.HELM_ENV_FILE, '')
const executablePath = dev ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
if (executablePath && !existsSync(executablePath)) {
  console.error('No packaged app. Run `npm run package` first (or pass --dev).')
  process.exit(2)
}
const launch = async () => {
  const app = await _electron.launch({ ...(executablePath ? { executablePath, args: [] } : { args: [root] }), env, cwd: root, timeout: 60_000 })
  const page = await app.firstWindow()
  page.setDefaultTimeout(30_000)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
  return { app, page }
}
let { app, page } = await launch()

const results = []
const record = (step, name, pass, detail = '') => {
  results.push({ step, name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail ? `  -- ${detail}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function shot(name) {
  if (!shots) return
  await sleep(350)
  const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
  writeFileSync(join(shotDir, `${name}${theme === 'dark' ? '' : `--${theme}`}.png`), Buffer.from(b64, 'base64'))
}
const box = () => page.locator('textarea[aria-label="Message"]').first()
const bar = () => page.locator('[data-goal-bar]')
const idle = () => page.waitForFunction(() => !document.querySelector('button[aria-label="Stop"]'), null, { timeout: 60_000 })
const count = (sel) => page.locator(sel).count()
const hiddenLine = () => page.locator('[data-cleared-line]')
const showLink = () => page.locator('[data-show-cleared]')
const openId = () => page.locator('[data-chat-id]').first().getAttribute('data-chat-id')
const saved = () => page.evaluate(() => JSON.parse(window.helm.state.loadSync() ?? '{}').chats)
const userItems = (c) => c.timeline.filter((i) => i.kind === 'user').length
const sidebarOrder = () => page.locator('[data-chat-row]').evaluateAll((els) => els.map((e) => e.getAttribute('data-chat-row')))
async function say(text) {
  await box().fill(text)
  await box().press('Enter')
  await sleep(150)
  await idle()
}
async function clear() {
  await box().fill('/clear')
  await box().press('Enter')
  await sleep(350)
}
async function newTask() {
  await box().fill('/new')
  await box().press('Enter')
  await page.waitForFunction(() => !document.querySelector('[data-chat-id]'), null, { timeout: 10_000 })
  await box().waitFor()
}
/** Arm a goal from the + menu on the open chat and send it. */
async function startGoal(text) {
  await page.locator('button[aria-label="Add"]').click()
  await page.locator('[role^="menuitem"]', { hasText: 'Keep going by itself' }).click()
  await page.locator('[data-goal-pill]').waitFor()
  await box().fill(text)
  await page.locator('button[aria-label="Send"]').click()
  await bar().waitFor()
}

let clearedId = null
try {
  await box().waitFor()
  if (theme !== 'dark') {
    await page.evaluate(async (theme) => {
      const s = await window.helm.settings.get()
      await window.helm.settings.save({ ...s, appearance: { ...s.appearance, theme } })
    }, theme)
    await page.reload()
    await box().waitFor()
  }

  // ------------------------------------------------------------ the screen goes empty
  if (want('c') || want('r')) {
    await say('Older task, first of the sidebar')
    await newTask()
    await say('Plan the bakery site')
    await say('Add a menu page')
    await say('And a contact page')
    clearedId = await openId()
    await startGoal('Fix the failing check, loop forever')
    await page.waitForFunction(() => document.querySelector('[data-goal-bar]')?.getAttribute('data-goal-status') === 'paused', null, { timeout: 60_000 })
    await idle()
    await sleep(400)
    const before = (await saved())[clearedId]
    const orderBefore = await sidebarOrder()
    record('c', 'the setup has messages and a paused goal', (await count('[data-user-message]')) >= 3 && (await bar().count()) === 1, `${await count('[data-user-message]')} bubbles`)

    await clear()
    await hiddenLine().waitFor({ timeout: 4_000 }).catch(() => undefined)
    record('c', 'old messages are off the screen', (await count('[data-user-message]')) === 0, `${await count('[data-user-message]')} bubbles`)
    record('c', 'no divider either', (await count('[data-marker]')) === 0)
    record('c', 'the paused goal bar is gone', (await bar().count()) === 0)
    record('c', 'the quiet line says so', ((await hiddenLine().textContent().catch(() => '')) ?? '').includes('Earlier messages hidden'))
    record('c', 'and has a Show link', (await showLink().count()) === 1 && (await showLink().textContent()) === 'Show')
    record('c', 'the message box is ready', (await box().inputValue()) === '' && (await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))) === 'Message')
    await shot('cleared')
    await sleep(400)
    const after = (await saved())[clearedId]
    record('c', 'same chat, same title', (await openId()) === clearedId && after.title === before.title, after.title)
    record('c', 'the same place in the sidebar', JSON.stringify(await sidebarOrder()) === JSON.stringify(orderBefore))
    record('c', 'every old message is still saved', userItems(after) === userItems(before), `${userItems(before)} -> ${userItems(after)}`)
    record('c', 'the goal is over in the saved chat too', after.goal === undefined)

    await showLink().click({ timeout: 4_000 }).catch(() => undefined)
    await page.locator('[data-user-message]').first().waitFor({ timeout: 4_000 }).catch(() => undefined)
    record('c', 'Show brings them back', (await count('[data-user-message]')) >= 3, `${await count('[data-user-message]')} bubbles`)
    record('c', 'with the fresh-start divider', (await page.locator('[data-marker]').last().textContent()).includes('Started a fresh conversation'))
    record('c', 'the quiet line goes away', (await hiddenLine().count()) === 0)
    await shot('revealed')

    await clear()
    record('c', 'a second /clear hides everything again', (await count('[data-user-message]')) === 0 && (await hiddenLine().count()) === 1)
    await clear()
    await showLink().click()
    await sleep(200)
    record('c', '/clear twice in a row leaves one divider', (await page.locator('[data-marker]', { hasText: 'Started a fresh' }).count()) === 1, `${await page.locator('[data-marker]', { hasText: 'Started a fresh' }).count()}`)
    await clear()
    await say('A new question after the clear')
    record('c', 'the same chat takes the next message', (await openId()) === clearedId && (await count('[data-user-message]')) === 1, `${await count('[data-user-message]')} bubbles`)
    record('c', 'the quiet line stays above it', (await hiddenLine().count()) === 1)
  }

  // ------------------------------------------------------------ while a turn runs
  if (want('t')) {
    await newTask()
    await say('A first small message')
    await box().fill('please stream a long answer')
    await box().press('Enter')
    await page.locator('button[aria-label="Stop"]').waitFor()
    await box().fill('/clear')
    await box().press('Enter')
    await sleep(350)
    record('t', 'a running turn is left alone', (await count('[data-user-message]')) === 2 && (await hiddenLine().count()) === 0, `${await count('[data-user-message]')} bubbles`)
    record('t', 'Tinihero says why', (await page.locator('body').textContent()).includes('Wait for the AI to finish'))
    await page.locator('button[aria-label="Stop"]').click()
    await idle()
  }

  // ------------------------------------------------------------ split view
  if (want('s')) {
    await newTask()
    await say('Left pane message')
    const left = await openId()
    await page.keyboard.press(`${mod}+d`)
    await page.locator('[data-pane-chat=""] textarea[aria-label="Message"]').waitFor()
    const right = page.locator('[data-pane-focused] textarea[aria-label="Message"]')
    await right.fill('Right pane message')
    await right.press('Enter')
    await sleep(200)
    await idle()
    const leftPane = page.locator(`[data-pane-chat="${left}"]`)
    const rightPane = page.locator('[data-pane-focused]')
    record('s', 'two chats side by side', (await page.locator('[data-pane]').count()) === 2 && (await rightPane.getAttribute('data-pane-chat')) !== left)
    await right.fill('/clear')
    await right.press('Enter')
    await sleep(350)
    record('s', 'the pane it was typed in is cleared', (await rightPane.locator('[data-user-message]').count()) === 0)
    record('s', 'the other pane keeps its messages', (await leftPane.locator('[data-user-message]').count()) === 1)
    await page.keyboard.press(`${mod}+w`)
    await page.waitForFunction(() => document.querySelectorAll('[data-pane]').length < 2, null, { timeout: 10_000 }).catch(() => undefined)
    await sleep(200)
  }

  // ------------------------------------------------------------ a restart
  if (want('r') && clearedId) {
    await sleep(800)
    await app.close()
    ;({ app, page } = await launch())
    await box().waitFor()
    await page.locator(`[data-chat-row="${clearedId}"]`).locator('button').first().click()
    await page.locator(`[data-chat-id="${clearedId}"]`).waitFor()
    await sleep(300)
    record('r', 'still cleared after a restart', (await count('[data-user-message]')) === 1 && (await hiddenLine().count()) === 1, `${await count('[data-user-message]')} bubbles`)
    await showLink().click({ timeout: 4_000 }).catch(() => undefined)
    await sleep(200)
    record('r', 'and Show still brings them back', (await count('[data-user-message]')) >= 3, `${await count('[data-user-message]')} bubbles`)
  }
} catch (err) {
  record('crash', String(err?.stack ?? err).split('\n').slice(0, 3).join(' | '), false)
} finally {
  await app.close().catch(() => undefined)
}

const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} passed${shots ? `, shots in ${shotDir}` : ''}`)
process.exit(failed.length ? 1 : 0)
