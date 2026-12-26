#!/usr/bin/env node
/**
 * Computer use on the subscription brains, on the REAL app, hidden, free: ChatGPT (FakeCodex),
 * Google AI (FakeAgy = Antigravity CLI) and GitHub Copilot (FakeCopilot) start Helm's REAL helm-computer MCP
 * server the way the real programs do (Codex: the thread's `config.mcp_servers`; Gemini/Copilot:
 * ACP `mcpServers`) and call `computer`; the call goes through Helm's real ComputerService to the
 * FakeComputer (scripts/lib/fake-computer.mjs), so nothing on this Mac is read, clicked or typed.
 * Per brain:
 *   (f) Bypass permissions: "which apps are open" -> one computer row "Checked the open apps", the answer;
 *   (a) Ask for approval: "write in textedit" -> no card for the app, none from the program -> it typed
 *       into the fake TextEdit;
 * then once:
 *   (p) plan mode on ChatGPT: the same ask is refused by Helm ("Plan mode: nothing on the computer changes");
 *   (o) Settings > Computer use off: a new chat on each brain gets no server and says it has no computer tool.
 * Shots (1440x900, light + dark) to --shots=<dir> (default test-output/screenshots/computer-subs/).
 *
 *   npm run build && node scripts/safe-run.mjs node scripts/e2e-computer-subs.mjs --dev [--only=chatgpt,gemini,copilot,p,o] [--no-shots]
 */
import './lib/forget-dist-on-exit.mjs'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { assertSafeRun, sanitizeEnv } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const only = arg('only')?.split(',')
const want = (s) => !only || only.includes(s)
const shots = !argv.includes('--no-shots')
const shotDir = arg('shots') ?? join(root, 'test-output', 'screenshots', 'computer-subs')
if (shots) mkdirSync(shotDir, { recursive: true })
const exe = dev ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
if (exe && !existsSync(exe)) {
  console.error(`No app at ${exe}. Run \`npm run package\` first (or pass --dev).`)
  process.exit(2)
}

const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-computer-subs-'))
const fakeHome = join(scratch, 'home')
const codexHome = join(scratch, 'codex-home')
const fakeLog = join(scratch, 'fake-computer.jsonl')
const fakeState = join(scratch, 'fake-state.json')
const codexLog = join(scratch, 'codex-calls.jsonl')
const acpLog = join(scratch, 'acp-calls.jsonl')
const envFile = join(scratch, 'helm.env')
writeFileSync(envFile, '')
writeFileSync(fakeState, JSON.stringify({ perms: 'all', settings: true }))
// Every subscription already signed in (the fakes' own sign-in files), so the picker lists them.
mkdirSync(codexHome, { recursive: true })
writeFileSync(join(codexHome, 'fake-auth.json'), JSON.stringify({ email: 'amy@example.com', plan: 'plus' }))
// (Outside HOME: the no-real-files rule wants HOME empty at launch.)
const geminiHome = join(scratch, 'gemini-home')
const copilotHome = join(scratch, 'copilot-home')
mkdirSync(join(geminiHome, '.gemini', 'antigravity-cli'), { recursive: true })
writeFileSync(join(geminiHome, '.gemini', 'antigravity-cli', 'fake-auth.json'), JSON.stringify({ email: 'amy@example.com', tier: 'Google AI Pro' }))
mkdirSync(copilotHome, { recursive: true })
writeFileSync(join(copilotHome, 'fake-auth.json'), '{}')
writeFileSync(join(copilotHome, 'config.json'), JSON.stringify({ last_logged_in_user: { host: 'https://github.com', login: 'amy-codes' } }))
const tmp = join(scratch, 'tmp')
mkdirSync(tmp, { recursive: true })

const env = { ...sanitizeEnv(process.env).env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GH_TOKEN', 'GITHUB_TOKEN', 'COPILOT_GITHUB_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL', 'HELM_FAKE_ENGINE', 'GEMINI_CLI_HOME', 'COPILOT_HOME']) delete env[k]
Object.assign(env, {
  HOME: fakeHome,
  HELM_FAKE_ACP_HOME: geminiHome,
  COPILOT_HOME: copilotHome,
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
  HELM_COMPUTER_HELPER: join(root, 'scripts', 'lib', 'fake-computer.mjs'),
  HELM_COMPUTER_FAKE_LOG: fakeLog,
  HELM_COMPUTER_FAKE_STATE: fakeState,
  HELM_COMPUTER_FAKE_SAVE_DIR: join(scratch, 'saved'),
  HELM_CODEX_PATH: join(root, 'scripts', 'lib', 'fake-codex.mjs'),
  CODEX_HOME: codexHome,
  HELM_FAKE_CODEX_LOG: codexLog,
  HELM_GEMINI_PATH: join(root, 'scripts', 'lib', 'fake-agy.mjs'),
  HELM_COPILOT_PATH: join(root, 'scripts', 'lib', 'fake-copilot.mjs'),
  HELM_FAKE_ACP_LOG: acpLog,
  // Never the user's real ChatGPT app.
  HELM_CHATGPT_APPS: '',
  TMPDIR: `${tmp}/`
})
assertSafeRun({ env, cwd: root })

let failed = 0
const record = (step, name, pass, detail = '') => {
  if (!pass) failed++
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail ? `  -- ${String(detail).slice(0, 300)}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const lines = (file) => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
async function until(fn, ms = 20_000, every = 150) {
  const t0 = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() - t0 > ms) return null
    await sleep(every)
  }
}

const app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 120_000 })
const page = await app.firstWindow()
page.setDefaultTimeout(30_000)
await page.waitForFunction(() => !!window.helm)
const mod = 'Meta'
let theme = 'light'

/** The look (a reload applies it; the event log starts again). */
async function setTheme(t) {
  theme = t
  await page.evaluate(async (th) => {
    const s = await window.helm.settings.get()
    await window.helm.settings.save({ ...s, appearance: { ...s.appearance, theme: th } })
  }, t)
  await page.reload()
  await page.waitForFunction(() => !!window.helm)
  await composer().waitFor().catch(() => undefined)
  await sleep(500)
  await listen()
}
async function size() {
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().sort((a, b) => b.getContentSize()[0] - a.getContentSize()[0])[0]
    w?.setContentSize(1440, 900)
  })
  await sleep(300)
}
async function shot(name) {
  if (!shots) return
  await page.locator('[data-approval="waiting"]').last().scrollIntoViewIfNeeded({ timeout: 1000 }).catch(() => undefined)
  await sleep(700)
  const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
  const file = join(shotDir, `${name}-1440x900${theme === 'light' ? '--light' : ''}.png`)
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
// Chats are kept by main now; the new chat is the first chat id the event stream has not shown before.
const chatIds = () => page.evaluate(() => [...new Set(window.__ev.map((e) => e.chatId).filter(Boolean))])
async function newestChatId(exclude) {
  for (let i = 0; i < 150; i++) {
    const fresh = (await chatIds()).filter((id) => !exclude.includes(id))
    if (fresh[0]) return fresh[0]
    await sleep(200)
  }
  throw new Error('no chat appeared')
}
async function waitTurn(id, n = 1, ms = 60_000) {
  const ok = await until(async () => (await events(id)).filter((e) => e.type === 'turn-done')[n - 1], ms, 200)
  if (!ok) throw new Error(`turn ${n} of ${id} did not finish`)
  return ok
}
const composer = () => page.getByLabel('Message')
const BRAINS = {
  chatgpt: { provider: 'openai', model: 'GPT-6.2 Sol', label: 'ChatGPT', log: codexLog },
  gemini: { provider: 'google', model: 'Gemini 4 Carbon', label: 'Google AI', log: acpLog },
  copilot: { provider: 'github', model: 'GPT-6.2 Astra', label: 'Copilot', log: acpLog }
}
async function newTask(brain, access) {
  await page.keyboard.press('Escape').catch(() => undefined)
  const before = await page.evaluate(() => JSON.parse(localStorage.getItem('helm.state.v1') ?? '{}').selectedChatId ?? null)
  await page.getByRole('button', { name: /^New Task/ }).first().click()
  await composer().waitFor()
  // A new task has an empty composer that says "Do anything" style text, not "Continue this task".
  await until(async () => !/Continue this task/.test((await composer().getAttribute('placeholder')) ?? ''), 5000)
  void before
  await page.locator('[aria-label^="Brain:"]').click({ force: true })
  const b = BRAINS[brain]
  await page.locator(`[data-provider="${b.provider}"]`).click({ force: true })
  const item = page.locator('[role^="menuitem"]', { hasText: b.model }).first()
  await item.waitFor({ timeout: 20_000 })
  await item.click({ force: true })
  await sleep(200)
  const now = await page.locator('[aria-label^="Access:"]').first().getAttribute('aria-label')
  if (now !== `Access: ${access}`) {
    await page.locator('[aria-label^="Access:"]').first().click()
    await page.locator('[role^="menuitem"]', { hasText: access }).first().click()
  }
}
async function sendNew(text) {
  const before = await chatIds()
  await composer().fill(text)
  await composer().press('Enter')
  await sleep(300)
  try {
    return await newestChatId(before)
  } catch (e) {
    await shot('no-chat')
    throw e
  }
}
const steps = async (id) => {
  const ev = await events(id)
  const ends = new Map(ev.filter((e) => e.type === 'tool-end').map((e) => [e.id, e]))
  return ev.filter((e) => e.type === 'tool-start').map((s) => ({ kind: s.kind, title: ends.get(s.id)?.title ?? s.title, ok: ends.get(s.id)?.ok, summary: ends.get(s.id)?.summary }))
}
const lastText = async (id) => (await events(id)).filter((e) => e.type === 'message-done').at(-1)?.text ?? ''
const card = () => page.locator('[data-approval="waiting"]').last()
/** Settings > Computer use > Allow computer use, through the page (the renderer owns the settings it saves). */
async function setComputer(on) {
  await page.keyboard.press(`${mod}+,`)
  await page.locator('[data-settings-nav]').waitFor()
  await page.getByRole('button', { name: 'Computer use' }).click()
  const sw = page.getByRole('switch', { name: 'Allow computer use' })
  await sw.waitFor()
  if ((await sw.getAttribute('aria-checked')) !== String(on)) await sw.click()
  await sleep(450)
  await page.keyboard.press('Escape')
  await sleep(300)
}

try {
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
  await page.reload()
  await page.waitForFunction(() => !!window.helm)
  await size()
  await listen()
  await setTheme('light')

  for (const brain of ['chatgpt', 'gemini', 'copilot']) {
    if (!want(brain)) continue
    const b = BRAINS[brain]
    // (f) Bypass permissions: look at the open apps.
    const fakeBefore = lines(fakeLog).length
    await newTask(brain, 'Bypass permissions')
    const id = await sendNew('Which apps are open on my computer?')
    await waitTurn(id)
    const st = await steps(id)
    const comp = st.filter((s) => s.kind === 'computer')
    record(brain, `${b.label}, Bypass permissions: one computer row "Checked the open apps" (done)`, comp.length === 1 && comp[0].title === 'Checked the open apps' && comp[0].ok === true, JSON.stringify(st))
    void fakeBefore
    const answer = await lastText(id)
    // Only the FakeComputer knows these apps ("Sketchpad", the Slovak browser tab): the call went through Helm's ComputerService to it.
    record(brain, `${b.label}: the call went through Tinihero's ComputerService to the FakeComputer (its scripted apps came back)`, /Sketchpad/.test(answer) && /Home/.test(answer), answer.slice(0, 120))
    record(brain, `${b.label}: the answer uses the result`, /Done\./.test(answer) && /apps open/.test(answer), answer)
    const progLog = lines(b.log).filter((l) => l.mcpCall)
    const mc = progLog.at(-1)?.mcpCall
    record(brain, `${b.label}: the program started helm-computer-mcp with Tinihero's env (URL, TOKEN, CHAT, NODE)`, !!mc && /helm-computer-mcp$/.test(mc.command) && ['HELM_COMPUTER_CHAT', 'HELM_COMPUTER_NODE', 'HELM_COMPUTER_TOKEN', 'HELM_COMPUTER_URL'].every((k) => mc.envKeys.includes(k)), JSON.stringify(mc))
    await page.locator('[data-tool-group], [data-computer-group]').last().scrollIntoViewIfNeeded({ timeout: 1000 }).catch(() => undefined)
    await shot(`${brain}-computer-step`)
    if (brain === 'chatgpt') {
      // The reload that applies the look lands on New Task: open this chat again for the dark shot.
      await setTheme('dark')
      await page.locator('[data-chat-id]', { hasText: 'Which apps are open' }).first().click().catch(async () => {
        await page.getByText('Which apps are open on my com', { exact: false }).first().click()
      })
      await page.getByText('Used computer').first().waitFor({ timeout: 10_000 })
      await shot(`${brain}-computer-step`)
      await setTheme('light')
    }

    // (a) Ask for approval: every app is allowed, typing asks nothing, and the program shows no card of its own.
    await newTask(brain, 'Ask for approval')
    const id2 = await sendNew('Please write in TextEdit: a hello line')
    await waitTurn(id2)
    record(brain, `${b.label}, Ask for approval: no card for typing in an app`, !(await events(id2)).some((e) => e.type === 'approval-request'))
    const st2 = (await steps(id2)).filter((s) => s.kind === 'computer')
    record(brain, `${b.label}: it typed into TextEdit (a done computer row)`, st2.length === 1 && st2[0].ok === true && /TextEdit/.test(st2[0].title), JSON.stringify(st2))
    const typed = lines(fakeLog).some((l) => l.cmd === 'act' && JSON.stringify(l).includes(`Hello from ${brain === 'chatgpt' ? 'ChatGPT' : brain === 'gemini' ? 'Gemini' : 'Copilot'}`))
    record(brain, `${b.label}: the FakeComputer got the typing`, typed)
    await shot(`${brain}-ask-done`)
  }

  // (p) Plan mode (ChatGPT: Codex calls the tool without asking; Helm itself refuses acting).
  if (want('p')) {
    await newTask('chatgpt', 'Bypass permissions')
    await composer().fill('Please write in TextEdit: a hello line')
    await composer().press('Shift+Tab')
    await sleep(200)
    const before = await chatIds()
    await composer().press('Enter')
    const id = await newestChatId(before)
    await waitTurn(id)
    const st = (await steps(id)).filter((s) => s.kind === 'computer')
    const planned = (await events(id)).some((e) => e.type === 'plan')
    record('p', 'plan mode: the computer row is refused by Tinihero, nothing typed', st.length === 1 && st[0].ok === false, JSON.stringify(st))
    record('p', 'plan mode: the AI is told plan mode keeps the computer still', /Plan mode: nothing on the computer changes/.test(await lastText(id)) || st[0]?.summary?.includes('Plan mode'), `${await lastText(id)} / plan event: ${planned}`)
    await shot('chatgpt-plan-refused')
    await page.keyboard.press('Escape').catch(() => undefined)
  }

  // (o) Settings off: no server reaches any brain, each AI says it has no computer tool.
  if (want('o')) {
    await setComputer(false)
    const from = lines(codexLog).length
    for (const brain of ['chatgpt', 'gemini', 'copilot']) {
      const n = lines(BRAINS[brain].log).filter((l) => l.mcpCall).length
      await newTask(brain, 'Bypass permissions')
      const id = await sendNew('Which apps are open on my computer?')
      await waitTurn(id)
      record('o', `${BRAINS[brain].label}, computer use off: no server, the AI says it has none`, (await lastText(id)) === 'I do not have a computer tool in this chat.' && lines(BRAINS[brain].log).filter((l) => l.mcpCall).length === n, await lastText(id))
    }
    // The automatic recap can start a separate ephemeral thread after the chat. Only the chat gets instructions.
    const startOff = lines(codexLog).slice(from).find((l) => l.method === 'thread/start' && !l.params?.ephemeral)?.params
    record('o', 'ChatGPT is told why (Settings > Computer use), not "not on the subscription yet"', /Computer use \(desktop apps, the screen\): off, switched off/.test(startOff?.developerInstructions ?? ''), (startOff?.developerInstructions ?? '').split('\n').find((l) => l.includes('Computer use')))
    await setComputer(true)
  }
} catch (e) {
  failed++
  console.error('ERROR', e?.stack ?? e)
  await shot('error').catch(() => undefined)
} finally {
  await app.close().catch(() => undefined)
  rmSync(scratch, { recursive: true, force: true })
}
console.log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed')
process.exit(failed ? 1 : 0)
