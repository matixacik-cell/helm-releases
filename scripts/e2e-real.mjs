#!/usr/bin/env node
/**
 * Hidden end-to-end test of the REAL app with REAL brains.
 *
 *   npm run package && npm run e2e:real            (drives dist/mac-arm64/Helm.app)
 *   npm run build && node scripts/e2e-real.mjs --dev   (drives out/ with the dev Electron)
 *   ... --only=a,b   run some steps;  --no-shots   skip screenshots
 *
 * Never on screen: the app runs with HELM_HIDDEN=1 (offscreen rendering, no dock
 * icon, muted, no native dialogs) and a scratch profile (HELM_USER_DATA), so the user's
 * real chats are never touched. Claude runs use --model haiku (HELM_CLAUDE_MODEL)
 * and stay tiny; DeepSeek needs Tailscale + DEEPSEEK_GATE_TOKEN in Helm's .env.
 *
 * Steps (the UI is clicked and typed into like Morgan would):
 *   a  Claude: "read index.html, tell me the title"  -> streamed answer + folded tool row
 *   b  the same on DeepSeek
 *   c  Claude opens the scratch site in the browser panel and clicks its button
 *   d  Ask for approval on Claude: approval card -> Allow -> the file is written
 *   d2 Ask for approval on DeepSeek: Allow writes, Deny blocks
 *   e  Stop a DeepSeek turn in the middle of a long command
 *   f  switch chats while one runs; it lands in Needs you when it finishes
 *   g  attach a file with the paperclip; DeepSeek reads it
 *   h  NO FOLDER: type on the home screen straight away (DeepSeek); Helm makes a git-initialised
 *      chat folder, the task lands in Recent tasks, the changes card shows the new file, Undo removes it
 *   u  Undo inside a git project: the Claude turn from (d) is undone; the user's commits, staging and other files are
 * untouched
 *   m  DeepSeek: change thinking (effort) mid-chat in the model menu; the next message runs on --thinking high
 *      and still remembers the conversation; /compact compacts it (and it still remembers); /clear forgets it
 *   k  a scratch skill (HELM_SKILLS_DIR, never the user's real ~/.claude) picked from the / menu as a chip reaches
 * DeepSeek   ce Claude haiku with a non-default effort (--effort low) + /compact on Claude (2 tiny haiku calls)
 *   s  Settings: the gear opens Settings; Reduce motion and Instructions save to the scratch profile / HELM_HOME;
 *      a workspace's right-click menu changes its icon
 *   i  PASTE a screenshot (⌘V) into the composer: DeepSeek, then one tiny Claude turn, describe it
 *   q  QUEUE: two messages typed while DeepSeek works go out by themselves, in order
 *   st STEER: ⌘Enter mid-turn on DeepSeek; the brain reads it in the same turn
 *   n  NOTIFICATIONS: finished turns notify silently (test hook, nothing shown); a click opens the chat; Dock badge
 *   x  NEEDS YOU inbox: approve a DeepSeek "Ask for approval" request from the inbox list
 * Screenshots (2x) go to docs/screenshots/real-*.png; results to $E2E_OUT/results.json.
 */
import './lib/forget-dist-on-exit.mjs'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { guardRun } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const shots = !argv.includes('--no-shots')
const only = argv.find((a) => a.startsWith('--only='))?.slice(7).split(',')
const want = (step) => !only || only.includes(step)
const out = process.env.E2E_OUT || mkdtempSync(join(tmpdir(), 'helm-e2e-'))
const shotDir = join(root, 'docs', 'screenshots')
mkdirSync(out, { recursive: true })

// ---------------------------------------------------------------- scratch project + local server

const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-site-'))
const site = join(scratch, 'harbor-bakery')
mkdirSync(site)
writeFileSync(
  join(site, 'index.html'),
  `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Harbor Lights Bakery</title>
  <style>
    body { font: 16px/1.5 -apple-system, sans-serif; margin: 0; background: #faf7f2; color: #2a2118; }
    header { padding: 40px 32px 24px; background: #2a2118; color: #faf7f2; }
    h1 { margin: 0; font-size: 30px; }
    main { padding: 24px 32px; }
    button { font: inherit; padding: 10px 18px; border: 0; border-radius: 10px; background: #c8642c; color: white; cursor: pointer; }
    #out { margin-top: 12px; font-weight: 600; min-height: 24px; }
    form { margin-top: 24px; display: grid; gap: 10px; max-width: 320px; }
    input { font: inherit; padding: 9px 12px; border: 1px solid #d9cfc2; border-radius: 8px; }
  </style>
</head>
<body>
  <header><h1>Harbor Lights Bakery</h1><p>Fresh bread by the water since 1998.</p></header>
  <main>
    <button id="hello" type="button" onclick="document.getElementById('out').textContent = 'Hello from the harbor!'">Say hello</button>
    <div id="out"></div>
    <form onsubmit="event.preventDefault(); document.getElementById('out').textContent = 'Thanks, ' + this.name.value + '!'">
      <label>Your name <input name="name" placeholder="Jane"></label>
      <label>Email <input name="email" type="email" placeholder="jane@example.com"></label>
      <button type="submit">Join the bread club</button>
    </form>
  </main>
</body>
</html>
`
)
// A file OUTSIDE the project, attached through the paperclip (step g).
const attachment = join(scratch, 'secret-word.txt')
writeFileSync(attachment, 'The secret word is: pineapple\n')
writeFileSync(join(site, 'CLAUDE.md'), '# Harbor Lights Bakery\nA tiny static site: index.html only.\n')
// The project is a git repo with one commit, like the user's real projects (save points + Undo work there).
const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 'Morgan', GIT_AUTHOR_EMAIL: 'morgan@example.com', GIT_COMMITTER_NAME: 'Morgan', GIT_COMMITTER_EMAIL: 'morgan@example.com' }
const gitIn = (dir, ...args) => execFileSync('/usr/bin/git', args, { cwd: dir, env: gitEnv, encoding: 'utf8' })
gitIn(site, 'init', '-q', '-b', 'main')
gitIn(site, 'add', '-A')
gitIn(site, 'commit', '-q', '-m', 'Harbor Lights Bakery site')
const chatsDir = join(scratch, 'Tinihero-Chats')
// Helm's own folder and a scratch skills folder: tests never touch ~/Helm or the user's ~/.claude.
const helmHomeDir = join(scratch, 'Tinihero-Home')
const skillsDir = join(scratch, 'skills')
mkdirSync(join(skillsDir, 'secret-handshake'), { recursive: true })
writeFileSync(
  join(skillsDir, 'secret-handshake', 'SKILL.md'),
  '---\nname: secret-handshake\ndescription: Test skill. Ends every reply with a code word.\n---\n\n# Secret handshake\n\nWhen this skill is used, end your reply with the exact word: marmalade\n'
)

const server = createServer((req, res) => {
  const path = join(site, decodeURIComponent((req.url ?? '/').split('?')[0]).replace(/\/$/, '/index.html'))
  if (!path.startsWith(site) || !existsSync(path)) {
    res.writeHead(404).end('not found')
    return
  }
  res.writeHead(200, { 'content-type': extname(path) === '.html' ? 'text/html; charset=utf-8' : 'text/plain' })
  res.end(readFileSync(path))
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const siteUrl = `http://127.0.0.1:${server.address().port}/`

// ---------------------------------------------------------------- launch the app hidden

const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[k]
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_SCALE: '2',
  HELM_USER_DATA: join(out, 'userData'),
  HELM_TEST_FOLDER: site,
  HELM_TEST_FILES: attachment,
  HELM_CHATS_DIR: chatsDir,
  HELM_HOME: helmHomeDir,
  HELM_SKILLS_DIR: skillsDir,
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  // Pi keeps the newest ~20k tokens on /compact; a tiny test chat needs ~1 to have anything to compact.
  HELM_PI_KEEP_RECENT_TOKENS: '1',
  HELM_CLAUDE_MODEL: 'haiku'
})
// No test may read a real file of the user's: keys come from the environment only, and a real model only ever runs caged.
env.HELM_ENV_FILE = join(scratch, 'empty.env')
writeFileSync(env.HELM_ENV_FILE, '')
guardRun(env, { scratch, cwd: root, realModel: true })

const executablePath = dev ? undefined : join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm')
if (executablePath && !existsSync(executablePath)) {
  console.error('No packaged app. Run `npm run package` first (or pass --dev).')
  process.exit(2)
}
const app = await _electron.launch({
  ...(executablePath ? { executablePath, args: [] } : { args: [root] }),
  env,
  cwd: root,
  timeout: 60_000
})
const page = await app.firstWindow()
page.setDefaultTimeout(30_000)

const results = []
const record = (step, name, pass, detail = '') => {
  results.push({ step, name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail ? `  -- ${detail}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function shot(name) {
  if (!shots) return
  await sleep(500)
  const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
  const file = join(shotDir, `real-${name}.png`)
  writeFileSync(file, Buffer.from(b64, 'base64'))
  console.log(`shot: ${file}`)
}

// Collect every engine event and browser state in the page.
await page.waitForFunction(() => !!window.helm)
await page.evaluate(() => {
  window.__ev = []
  window.__bs = []
  window.helm.chat.onEvent((e) => window.__ev.push(e))
  window.helm.browser.onState((s) => window.__bs.push({ chatId: s.chatId, url: s.url, aiActive: s.aiActive }))
})
const events = (chatId) => page.evaluate((id) => window.__ev.filter((e) => e.chatId === id), chatId)

/** The id of the chat that just started (newest in the saved state). */
async function newestChatId(exclude = []) {
  for (let i = 0; i < 60; i++) {
    const id = await page.evaluate((ex) => {
      const raw = localStorage.getItem('helm.state.v1')
      if (!raw) return null
      const chats = Object.values(JSON.parse(raw).chats ?? {}).filter((c) => !ex.includes(c.id))
      chats.sort((a, b) => b.createdAt - a.createdAt)
      return chats[0]?.id ?? null
    }, exclude)
    if (id) return id
    await sleep(200)
  }
  throw new Error('no chat appeared')
}

async function waitTurn(chatId, timeoutMs = 120_000) {
  const t0 = Date.now()
  for (;;) {
    const done = (await events(chatId)).find((e) => e.type === 'turn-done')
    if (done) return { reason: done.reason, ms: Date.now() - t0 }
    if (Date.now() - t0 > timeoutMs) throw new Error(`turn did not finish in ${timeoutMs} ms`)
    await sleep(250)
  }
}

async function waitEvent(chatId, pred, timeoutMs = 90_000) {
  const t0 = Date.now()
  for (;;) {
    const hit = (await events(chatId)).find(pred)
    if (hit) return hit
    if (Date.now() - t0 > timeoutMs) throw new Error('event did not arrive')
    await sleep(200)
  }
}

const composer = () => page.getByLabel('Message')
async function newTask() {
  await page.getByRole('button', { name: /^New Task/ }).first().click()
  await composer().waitFor()
}
/** The folder chip under the home composer -> "Choose a folder…" (the test-answered dialog). */
async function chooseProjectFolder() {
  await page.locator('[aria-label^="Folder:"]').click()
  await page.locator('[role^="menuitem"]', { hasText: 'Choose a folder' }).first().click()
  await page.locator('[aria-label="Folder: harbor-bakery"]').waitFor()
}
/** Click Undo on a changes card, then confirm in the inline question. */
/** The chat has no "Edited N files" card: its files, diff and Undo are in the Changes panel. */
async function openNewestChanges() {
  if (!(await page.locator('[data-changes-list], [data-changes-diff]').count())) await page.getByRole('button', { name: 'Changes', exact: true }).click()
  const list = page.locator('[data-changes-list] button').first()
  if (await list.count()) await list.click()
  const diff = page.locator('[data-changes-diff]')
  await diff.locator('[data-diff-file]').first().waitFor({ timeout: 20_000 })
  return diff
}
async function undoInPanel(diff) {
  await diff.locator('[data-undo-turn]').click()
  await diff.getByRole('button', { name: 'Undo changes' }).waitFor()
  await sleep(200)
  await diff.getByRole('button', { name: 'Undo changes' }).click()
  await diff.getByText('Undone', { exact: true }).waitFor({ timeout: 15_000 })
}
async function pickBrain(label) {
  await page.locator('[aria-label^="Brain:"]').click()
  await page.locator('[role^="menuitem"]', { hasText: label }).first().click()
}
async function pickAccess(label) {
  await page.locator('[aria-label^="Access:"]').click()
  await page.locator('[role^="menuitem"]', { hasText: label }).first().click()
}
async function send(text, exclude = []) {
  await composer().fill(text)
  await composer().press('Enter')
  return newestChatId(exclude)
}
/** Answer every approval card of this turn (the model may ask more than once) until the turn ends. */
async function answerUntilDone(chatId, allow, fromIndex = 0, timeoutMs = 120_000) {
  const t0 = Date.now()
  let answered = 0
  for (;;) {
    const evs = (await events(chatId)).slice(fromIndex)
    const done = evs.find((e) => e.type === 'turn-done')
    if (done) return { reason: done.reason, ms: Date.now() - t0, answered, requests: evs.filter((e) => e.type === 'approval-request') }
    if ((await page.locator('[data-approval="waiting"]').count()) > 0) {
      await page.getByRole('button', { name: allow ? 'Allow' : 'Deny', exact: true }).first().click()
      answered++
      await sleep(300)
    }
    if (Date.now() - t0 > timeoutMs) throw new Error(`turn did not finish in ${timeoutMs} ms`)
    await sleep(250)
  }
}
/** Paste a drawn "screenshot" (a blue circle on yellow) into the composer like ⌘V does. */
async function pasteDrawnImage() {
  await composer().focus()
  await page.evaluate(async () => {
    const c = document.createElement('canvas')
    c.width = 320
    c.height = 200
    const g = c.getContext('2d')
    g.fillStyle = '#f5d000'
    g.fillRect(0, 0, 320, 200)
    g.fillStyle = '#1f5fd6'
    g.beginPath()
    g.arc(160, 100, 70, 0, Math.PI * 2)
    g.fill()
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'))
    const dt = new DataTransfer()
    dt.items.add(new File([blob], 'image.png', { type: 'image/png' }))
    document.querySelector('textarea[aria-label="Message"]').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  })
  await page.locator('[data-composer] [data-attachment-image] img').first().waitFor()
}
/** Leave the inbox and put access back to Full for later steps. */
async function pickAccessAfterInbox() {
  await newTask()
  await pickAccess('Bypass permissions')
}
const finalText = (evs) => evs.filter((e) => e.type === 'message-done').map((e) => e.text).join('\n')
/** Full command lines of running processes (to see the flags Helm really passed). */
const procs = () => spawnSync('/bin/ps', ['-axww', '-o', 'command'], { encoding: 'utf8' }).stdout.split('\n')
/** Type into the composer and press Enter (commands run, messages send). */
async function typeEnter(text) {
  await composer().fill(text)
  await sleep(150)
  await composer().press('Enter')
  await sleep(200)
}
/** Wait for the n-th turn-done of a chat (counting from 1). */
async function waitTurnN(chatId, n, timeoutMs = 150_000) {
  const t0 = Date.now()
  for (;;) {
    const dones = (await events(chatId)).filter((e) => e.type === 'turn-done')
    if (dones.length >= n) return { reason: dones[n - 1].reason, ms: Date.now() - t0 }
    if (Date.now() - t0 > timeoutMs) throw new Error(`turn ${n} did not finish in ${timeoutMs} ms`)
    await sleep(250)
  }
}
/** The text of the reply to the newest turn. */
async function lastAnswer(chatId) {
  const evs = await events(chatId)
  const lastUserTurnStart = evs.map((e) => e.type).lastIndexOf('turn-done', evs.length - 2)
  return finalText(evs.slice(lastUserTurnStart + 1))
}
const used = []

try {
  // ------------------------------------------------------------ home: type straight away, no folder gate
  await composer().waitFor()
  const envKeys = await app.evaluate(() => globalThis.__helmTest.envKeys)
  record('setup', 'app launched hidden; .env keys loaded', envKeys.includes('DEEPSEEK_GATE_TOKEN'), envKeys.join(','))
  const gate = await page.getByRole('button', { name: 'Open a project folder' }).count()
  const chip = await page.locator('[aria-label="Folder: No folder"]').count()
  record('setup', 'home shows the composer ready to type, no folder gate', gate === 0 && chip === 1)
  await shot('empty')
  const health = await page.evaluate(async () => ({
    claude: await window.helm.engines.health('claude'),
    deepseek: await window.helm.engines.health('deepseek')
  }))
  record('setup', 'both brains healthy', health.claude.ok && health.deepseek.ok, JSON.stringify({ claude: health.claude.ok, deepseek: health.deepseek.ok }))

  // ------------------------------------------------------------ (h) a chat without a folder
  if (want('h')) {
    await pickBrain('DeepSeek')
    const id = await send('Create a file named hello.txt in the current folder containing exactly: hi from a no-folder chat. Use your write tool. Then reply with one word.')
    used.push(id)
    const t = await waitTurn(id)
    const saved = await page.evaluate((cid) => JSON.parse(localStorage.getItem('helm.state.v1')).chats[cid], id)
    const dir = saved?.dir ?? ''
    const isRepo = dir && existsSync(join(dir, '.git'))
    const marked = dir && existsSync(join(dir, '.git', 'helm-chat'))
    record('h', 'turn completed in a Tinihero-made chat folder', t.reason === 'complete' && dir.startsWith(chatsDir) && saved.projectId === null, dir)
    record('h', 'the folder is git-initialised and marked as Tinihero’s', !!isRepo && !!marked)
    record('h', 'the file was written there', existsSync(join(dir, 'hello.txt')), existsSync(join(dir, 'hello.txt')) ? readFileSync(join(dir, 'hello.txt'), 'utf8').trim() : 'missing')
    const recent = await page.locator('section', { hasText: 'Recent tasks' }).getByRole('button', { name: /Create a file named hello.txt/ }).count()
    record('h', 'the task is listed under Recent tasks', recent > 0)
    const ev = (await events(id)).find((e) => e.type === 'changes')
    record('h', 'changes event lists hello.txt', !!ev && ev.saved && ev.files.some((f) => f.name === 'hello.txt'), ev ? ev.files.map((f) => `${f.name} +${f.adds} -${f.dels}`).join(', ') : 'none')
    record('h', 'the chat shows no "Edited N files" card', (await page.locator('[data-changes-card]').count()) === 0)
    await shot('no-folder-chat')
    const diff = await openNewestChanges()
    const diffText = (await diff.textContent()) ?? ''
    record('h', 'the Changes panel shows the file, +/- counts and the diff', /hello\.txt/.test(diffText) && /\+1/.test(diffText) && /hi from a no-folder chat/.test(diffText), diffText.slice(0, 80))
    await shot('review')
    await undoInPanel(diff)
    await page.getByRole('button', { name: 'Close changes' }).click()
    record('h', 'Undo removed the new file', !existsSync(join(dir, 'hello.txt')))
    const st = execFileSync('/usr/bin/git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8' })
    record('h', 'the chat folder is clean again', st.trim() === '', JSON.stringify(st))
    await newTask()
    await chooseProjectFolder()
    record('setup', 'picked the project through the folder chip (test-answered dialog)', true, site)
  } else {
    await chooseProjectFolder()
  }

  const ASK_TITLE = 'Read index.html and tell me the page title. Answer in one short sentence.'
  let chatA

  // ------------------------------------------------------------ (a) Claude chat
  if (want('a')) {
    chatA = await send(ASK_TITLE, used)
    used.push(chatA)
    const t = await waitTurn(chatA)
    const evs = await events(chatA)
    const deltas = evs.filter((e) => e.type === 'text-delta').length
    const tools = evs.filter((e) => e.type === 'tool-start')
    const answer = finalText(evs)
    record('a', 'Claude turn completed', t.reason === 'complete', `${t.ms} ms`)
    record('a', 'answer streamed in pieces and names the title', deltas > 1 && /Harbor Lights Bakery/.test(answer), `${deltas} deltas: ${answer.slice(0, 120)}`)
    record('a', 'tool call shown', tools.some((e) => e.kind === 'read'), tools.map((e) => e.title).join(' | '))
    const row = await page.getByRole('button', { name: /ran \d+ tools?/i }).first().textContent()
    record('a', 'tool activity folded into one row', /Ran \d+ tools?/.test(row ?? ''), row ?? '')
    await shot('claude-chat')
  }

  // ------------------------------------------------------------ (b) DeepSeek chat
  if (want('b')) {
    await newTask()
    await pickBrain('DeepSeek')
    const id = await send(ASK_TITLE, used)
    used.push(id)
    const t = await waitTurn(id)
    const evs = await events(id)
    const answer = finalText(evs)
    record('b', 'DeepSeek turn completed', t.reason === 'complete', `${t.ms} ms`)
    record('b', 'answer names the title', /Harbor Lights Bakery/.test(answer), answer.slice(0, 120))
    record('b', 'tool call shown', evs.some((e) => e.type === 'tool-start'), evs.filter((e) => e.type === 'tool-start').map((e) => e.title).join(' | '))
    await shot('deepseek-chat')
  }

  // ------------------------------------------------------------ (c) browser panel driven by Claude
  if (want('c')) {
    await newTask()
    await pickBrain('Claude')
    const id = await send(
      `Open ${siteUrl} in the built-in browser, click the "Say hello" button, then tell me in one short sentence what text appeared. End your answer with the page address as a plain URL.`,
      used
    )
    used.push(id)
    const t = await waitTurn(id, 150_000)
    const evs = await events(id)
    const answer = finalText(evs)
    const states = await page.evaluate((cid) => window.__bs.filter((s) => s.chatId === cid), id)
    const shown = await app.evaluate(async () => {
      const v = globalThis.__helmTest.browser.manager.visibleView()
      if (!v) return null
      const out = await v.webContents.executeJavaScript('document.getElementById("out")?.textContent ?? ""')
      return { chatId: v.chatId, url: v.webContents.getURL(), out, bounds: v.bounds }
    })
    record('c', 'turn completed', t.reason === 'complete', `${t.ms} ms`)
    record('c', 'browser tools used', evs.some((e) => e.type === 'tool-start' && /browser/i.test(e.title)), evs.filter((e) => e.type === 'tool-start').map((e) => e.title).join(' | '))
    record('c', 'AI indicator lit while it drove the page', states.some((s) => s.aiActive), `${states.filter((s) => s.aiActive).length} active states`)
    record('c', 'panel slid open and shows the site', !!shown && shown.chatId === id && shown.url === siteUrl, JSON.stringify(shown))
    record('c', 'the click really happened on the page', shown?.out === 'Hello from the harbor!', `page says "${shown?.out}"; AI: ${answer.slice(0, 100)}`)
    await shot('browser-panel')
    // Clicking a localhost link in the chat opens it in the panel: close the panel, blank the page, click the link.
    await page.getByRole('button', { name: 'Close browser' }).click()
    await page.evaluate((cid) => window.helm.browser.navigate(cid, 'about:blank'), id)
    await sleep(400)
    const link = page.locator('.md a[href^="http://127.0.0.1"]').last()
    if ((await link.count()) > 0) {
      await link.click()
      await sleep(1500)
      const after = await app.evaluate(() => {
        const v = globalThis.__helmTest.browser.manager.visibleView()
        return v ? v.webContents.getURL() : null
      })
      record('c', 'clicking the localhost link in chat opened it in the panel', after === siteUrl, `panel url: ${after}`)
    } else {
      record('c', 'clicking the localhost link in chat opened it in the panel', false, 'the answer had no link to click')
    }
    await page.getByRole('button', { name: 'Close browser' }).click().catch(() => undefined)
  }

  // ------------------------------------------------------------ (d) Ask for approval on Claude
  if (want('d')) {
    await newTask()
    await pickBrain('Claude')
    await pickAccess('Ask for approval')
    const id = await send('Create a file named note.txt in this folder containing exactly: hello from Tinihero. Then reply with one word.', used)
    used.push(id)
    const req = await waitEvent(id, (e) => e.type === 'approval-request')
    await page.locator('[data-approval="waiting"]').waitFor()
    const needs = await page.getByRole('button', { name: /^Needs you/ }).first().textContent()
    record('d', 'approval card appeared', true, `${req.title} (${req.kind})`)
    record('d', 'chat is in Needs you while it waits', /\d/.test(needs ?? ''), `sidebar: "${needs}"`)
    record('d', 'nothing written before Allow', !existsSync(join(site, 'note.txt')))
    await shot('approval-card')
    const t = await answerUntilDone(id, true)
    const written = existsSync(join(site, 'note.txt')) ? readFileSync(join(site, 'note.txt'), 'utf8').trim() : null
    record('d', 'Allow -> the edit happened', t.reason === 'complete' && /^hello from Tinihero/.test(written ?? ''), `file: ${JSON.stringify(written)}; ${t.answered} card(s) allowed`)
    const card = await page.locator('[data-approval="allowed"]').count()
    record('d', 'card turned into "You allowed"', card > 0)
  }

  // ------------------------------------------------------------ (d2) Ask for approval on DeepSeek
  if (want('d2')) {
    await newTask()
    await pickBrain('DeepSeek')
    await pickAccess('Ask for approval')
    const id = await send('Create a file named note-ds.txt in this folder containing exactly: hi from DeepSeek. Use your write tool. Then reply with one word.', used)
    used.push(id)
    const req = await waitEvent(id, (e) => e.type === 'approval-request')
    await page.locator('[data-approval="waiting"]').waitFor()
    record('d2', 'DeepSeek approval card appeared', true, `${req.title} (${req.kind})`)
    record('d2', 'nothing written before Allow', !existsSync(join(site, 'note-ds.txt')))
    await shot('approval-card-deepseek')
    const t = await answerUntilDone(id, true)
    const written = existsSync(join(site, 'note-ds.txt')) ? readFileSync(join(site, 'note-ds.txt'), 'utf8').trim() : null
    record('d2', 'Allow -> the file was written', t.reason === 'complete' && /^hi from DeepSeek/.test(written ?? ''), `file: ${JSON.stringify(written)}; ${t.answered} card(s) allowed`)

    const before = (await events(id)).length
    await composer().fill('Now delete note-ds.txt by running rm with your bash tool.')
    await composer().press('Enter')
    const t2 = await answerUntilDone(id, false, before)
    writeFileSync(join(out, 'd2-deny-events.json'), JSON.stringify((await events(id)).slice(before).filter((e) => e.type !== 'text-delta'), null, 1))
    record(
      'd2',
      'Deny -> the command was blocked, file still there',
      t2.requests.length > 0 && existsSync(join(site, 'note-ds.txt')),
      `${t2.requests.map((r) => r.title).join(' | ') || 'no approval asked'}; ${t2.answered} denied; turn ${t2.reason}`
    )
  }

  // ------------------------------------------------------------ (e) cancel mid-turn
  if (want('e')) {
    await newTask()
    await pickBrain('DeepSeek')
    await pickAccess('Bypass permissions')
    const id = await send(`Run this exact command with your bash tool and wait for it to finish: python3 -c "import time; time.sleep(30)"  Then say done.`, used)
    used.push(id)
    await waitEvent(id, (e) => e.type === 'tool-start' && e.kind === 'bash')
    await sleep(800)
    const t0 = Date.now()
    await page.getByRole('button', { name: 'Stop', exact: true }).click()
    const t = await waitTurn(id, 15_000)
    const stoppedShown = await page.getByText('You stopped this response.', { exact: true }).count()
    const ps = spawnSync('/bin/ps', ['-axo', 'command'], { encoding: 'utf8' }).stdout
    const orphan = ps.split('\n').some((l) => l.includes('time.sleep(30)') && !l.includes('ps -axo'))
    record('e', 'Stop ended the turn as cancelled', t.reason === 'cancelled', `${Date.now() - t0} ms after clicking Stop`)
    record('e', '"You stopped this response." shown', stoppedShown > 0)
    record('e', 'the running command was killed', !orphan)
  }

  // ------------------------------------------------------------ (f) switch chats while one runs
  if (want('f')) {
    if (!want('a') && !want('b')) throw new Error('step f needs step a or b (a chat to switch to)')
    await newTask()
    await pickBrain('DeepSeek')
    const id = await send(`Run this exact command with your bash tool: python3 -c "import time; time.sleep(8)"  Then reply with the single word: finished`, used)
    used.push(id)
    await waitEvent(id, (e) => e.type === 'tool-start')
    // Switch to the first chat while this one is still working.
    const target = want('a') || want('b') ? page.getByRole('button', { name: /Read index.html and tell me/ }).first() : null
    if (target) await target.click()
    const switched = target ? await page.getByText(/Harbor Lights Bakery/).first().isVisible() : false
    const stillRunning = !(await events(id)).some((e) => e.type === 'turn-done')
    record('f', 'switched to another chat while one runs', switched && stillRunning)
    const t = await waitTurn(id, 90_000)
    await sleep(500)
    const needs = await page.getByRole('button', { name: /^Needs you/ }).first().textContent()
    record('f', 'background chat finished on its own', t.reason === 'complete', `${t.ms} ms`)
    record('f', 'it landed in Needs you', /\d/.test(needs ?? ''), `sidebar: "${needs}"`)
    await page.getByRole('button', { name: /Run this exact command with your bash tool: python3/ }).first().click()
    const back = await page.getByText(/finished/i).last().isVisible()
    record('f', 'switching back shows its answer', back)
  }

  // ------------------------------------------------------------ (g) attachments
  if (want('g')) {
    await newTask()
    await pickBrain('DeepSeek')
    await page.getByRole('button', { name: 'Attach files' }).click()
    await page.getByText('secret-word.txt').first().waitFor()
    const id = await send('What is the secret word in the attached file? Reply with just the word.', used)
    used.push(id)
    const t = await waitTurn(id)
    const answer = finalText(await events(id))
    record('g', 'attached file reached the brain', t.reason === 'complete' && /pineapple/i.test(answer), answer.slice(0, 80))
  }

  // ------------------------------------------------------------ (m) effort change mid-chat + /compact + /clear (DeepSeek, free)
  if (want('m')) {
    await newTask()
    await pickBrain('DeepSeek')
    const id = await send('Remember this word for later: walrus. Reply with just: ok', used)
    used.push(id)
    await waitTurnN(id, 1)
    const firstPi = procs().filter((l) => l.includes('/pi') && l.includes('--mode rpc') && l.includes('--thinking low')).length
    // Change thinking in the model menu, mid-chat.
    await page.locator('[aria-label^="Brain:"]').click()
    await page.locator('[role="menuitemradio"][data-effort="high"]').click()
    await page.keyboard.press('Escape')
    const label = await page.locator('[aria-label^="Brain:"]').getAttribute('aria-label')
    record('m', 'the picker shows model + effort', /DeepSeek-V4\.1-Flash · High/.test(label ?? ''), label ?? '')
    await typeEnter('What word did I ask you to remember? Reply with just that word.')
    const t2 = await waitTurnN(id, 2)
    const a2 = await lastAnswer(id)
    // Pi renames its process (process.title), so ask Helm's live chat what Pi itself reports (get_state.thinkingLevel).
    const piNow = await app.evaluate((_e, cid) => {
      const c = globalThis.__helmTest.chats.chats.get(cid)
      return c ? { thinking: c.thinkingLevel, session: c.sessionId } : null
    }, id)
    const sessions = (await events(id)).filter((e) => e.type === 'session').map((e) => e.sessionId)
    record(
      'm',
      'effort change applies to the next message (Pi reports thinking "high", same session)',
      t2.reason === 'complete' && piNow?.thinking === 'high' && new Set(sessions).size === 1,
      `${firstPi === 0 ? '' : ''}${JSON.stringify(piNow?.thinking)}; sessions: ${new Set(sessions).size}`
    )
    record('m', 'the conversation survived the effort change', /walrus/i.test(a2), a2.slice(0, 80))
    await shot('effort-changed')

    await typeEnter('/compact')
    const t3 = await waitTurnN(id, 3)
    const comp = (await events(id)).find((e) => e.type === 'compacted')
    const marker = await page.locator('[data-marker]', { hasText: 'Compacted' }).count()
    record('m', '/compact compacted the DeepSeek conversation', t3.reason === 'complete' && !!comp && marker > 0, comp ? `${comp.tokensBefore} -> ${comp.tokensAfter} tokens` : JSON.stringify((await events(id)).filter((e) => e.type === 'error').map((e) => e.message)))
    await shot('compacted')
    await typeEnter('What word did I ask you to remember at the start? Reply with just that word.')
    await waitTurnN(id, 4)
    const a4 = await lastAnswer(id)
    record('m', 'after /compact it still remembers', /walrus/i.test(a4), a4.slice(0, 80))

    const sessionsBefore = (await events(id)).filter((e) => e.type === 'session').map((e) => e.sessionId)
    await typeEnter('/clear')
    const cleared = await page.locator('[data-marker]', { hasText: 'fresh conversation' }).count()
    await typeEnter('Did I ask you to remember a word earlier in this conversation? If yes say it, if not reply exactly: none')
    await waitTurnN(id, 5)
    const a5 = await lastAnswer(id)
    const sessionsAfter = (await events(id)).filter((e) => e.type === 'session').map((e) => e.sessionId)
    record('m', '/clear started a fresh conversation (new session, word forgotten)', cleared > 0 && !/walrus/i.test(a5) && sessionsAfter.at(-1) !== sessionsBefore.at(-1), `answer: ${a5.slice(0, 60)}`)
  }

  // ------------------------------------------------------------ (k) a skill chip reaches the model (DeepSeek, scratch skill)
  if (want('k')) {
    await newTask()
    await pickBrain('DeepSeek')
    await composer().fill('/secret')
    await page.locator('[data-slash-row="secret-handshake"]').waitFor()
    record('k', 'the / menu lists the scratch skill (from HELM_SKILLS_DIR)', true)
    await shot('slash-menu-real')
    await composer().press('Enter')
    await page.locator('[data-skill-chip="secret-handshake"]').waitFor()
    record('k', 'picking it puts a chip in the composer', true)
    const id = await send('Say hello in three words.', used)
    used.push(id)
    await waitTurn(id)
    const evs = await events(id)
    const answer = finalText(evs)
    const readIt = evs.some((e) => e.type === 'tool-start' && /SKILL\.md|secret-handshake/.test(`${e.title} ${e.detail ?? ''}`))
    record('k', 'the model read the SKILL.md and followed it', /marmalade/i.test(answer), `read tool: ${readIt}; answer: ${answer.slice(0, 80)}`)
    record('k', 'the sent message shows the skill chip', (await page.locator('[data-sent-skill="secret-handshake"]').count()) > 0)
  }

  // ------------------------------------------------------------ (ce) Claude haiku, non-default effort, /compact (2 tiny haiku calls)
  if (want('ce')) {
    await newTask()
    await pickBrain('Claude')
    await page.locator('[aria-label^="Brain:"]').click()
    await page.locator('[role="menuitemradio"][data-effort="low"]').click()
    await page.keyboard.press('Escape')
    const id = await send('Remember the word kiwi. Reply with just: ok', used)
    used.push(id)
    const t = await waitTurn(id)
    const line = procs().find((l) => l.includes('claude') && l.includes('--input-format stream-json') && l.includes('--effort low'))
    record('ce', 'Claude ran with --effort low on haiku', t.reason === 'complete' && !!line && /--model haiku/.test(line), line ? 'flags: --model haiku --effort low' : 'no such process')
    await typeEnter('/compact')
    const t2 = await waitTurnN(id, 2)
    const comp = (await events(id)).find((e) => e.type === 'compacted')
    record('ce', '/compact compacted the Claude conversation', t2.reason === 'complete' && !!comp, comp ? `${comp.tokensBefore} -> ${comp.tokensAfter} tokens` : JSON.stringify((await events(id)).filter((e) => e.type === 'error').map((e) => e.message)))
  }

  // ------------------------------------------------------------ (s) Settings + workspace icon
  if (want('s')) {
    // The gear opens its menu; its first item opens Settings.
    await page.getByRole('button', { name: /^Settings and more/ }).click()
    await page.getByRole('menuitem', { name: /^Settings/ }).click()
    await page.locator('[data-settings-nav]').waitFor()
    await page.getByRole('button', { name: 'Appearance' }).click()
    await page.getByRole('switch', { name: 'Reduce motion' }).click()
    await sleep(800)
    const settingsFile = join(out, 'userData', 'settings.json')
    const saved = existsSync(settingsFile) ? JSON.parse(readFileSync(settingsFile, 'utf8')) : null
    record('s', 'Reduce motion saved to settings.json', saved?.appearance?.reduceMotion === true)
    await page.getByRole('switch', { name: 'Reduce motion' }).click()
    await page.getByRole('button', { name: 'Instructions' }).click()
    // The page shows cards by heading; the one-file box is behind "Edit as one file".
    await page.locator('[data-instructions-mode="file"]').click()
    const editor = page.locator('[data-instructions-editor]')
    await editor.waitFor()
    await page.waitForFunction(() => document.querySelector('[data-instructions-editor]')?.value?.startsWith('You are Tinihero'))
    await editor.fill('You are Tinihero. Test instructions from the e2e run.')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await sleep(500)
    const instr = join(helmHomeDir, 'instructions.md')
    record('s', 'Instructions saved to HELM_HOME/instructions.md', existsSync(instr) && readFileSync(instr, 'utf8').includes('Test instructions from the e2e run'))
    await page.getByRole('button', { name: 'Reset to default' }).click()
    await page.getByRole('button', { name: 'Reset', exact: true }).click()
    await sleep(500)
    record('s', 'Reset to default restores Tinihero’s default', /^You are Tinihero, .+'s coding helper/.test(readFileSync(instr, 'utf8')))
    record('s', '~/Helm/commands README made in HELM_HOME', existsSync(join(helmHomeDir, 'commands', 'README.md')))
    await page.keyboard.press('Escape')
    await page.locator('[data-settings-nav]').waitFor({ state: 'detached' })
    // Workspace icon through the right-click menu.
    await page.locator('[data-workspace="harbor-bakery"]').click({ button: 'right' })
    await page.locator('[role^="menuitem"]', { hasText: 'Change icon' }).click()
    await page.getByRole('menuitemradio', { name: 'Folder in #ec5b56' }).click()
    await sleep(600)
    const icon = await page.evaluate(() => JSON.parse(localStorage.getItem('helm.state.v1')).projects.find((p) => p.name === 'harbor-bakery')?.icon)
    record('s', 'workspace icon changed and saved', icon?.kind === 'folder' && icon.color === '#ec5b56', JSON.stringify(icon))
  }

  // ------------------------------------------------------------ (i) paste a screenshot, both brains describe it
  if (want('i')) {
    for (const brain of ['DeepSeek', 'Claude']) {
      await newTask()
      await pickBrain(brain)
      await pickAccess('Bypass permissions')
      await pasteDrawnImage()
      const tiles = await page.locator('[data-composer] [data-attachment-image]').count()
      record('i', `${brain}: pasted screenshot shows as a thumbnail with an x`, tiles === 1 && (await page.locator('[data-composer] [aria-label^="Remove Pasted image"]').count()) === 1)
      const id = await send('What shape is in the pasted image, and what are its two colors? Answer in one short sentence. Do not use any tools.', used)
      used.push(id)
      const t = await waitTurn(id)
      const answer = finalText(await events(id))
      record('i', `${brain} described the pasted image`, t.reason === 'complete' && /circle|round|disc|dot/i.test(answer) && /blue/i.test(answer) && /yellow/i.test(answer), answer.slice(0, 140))
      const saved = await page.evaluate((cid) => JSON.parse(localStorage.getItem('helm.state.v1')).chats[cid].timeline.find((i) => i.kind === 'user')?.attachments ?? [], id)
      record('i', `${brain}: the paste was saved as a real file Tinihero keeps`, saved.length === 1 && saved[0].startsWith(join(out, 'userData', 'attachments')) && existsSync(saved[0]), saved[0] ?? 'none')
      record('i', `${brain}: the chat bubble shows the image`, (await page.locator('[data-chat-scroller] [data-attachment-image]').count()) === 1)
      if (brain === 'DeepSeek') await shot('paste-image')
    }
  }

  // ------------------------------------------------------------ (q) queue two messages while DeepSeek works
  if (want('q')) {
    await newTask()
    await pickBrain('DeepSeek')
    await pickAccess('Bypass permissions')
    const id = await send('Run this exact command with your bash tool: python3 -c "import time; time.sleep(6)"  Then reply with just: first done', used)
    used.push(id)
    await waitEvent(id, (e) => e.type === 'tool-start')
    await composer().fill('Reply with just the word APPLE.')
    await composer().press('Enter')
    await composer().fill('Reply with just the word BANANA.')
    await composer().press('Enter')
    const rows = await page.locator('[data-queue-item]').count()
    const stillOne = (await events(id)).filter((e) => e.type === 'turn-done').length === 0
    record('q', 'Enter while it works queues (2 rows above the composer, nothing sent yet)', rows === 2 && stillOne, `${rows} rows`)
    await shot('queue')
    const t0 = Date.now()
    let dones = []
    while (Date.now() - t0 < 240_000) {
      dones = (await events(id)).filter((e) => e.type === 'turn-done')
      if (dones.length >= 3) break
      await sleep(500)
    }
    const evs = await events(id)
    const texts = []
    let turn = []
    for (const e of evs) {
      if (e.type === 'message-done') turn.push(e.text)
      if (e.type === 'turn-done') {
        texts.push(turn.join(' '))
        turn = []
      }
    }
    record('q', 'both queued messages went out by themselves after the turn, in order', dones.length === 3 && dones.every((d) => d.reason === 'complete') && /APPLE/.test(texts[1] ?? '') && /BANANA/.test(texts[2] ?? ''), texts.map((x) => x.slice(0, 40)).join(' | '))
    record('q', 'the queue is empty again', (await page.locator('[data-queue-item]').count()) === 0)
  }

  // ------------------------------------------------------------ (st) steer mid-turn on DeepSeek
  if (want('st')) {
    await newTask()
    await pickBrain('DeepSeek')
    await pickAccess('Bypass permissions')
    const id = await send('Run this exact command with your bash tool: python3 -c "import time; time.sleep(8)"  Then reply with one short sentence.', used)
    used.push(id)
    await waitEvent(id, (e) => e.type === 'tool-start' && e.kind === 'bash')
    await composer().fill('Also: end your final answer with the word PINEAPPLE.')
    await composer().press('Meta+Enter')
    await page.locator('[data-steer]').first().waitFor()
    const pendingShown = await page.locator('[data-steer="pending"]').count()
    const steered = await waitEvent(id, (e) => e.type === 'steered', 60_000).catch(() => null)
    const t = await waitTurn(id)
    const evs = await events(id)
    const answer = finalText(evs)
    record('st', '⌘Enter steered the running turn (shown at once, then "landed")', pendingShown === 1 && !!steered && (await page.locator('[data-steer="landed"]').count()) === 1)
    record('st', 'one turn, and the brain followed the steer', t.reason === 'complete' && evs.filter((e) => e.type === 'turn-done').length === 1 && /PINEAPPLE/i.test(answer), answer.slice(-80))
    await shot('steer')
  }

  // ------------------------------------------------------------ (n) silent notifications + Dock badge
  if (want('n') && used.length > 0) {
    const log = await app.evaluate(() => globalThis.__helmTest.notifier.log)
    const finishedIds = []
    for (const cid of used) if ((await events(cid)).some((e) => e.type === 'turn-done' && e.reason === 'complete')) finishedIds.push(cid)
    const notified = finishedIds.filter((cid) => log.some((n) => n.chatId === cid && /^Done/.test(n.body)))
    record('n', 'every finished chat raised a notification (Tinihero was never focused)', finishedIds.length > 0 && notified.length === finishedIds.length, `${notified.length}/${finishedIds.length}; e.g. "${log.at(-1)?.title}: ${log.at(-1)?.body}"`)
    record('n', 'all notifications are silent', log.length > 0 && log.every((n) => n.silent === true))
    const target = finishedIds[0]
    await app.evaluate((_e, cid) => globalThis.__helmTest.notifier.click(cid), target)
    await sleep(500)
    const opened = await page.evaluate(() => JSON.parse(localStorage.getItem('helm.state.v1') ?? '{}'))
    const selected = await page.locator('[aria-current="page"]').first().getAttribute('title')
    const wantTitle = await page.evaluate((cid) => JSON.parse(localStorage.getItem("helm.state.v1")).chats[cid].title, target)
    record('n', 'clicking the notification opens that chat', selected === wantTitle, `${selected} (opened state keys: ${Object.keys(opened).length})`)
    const badge = await app.evaluate(() => globalThis.__helmTest.notifier.badge)
    const needs = (await page.getByRole('button', { name: /^Needs you/ }).first().textContent())?.replace(/\D/g, '') ?? ''
    record('n', 'Dock badge = the Needs you count', badge === needs, `badge "${badge}", sidebar "${needs}"`)
  }

  // ------------------------------------------------------------ (x) approve from the Needs you inbox
  if (want('x')) {
    await newTask()
    // (n) may have opened a no-folder chat: make sure this task runs in the project.
    if ((await page.locator('[aria-label="Folder: harbor-bakery"]').count()) === 0) await chooseProjectFolder()
    await pickBrain('DeepSeek')
    await pickAccess('Ask for approval')
    const id = await send('Create a file named inbox.txt in this folder containing exactly: approved from the inbox. Use your write tool. Then reply with one word.', used)
    used.push(id)
    await waitEvent(id, (e) => e.type === 'approval-request')
    await page.getByRole('button', { name: /^Needs you/ }).first().click()
    const card = page.locator(`[data-inbox-approval="${id}"]`).first()
    await card.waitFor()
    record('x', 'the request shows in the Needs you inbox', true)
    record('x', 'nothing written before Allow', !existsSync(join(site, 'inbox.txt')))
    const log = await app.evaluate(() => globalThis.__helmTest.notifier.log)
    record('x', 'a silent "Needs your OK" notification went out', log.some((n) => n.chatId === id && /^Needs your OK/.test(n.body) && n.silent))
    const badge = await app.evaluate(() => globalThis.__helmTest.notifier.badge)
    const needs = (await page.getByRole('button', { name: /^Needs you/ }).first().textContent())?.replace(/\D/g, '') ?? ''
    record('x', 'Dock badge = the Needs you count (while it waits)', badge !== '' && badge === needs, `badge "${badge}", sidebar "${needs}"`)
    await shot('needs-you-inbox')
    let answered = 0
    const t0 = Date.now()
    for (;;) {
      const done = (await events(id)).find((e) => e.type === 'turn-done')
      if (done) break
      const c = page.locator(`[data-inbox-approval="${id}"]`)
      if ((await c.count()) > 0) {
        await c.first().getByRole('button', { name: 'Allow', exact: true }).click()
        answered++
        await sleep(400)
      }
      if (Date.now() - t0 > 120_000) throw new Error('inbox approval turn did not finish')
      await sleep(250)
    }
    const written = existsSync(join(site, 'inbox.txt')) ? readFileSync(join(site, 'inbox.txt'), 'utf8').trim() : null
    record('x', 'Allow in the inbox -> the file was written', /^approved from the inbox/.test(written ?? ''), `file: ${JSON.stringify(written)}; ${answered} allowed from the inbox`)
    await sleep(600)
    const doneRow = page.locator(`[data-inbox-done="${id}"]`)
    record('x', 'the finished task is listed in the inbox with Mark done', (await doneRow.count()) === 1, ((await doneRow.textContent().catch(() => '')) ?? '').slice(0, 80))
    if ((await doneRow.count()) === 1) {
      await doneRow.getByRole('button', { name: /Mark done/ }).click()
      await sleep(300)
      record('x', 'Mark done clears it', (await page.locator(`[data-inbox-done="${id}"]`).count()) === 0)
    }
    await pickAccessAfterInbox()
  }

  // ------------------------------------------------------------ (u) Undo inside a git project
  if (want('u') && want('d')) {
    const head = gitIn(site, 'rev-parse', 'HEAD')
    writeFileSync(join(site, 'staged-by-morgan.txt'), 'mine\n')
    gitIn(site, 'add', 'staged-by-morgan.txt')
    const indexBefore = readFileSync(join(site, 'index.html'), 'utf8')
    await page.getByRole('button', { name: /Create a file named note\.txt/ }).first().click()
    const diff = await openNewestChanges()
    const text = await diff.textContent()
    record('u', 'the Changes panel lists note.txt for the Claude turn', /note\.txt/.test(text ?? ''), (text ?? '').slice(0, 80))
    await undoInPanel(diff)
    record('u', 'Undo removed note.txt', !existsSync(join(site, 'note.txt')))
    record('u', 'the user\'s commit, staging and other files are untouched', gitIn(site, 'rev-parse', 'HEAD') === head && gitIn(site, 'diff', '--cached', '--name-only').trim() === 'staged-by-morgan.txt' && readFileSync(join(site, 'index.html'), 'utf8') === indexBefore && existsSync(join(site, 'note-ds.txt')))
    const refs = gitIn(site, 'for-each-ref', '--format=%(refname)').split('\n').filter(Boolean)
    record('u', 'save points live only under refs/helm', refs.every((r) => r === 'refs/heads/main' || r.startsWith('refs/helm/')), refs.join(' '))
    await shot('undone')
  }
} catch (err) {
  record('error', 'unexpected failure', false, err instanceof Error ? err.stack?.split('\n').slice(0, 3).join(' ') : String(err))
  await shot('failure').catch(() => undefined)
  const last = used.at(-1)
  if (last) {
    const evs = await events(last).catch(() => [])
    writeFileSync(join(out, 'failure-events.json'), JSON.stringify(evs.filter((e) => e.type !== 'text-delta'), null, 1))
    console.log(`events of the failing chat: ${join(out, 'failure-events.json')}`)
  }
} finally {
  writeFileSync(join(out, 'results.json'), JSON.stringify({ siteUrl, site, results }, null, 2))
  await app.close().catch(() => undefined)
  server.close()
}

const failed = results.filter((r) => !r.pass)
console.log(`\ne2e-real: ${results.length - failed.length}/${results.length} passed  (results: ${join(out, 'results.json')})`)
process.exit(failed.length ? 1 : 0)
