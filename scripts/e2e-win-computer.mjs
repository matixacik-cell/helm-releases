#!/usr/bin/env node
/**
 * Windows computer use when Windows Security holds or blocks helm-tools.exe (a school PC), on the real app, hidden,
 * free, on a Mac: `HELM_TEST_WINDOWS_COMPUTER=1` makes computer use wait for the helm-tools check like on Windows,
 * a FAKE helm-tools (a shell script whose answer we switch) stands in for helm-tools.exe, the FakeComputer for the
 * desktop, Pi on the fake OpenAI server for the AI, and `HELM_FAKE_PLATFORM=win32` draws the Windows look.
 *
 *   c  checking: the first try hangs (antivirus still scanning): Settings says "Checking", Try again waits
 *   b  blocked: every try fails ("Access is denied."): native-tools.log has each try with its exit code and stderr;
 *      Settings shows the Windows text + Try again (never the Mac "Helm Computer is missing" text); a chat's AI is
 *      told what the user can do; starting that chat checked the helper again (a "chat" line in the log)
 *   r  Try again after the user allowed it: the helper is proven, Settings shows computer use ready
 *   p  the SAME chat picks it up on its next message: the brain restarts with the computer tool, which really runs
 *
 *   npm run package && node scripts/safe-run.mjs node scripts/e2e-win-computer.mjs   (--dev: out/, --no-shots, --shots=<dir>)
 */
import './lib/forget-dist-on-exit.mjs'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { startFakeOpenAI } from './lib/fake-openai.mjs'
import { assertSafeRun, sanitizeEnv } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const dev = argv.includes('--dev')
const shots = !argv.includes('--no-shots')
const keep = argv.includes('--keep')
const shotDir = arg('shots') ?? join(root, 'test-output', 'screenshots', 'win-computer')
const exe = dev ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
if (exe && !existsSync(exe)) {
  console.error('No packaged app. Run `npm run package` first (or pass --dev).')
  process.exit(2)
}

const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-win-computer-'))
const home = join(scratch, 'home')
const tmp = join(scratch, 'tmp')
const userData = join(scratch, 'userData')
for (const d of [home, tmp, join(scratch, 'bin')]) mkdirSync(d, { recursive: true })
writeFileSync(join(scratch, 'helm.env'), '')

// The fake helm-tools.exe: `version` answers as the mode file says; anything else fails (Helm then uses its TypeScript tools).
const mode = join(scratch, 'tools-mode')
const setMode = (m) => writeFileSync(mode, m)
const tools = join(scratch, 'bin', 'helm-tools')
writeFileSync(
  tools,
  `#!/bin/sh
[ "$1" = "version" ] || exit 1
case "$(cat "${mode}")" in
  ok) echo "helm-tools 0.1.0-fake" ;;
  hang) exec sleep 600 ;;
  *) echo "Access is denied." >&2; exit 1 ;;
esac
`
)
chmodSync(tools, 0o755)
setMode('hang')

const fakeState = join(scratch, 'fake-state.json')
writeFileSync(fakeState, JSON.stringify({ perms: 'all', settings: false }))
const fake = await startFakeOpenAI({ model: 'fake-coder', keepBodies: true })
// Each try waits this long: long enough that the page is up while the first one still hangs.
const VERIFY_MS = 15000

const env = { ...sanitizeEnv(process.env).env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL', 'HELM_TOOLS_BIN']) delete env[k]
Object.assign(env, {
  HOME: home,
  HELM_HIDDEN: '1',
  HELM_SCALE: '2',
  HELM_USER_DATA: userData,
  HELM_ENV_FILE: join(scratch, 'helm.env'),
  HELM_CHATS_DIR: join(scratch, 'Chats'),
  HELM_HOME: join(scratch, 'Tinihero-Home'),
  HELM_SKILLS_DIR: join(scratch, 'skills'),
  HELM_CLAUDE_DIR: join(scratch, 'claude'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_AUTOMATIONS_OS: 'off',
  HELM_UPDATE_DELAY_MS: '600000000',
  // Windows, simulated: the helper check gates computer use; the Windows look on screen.
  HELM_TEST_WINDOWS_COMPUTER: '1',
  HELM_FAKE_PLATFORM: 'win32',
  HELM_TOOLS_BIN: tools,
  HELM_TOOLS_VERIFY_MS: String(VERIFY_MS),
  HELM_COMPUTER_HELPER: join(root, 'scripts', 'lib', 'fake-computer.mjs'),
  HELM_COMPUTER_FAKE_LOG: join(scratch, 'fake-computer.jsonl'),
  HELM_COMPUTER_FAKE_STATE: fakeState,
  TMPDIR: `${tmp}/`
})
assertSafeRun({ env, cwd: root })

const results = []
const record = (step, name, pass, detail = '') => {
  results.push({ step, name, pass, ...(detail ? { detail: String(detail).slice(0, 600) } : {}) })
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail ? `  -- ${String(detail).slice(0, 400)}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms = 20_000, every = 150) {
  const t = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() - t > ms) return null
    await sleep(every)
  }
}
const logFile = join(userData, 'native-tools.log')
const log = () => (existsSync(logFile) ? readFileSync(logFile, 'utf8') : '')
const posts = () => fake.log.filter((l) => l.method === 'POST' && l.body).map((l) => JSON.parse(l.body))
const systemOf = (body) => {
  const m = (body.messages ?? []).find((x) => x.role === 'system' || x.role === 'developer')
  return typeof m?.content === 'string' ? m.content : JSON.stringify(m?.content ?? '')
}
const computerLine = (body) => systemOf(body).split('\n').find((l) => l.startsWith('- Computer use')) ?? ''

const app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 90_000 })
const appOut = []
app.process().stderr?.on('data', (d) => appOut.push(String(d)))
const page = await app.firstWindow()
page.setDefaultTimeout(30_000)
await page.waitForFunction(() => !!window.helm)

async function shot(name) {
  if (!shots) return
  mkdirSync(shotDir, { recursive: true })
  await sleep(400)
  const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
  const file = join(shotDir, `${name}.png`)
  writeFileSync(file, Buffer.from(b64, 'base64'))
  console.log(`shot: ${file}`)
}
/** The look changes on a reload; the chat events seen so far are kept, and Settings > Computer use is shown again. */
async function theme(t) {
  const kept = await page.evaluate(() => window.__ev ?? [])
  await page.evaluate(async (look) => {
    const s = await window.helm.settings.get()
    await window.helm.settings.save({ ...s, appearance: { ...s.appearance, theme: look } })
  }, t)
  await page.reload()
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate((ev) => {
    window.__ev = ev
    window.helm.chat.onEvent((e) => window.__ev.push(e))
  }, kept)
  if (!(await page.locator('[data-settings-page="Computer use"]').waitFor({ timeout: 4000 }).then(() => true, () => false))) await openComputerSettings()
  await sleep(300)
}
/** Both looks of the page as it is now. */
async function shotBoth(name) {
  await shot(name)
  await theme('light')
  await shot(`${name}--light`)
  await theme('dark')
}
const state = () => page.evaluate(() => JSON.parse(localStorage.getItem('helm.state.v1') ?? '{}'))
const events = (id) => page.evaluate((cid) => window.__ev.filter((e) => e.chatId === cid), id)
async function waitTurn(id, n, ms = 60_000) {
  const ok = await until(async () => (await events(id)).filter((e) => e.type === 'turn-done')[n - 1], ms, 200)
  if (!ok) throw new Error(`turn ${n} of ${id} did not finish`)
}
const lastText = async (id) => (await events(id)).filter((e) => e.type === 'message-done').at(-1)?.text ?? ''
const composer = () => page.getByLabel('Message')
const helperRow = () => page.locator('[data-setting="computer-helper"]')
async function openComputerSettings() {
  await page.keyboard.press('Control+,')
  if (!(await page.locator('[data-settings-nav]').waitFor({ timeout: 3000 }).then(() => true, () => false))) await page.keyboard.press('Meta+,')
  await page.locator('[data-settings-nav]').waitFor()
  await page.getByRole('button', { name: 'Computer use' }).click()
  await page.locator('[data-settings-page="Computer use"]').waitFor()
}
async function closeSettings() {
  await page.keyboard.press('Escape')
  await page.locator('[data-settings-nav]').waitFor({ state: 'detached' })
}

let chatId = ''
try {
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
  await page.reload()
  await page.waitForFunction(() => !!window.helm)
  // The app saves its own settings right after onboarding: save ours until they stick.
  const piReady = await until(async () => {
    const s = await page.evaluate(() => window.helm.settings.get())
    if (s.brains?.custom?.model !== 'fake-coder' || s.appearance?.theme !== 'dark') {
      await page.evaluate(async (url) => {
        const now = await window.helm.settings.get()
        await window.helm.settings.save({ ...now, appearance: { ...now.appearance, theme: 'dark' }, brains: { ...now.brains, custom: { baseUrl: url, model: 'fake-coder' } } })
      }, fake.url)
      return false
    }
    return page.evaluate(async () => JSON.stringify(await window.helm.brains.setup(true)).includes('fake-coder'))
  }, 60_000, 1000)
  record('s', 'Pi is set up on the fake server', !!piReady)
  await page.reload()
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => {
    window.__ev = []
    window.helm.chat.onEvent((e) => window.__ev.push(e))
  })
  await composer().waitFor()

  // ------------------------------------------------------------------ c: checking (antivirus still scanning)
  // The startup tries may be over by now (a slow start): Try again while it still hangs starts one more.
  if (!(await page.evaluate(() => window.helm.computer.status())).checking) void page.evaluate(() => window.helm.computer.retry())
  const early = await until(async () => {
    const st = await page.evaluate(() => window.helm.computer.status())
    return st.checking ? st : null
  }, 5000)
  record('c', 'while the first try hangs, the status says checking (Windows text, Try again offered)', !!early && early.available === false && early.checking === true && early.retry === true && /starting its Windows helper/.test(early.reason ?? ''), JSON.stringify(early))
  await openComputerSettings()
  const checkingText = await helperRow().innerText().catch(() => '')
  record('c', 'Settings shows "Checking" and a Try again button that waits', /Checking/.test(checkingText) && (await page.locator('[data-computer-retry]').isDisabled()), checkingText.replace(/\n/g, ' | '))
  await shotBoth('settings-computer-checking')
  // From now on Windows "blocks" it.
  setMode('fail')

  // ------------------------------------------------------------------ b: blocked
  const blocked = await until(async () => {
    const st = await page.evaluate(() => window.helm.computer.status())
    return st.checking ? null : st
  }, VERIFY_MS * 2 + 10_000)
  record('b', 'after both tries: blocked, in plain Windows words (never the Mac helper-app text)', blocked?.reason === "Windows blocked Tinihero's helper (tinihero-tools.exe). Allow it in Windows Security, then press Try again." && blocked.retry === true && !/Helm Computer|Mac/.test(blocked.reason), JSON.stringify(blocked))
  const startup = log().split('\n').filter((l) => / startup try /.test(l))
  record('b', 'native-tools.log: the startup check made 2 tries of its own, each a line with what happened (no answer in time: stopped)', startup.length === 2 && /startup try 1\/2: .*helm-tools -> no answer in [\d.]+ s, stopped/.test(startup[0]) && /startup try 2\/2: .*helm-tools -> /.test(startup[1]), startup.join(' || '))
  const blockedText = await until(async () => {
    const t = await helperRow().innerText().catch(() => '')
    return /Blocked/.test(t) ? t : null
  }, 5000)
  record('b', 'Settings: "Blocked", the Windows reason and an enabled Try again; the switch is off and greyed', !!blockedText && /Windows blocked Tinihero's helper \(tinihero-tools\.exe\)\. Allow it in Windows Security, then press Try again\./.test(blockedText) && !(await page.locator('[data-computer-retry]').isDisabled()) && (await page.getByRole('switch', { name: 'Allow computer use' }).isDisabled()), (blockedText ?? '').replace(/\n/g, ' | '))
  const pageText = await page.locator('[data-settings-page="Computer use"]').innerText()
  record('b', 'the page speaks of the PC (no macOS permissions, Test reads the desktop)', /apps on your PC/.test(pageText) && !/Screen Recording|Set up computer use|Reads the Dock|Tinihero Computer/.test(pageText) && /Reads the desktop/.test(pageText), pageText.replace(/\n+/g, ' | '))
  await shotBoth('settings-computer-blocked')
  await closeSettings()

  // The AI is told what the user can do, and starting the chat checked the helper again.
  const seen = await page.evaluate(() => window.__ev.length)
  await page.getByRole('button', { name: /^New Task/ }).first().click()
  await composer().waitFor()
  await page.locator('[aria-label^="Brain:"]').click()
  const item = page.locator('[role^="menuitem"]', { hasText: 'fake-coder' }).first()
  if (!(await item.waitFor({ timeout: 4000 }).then(() => true, () => false))) await page.locator('[data-provider="custom"]').click()
  await item.click()
  await composer().fill('list my tools')
  await composer().press('Enter')
  chatId = await until(() => page.evaluate((n) => window.__ev.slice(n).find((e) => e.chatId)?.chatId, seen), 20_000)
  await waitTurn(chatId, 1)
  const first = posts().find((b) => /list my tools/.test(JSON.stringify(b.messages ?? [])))
  const line1 = computerLine(first)
  record('b', "the AI's tool guide says Windows blocked the helper and what the user should do", /off, Windows blocked Tinihero's helper \(tinihero-tools\.exe\)/.test(line1) && /Windows Security/.test(line1) && /Try again in Tinihero's Settings > Computer use/.test(line1) && /send the message again/.test(line1), line1)
  const tools1 = (first.tools ?? []).map((t) => t.function?.name ?? t.name)
  record('b', 'no computer tool in that chat yet', !tools1.some((n) => /computer/.test(n)) && !/helm-computer/.test(systemOf(first)), tools1.join(','))
  const chatTry = await until(() => (/ chat try 1\/2: .*-> failed: exit code 1 after .*; stderr: Access is denied\./.test(log()) ? log() : null), VERIFY_MS * 2 + 5000)
  record('b', 'starting the chat checked the helper again (a "chat" try in the log, with the exit code and stderr)', !!chatTry, log().split('\n').filter(Boolean).slice(-2).join(' || '))
  await until(async () => !(await page.evaluate(() => window.helm.computer.status())).checking, VERIFY_MS * 2 + 5000)

  // ------------------------------------------------------------------ r: the user allowed it; Try again
  setMode('ok')
  await openComputerSettings()
  await page.locator('[data-computer-retry]').click()
  const ready = await until(async () => ((await helperRow().count()) === 0 ? await page.evaluate(() => window.helm.computer.status()) : null), 15_000)
  record('r', 'Try again proves the helper: the row goes, computer use is available and switched on', !!ready && ready.available === true && !ready.retry && (await page.getByRole('switch', { name: 'Allow computer use' }).getAttribute('aria-checked')) === 'true', JSON.stringify(ready))
  record('r', 'the log has the passing try', / (retry|chat) try 1\/2: .*-> ok in \d+ ms \(helm-tools 0\.1\.0-fake\)/.test(log()), log().split('\n').filter(Boolean).at(-1))
  await shotBoth('settings-computer-ready')
  await closeSettings()

  // ------------------------------------------------------------------ p: the same chat picks it up
  // Back to that chat (the looks above reloaded the window).
  await page.locator(`[data-chat-row="${chatId}"]`).first().click()
  await page.locator(`[data-chat-id="${chatId}"]`).first().waitFor({ timeout: 5000 }).catch(() => undefined)
  await composer().fill('FAKE COMMANDS: ["helm-computer apps"]')
  await composer().press('Enter')
  await waitTurn(chatId, 2)
  const later = posts().filter((b) => /FAKE COMMANDS/.test(JSON.stringify(b.messages ?? []))).at(0)
  const line2 = later ? computerLine(later) : ''
  record('p', "the next message's brain has computer use (restarted on the same chat)", /^- Computer use \(helm-computer\)/.test(line2) && /list my tools/.test(JSON.stringify(later?.messages ?? [])), line2)
  const out = await lastText(chatId)
  record('p', 'helm-computer really ran on the (fake) desktop', /DONE\. OUTPUTS:/.test(out) && /apps? open/i.test(out) && !/not available/i.test(out), out.slice(0, 300))
  if (shots) await shot('chat-picks-it-up')
} catch (err) {
  record('x', 'the run finished', false, err instanceof Error ? err.stack : String(err))
  if (shots) await shot('failed').catch(() => undefined)
} finally {
  writeFileSync(join(scratch, 'results.json'), JSON.stringify(results, null, 2))
  if (results.some((r) => !r.pass)) console.log(`native-tools.log:\n${log()}\napp stderr (tail):\n${appOut.join('').slice(-2000)}`)
  await app.close().catch(() => undefined)
  fake.close?.()
  if (!keep) rmSync(scratch, { recursive: true, force: true })
  else console.log(`scratch kept: ${scratch}`)
}
const failed = results.filter((r) => !r.pass).length
console.log(`\n${results.length - failed}/${results.length} passed`)
process.exit(failed ? 1 : 0)
