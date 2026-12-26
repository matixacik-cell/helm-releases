#!/usr/bin/env node
/**
 * Hidden end-to-end test of a FRIEND'S first run, on Windows or Mac:
 * a fresh profile with no keys and no private server, the real installed app.
 *
 *   Mac:      npm run package && node scripts/e2e-win.mjs
 *   Windows:  run on the PC by scripts/win/e2e.ps1 (node + playwright-core in the test folder)
 *   --exe=<Helm executable>  --only=o,c,s,p,f,b,n,d  --shots=<dir> --prefix=win  --no-claude
 *
 * Never on screen, never a sound: HELM_HIDDEN=1 (offscreen, muted, no dialogs), scratch
 * profile, scratch ~/Helm, scratch chats folder, an EMPTY .env. Claude runs one tiny
 * haiku turn (HELM_CLAUDE_MODEL=haiku). The API-key brain runs through Pi against a local
 * fake OpenAI-compatible server (scripts/lib/fake-openai.mjs): no real key, no cost.
 *
 *   o  first-run setup: name, about you, Claude Code detected + signed in, a fake key is
 *      rejected by the local model list, the instructions file gets the name
 *   c  a real Claude chat (haiku) without a folder: answers, and leaves NO folder behind
 *   s  Settings > Subscriptions: add "Other (OpenAI-compatible)" (the fake server)
 *   p  a Pi chat on that server: "hi" answers, and leaves NO folder behind
 *   f  "make index" -> exactly one <day>/<slug> folder with git, a changes card, Undo removes the file
 *   b  the AI opens a local site in the built-in browser and clicks its button (helm-browser through bash)
 *   n  silent notifications recorded (never shown), badge = Needs you count
 *   d  Delete task asks "Also delete its files?" and removes the folder
 *   a  "Ask for approval" on the API-key brain: approval card (Pi extension), Allow writes the file
 */
import './lib/forget-dist-on-exit.mjs'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { guardRun } from './lib/safe-run.mjs'
import { startFakeOpenAI } from './lib/fake-openai.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const only = arg('only')?.split(',')
const want = (s) => !only || only.includes(s)
const withClaude = !argv.includes('--no-claude')
const isWin = process.platform === 'win32'
const prefix = arg('prefix') ?? (isWin ? 'win' : 'mac')
const shotDir = arg('shots') ?? join(root, 'test-output', 'screenshots')
const exe = arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm')
mkdirSync(shotDir, { recursive: true })
if (!existsSync(exe)) {
  console.error(`No app at ${exe}`)
  process.exit(2)
}

// ------------------------------------------------------------- scratch world
const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-friend-'))
const chatsDir = join(scratch, 'Chats')
const helmHome = join(scratch, 'Tinihero-Home')
const envFile = join(scratch, 'helm.env')
writeFileSync(envFile, '')
const site = join(scratch, 'site')
mkdirSync(site)
writeFileSync(
  join(site, 'index.html'),
  '<!doctype html><html><head><title>Harbor Lights Bakery</title></head><body><h1>Harbor Lights Bakery</h1>' +
    '<button onclick="document.getElementById(\'out\').textContent=\'Hello from the harbor!\'">Say hello</button><div id="out"></div></body></html>'
)
// Every key check in a hidden Helm goes to this server: it turns keys down during the setup, then takes them.
let refuseKeys = true
const siteServer = createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/v1/models') return refuseKeys ? res.writeHead(401).end() : res.writeHead(200, { 'content-type': 'application/json' }).end('{"data":[{"id":"fake-coder"}]}')
  const p = join(site, (req.url ?? '/').split('?')[0].replace(/\/$/, '/index.html'))
  if (!p.startsWith(site) || !existsSync(p)) return res.writeHead(404).end()
  res.writeHead(200, { 'content-type': extname(p) === '.html' ? 'text/html; charset=utf-8' : 'text/plain' }).end(readFileSync(p))
})
await new Promise((r) => siteServer.listen(0, '127.0.0.1', r))
const siteUrl = `http://127.0.0.1:${siteServer.address().port}/`
const fake = await startFakeOpenAI({ model: 'fake-coder' })

const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete env[k]
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_SCALE: '2',
  HELM_FORCE_ONBOARDING: '1',
  HELM_API_KEY_MODELS_FIXTURE: new URL(siteUrl).origin,
  HELM_USER_DATA: join(scratch, 'userData'),
  HELM_ENV_FILE: envFile,
  HELM_CHATS_DIR: chatsDir,
  HELM_HOME: helmHome,
  HELM_SKILLS_DIR: join(scratch, 'skills'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_CLAUDE_MODEL: 'haiku',
  HELM_UPDATE_DELAY_MS: '600000'
})

const results = []
const record = (step, name, pass, detail = '') => {
  results.push({ step, name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail ? `  -- ${String(detail).slice(0, 220)}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// The no-real-files rule: its real Claude step only ever runs caged; --no-claude is the free path.

guardRun(env, { scratch, cwd: root, realModel: withClaude && want('c') })

const app = await _electron.launch({ executablePath: exe, args: [], env, timeout: 90_000 })
const page = await app.firstWindow()
page.setDefaultTimeout(30_000)
await page.waitForFunction(() => !!window.helm)
await page.evaluate(() => {
  window.__ev = []
  window.helm.chat.onEvent((e) => window.__ev.push(e))
})
const events = (id) => page.evaluate((cid) => window.__ev.filter((e) => e.chatId === cid), id)
const finalText = (evs) => evs.filter((e) => e.type === 'message-done').map((e) => e.text).join('\n')

async function shot(name) {
  await sleep(600)
  const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
  const file = join(shotDir, `${prefix}-${name}.png`)
  writeFileSync(file, Buffer.from(b64, 'base64'))
  console.log(`shot: ${file}`)
}
async function newestChatId(exclude = []) {
  for (let i = 0; i < 100; i++) {
    const id = await page.evaluate((ex) => {
      const chats = Object.values(JSON.parse(window.helm.state.loadSync() ?? localStorage.getItem('helm.state.v1') ?? '{}').chats ?? {}).filter((c) => !ex.includes(c.id))
      chats.sort((a, b) => b.createdAt - a.createdAt)
      return chats[0]?.id ?? null
    }, exclude)
    if (id) return id
    await sleep(200)
  }
  throw new Error('no chat appeared')
}
async function waitTurnN(id, n, ms = 180_000) {
  const t0 = Date.now()
  for (;;) {
    const d = (await events(id)).filter((e) => e.type === 'turn-done')
    if (d.length >= n) return d[n - 1]
    if (Date.now() - t0 > ms) throw new Error(`turn ${n} did not finish`)
    await sleep(250)
  }
}
/** Send in the open chat and wait for that turn to finish. */
async function sendWait(id, text, ms = 150_000) {
  const n = (await events(id)).filter((e) => e.type === 'turn-done').length
  await send(text)
  return waitTurnN(id, n + 1, ms)
}
const composer = () => page.getByLabel('Message')
async function newTask() {
  await page.getByRole('button', { name: /^New Task/ }).first().click()
  await composer().waitFor()
}
/** Helm never moves to your own server by itself: its tab is opened first. */
async function pickFake() {
  await page.locator('[aria-label^="Brain:"]').click()
  await page.locator('[role="tab"][data-provider="custom"]').click()
  await page.locator('[role^="menuitem"]', { hasText: 'fake-coder' }).first().click()
}
const chatIds = () => page.evaluate(() => Object.keys(JSON.parse(window.helm.state.loadSync() ?? localStorage.getItem('helm.state.v1') ?? '{}').chats ?? {}))
/** Send on the home screen and return the NEW chat's id (never an older one). */
async function sendNew(text) {
  const before = await chatIds()
  await send(text)
  return newestChatId(before)
}
async function send(text) {
  await composer().fill(text)
  await composer().press('Enter')
  await sleep(300)
}
/** Chat folders under the scratch chats folder: ["<day>/<slug>", ...]. */
function chatFolders() {
  if (!existsSync(chatsDir)) return []
  const out = []
  for (const d of readdirSync(chatsDir)) {
    // Helm sweeps an empty day folder away after a talk-only turn: it can vanish while we look.
    let kids = []
    try {
      kids = readdirSync(join(chatsDir, d))
    } catch {
      continue
    }
    for (const c of kids) out.push(`${d}/${c}`)
  }
  return out
}
/** Windows: which test processes are alive (to find what holds a folder). */
function liveProcesses() {
  if (!isWin) return ''
  try {
    return execFileSync(
      'powershell',
      ['-NoProfile', '-Command', "Get-CimInstance Win32_Process | Where-Object { $_.Name -in @('Helm.exe','bash.exe','git.exe') } | ForEach-Object { \"$($_.ProcessId)<$($_.ParentProcessId) $($_.Name) $($_.CommandLine)\" }"],
      { encoding: 'utf8', windowsHide: true }
    )
      .split(/\r?\n/)
      .filter((l) => l && !/--type=(renderer|gpu|utility)/.test(l))
      .map((l) => l.slice(0, 200))
      .join(' | ')
  } catch (e) {
    return String(e)
  }
}

/** Wait until the chats folder holds `n` chat folders (Windows frees a folder a moment after its engine stops). */
async function foldersSettle(n, ms = 8000) {
  const t0 = Date.now()
  while (chatFolders().length !== n && Date.now() - t0 < ms) await sleep(250)
  return chatFolders()
}
const lastAnswer = async (id) => {
  const evs = await events(id)
  const i = evs.map((e) => e.type).lastIndexOf('turn-done', evs.length - 2)
  return finalText(evs.slice(i + 1))
}

try {
  // ----------------------------------------------------------- (o) first-run setup
  if (want('o')) {
    await page.locator('[data-onboarding="start"]').waitFor()
    await page.locator('[data-welcome-name]').fill('Tester')
    await shot('onboarding-1-start')
    await page.locator('[data-welcome-next]').click()
    await page.locator('[data-onboarding="connect"]').waitFor()
    const claudeRow = page.locator('[data-source="claude"]')
    // Every row has its answer after 8 seconds at most.
    await claudeRow.getByText('Checking').waitFor({ state: 'detached', timeout: 9000 }).catch(() => undefined)
    const claudeText = (await claudeRow.innerText()).replace(/\s+/g, ' ')
    if (withClaude) record('o', 'Claude Code is detected and signed in', /Connected/.test(claudeText), claudeText)
    else record('o', 'the setup says how Claude Code stands on this computer', /Connected|Log in|Needs Git/.test(claudeText), claudeText)
    await shot('onboarding-2-connect')
    await page.locator('[data-welcome-more]').click()
    record('o', 'it talks about this PC', (await page.innerText('[data-welcome-more-list]')).includes('A model on this PC'))
    const any = page.locator('[data-source="any"]')
    await any.getByRole('button', { name: 'Paste' }).click()
    // A fake key, rejected by the loopback models endpoint and cleared from the field.
    const badKey = 'sk-proj-helm-test-not-a-real-key-0000'
    const field = any.locator('input')
    await field.fill(badKey)
    await any.getByRole('button', { name: 'Add' }).click()
    const alert = any.getByRole('alert')
    await alert.waitFor()
    record('o', 'a key is tested with a free models request and turned down', (await alert.innerText()) === 'That key was rejected by OpenAI.')
    record('o', 'the rejected key is cleared and is absent from the env file', !readFileSync(envFile, 'utf8').includes(badKey) && (await field.inputValue()) === '')
    await shot('onboarding-2-key')
    await page.locator('[data-welcome-back]').click()
    await page.locator('[data-welcome-next]').click()
    await page.locator('[data-onboarding="hero"]').waitFor()
    await shot('onboarding-3-hero')
    await page.locator('[data-welcome-skip]').click()
    await page.locator('[data-show-around]').waitFor()
    await page.keyboard.press('Escape')
    await page.locator('[data-first-run]').waitFor({ state: 'detached' })
    const instr = readFileSync(join(helmHome, 'instructions.md'), 'utf8')
    record('o', 'setup done: Tinihero opens, the instructions use the name', instr.includes("You are Tinihero, Tester's coding helper"), instr.split('\n')[0])
    const footer = (await page.locator('aside').last().textContent()) ?? ''
    record('o', 'the sidebar shows the name', /Tester/.test(footer))
    await shot('home')
    await newTask()
  }

  if (!want('o')) {
    // Skip the setup screen (another run covers it).
    await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
    await page.reload()
    await page.waitForFunction(() => !!window.helm)
    await page.evaluate(() => {
      window.__ev = []
      window.helm.chat.onEvent((e) => window.__ev.push(e))
    })
    await composer().waitFor()
  }

  // ----------------------------------------------------------- (c) a real Claude chat, no folder left behind
  if (want('c') && withClaude) {
    await newTask()
    const id = await sendNew('Reply with just the word: banana')
    const done = await waitTurnN(id, 1)
    const answer = finalText(await events(id))
    record('c', 'Claude (haiku) answers', done.reason === 'complete' && /banana/i.test(answer), answer.slice(0, 80))
    const left = await foldersSettle(0)
    record('c', 'a talk-only chat leaves no folder', left.length === 0, JSON.stringify(left))
    await shot('chat-claude')
  }

  // ----------------------------------------------------------- (s) Settings > Subscriptions: your own server
  if (want('s')) {
    refuseKeys = false
    await page.getByRole('button', { name: /^Settings and more/ }).click()
    await page.getByRole('menuitem', { name: /^Settings/ }).click()
    await page.locator('[data-settings-nav]').waitFor()
    await page.getByRole('button', { name: 'Subscriptions', exact: true }).click()
    await page.locator('[data-settings-page="Subscriptions"]').waitFor()
    await page.locator('summary[aria-label="Your own server settings"]').click()
    const row = page.locator('[data-setting="key-custom"]')
    await row.getByLabel('Server address').fill(fake.url)
    await row.getByLabel('Model name').fill('fake-coder')
    await row.getByRole('button', { name: 'Save', exact: true }).click()
    await row.getByRole('button', { name: 'Check' }).waitFor()
    await sleep(1200)
    await row.getByRole('button', { name: 'Check' }).click()
    await row.getByText(/Connected to/).waitFor({ timeout: 15_000 }).catch(() => undefined)
    const ok = /Connected to/.test((await row.textContent()) ?? '')
    record('s', 'your own OpenAI-compatible server is added and tested', ok, (await row.textContent())?.slice(0, 160))
    await shot('settings-models')
    await page.keyboard.press('Escape')
    await page.locator('[data-settings-nav]').waitFor({ state: 'detached' })
  }

  let piChat = ''
  // ----------------------------------------------------------- (p) a Pi chat on the fake server, no folder left
  if (want('p')) {
    await newTask()
    await pickFake()
    piChat = await sendNew('hi')
    const done = await waitTurnN(piChat, 1, 120_000)
    const answer = finalText(await events(piChat))
    record('p', 'the API-key brain (Pi, bundled) answers through the fake server', done.reason === 'complete' && /Hello from the fake model/.test(answer), answer || JSON.stringify((await events(piChat)).filter((e) => e.type === 'error')))
    // Its brain stays warm for the user's next message, so the folder may still be there: empty.
    const left = chatFolders().filter((f) => readdirSync(join(chatsDir, f)).length > 0)
    record('p', 'a talk-only chat leaves no files', left.length === 0, JSON.stringify(left))
    record('p', 'the fake server got the requests', fake.log.some((l) => /chat\/completions/.test(l.url)))
    await shot('chat-pi')
  }

  // ----------------------------------------------------------- (f) first file -> one day/slug folder with git; Undo
  if (want('f') && piChat) {
    await sendWait(piChat, 'make index')
    const folders = chatFolders()
    const dir = folders.length === 1 ? join(chatsDir, folders[0]) : ''
    record('f', 'exactly one <day>/<slug> folder, with git', folders.length === 1 && /^\d{4}-\d{2}-\d{2}\/hi$/.test(folders[0]) && existsSync(join(dir, '.git')) && existsSync(join(dir, 'index.html')), JSON.stringify(folders))
    // No "Edited N files" card in the chat any more: the Changes panel has the files and Undo.
    await page.getByRole('button', { name: 'Changes', exact: true }).click().catch(() => undefined)
    await page.locator('[data-changes-list] button').first().click({ timeout: 20_000 }).catch(() => undefined)
    const diff = page.locator('[data-changes-diff]')
    await diff.locator('[data-diff-file]').first().waitFor({ timeout: 20_000 }).catch(() => undefined)
    record('f', 'the Changes panel lists index.html', /index\.html/.test((await diff.textContent().catch(() => '')) ?? ''))
    await shot('chat-files')
    await diff.locator('[data-undo-turn]').click()
    await diff.getByRole('button', { name: 'Undo changes' }).click()
    await diff.getByText('Undone', { exact: true }).waitFor({ timeout: 20_000 }).catch(() => undefined)
    record('f', 'Undo removes the file', dir !== '' && !existsSync(join(dir, 'index.html')))
  }

  // ----------------------------------------------------------- (b) the AI drives the built-in browser
  if (want('b') && piChat) {
    await sendWait(piChat, `open the site ${siteUrl}`)
    const answer = await lastAnswer(piChat)
    const tools = (await events(piChat)).filter((e) => e.type === 'tool-end').slice(-3)
    record('b', 'helm-browser navigates and clicks in the built-in browser', /Hello from the harbor!/.test(answer), answer.slice(0, 200) || JSON.stringify(tools).slice(0, 300))
    const st = await page.evaluate((cid) => window.helm.browser.state(cid), piChat)
    record('b', 'the chat’s browser shows the site', (st?.url ?? '').startsWith(siteUrl), st?.url)
    await page.getByRole('button', { name: 'Browser' }).click().catch(() => undefined)
    await shot('browser')
  }

  // ----------------------------------------------------------- (n) notifications + badge (recorded, never shown)
  if (want('n')) {
    const log = await app.evaluate(() => globalThis.__helmTest.notifier.log)
    record('n', 'finished turns raise silent notifications (recorded only)', log.length > 0 && log.every((n) => n.silent === true), `${log.length}: "${log.at(-1)?.title}: ${log.at(-1)?.body}"`)
    const badge = await app.evaluate(() => globalThis.__helmTest.notifier.badge)
    const needs = (await page.getByRole('button', { name: /^Needs you/ }).first().textContent())?.replace(/\D/g, '') ?? ''
    record('n', 'badge = the Needs you count', badge === needs, `badge "${badge}", sidebar "${needs}"`)
  }

  // ----------------------------------------------------------- (d) delete asks about files, removes the folder
  if (want('d') && piChat) {
    await sendWait(piChat, 'make index')
    const before = chatFolders()
    await page.getByRole('button', { name: 'Task options' }).click()
    // The task menu's item is "Delete…" (components/ChatMenu.tsx); it then asks about the files.
    await page.locator('[role^="menuitem"]', { hasText: /^Delete…/ }).first().click()
    await page.locator('[role^="menuitem"]', { hasText: 'Delete task and its files' }).waitFor()
    await shot('delete-confirm')
    await page.locator('[role^="menuitem"]', { hasText: 'Delete task and its files' }).click()
    await foldersSettle(0)
    await sleep(300)
    const ok = before.length === 1 && chatFolders().length === 0 && (!existsSync(chatsDir) || readdirSync(chatsDir).length === 0)
    if (!ok && before[0]) {
      const dir = join(chatsDir, before[0])
      const again = await page.evaluate((d) => window.helm.workspace.removeChatFolder(d, true), dir).catch((e) => String(e))
      const state = await page.evaluate((d) => window.helm.workspace.chatFolder(d), dir).catch((e) => String(e))
      let direct = 'removed'
      try {
        const { rmSync } = await import('node:fs')
        rmSync(dir, { recursive: true, force: true })
      } catch (e) {
        direct = `${e.code} ${e.path}`
      }
      console.log(`diag: again=${JSON.stringify(again)} state=${JSON.stringify(state)} direct=${direct}`)
    }
    record('d', 'Delete asks "and its files?" and removes the folder (and the empty day folder)', ok, `${JSON.stringify(before)} -> ${JSON.stringify(chatFolders())}${ok ? '' : ` | ${liveProcesses()}`}`)
  }
  // ----------------------------------------------------------- (a) "Ask for approval" on the API-key brain (Pi extension)
  if (want('a')) {
    await newTask()
    await pickFake()
    await page.locator('[aria-label^="Access:"]').click()
    await page.locator('[role^="menuitem"]', { hasText: 'Ask for approval' }).first().click()
    const id = await sendNew('make index please')
    await page.locator('[data-approval="waiting"]').waitFor({ timeout: 60_000 })
    const written = () => chatFolders().filter((f) => existsSync(join(chatsDir, f, 'index.html')))
    record('a', 'an approval card appears and nothing is written yet', written().length === 0, JSON.stringify(chatFolders()))
    await shot('approval')
    await page.getByRole('button', { name: 'Allow', exact: true }).first().click()
    await waitTurnN(id, 1, 120_000)
    record('a', 'Allow -> the file is written', written().length === 1, JSON.stringify(chatFolders()))
  }
} catch (err) {
  record('!', 'unexpected error', false, err instanceof Error ? err.stack : String(err))
  await shot('error').catch(() => undefined)
} finally {
  const passed = results.filter((r) => r.pass).length
  console.log(`\n${passed}/${results.length} passed`)
  writeFileSync(join(scratch, 'results.json'), JSON.stringify(results, null, 2))
  await app.close().catch(() => undefined)
  fake.close()
  siteServer.close()
  process.exitCode = passed === results.length ? 0 : 1
}
