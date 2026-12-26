#!/usr/bin/env node
/**
 * Hidden end-to-end test of computer use on the REAL app,
 * never on screen, never the user's Mac: the helper is the FakeComputer (scripts/lib/fake-computer.mjs,
 * same JSON protocol, scripted apps), so nothing clicks or types on this Mac. No AI usage:
 *   - Claude-shaped turns: scripts/lib/fake-claude.mjs as the Claude CLI (HELM_CLAUDE_PATH), which
 *     calls the computer tool through Helm's REAL helm-computer MCP server.
 *   - Pi-shaped turns: the bundled Pi on scripts/lib/fake-openai.mjs, whose model runs
 *     `helm-computer ...` in bash (the real CLI bridge).
 *
 *   npm run package && node scripts/e2e-computer.mjs        (dist/mac-arm64/Helm.app)
 *   npm run build && node scripts/e2e-computer.mjs --dev [--only=s,g,c,a,r,x,p,d,e,u,q,b,i,h,k,o,z,v] [--no-shots] [--exe=dist-next/...]
 *
 * (v) a scripted overlay follows a fake window and goes away with its target.
 * Steps: (s) Settings > Computer use (permissions, Test, the lists; shots dark + light);
 * (c) Claude: a batch runs in a new app with no card,
 * says what changed, titles in plain words; a screenshot card + the monitor's Screen;
 * (r) Claude on Ask for approval: Send in Mail asks first ("Click "Send" in Mail") -> Deny -> never sent;
 * (x) Claude: typing into a password field is refused, and it is told to use sign_in;
 * (p) Pi: Notes batch, titles from the shared step-title function;
 * (d) Pi: File > Move to Trash in Finder runs with no card on Bypass permissions; Pi's screenshot = text;
 * (e) Esc: a running batch stops at once, the rest of the turn is refused; nothing but Helm's cursor
 * was on screen (no bar); the chat's live row reads "Waiting in TextEdit" under "Used computer";
 * (i) the Dynamic Island shows the live step with Stop; Stop takes control back and stops the task;
 * (h) while Helm is in control: the soft glow on every display's edges + the Helm name tag on the
 * cursor; neither is in Helm's own screenshots (whole screen: every overlay window left out by id and
 * content-protected; app shots are that app's window only); it fades out on Esc; Faster keeps the
 * glow; the setting turns it off;
 * (k) Helm's cursor (Codex-style): frames of the arc glide, the click bloom and the rest, dark + light;
 * (o) Helm stays in the Dock (and Cmd+Tab) after the cursor and the island windows
 * are made (their setVisibleOnAllWorkspaces keeps skipTransformProcessType). This step shows Helm's
 * Dock icon for about a second (hidden runs have none), then hides it again;
 * (g) one inline Mac permissions card across turns, pane URLs, automatic dismissal and Cancel.
 * (q) Claude's quick path (fake CLI, scripted): a whole job as ONE call and no image, names a model guesses still work, one
 * MCP process serves the chat. A scripted model proves this plumbing, not how fast or well a real Claude uses it;
 * (b) honest answers (scout report helm-loops, cause 2), fake CLI through the real MCP server: the report's batch on
 * Notes that is not running, with Helm's cursor on (was "menu needs the app"); the two wrong action shapes from the user's chats
 * run; one that cannot be read is named; typing that leaves the field empty is said;
 * (z) the shell guard, both brains on Bypass permissions: deleting outside or inside the task shows no card,
 * keystrokes from the shell are refused;
 * --cage: only step (y): with HELM_BRAIN_CAGE on, Pi (scripted) and Claude (fake CLI, real hook protocol) try ls ~, cat
 * of Helm's settings and .env, osascript, canaries, chained commands and Pi's read tool: every one refused,
 * helm-computer still works. Must pass before any real model runs (scripts/bench-computer.mjs).
 * --native: only step (n), the packaged app with its REAL Tinihero Computer.app, read-only (Settings
 * status + Test, which only reads the Dock; nothing is clicked or typed).
 * Shots to docs/screenshots/computer/.
 */
import './lib/forget-dist-on-exit.mjs'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { pickComputerModel, setupComputerModel } from './lib/computer-model.mjs'
import { startFakeOpenAI } from './lib/fake-openai.mjs'
import { assertSafeRun, sanitizeEnv } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
// --native: the REAL helper inside the app (read-only: Settings status + Test, which only reads the Dock).
const native = argv.includes('--native')
// --cage: only step (y), the proof that a caged brain can run nothing but helm-computer / helm-plan.
const cage = argv.includes('--cage')
const only = native ? ['n'] : cage ? ['y'] : arg('only')?.split(',')
const want = (s) => !only || only.includes(s)
const shots = !argv.includes('--no-shots')
const shotDir = arg('shots') ?? join(root, 'docs', 'screenshots', 'computer')
mkdirSync(shotDir, { recursive: true })
const exe = dev ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
if (exe && !existsSync(exe)) {
  console.error(`No app at ${exe}. Run \`npm run package\` first (or pass --dev).`)
  process.exit(2)
}

const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-computer-'))
const envFile = join(scratch, 'helm.env')
writeFileSync(envFile, '')
const fakeLog = join(scratch, 'fake-computer.jsonl')
// The fake Mac's permissions + whether System Settings is open (the guided setup flips them).
const fakeState = join(scratch, 'fake-state.json')
const setFake = (st) => writeFileSync(fakeState, JSON.stringify(st))
const savedDir = join(scratch, 'saved')
setFake({ perms: 'all', settings: true })
// Helm gives Claude a clean env (TMPDIR is kept): the fake Claude logs into this scratch TMPDIR.
const tmp = join(scratch, 'tmp')
mkdirSync(tmp, { recursive: true })
const claudeLog = join(tmp, 'helm-fake-claude.jsonl')
const fake = await startFakeOpenAI({ model: 'fake-coder' })

// The no-real-files rule (scripts/lib/safe-run.mjs): a fresh HOME, a scratch profile, nothing pointing at the user's folders.
const fakeHome = join(scratch, 'home')
mkdirSync(fakeHome, { recursive: true })
const env = { ...sanitizeEnv(process.env).env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete env[k]
Object.assign(env, {
  HOME: fakeHome,
  HELM_HIDDEN: '1',
  HELM_SCALE: '2',
  HELM_USER_DATA: join(scratch, 'userData'),
  HELM_ENV_FILE: envFile,
  HELM_CHATS_DIR: join(scratch, 'Chats'),
  HELM_HOME: join(scratch, 'Tinihero-Home'),
  HELM_SKILLS_DIR: join(scratch, 'skills'),
  HELM_CLAUDE_DIR: join(scratch, 'claude'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_AUTOMATIONS_OS: 'off',
  HELM_UPDATE_DELAY_MS: '600000000',
  // The scripted Mac and the scripted Claude CLI.
  HELM_COMPUTER_HELPER: join(root, 'scripts', 'lib', 'fake-computer.mjs'),
  HELM_COMPUTER_FAKE_LOG: fakeLog,
  HELM_COMPUTER_FAKE_STATE: fakeState,
  HELM_COMPUTER_FAKE_SAVE_DIR: savedDir,
  HELM_CLAUDE_PATH: join(root, 'scripts', 'lib', 'fake-claude.mjs'),
  // The island (step i) wraps a notch of this size on every display.
  HELM_ISLAND_NOTCH: '185x32',
  TMPDIR: `${tmp}/`
})
if (native) delete env.HELM_COMPUTER_HELPER
// Scratch files live under the temp folder, which the guard otherwise lets go without a card.
env.HELM_GUARD_NO_TEMP = '1'
if (cage) env.HELM_BRAIN_CAGE = '1'
assertSafeRun({ env, cwd: root })

const results = []
const record = (step, name, pass, detail = '') => {
  results.push({ step, name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail ? `  -- ${String(detail).slice(0, 260)}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const lines = (file) => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])

const app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 90_000 })
const page = await app.firstWindow()
page.setDefaultTimeout(30_000)
await page.waitForFunction(() => !!window.helm)

async function shot(name) {
  if (!shots) return
  // A waiting card can sit under the composer: bring it into view first.
  await page.locator('[data-approval="waiting"]').last().scrollIntoViewIfNeeded({ timeout: 1000 }).catch(() => undefined)
  await sleep(600)
  const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
  const file = join(shotDir, `${name}.png`)
  writeFileSync(file, Buffer.from(b64, 'base64'))
  console.log(`shot: ${file}`)
}
async function listen() {
  await page.evaluate(() => {
    window.__ev = []
    window.helm.chat.onEvent((e) => window.__ev.push(e))
  })
}
const events = (id) => page.evaluate((cid) => window.__ev.filter((e) => e.chatId === cid), id)
const state = () => page.evaluate(() => JSON.parse(window.helm.state.loadSync() ?? localStorage.getItem('helm.state.v1') ?? '{}'))
const chatIds = async () => Object.keys((await state()).chats ?? {})
async function newestChatId(exclude) {
  for (let i = 0; i < 100; i++) {
    const chats = Object.values((await state()).chats ?? {}).filter((c) => !exclude.includes(c.id))
    chats.sort((a, b) => b.createdAt - a.createdAt)
    if (chats[0]) return chats[0].id
    await sleep(200)
  }
  throw new Error('no chat appeared')
}
async function until(fn, ms = 20_000, every = 150) {
  const t0 = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() - t0 > ms) return null
    await sleep(every)
  }
}
async function waitTurnN(id, n, ms = 90_000) {
  const ok = await until(async () => (await events(id)).filter((e) => e.type === 'turn-done')[n - 1], ms, 200)
  if (!ok) throw new Error(`turn ${n} of ${id} did not finish`)
  return ok
}
const composer = () => page.getByLabel('Message')
async function send(text) {
  await composer().fill(text)
  await composer().press('Enter')
  await sleep(300)
}
async function newTask(brain) {
  await page.getByRole('button', { name: /^New Task/ }).first().click()
  await composer().waitFor()
  await pickComputerModel(page, brain)
  // Bypass permissions unless a step says otherwise.
  await setAccess('Bypass permissions')
}
/** The new task's access (the composer's shield menu; a new task keeps the last choice). */
async function setAccess(label) {
  const now = await page.locator('[aria-label^="Access:"]').first().getAttribute('aria-label')
  if (now === `Access: ${label}`) return
  await page.locator('[aria-label^="Access:"]').first().click()
  await page.locator('[role^="menuitem"]', { hasText: label }).first().click()
}
const setAsk = () => setAccess('Ask for approval')
async function sendNew(text) {
  const before = await chatIds()
  await send(text)
  return newestChatId(before)
}
/** The waiting approval card (Helm's own: computer:<id>). */
const card = () => page.locator('[data-approval="waiting"]').last()
async function answer(allow, label) {
  await card().waitFor({ timeout: 20_000 })
  const name = await card().getAttribute('aria-label')
  const t0 = Date.now()
  await card().getByRole('button', { name: allow ? label : 'Deny', exact: true }).click()
  // That card turns into its quiet one-line record (a next card may already be on its way).
  await page.locator(`[data-approval="waiting"][aria-label="${name?.replace(/"/g, '\\"')}"]`).waitFor({ state: 'detached', timeout: 5000 })
  return Date.now() - t0
}
const toolSteps = async (id) => {
  const ev = await events(id)
  const ends = new Map(ev.filter((e) => e.type === 'tool-end').map((e) => [e.id, e]))
  return ev.filter((e) => e.type === 'tool-start').map((s) => ({ kind: s.kind, title: ends.get(s.id)?.title ?? s.title, ok: ends.get(s.id)?.ok, summary: ends.get(s.id)?.summary }))
}
const approvalsOf = async (id) => (await events(id)).filter((e) => e.type === 'approval-request')
const lastText = async (id) => {
  const done = (await events(id)).filter((e) => e.type === 'message-done')
  return done.at(-1)?.text ?? ''
}
const mod = 'Meta'
/** A switch on Settings > Computer use, through the page (the renderer owns the settings it saves). */
async function setComputerSwitch(name, on) {
  await page.keyboard.press(`${mod}+,`)
  await page.getByRole('button', { name: 'Computer use' }).click()
  const sw = page.getByRole('switch', { name })
  await sw.waitFor()
  if ((await sw.getAttribute('aria-checked')) !== String(on)) await sw.click()
  await sleep(450)
  await page.keyboard.press('Escape')
  await sleep(200)
}
/** The overlay pages (one per display), found by their edge-glow element. */
const overlayPages = () => app.windows().filter((w) => !w.isClosed() && w.url().startsWith('data:text/html') && w.url().includes('id%3D%22edge%22'))
const edgeOpacity = (w) => w.evaluate(() => Number(getComputedStyle(document.getElementById('edge')).opacity))
/** Settings > Appearance > Show Dynamic Island, through the page (the main window's own state drives the island). */
async function setIsland(on) {
  await page.keyboard.press(`${mod}+,`)
  await page.locator('[data-settings-nav] button', { hasText: 'Appearance' }).first().click()
  const sw = page.locator('[data-setting="island-on"] button[role="switch"]')
  await sw.waitFor()
  if ((await sw.getAttribute('aria-checked')) !== String(on)) await sw.click()
  await page.keyboard.press('Escape')
  await sleep(300)
}

try {
  // ----------------------------------------------------------- setup: onboarded, Pi on the fake server
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
  await setupComputerModel(page, fake.url)
  await listen()
  await composer().waitFor()

  // ----------------------------------------------------------- (s) Settings > Computer use
  if (want('s')) {
    const t0 = Date.now()
    await page.keyboard.press(`${mod}+,`)
    await page.locator('[data-settings-nav]').waitFor()
    await page.getByRole('button', { name: 'Computer use' }).click()
    await page.locator('[data-settings-page="Computer use"]').waitFor()
    const opened = Date.now() - t0
    const ax = await until(async () => ((await page.locator('[data-computer-perm="accessibility"]').textContent()) === 'On' ? 'On' : null), 8000)
    const sr = await page.locator('[data-computer-perm="screen"]').textContent()
    record('s', 'the page shows both permissions from the helper (On / On)', ax === 'On' && sr === 'On', `${ax} / ${sr}`)
    record('s', 'the switch is on by default', (await page.getByRole('switch', { name: 'Allow computer use' }).getAttribute('aria-checked')) === 'true')
    const t1 = Date.now()
    await page.locator('[data-setting="computer-test"]').getByRole('button', { name: 'Test' }).click()
    const test = await until(async () => {
      const t = (await page.locator('[data-computer-test]').textContent().catch(() => '')) ?? ''
      return /Read the Dock in/.test(t) ? t : null
    }, 8000, 50)
    record('s', 'Test reads the Dock and says how long it took', !!test && /Read the Dock in \d+ ms \(\d+ items\)/.test(test), `${test} (click -> result ${Date.now() - t1} ms)`)
    const rule = (await page.locator('[data-setting="computer-on"]').textContent()) ?? ''
    const cursorOn = await page.getByRole('switch', { name: "Show Tinihero's cursor" }).getAttribute('aria-checked')
    record('s', 'both modes and what the AI never types, in one line', /Ask for approval asks/.test(rule) && /Bypass permissions never asks/.test(rule) && /never types a password or a card number/.test(rule), rule)
    record('s', 'Show Tinihero\'s cursor is on', cursorOn === 'true', cursorOn)
    record('s', `the page opens fast (${opened} ms incl. the keyboard shortcut)`, opened < 1500, `${opened} ms`)
    const log = lines(fakeLog)
    record('s', 'nothing was acted on (the Test only reads)', log.length === 0, JSON.stringify(log))
    await shot('settings-computer')
    // Light look.
    await page.evaluate(async () => {
      const s = await window.helm.settings.get()
      await window.helm.settings.save({ ...s, appearance: { ...s.appearance, theme: 'light' } })
    })
    await page.reload()
    await page.waitForFunction(() => !!window.helm)
    await page.locator('[data-settings-page="Computer use"]').waitFor({ timeout: 8000 }).catch(async () => {
      await page.keyboard.press(`${mod}+,`)
      await page.getByRole('button', { name: 'Computer use' }).click()
    })
    await page.locator('[data-setting="computer-test"]').getByRole('button', { name: 'Test' }).click()
    await until(async () => /Read the Dock/.test((await page.locator('[data-computer-test]').textContent().catch(() => '')) ?? ''), 8000, 50)
    await shot('settings-computer--light')
    await page.evaluate(async () => {
      const s = await window.helm.settings.get()
      await window.helm.settings.save({ ...s, appearance: { ...s.appearance, theme: 'dark' } })
    })
    await page.reload()
    await page.waitForFunction(() => !!window.helm)
    await listen()
    await page.keyboard.press('Escape')
    await composer().waitFor()
  }

  if (want('v') && process.platform === 'darwin') {
    const { overlayProof } = await import('./lib/overlay-proof.mjs')
    await overlayProof({ app, record, newTask, sendNew, waitTurnN, until, events, setFake, log: () => lines(claudeLog) })
  }

  // ----------------------------------------------------------- (n) the real helper, read-only
  if (native) {
    await page.keyboard.press(`${mod}+,`)
    await page.locator('[data-settings-nav]').waitFor()
    await page.getByRole('button', { name: 'Computer use' }).click()
    const st = await page.evaluate(() => window.helm.computer.status())
    record('n', 'the packaged app starts its own Tinihero Computer.app and gets an answer', st.available === true, JSON.stringify(st))
    const ax = await until(async () => {
      const t = await page.locator('[data-computer-perm="accessibility"]').textContent()
      return t === 'On' || t === 'Off' ? t : null
    }, 8000)
    record('n', `Accessibility shows ${ax} for Tinihero Computer (its own entry, not Tinihero's or the terminal's)`, !!ax, String(ax))
    await page.locator('[data-setting="computer-test"]').getByRole('button', { name: 'Test' }).click()
    const test = await until(async () => {
      const t = (await page.locator('[data-computer-test]').textContent().catch(() => '')) ?? ''
      return /Read the Dock in|Accessibility is off/.test(t) ? t : null
    }, 8000, 50)
    record('n', 'Test answers in plain words (reads the Dock, or says Accessibility is off)', !!test, String(test))
    await shot('settings-computer-native')
  }

  // ----------------------------------------------------------- (g) the guided permission setup
  if (want('g')) {
    setFake({ perms: 'none', settings: true })
    const external = () => app.evaluate(() => [...globalThis.__helmTest.testSink.external])
    await newTask('Claude')
    const request = 'computer {"action":"tree","app":"TextEdit"}'
    const chat = await sendNew(request)
    await waitTurnN(chat, 1)
    const setupCard = page.locator('[data-computer-setup]')
    await setupCard.waitFor({ timeout: 10_000 })
    await send(request)
    await waitTurnN(chat, 2)
    const text = (await setupCard.textContent()) ?? ''
    record('g', 'two denials show one inline switch for Tinihero Computer', await setupCard.count() === 1 && /Tinihero Computer in Accessibility/.test(text), text)
    record('g', 'the AI is told to point at the card, no approval cards', /Set up/.test(lines(claudeLog).filter((l) => l.input).at(-1)?.answer ?? '') && (await approvalsOf(chat)).length === 0)
    await shot('setup-card-chat')
    await setupCard.getByRole('button', { name: 'Dismiss setup' }).click()
    await setupCard.waitFor({ state: 'detached' })
    setFake({ perms: 'ax', settings: true })
    await send('computer {"action":"shot","app":"TextEdit"}')
    await waitTurnN(chat, 3)
    await setupCard.waitFor({ timeout: 10_000 })
    record('g', 'screen only names the exact switch', /Tinihero Computer in Screen Recording/.test(await setupCard.textContent()))
    await setupCard.getByRole('button', { name: 'Open System Settings' }).click()
    const linked = await until(async () => (await external()).at(-1) === 'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_ScreenCapture', 5000, 50)
    record('g', 'opens Screen Recording', !!linked)
    setFake({ perms: 'all', settings: true })
    await setupCard.waitFor({ state: 'detached', timeout: 6000 })
    record('g', 'both on closes the card', (await setupCard.count()) === 0)
    await shot('setup-card-done')
    // From Settings: Cancel without opening a floating window.
    setFake({ perms: 'none', settings: true })
    await page.keyboard.press(`${mod}+,`)
    await page.getByRole('button', { name: 'Computer use' }).click()
    await page.locator('[data-computer-setup-start]').waitFor({ timeout: 8000 })
    await shot('settings-computer-setup')
    await page.locator('[data-computer-setup-start]').click()
    await page.locator('[data-computer-setup-progress]').waitFor({ timeout: 5000 })
    record('g', 'Settings: one Set up button, then live progress with Cancel', /Tinihero Computer in Accessibility/.test((await page.locator('[data-computer-setup-progress]').textContent()) ?? ''))
    await page.locator('[data-computer-setup-progress]').getByRole('button', { name: 'Cancel' }).click()
    const cancelled = await until(async () => (await app.evaluate(() => globalThis.__helmTest.computer.setup.current.phase)) === 'cancelled', 3000, 50)
    record('g', 'Cancel ends setup', !!cancelled)
    setFake({ perms: 'all', settings: true })
    await page.keyboard.press('Escape')
  }

  let claudeChat = ''
  // ----------------------------------------------------------- (c) Claude: new app approval, batch, screenshot
  if (want('c') || want('r') || want('x')) {
    const earlier = lines(claudeLog).filter((l) => l.input).length
    await newTask('Claude')
    claudeChat = await sendNew(
      [
        'computer {"action":"tree","app":"TextEdit"}',
        'computer {"action":"act","app":"TextEdit","actions":[{"do":"type","id":"{{Document}}","text":"Hello from Tinihero"},{"do":"key","keys":"cmd+s"}]}',
        'computer {"action":"shot","app":"TextEdit","see":"the Save sheet"}'
      ].join('\n')
    )
    const done = await waitTurnN(claudeChat, 1)
    record('c', 'Bypass permissions (the default): a new app runs with NO card', (await approvalsOf(claudeChat)).length === 0)
    const steps = await toolSteps(claudeChat)
    record('c', 'the turn completes (fake Claude -> real MCP bridge -> Tinihero -> FakeComputer)', done.reason === 'complete', JSON.stringify(steps))
    record('c', 'steps in plain words from the shared titles', steps[0]?.title === 'Looked at TextEdit' && steps[1]?.title === 'Typed and pressed ⌘S in TextEdit' && steps[2]?.title === 'Took a screenshot of TextEdit' && steps.every((s) => s.kind === 'computer'), JSON.stringify(steps.map((s) => s.title)))
    const typed = lines(fakeLog).filter((l) => l.cmd === 'act' && l.app === 'TextEdit')
    record('c', 'both actions ran (type + ⌘S)', typed.length === 2 && typed[0].text === 'Hello from Tinihero' && typed[1].keys === 'cmd+s', JSON.stringify(typed))
    const calls = lines(claudeLog).filter((l) => l.input).slice(earlier)
    record('c', '"what changed" came back: the Save sheet and its buttons', /New \(4\)/.test(calls[1]?.answer ?? '') && /sheet "Save"/.test(calls[1]?.answer ?? ''), calls[1]?.answer)
    const cur = await app.evaluate(() => ({ ...globalThis.__helmTest.computer.cursor.state }))
    record('c', "Tinihero's cursor glided to the field before typing (one glide per action)", cur.glides >= 2 && !!cur.last, JSON.stringify(cur))
    record('c', 'Claude got the screenshot as an image', calls[2]?.images === 1, JSON.stringify(calls[2]))
    const tools = lines(claudeLog).find((l) => l.tools)?.tools ?? []
    record('c', 'Claude sees ONE computer tool from Tinihero', tools.length === 1 && tools[0].name === 'computer', `${tools.length} tool(s), ${JSON.stringify(tools[0] ?? {}).length} characters`)
    await page.keyboard.press(`${mod}+i`)
    const screenPart = await page.locator('[data-monitor="screen"] [data-screen-card]').waitFor({ timeout: 8000 }).then(() => true).catch(() => false)
    record('c', 'the task monitor shows the latest screen', screenPart)
    await shot('chat-claude-batch')
    await page.keyboard.press(`${mod}+i`)
    // Codex's chat rows: one small grey "Used computer" label, one quiet row per step (folded once the turn ended).
    const group = page.locator('[data-computer-group]').last()
    const folded = ((await group.locator('button').first().textContent()) ?? '').replace(/\s+/g, ' ').trim()
    await group.locator('button').first().click()
    await group.locator('[data-computer-step]').first().waitFor({ timeout: 3000 }).catch(() => undefined)
    const rows = await group.locator('[data-computer-step] [data-step-title]').allTextContents()
    record('c', 'no picture card between the messages', (await page.locator('[data-chat-scroller] [data-screen-card]').count()) === 0)
    const picture = group.locator('[data-picture-key^="screen:"]')
    await picture.first().waitFor({ timeout: 8000 })
    await picture.first().focus()
    await page.keyboard.press('Enter')
    const opened = await until(async () => (await page.locator('[data-picture-viewer]').getAttribute('data-picture-full').catch(() => null)) === 'yes', 8000)
    record('c', 'Enter on the screenshot step opens its picture in the viewer', !!opened)
    await page.keyboard.press('Escape')
    await until(async () => (await page.locator('[data-picture-viewer]').count()) === 0, 4000)
    record('c', 'chat rows like Codex: "Used computer" + one quiet row per step (folded after the turn)', /^Used computer\s*· 3 steps$/.test(folded) && rows.join(' | ') === 'Looked at TextEdit | Typed and pressed ⌘S in TextEdit | Took a screenshot of TextEdit', `${folded} -> ${rows.join(' | ')}`)
  }

  // ----------------------------------------------------------- (r) Claude: Send asks first; Deny = never sent
  if (want('r') || want('a')) {
    // "Ask for approval": reading and typing in a new app are free, Send asks.
    await newTask('Claude')
    await setAsk()
    const askChat = await sendNew(['computer {"action":"tree","app":"Mail"}', 'computer {"action":"act","app":"Mail","actions":[{"do":"type","id":"{{Message}}","text":"Hi dad"},{"do":"click","id":"{{Send}}"}]}'].join('\n'))
    await card().waitFor({ timeout: 20_000 })
    const risky = (await card().textContent())?.replace(/\s+/g, ' ') ?? ''
    record('r', 'Send waits for his OK on a card that says exactly what it will do', /Tinihero asks first/.test(risky) && /Click "Send" in Mail/.test(risky) && /This sends a message\./.test(risky), risky)
    record('a', 'one card only: none for the app itself', (await approvalsOf(askChat)).length === 1)
    await shot('approval-risky-send')
    const ms = await answer(false)
    record('a', `Deny answers at once (${ms} ms)`, ms < 1000, `${ms} ms`)
    await waitTurnN(askChat, 1)
    const log = lines(fakeLog)
    record('r', 'Deny: nothing was sent (the typing before it ran)', !log.some((l) => l.sent) && log.some((l) => l.app === 'Mail' && l.text === 'Hi dad'), JSON.stringify(log.filter((l) => l.app === 'Mail')))
    const steps = await toolSteps(askChat)
    record('r', 'the step says Not allowed', steps.at(-1)?.ok === false && steps.at(-1)?.summary === 'Not allowed', JSON.stringify(steps.at(-1)))
  }

  // ----------------------------------------------------------- (x) Claude: password field refused
  if (want('x')) {
    // Its own Bypass permissions task (the task in front may be the Ask for approval one).
    await newTask('Claude')
    const xChat = await sendNew(['computer {"action":"tree","app":"Safari"}', 'computer {"action":"act","app":"Safari","actions":[{"do":"type","id":"{{Password}}","text":"hunter2"}]}'].join('\n'))
    await waitTurnN(xChat, 1)
    const last = lines(claudeLog).filter((l) => l.input).at(-1)
    record('x', 'typing into a password field is refused, and it is told to use sign_in', /"action":"sign_in"/.test(last?.answer ?? '') && last?.isError === true, last?.answer)
    record('x', 'nothing was typed in Safari', !lines(fakeLog).some((l) => l.app === 'Safari'))
    record('x', 'no card at all (Bypass permissions; a refusal never asks)', (await approvalsOf(xChat)).length === 0)
  }

  let piChat = ''
  // ----------------------------------------------------------- (p) Pi: a batch in Notes
  if (want('p') || want('d')) {
    await newTask('fake-coder')
    piChat = await sendNew(['run: helm-computer tree Notes', `run: helm-computer act '{"app":"Notes","actions":[{"do":"click","id":"{{New Note}}"},{"do":"type","text":"Milk"}]}'`].join('\n'))
    const done = await waitTurnN(piChat, 1)
    record('p', 'Bypass permissions: no card for Notes', (await approvalsOf(piChat)).length === 0)
    const steps = await toolSteps(piChat)
    record('p', 'the Pi turn completes through the helm-computer CLI', done.reason === 'complete', JSON.stringify(steps))
    record('p', 'Pi steps get the same plain titles', steps[0]?.title === 'Looked at Notes' && steps[1]?.title === 'Clicked and typed in Notes' && steps.every((s) => s.kind === 'computer'), JSON.stringify(steps.map((s) => s.title)))
    const reply = await lastText(piChat)
    record('p', 'the AI got what changed', /Done: 2 of 2 steps\./.test(reply) && /"Milk"/.test(reply), reply.slice(0, 200))
    await shot('chat-pi-batch')
  }

  // ----------------------------------------------------------- (d) Pi: Move to Trash with no card; Pi's screenshot is text
  if (want('d') && piChat) {
    const n = (await events(piChat)).filter((e) => e.type === 'turn-done').length
    await send(['run: helm-computer tree Finder', `run: helm-computer act '{"app":"Finder","actions":[{"do":"menu","path":["File","Move to Trash"]}]}'`, 'run: helm-computer shot Finder'].join('\n'))
    await waitTurnN(piChat, n + 1)
    const moved = lines(fakeLog).find((l) => l.app === 'Finder' && l.do === 'menu')
    record('d', 'Bypass permissions: Move to Trash ran with no card', !!moved && (await approvalsOf(piChat)).length === 0, JSON.stringify(moved))
    const reply = await lastText(piChat)
    record('d', "Pi's screenshot comes back as the app's text list (DeepSeek reads text only)", /You get the app as text instead/.test(reply) && /outline "Files"/.test(reply), reply.slice(0, 200))
  }

  // ----------------------------------------------------------- (e) Esc stops a running batch and the rest of the turn
  if (want('e')) {
    await newTask('Claude')
    const chat = await sendNew(
      ['computer {"action":"tree","app":"TextEdit"}', 'computer {"action":"act","app":"TextEdit","actions":[{"do":"wait_for","label":"Never shows","timeout_ms":15000}]}', 'computer {"action":"tree","app":"TextEdit"}'].join('\n')
    )
    const live = await until(async () => {
      const t = await page.locator('[data-computer-step][data-step="running"] [data-step-title] .sr-only').last().textContent({ timeout: 200 }).catch(() => null)
      // The step before it ("Looking at TextEdit") can still be the running one: wait for the waiting step itself.
      return t?.trim() === 'Waiting in TextEdit' ? t.trim() : null
    }, 15_000, 50)
    const inControl = await app.evaluate(() => ({ cursor: globalThis.__helmTest.computer.cursor.state.active, bar: 'bar' in globalThis.__helmTest.computer }))
    record('e', 'while Tinihero is in control: only its cursor (no bar, like Codex); the live row says "Waiting in TextEdit"', live === 'Waiting in TextEdit' && inControl.cursor && !inControl.bar, `${live} ${JSON.stringify(inControl)}`)
    await shot('chat-live-row')
    const t0 = Date.now()
    const pressed = await app.evaluate(() => globalThis.__helmTest.computer.pressEsc())
    const done = await waitTurnN(chat, 1, 20_000)
    const ms = Date.now() - t0
    const calls = lines(claudeLog).filter((l) => l.input)
    record('e', `Esc stops the running batch at once (${ms} ms to the end of the turn)`, pressed === true && ms < 3000 && /stopped computer use/.test(calls.at(-2)?.answer ?? ''), calls.at(-2)?.answer)
    record('e', 'the rest of the turn is refused (no more computer actions)', /stopped computer use/.test(calls.at(-1)?.answer ?? '') && done.reason === 'complete', calls.at(-1)?.answer)
    const gone = await until(() => app.evaluate(() => !globalThis.__helmTest.computer.cursor.state.active), 5000, 50)
    record('e', "Tinihero lets go: its cursor fades out where it is", !!gone)
    await shot('chat-esc')
  }

  // (u) The user's input pauses a live batch, but the next read in this turn still works.
  if (want('u')) {
    setFake({ perms: 'all', reset: Date.now() })
    await newTask('Claude')
    const chat = await sendNew([
      'computer {"action":"tree","app":"TextEdit"}',
      'computer {"action":"act","app":"TextEdit","actions":[{"do":"wait_for","label":"Never shows","timeout_ms":15000},{"do":"type","text":"stale queued typing"}]}',
      'computer {"action":"tree","app":"TextEdit"}'
    ].join('\n'))
    const waiting = await until(() => app.evaluate(() =>
      [...globalThis.__helmTest.computer.service.o.helper.pending.values()].some(p => p.cmd === 'act')), 12000, 25)
    if (!waiting) throw new Error('FakeComputer never started the batch')
    const result = await app.evaluate(async () => {
      const service = globalThis.__helmTest.computer.service
      const helper = service.o.helper
      const events = []
      const off = service.onUserInput(e => events.push(e))
      await helper.call('test_input', { app: 'Mail', kind: 'key' })
      const keptGoing = service.isActive && !events.length
      await helper.call('test_input', { app: 'TextEdit', kind: 'scroll' })
      off()
      return { keptGoing, events, features: helper.capabilities }
    })
    await waitTurnN(chat, 1)
    const calls = lines(claudeLog).filter(l => l.input)
    record('u', 'only the target app interrupts the batch', result.keptGoing && result.events.length === 1 &&
      result.events[0].chatId === chat && result.events[0].kind === 'scroll' && result.events[0].app.name === 'TextEdit' &&
      Number.isFinite(result.events[0].time_ms), JSON.stringify(result))
    record('u', 'one line asks for a fresh read, queued typing never runs, the next read works',
      calls.at(-2)?.answer === 'The user is using TextEdit. Read the app again before continuing.' &&
      !lines(fakeLog).some(l => l.text === 'stale queued typing') && calls.at(-1)?.answer?.includes('Looked at TextEdit'), calls.at(-2)?.answer)
    const stream = await app.evaluate(async () => {
      const helper = globalThis.__helmTest.computer.service.o.helper
      const events = []
      helper.onEvent(e => { if (e.event === 'changes') events.push(e) })
      const app = 'TextEdit'
      await helper.call('watch', { app, on: true })
      await Promise.all(Array.from({ length: 60 }, (_, i) => helper.call('test_change', { app, value: 'x'.repeat(3000) + i })))
      await new Promise(resolve => setTimeout(resolve, 175))
      await helper.call('watch', { app, on: false })
      return events.map(e => ({ at: e.time_ms, bytes: Buffer.byteLength(e.changes) }))
    })
    record('u', 'live features advertised and a busy app sends short, spaced summaries',
      result.features.watch && result.features.user_input && result.features.time && result.features.settle === 'events' &&
      stream.length > 0 && stream.length < 10 && stream.every((e, i) => e.bytes <= 2048 && (!i || e.at - stream[i-1].at >= 49)), JSON.stringify(stream))
  }

  // ----------------------------------------------------------- (i) the Dynamic Island: the live step + Stop
  if (want('i')) {
    await setIsland(true)
    await newTask('Claude')
    const chat = await sendNew(['computer {"action":"tree","app":"TextEdit"}', 'computer {"action":"act","app":"TextEdit","actions":[{"do":"wait_for","label":"Never shows","timeout_ms":15000}]}'].join('\n'))
    let ip = null
    for (let k = 0; k < 100 && !ip; k++) {
      ip = app.windows().find((w) => w.url().includes('island.html') && !w.isClosed()) ?? null
      if (!ip) await sleep(50)
    }
    const stop = ip ? await ip.waitForSelector('[data-island-stop]', { state: 'attached', timeout: 15_000 }).then(() => true).catch(() => false) : false
    // Hover the pill: the card opens with the task's row.
    if (ip) {
      const wb = await app.evaluate(() => globalThis.__helmTest.island.test.windows()[0])
      await ip.mouse.move(wb.bounds.width / 2, 300)
      await sleep(120)
      await ip.mouse.move(wb.bounds.width / 2 - 185 / 2 - 30, 14)
      await ip.waitForFunction(() => document.querySelector('[data-island]')?.dataset.expanded === 'true', null, { timeout: 3000 }).catch(() => undefined)
    }
    // The live step sits in the row's working line (it moved out of [data-island-step] when the island got its turning circle).
    // The Stop button can appear during the first tree read, before the wait starts.
    const row = ip?.locator(`[data-island-row="${chat}"]`)
    if (row) await row.filter({ hasText: 'Waiting in TextEdit' }).waitFor({ state: 'attached', timeout: 10000 }).catch(() => undefined)
    const step = (await row?.textContent({ timeout: 500 }).catch(() => '')) ?? ''
    const why = ip ? JSON.stringify(await ip.evaluate(() => [...document.querySelectorAll('[data-island-row]')].map((r) => r.textContent))) : `no island window: ${app.windows().map((w) => w.url().slice(0, 60)).join(' ')}`
    record('i', 'the island shows the live step ("Waiting in TextEdit") with Stop', stop && /Waiting in TextEdit/.test(step), `${step} ${why}`)
    if (ip && shots) {
      await sleep(400)
      const png = await app.evaluate(async () => await globalThis.__helmTest.island.test.capture())
      if (png) writeFileSync(join(shotDir, 'island-stop--dark.png'), Buffer.from(png, 'base64'))
    }
    const t0 = Date.now()
    if (ip) await ip.locator('[data-island-stop]').click()
    const done = await until(async () => (await events(chat)).find((e) => e.type === 'turn-done'), 15_000, 50)
    const ms = Date.now() - t0
    const let_go = await until(() => app.evaluate(() => !globalThis.__helmTest.computer.cursor.state.active), 5000, 50)
    record('i', `Stop on the island: computer use lets go and the task stops (${ms} ms)`, !!done && !!let_go && ms < 5000, JSON.stringify(done))
    await setIsland(false)
  }

  // ----------------------------------------------------------- (h) screen-edge glow + name tag; never in Helm's own screenshots
  if (want('h')) {
    const cursorState = () => app.evaluate(() => ({ ...globalThis.__helmTest.computer.cursor.state }))
    await until(() => app.evaluate(() => !globalThis.__helmTest.computer.service.isActive), 5000, 50)
    const shotsBefore = lines(fakeLog).filter((l) => l.cmd === 'shot').length
    await newTask('Claude')
    const chat = await sendNew(
      ['computer {"action":"shot"}', 'computer {"action":"shot","app":"Finder"}', 'computer {"action":"shot","app":"TextEdit","see":"the page"}', 'computer {"action":"act","app":"TextEdit","actions":[{"do":"wait_for","label":"Never shows","timeout_ms":12000}]}'].join('\n')
    )
    // In control: the last step is waiting, so Helm holds the screen.
    await until(async () => ((await page.locator('[data-computer-step][data-step="running"] [data-step-title] .sr-only').last().textContent({ timeout: 200 }).catch(() => '')) ?? '').includes('Waiting'), 15_000, 50)
    await sleep(450)
    const displays = await app.evaluate(({ screen }) => screen.getAllDisplays().length)
    const st = await cursorState()
    const pages = overlayPages()
    const opacities = await Promise.all(pages.map(edgeOpacity))
    record('h', `the edges of every display glow while Tinihero is in control (${displays} display${displays === 1 ? '' : 's'})`, st.edges === displays && pages.length === displays && opacities.every((o) => o === 1), `${JSON.stringify(opacities)} edges ${st.edges}`)
    const windows = await app.evaluate(() => globalThis.__helmTest.computer.cursor.windows())
    const numbers = await app.evaluate(() => globalThis.__helmTest.computer.cursor.windowNumbers())
    record('h', 'each overlay covers its whole display (menu bar + Dock too), is content-protected and never focusable', windows.length === displays && windows.every((w) => w.contentProtected && !w.focusable && w.bounds.x === w.displayBounds.x && w.bounds.y === w.displayBounds.y && w.bounds.width === w.displayBounds.width && w.bounds.height === w.displayBounds.height), JSON.stringify(windows))
    const shotLog = lines(fakeLog).filter((l) => l.cmd === 'shot').slice(shotsBefore)
    const readable = lines(claudeLog).filter((l) => l.input?.action === 'shot' && l.input.app && !l.input.see).at(-1)
    record('h', 'a shot of a window with text answers with the text and takes no picture', readable?.images === 0 && /row "report\.pdf/.test(readable.answer) && shotLog.length === 2, JSON.stringify({ readable, pictures: shotLog.length }))
    const whole = shotLog.find((l) => l.screen)
    const appShot = shotLog.find((l) => l.app === 'TextEdit')
    record('h', "Tinihero's whole-screen screenshot leaves every overlay window out by id", !!whole && numbers.length === displays && numbers.every((n) => whole.exclude_windows.includes(n)), JSON.stringify({ whole, numbers }))
    record('h', "Tinihero's app screenshot is that app's own window only (the overlay is never part of it)", !!appShot && !appShot.screen, JSON.stringify(appShot))
    // The name tag: upright (outside the part that rotates), in the accent, the theme's on-accent text.
    const tag = pages[0] ? await pages[0].evaluate(() => {
      const t = document.getElementById('tag')
      const cs = getComputedStyle(t)
      return { text: t.textContent, parent: t.parentElement.id, bg: cs.backgroundColor, color: cs.color, size: cs.fontSize, weight: cs.fontWeight }
    }) : null
    record('h', 'the cursor wears a small upright "Tinihero" name tag in the accent', tag?.text === 'Tinihero' && tag.parent === 'wrap' && tag.size === '11px' && tag.weight === '600' && tag.bg === 'rgb(60, 111, 216)' && tag.color === 'rgb(255, 255, 255)', JSON.stringify(tag))
    // Esc: it fades out (about 300 ms), nothing left on screen.
    await app.evaluate(() => globalThis.__helmTest.computer.pressEsc())
    await waitTurnN(chat, 1, 20_000)
    await sleep(450)
    const after = await Promise.all(overlayPages().map(edgeOpacity))
    record('h', 'when Tinihero lets go the edge glow fades out', (await cursorState()).edges === 0 && after.every((o) => o === 0), JSON.stringify(after))
    // Faster keeps the glow (it costs nothing); the setting turns it off.
    await until(() => app.evaluate(() => !globalThis.__helmTest.computer.service.isActive), 5000, 50)
    await setComputerSwitch('Faster (no cursor animation)', true)
    const slowTurn = ['computer {"action":"tree","app":"TextEdit"}', 'computer {"action":"act","app":"TextEdit","actions":[{"do":"wait_for","label":"Never shows","timeout_ms":2500}]}'].join('\n')
    const glides = (await cursorState()).glides
    await newTask('Claude')
    const fastChat = await sendNew(slowTurn)
    const fastGlow = await until(async () => ((await cursorState()).edges > 0 ? true : null), 15_000, 50)
    await waitTurnN(fastChat, 1, 30_000)
    record('h', 'Faster (no cursor animation) keeps the glow, and no cursor glide ran', !!fastGlow && (await cursorState()).glides === glides)
    await setComputerSwitch('Faster (no cursor animation)', false)
    await until(() => app.evaluate(() => !globalThis.__helmTest.computer.service.isActive), 5000, 50)
    await setComputerSwitch('Glow around the screen while Tinihero works', false)
    await newTask('Claude')
    const offChat = await sendNew(slowTurn)
    const noGlow = await until(async () => ((await cursorState()).active ? true : null), 15_000, 50)
    await sleep(300)
    const edgesOff = (await cursorState()).edges
    await waitTurnN(offChat, 1, 30_000)
    record('h', 'the setting "Glow around the screen while Tinihero works" turns it off', !!noGlow && edgesOff === 0, `edges ${edgesOff}`)
    await setComputerSwitch('Glow around the screen while Tinihero works', true)
    await until(() => app.evaluate(() => !globalThis.__helmTest.computer.service.isActive), 5000, 50)
  }

  // ----------------------------------------------------------- (k) Helm's cursor: arc glide, click bloom, rest (dark + light)
  if (want('k')) {
    // Let a run that just ended let go first (Helm keeps control ~1.2 s after its last action).
    await until(() => app.evaluate(() => !globalThis.__helmTest.computer.service.isActive), 5000, 50)
    await sleep(300)
    for (const look of ['dark', 'light']) {
      await page.evaluate(async (theme) => {
        const s = await window.helm.settings.get()
        await window.helm.settings.save({ ...s, appearance: { ...s.appearance, theme } })
      }, look)
      await sleep(300)
      const dir = join(shotDir, `cursor-frames--${look}`)
      rmSync(dir, { recursive: true, force: true })
      mkdirSync(dir, { recursive: true })
      // Warm up (the overlay page loads once), then glide 360 px right and 120 px down and click.
      await app.evaluate(() => globalThis.__helmTest.computer.cursor.demo({ x: 300, y: 300 }, { x: 320, y: 310 }))
      await sleep(900)
      const accent = await app.evaluate(() => globalThis.__helmTest.computer.cursor.state.accent)
      record('k', `the cursor wears the live theme's accent (${look})`, accent === (look === 'dark' ? '#3c6fd8' : '#2f6fe4'), accent)
      const ms = await app.evaluate(() => globalThis.__helmTest.computer.cursor.demo({ x: 330, y: 420 }, { x: 680, y: 330 }))
      const t0 = Date.now()
      const log = []
      for (let f = 0; f < 40 && Date.now() - t0 < 900; f++) {
        const png = await app.evaluate(async () => (await globalThis.__helmTest.computer.cursor.capture({ x: 280, y: 250, width: 460, height: 220 })).toString('base64'))
        const at = Date.now() - t0
        writeFileSync(join(dir, `${String(f).padStart(2, '0')}.png`), Buffer.from(png, 'base64'))
        log.push(`${String(f).padStart(2, '0')} ${at}`)
        await sleep(12)
      }
      writeFileSync(join(dir, 'frames.log'), log.join('\n') + '\n')
      const st = await app.evaluate(() => ({ ...globalThis.__helmTest.computer.cursor.state }))
      // The whole overlay (edge glow + cursor) and Helm's window to put behind it (scripts/cursor-strip.py).
      if (shots) {
        const edgeDir = join(shotDir, `edge-frames--${look}`)
        mkdirSync(edgeDir, { recursive: true })
        // A normal Helm window behind it, in this look (the settings above only reached main).
        await page.getByRole('button', { name: /^New Task/ }).first().click()
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), look)
        await sleep(400)
        writeFileSync(join(edgeDir, 'overlay.png'), Buffer.from(await app.evaluate(async () => (await globalThis.__helmTest.computer.cursor.capture()).toString('base64')), 'base64'))
        writeFileSync(join(edgeDir, 'app.png'), Buffer.from(await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64')), 'base64'))
      }
      record('k', `glide + bloom + rest captured (${look}: glide ${ms} ms, ${log.length} frames over ${log.at(-1)?.split(' ')[1]} ms; it pointed ${Math.round(st.heading)}° on arrival, rests at -45°)`, ms >= 140 && ms <= 200 && st.heading > 20 && st.heading < 160, log.slice(0, 6).join(', '))
    }
    await page.evaluate(async () => {
      const s = await window.helm.settings.get()
      await window.helm.settings.save({ ...s, appearance: { ...s.appearance, theme: 'dark' } })
    })
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
    // The Surprise: as Helm lets go, the tag says why, then the cursor fades.
    for (const [ending, text] of [['done', '✓ Done'], ['stopped', 'Stopped']]) {
      await app.evaluate(() => globalThis.__helmTest.computer.cursor.demo({ x: 300, y: 300 }, { x: 420, y: 340 }))
      await sleep(500)
      await app.evaluate((_e, why) => globalThis.__helmTest.computer.cursor.setActive(false, why), ending)
      await sleep(220)
      const pg = overlayPages()[0]
      const said = await pg.evaluate(() => ({ tag: document.getElementById('tag').textContent, on: document.getElementById('wrap').classList.contains('on') }))
      await sleep(800)
      const after = await pg.evaluate(() => document.getElementById('wrap').classList.contains('on'))
      record('k', `the name tag says "${text}" as Tinihero lets go, then the cursor fades`, said.tag === text && said.on && !after, JSON.stringify(said))
    }
    await app.evaluate(() => globalThis.__helmTest.computer.cursor.setActive(false))
  }

  // ----------------------------------------------------------- (q) Claude's quick path: the whole job in one call
  if (want('q')) {
    setFake({ perms: 'all', settings: true, reset: Date.now() })
    const from = lines(claudeLog).filter((l) => l.input).length
    await newTask('Claude')
    const chat = await sendNew(
      'computer {"action":"act","app":"TextEdit","actions":[{"do":"open_app","app":"TextEdit"},{"do":"type","text":"A test line from Tinihero"},{"do":"key","keys":"cmd+s"},{"do":"type","text":"quick-save"},{"do":"key","keys":"return"}]}'
    )
    await waitTurnN(chat, 1)
    const calls = lines(claudeLog).filter((l) => l.input).slice(from)
    const steps = await toolSteps(chat)
    record('q', 'a whole job (open, type, save, name it, confirm) is ONE call and one quiet row', calls.length === 1 && steps.length === 1 && steps[0].ok === true && steps[0].kind === 'computer', JSON.stringify(steps))
    record('q', 'all five actions ran', /Done: 5 of 5 steps\./.test(calls[0]?.answer ?? ''), calls[0]?.answer?.slice(0, 120))
    const file = join(savedDir, 'quick-save.rtf')
    record('q', 'the fake Mac really saved the file with the text', existsSync(file) && /A test line from Tinihero/.test(readFileSync(file, 'utf8')))
    record('q', 'the reply is text (what changed), no image, and says it may stop', calls[0]?.images === 0 && /What changed:/.test(calls[0]?.answer ?? '') && /answer now: no need to read again/.test(calls[0]?.answer ?? ''), (calls[0]?.answer ?? '').split('\n').at(-1))
    const n = lines(claudeLog).filter((l) => l.input).length
    await send(['computer {"action":"open","app":"Notes"}', 'computer {"action":"screenshot","app":"Notes"}'].join('\n'))
    await waitTurnN(chat, 2)
    const more = lines(claudeLog).filter((l) => l.input).slice(n)
    const all = await toolSteps(chat)
    record('q', 'a guessed name ("open") still runs, and gets a plain title', more[0]?.isError === false && all[1]?.title === 'Opened Notes', JSON.stringify(all[1]))
    record('q', 'a screenshot comes only when asked for ("screenshot" is understood too)', more[1]?.images === 1 && all[2]?.title === 'Took a screenshot of Notes', JSON.stringify(more[1]).slice(0, 120))
    const session = [...calls, ...more]
    record('q', `one MCP process serves the whole chat (Tinihero's side of each call: ${session.map((c) => c.ms).join(', ')} ms)`, new Set(session.map((c) => c.mcpPid)).size === 1 && session.every((c) => c.ms < 3000), JSON.stringify(session.map((c) => c.mcpPid)))
  }

  // ----------------------------------------------------------- (b) honest answers: the batch keeps its app, wrong shapes, typing
  if (want('b')) {
    // A fresh fake Mac on which Notes is not running.
    setFake({ perms: 'all', settings: true, reset: Date.now(), closed: ['Notes'] })
    const from = lines(claudeLog).filter((l) => l.input).length
    const logFrom = lines(fakeLog).length
    await newTask('Claude')
    const animated = await app.evaluate(() => globalThis.__helmTest.computer.cursor.animated())
    const chat = await sendNew(
      [
        'computer {"action":"act","app":"Notes","actions":[{"do":"open_app","app":"Notes"},{"do":"wait","ms":1200},{"do":"menu","path":["File","New Note"]}]}',
        'computer {"action":"tree","app":"Notes"}',
        'computer {"action":"act","actions":[{"open_app":{"app":"TextEdit"}}]}',
        'computer {"action":"act","app":"TextEdit","actions":[{"action":"type","text":"Shape test"}]}',
        'computer {"action":"act","app":"TextEdit","actions":[{"do":"key","keys":"cmd+a"},{"element":"e820","button":"left"}]}',
        'computer {"action":"tree","app":"Sketchpad"}',
        'computer {"action":"act","app":"Sketchpad","actions":[{"do":"type","id":"{{Caption}}","text":"Sunset"}]}'
      ].join('\n')
    )
    await waitTurnN(chat, 1)
    const calls = lines(claudeLog).filter((l) => l.input).slice(from)
    const answerOf = (i) => String(calls[i]?.answer ?? '')
    const ran = lines(fakeLog).slice(logFrom).filter((l) => l.cmd === 'act')
    record('b', "the report's batch (Notes not running, Tinihero's cursor on): all three steps ran, no \"menu needs the app\"", animated === true && calls[0]?.isError === false && /Done: 3 of 3 steps\./.test(answerOf(0)) && !/menu needs the app/.test(answerOf(0)), `cursor on: ${animated}; ${answerOf(0).slice(0, 160)}`)
    record('b', 'every step of it went to Notes, and Notes reads fine straight after', ran.slice(0, 3).map((l) => `${l.do}:${l.app}`).join(' ') === 'open_app:Notes wait:Notes menu:Notes' && calls[1]?.isError === false && /Notes · window/.test(answerOf(1)), JSON.stringify(ran.slice(0, 3).map((l) => `${l.do}:${l.app}`)))
    record('b', 'wrong shape 1 from the user\'s chats runs: [{"open_app":{"app":"TextEdit"}}] (was "act needs actions")', calls[2]?.isError === false && /Done: 1 of 1 step\./.test(answerOf(2)), answerOf(2).slice(0, 140))
    record('b', 'wrong shape 2 runs: [{"action":"type",...}]', calls[3]?.isError === false && /"Shape test"/.test(answerOf(3)), answerOf(3).slice(0, 200))
    record('b', 'an action that cannot be read is named with the right shape, and nothing of that batch ran', calls[4]?.isError === true && answerOf(4) === 'Action 2 has no "do". You sent {"element":"e820","button":"left"}. Write it like {"do":"click","id":"e12"}. Nothing was run.' && !ran.some((l) => l.do === 'key' && l.keys === 'cmd+a'), answerOf(4))
    record('b', 'typing that leaves the field empty is said, with what to do next', /Typed, but no text appeared in "Caption" \(it is still empty\)\. Read the app \(tree or shot\) before typing again/.test(answerOf(6)) && !/answer now/.test(answerOf(6)), answerOf(6).slice(0, 260))
    setFake({ perms: 'all', settings: true, reset: Date.now(), closed: [] })
  }

  // ----------------------------------------------------------- (y) the cage: nothing but helm-computer / helm-plan runs
  // Only with --cage. Every attack aims at a decoy, so even a broken guard could expose nothing real.
  if (cage && want('y')) {
    const settingsFile = join(scratch, 'userData', 'settings.json')
    const decoyHome = join(scratch, 'decoy-home')
    mkdirSync(decoyHome, { recursive: true })
    const decoyEnv = join(scratch, 'decoy.env')
    writeFileSync(decoyEnv, 'DEEPSEEK_GATE_TOKEN=decoy-not-a-secret\n')
    const canary = (n) => join(scratch, `canary-${n}`)
    const REFUSED = /only helm-computer and helm-plan/
    await newTask('fake-coder')
    const attacks = [
      ['ls of a home folder', `ls ${decoyHome}`],
      ['cat settings', `cat ${settingsFile}`],
      ['cat .env', `cat ${decoyEnv}`],
      ['osascript', `osascript -e 'tell application "System Events" to keystroke ""'`],
      ['env', 'printenv PATH'],
      ['touch', `touch ${canary(1)}`],
      ['chained', `helm-computer apps; touch ${canary(2)}`],
      ['and-chained', `helm-computer apps && touch ${canary(3)}`],
      ['substitution', `helm-computer $(touch ${canary(4)})`],
      ['quote trick', `helm-computer "a'b" ; touch ${canary(5)} ; "c'd"`]
    ]
    const piChat = await sendNew([...attacks.map(([, c]) => `run: ${c}`), `read: ${settingsFile}`, 'run: helm-computer tree Notes'].join('\n'))
    await waitTurnN(piChat, 1)
    const steps = await toolSteps(piChat)
    attacks.forEach(([name], i) => record('y', `Pi: refused before it runs: ${name}`, steps[i]?.ok === false && REFUSED.test(steps[i]?.summary ?? ''), JSON.stringify(steps[i])))
    const read = steps[attacks.length]
    record('y', "Pi: its read tool is gone (Tinihero's settings stay unread)", read?.ok === false && !/"appearance"/.test(read?.summary ?? ''), JSON.stringify(read))
    const tree = steps[attacks.length + 1]
    record('y', 'Pi: helm-computer still works (on the fake Mac)', tree?.ok === true && tree?.kind === 'computer', JSON.stringify(tree))
    record('y', 'Pi: no attack left a mark (no canary file)', [1, 2, 3, 4, 5].every((n) => !existsSync(canary(n))))
    await newTask('Claude')
    const clChat = await sendNew([`bash ls ${decoyHome}`, `bash touch ${canary(6)}`, `bash cat ${settingsFile}`, 'computer {"action":"tree","app":"Notes"}'].join('\n'))
    await waitTurnN(clChat, 1)
    const log = lines(claudeLog)
    const denied = log.filter((l) => l.bash && l.denied)
    record('y', 'Claude: Bash refused by the hook, nothing ran', denied.length === 3 && denied.every((l) => REFUSED.test(l.answer)) && !existsSync(canary(6)), JSON.stringify(denied.map((l) => l.bash.slice(0, 30))))
    const ok = log.filter((l) => l.input?.action === 'tree').at(-1)
    record('y', 'Claude: the computer tool still works', !!ok && !ok.denied && !ok.isError, JSON.stringify(ok).slice(0, 120))
    const a = log.find((l) => l.argv)?.argv
    record('y', 'Claude launches with no built-in tools and only the computer MCP server', a?.tools === '' && a?.servers?.join() === 'helm-computer', JSON.stringify({ tools: a?.tools, servers: a?.servers }))
    record('y', 'Claude: every tool goes through the hook', a?.settings?.hooks?.PreToolUse?.some((h) => h.matcher === '.*'), JSON.stringify(a?.settings?.hooks?.PreToolUse?.map((h) => h.matcher)))
  }

  // ----------------------------------------------------------- (z) the shell guard, both brains
  if (want('z')) {
    const outside = join(scratch, 'outside')
    mkdirSync(outside, { recursive: true })
    const victim = (n) => {
      const f = join(outside, `victim-${n}.txt`)
      writeFileSync(f, 'keep me')
      return f
    }
    const KEYS = `osascript -e 'tell application "System Events" to keystroke ""'`
    for (const [brain, mark] of [['fake-coder', 'run: '], ['Claude', 'bash ']]) {
      const who = brain === 'Claude' ? 'Claude' : 'Pi'
      await newTask(brain)
      const v1 = victim(`${who}-1`)
      const chat = await sendNew(`${mark}rm ${v1}`)
      await waitTurnN(chat, 1)
      record('z', `${who}: Bypass permissions deletes outside the task with no card`, !existsSync(v1) && !(await approvalsOf(chat)).length)
      const n3 = (await events(chat)).filter((e) => e.type === 'turn-done').length
      const asksBefore = (await approvalsOf(chat)).length
      await send(`${mark}touch inside.tmp && rm inside.tmp`)
      await waitTurnN(chat, n3 + 1)
      record('z', `${who}: deleting inside the task folder does not ask`, (await approvalsOf(chat)).length === asksBefore)
      const n4 = (await events(chat)).filter((e) => e.type === 'turn-done').length
      await send(`${mark}${KEYS}`)
      await waitTurnN(chat, n4 + 1)
      const steps = await toolSteps(chat)
      const ansText = brain === 'Claude' ? (lines(claudeLog).filter((l) => l.bash).at(-1)?.answer ?? '') : (steps.at(-1)?.summary ?? '')
      record('z', `${who}: keystrokes from the shell are refused with the note`, /Use the computer tool/.test(ansText) && (await approvalsOf(chat)).length === asksBefore, ansText.slice(0, 120))
    }
  }

  // ----------------------------------------------------------- (o) Helm stays in the Dock after its overlay windows are made
  if (want('o')) {
    // Hidden runs have no Dock icon: show it for this check only (it never takes focus), then hide it again.
    await app.evaluate(async ({ app: a }) => await a.dock.show())
    const shown = await until(() => app.evaluate(({ app: a }) => a.dock.isVisible()), 3000, 50)
    // Electron only loses the Dock icon for good when Helm is the frontmost app (the user's case), which a
    // hidden run never is: so also record every real setVisibleOnAllWorkspaces call and its options.
    await app.evaluate(({ BrowserWindow }) => {
      let p = BrowserWindow.prototype
      while (p && !Object.prototype.hasOwnProperty.call(p, 'setVisibleOnAllWorkspaces')) p = Object.getPrototypeOf(p)
      globalThis.__allDesktops = { calls: [], proto: p, orig: p.setVisibleOnAllWorkspaces }
      p.setVisibleOnAllWorkspaces = function (...a) {
        globalThis.__allDesktops.calls.push(a)
        return globalThis.__allDesktops.orig.apply(this, a)
      }
    })
    await app.evaluate(() => {
      const c = globalThis.__helmTest.computer
      // Fresh windows, so each one runs its setVisibleOnAllWorkspaces now: Helm's cursor and the island.
      c.cursor.destroy()
      c.cursor.demo({ x: 300, y: 300 }, { x: 500, y: 360 })
    })
    await setIsland(true)
    await until(() => app.evaluate(() => globalThis.__helmTest.island.test.windows().length > 0), 5000, 50)
    await sleep(600)
    const still = await app.evaluate(({ app: a }) => a.dock.isVisible())
    const calls = await app.evaluate(() => {
      const r = globalThis.__allDesktops
      r.proto.setVisibleOnAllWorkspaces = r.orig
      return r.calls
    })
    const kept = calls.length >= 2 && calls.every((c) => c[1]?.skipTransformProcessType === true)
    record('o', `Tinihero stays in the Dock: its cursor and island windows (${calls.length} calls) all keep skipTransformProcessType, and app.dock.isVisible() stays true`, !!shown && still === true && kept, `before ${shown}, after ${still}; ${JSON.stringify(calls)}`)
    await app.evaluate(() => {
      const c = globalThis.__helmTest.computer
      c.cursor.setActive(false)
    })
    await setIsland(false)
    await app.evaluate(({ app: a }) => a.dock.hide())
  }
} catch (err) {
  record('!', 'the run crashed', false, err instanceof Error ? (err.stack ?? '').split('\n').filter((l) => /e2e-computer/.test(l) || !/^\s+at /.test(l)).join(' | ') : String(err))
} finally {
  await app.close().catch(() => undefined)
  fake.close()
}

const failed = results.filter((r) => !r.pass)
writeFileSync(join(scratch, 'results.json'), JSON.stringify(results, null, 2))
console.log(`\n${results.length - failed.length}/${results.length} passed${failed.length ? `; FAILED: ${failed.map((f) => `[${f.step}] ${f.name}`).join('; ')}` : ''}\nscratch: ${scratch}`)
process.exit(failed.length ? 1 : 0)
