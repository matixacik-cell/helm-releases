#!/usr/bin/env node
/**
 * Hidden end-to-end test of edit-and-resend, Branch from here, plan mode and
 * browser Annotate on the REAL app with REAL brains.
 *
 *   npm run package && npm run e2e:feat-b              (drives dist/mac-arm64/Helm.app)
 *   npm run build && node scripts/e2e-feat-b.mjs --dev (drives out/ with the dev Electron)
 *   ... --only=r,br,p,an   (default: r,br,rc,brc,p,an)   --no-shots
 *
 * Never on screen: HELM_HIDDEN=1 (offscreen, no dock icon, muted), a scratch
 * profile and scratch git project. Claude steps use --model haiku and stay tiny
 * (rc: 3 turns, brc: 1 turn; pc is opt-in because plan mode upgrades to a bigger model).
 *
 * Steps:
 *   r   DeepSeek: remember a word, write a file, then EDIT the 2nd message -> the file is
 *       put back (removed), the confirm listed it, the brain still knows the word, the
 *       old messages are gone
 *   br  DeepSeek: Branch from the first reply -> new chat, same folder, knows the word,
 *       the first chat is unchanged
 *   rc  the same edit on Claude (the --resume-session-at cut)
 *   brc Branch on Claude (--resume-session-at + --fork-session)
 *   p   /plan on DeepSeek -> Plan card, nothing written, Save -> docs/plans/*.md,
 *       Approve -> it builds
 *   pc  (opt-in) /plan on Claude
 *   an  Annotate the "Say hello" button on the local test page -> chip in the composer
 *       -> the brain names that element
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

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const shots = !argv.includes('--no-shots')
const only = argv.find((a) => a.startsWith('--only='))?.slice(7).split(',') ?? ['r', 'br', 'rc', 'brc', 'p', 'an']
const want = (step) => only.includes(step)
const out = process.env.E2E_OUT || mkdtempSync(join(tmpdir(), 'helm-e2e-feat-b-'))
const shotDir = join(root, 'test-output', 'screenshots')
mkdirSync(out, { recursive: true })

// ---------------------------------------------------------------- scratch project + local server

const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-fb-site-'))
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
  </style>
</head>
<body>
  <header><h1>Harbor Lights Bakery</h1><p>Fresh bread by the water since 1998.</p></header>
  <main>
    <button id="hello" type="button" onclick="document.getElementById('out').textContent = 'Hello from the harbor!'">Say hello</button>
    <div id="out"></div>
  </main>
</body>
</html>
`
)
writeFileSync(join(site, 'CLAUDE.md'), '# Harbor Lights Bakery\nA tiny static site: index.html only.\n')
const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 'Morgan', GIT_AUTHOR_EMAIL: 'morgan@example.com', GIT_COMMITTER_NAME: 'Morgan', GIT_COMMITTER_EMAIL: 'morgan@example.com' }
const gitIn = (dir, ...args) => execFileSync('/usr/bin/git', args, { cwd: dir, env: gitEnv, encoding: 'utf8' })
gitIn(site, 'init', '-q', '-b', 'main')
gitIn(site, 'add', '-A')
gitIn(site, 'commit', '-q', '-m', 'Harbor Lights Bakery site')

const server = createServer((req, res) => {
  const path = join(site, decodeURIComponent((req.url ?? '/').split('?')[0]).replace(/\/$/, '/index.html'))
  if (!path.startsWith(site) || !existsSync(path)) return void res.writeHead(404).end('not found')
  res.writeHead(200, { 'content-type': extname(path) === '.html' ? 'text/html; charset=utf-8' : 'text/plain' })
  res.end(readFileSync(path))
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const siteUrl = `http://127.0.0.1:${server.address().port}/`

// ---------------------------------------------------------------- launch hidden

const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[k]
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_SCALE: '2',
  HELM_USER_DATA: join(out, 'userData'),
  HELM_TEST_FOLDER: site,
  HELM_CHATS_DIR: join(scratch, 'Tinihero-Chats'),
  // Scratch ~/Helm (instructions, commands), skills and helper copies: never the user's real ones.
  HELM_HOME: join(scratch, 'Tinihero-home'),
  HELM_SKILLS_DIR: join(scratch, 'skills'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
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
const app = await _electron.launch({ ...(executablePath ? { executablePath, args: [] } : { args: [root] }), env, cwd: root, timeout: 60_000 })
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

await page.waitForFunction(() => !!window.helm)
await page.evaluate(() => {
  window.__ev = []
  window.helm.chat.onEvent((e) => window.__ev.push(e))
})
const events = (chatId) => page.evaluate((id) => window.__ev.filter((e) => e.chatId === id), chatId)
const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('helm.state.v1') ?? '{}'))
// The renderer saves its state 400 ms after a change: give it a moment.
const chatState = async (id) => (await sleep(700), (await saved()).chats?.[id])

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
/** Wait for the n-th turn-done of a chat (1-based). */
async function waitTurns(chatId, n, timeoutMs = 150_000) {
  const t0 = Date.now()
  for (;;) {
    const dones = (await events(chatId)).filter((e) => e.type === 'turn-done')
    if (dones.length >= n) return dones[n - 1]
    if (Date.now() - t0 > timeoutMs) throw new Error(`turn ${n} did not finish in ${timeoutMs} ms`)
    await sleep(250)
  }
}
const composer = () => page.getByLabel('Message')
async function newTask() {
  await page.getByRole('button', { name: /^New Task/ }).first().click()
  await composer().waitFor()
}
async function chooseProjectFolder() {
  await page.locator('[aria-label^="Folder:"]').click()
  await page.locator('[role^="menuitem"]', { hasText: 'Choose a folder' }).first().click()
  await page.locator('[aria-label="Folder: harbor-bakery"]').waitFor()
}
async function pickBrain(label) {
  await page.locator('[aria-label^="Brain:"]').click()
  await page.locator('[role^="menuitem"]', { hasText: label }).first().click()
}
async function type(text) {
  await composer().fill(text)
  await composer().press('Enter')
}
/** Text of everything the brain said after the given event index. */
const answerSince = async (chatId, from) =>
  (await events(chatId))
    .slice(from)
    .filter((e) => e.type === 'message-done')
    .map((e) => e.text)
    .join('\n')
const used = []

const REMEMBER = 'Remember this secret word for later: APPLE. Reply with just: OK'
const WRITE = (f) => `Create a file named ${f} in this folder containing exactly: banana. Use your write tool. Then reply with one word.`
const ASK = 'What is the secret word I asked you to remember? Reply with just the word.'

/** Edit-and-resend test on one brain. Returns the chat id (2 turns afterwards: REMEMBER + ASK). */
async function editStep(step, brain, fileName) {
  await newTask()
  await pickBrain(brain)
  await type(REMEMBER)
  const id = await newestChatId(used)
  used.push(id)
  await waitTurns(id, 1)
  await type(WRITE(fileName))
  await waitTurns(id, 2)
  const wrote = existsSync(join(site, fileName))
  record(step, `${brain}: turn 2 wrote ${fileName}`, wrote)
  const sessionBefore = (await chatState(id))?.sessionId
  const marks = (await chatState(id))?.timeline.filter((i) => i.kind === 'user').map((u) => u.mark)
  record(step, 'both turns carry a mark (where to cut)', marks?.length === 2 && marks.every((m) => m && (m.after || m.before)), JSON.stringify(marks))

  // Edit the 2nd message: hover shows the pencil; click it, type, Send -> the inline confirm.
  const second = page.locator('[data-user-message]').nth(1)
  await second.hover()
  await second.getByRole('button', { name: 'Edit and resend' }).click()
  const editor = page.getByLabel('Edit text')
  await editor.fill(ASK)
  await page.locator('[data-editing]').getByRole('button', { name: 'Send', exact: true }).click()
  const confirm = page.locator('[data-rollback-confirm]')
  await confirm.waitFor()
  const confirmText = (await confirm.textContent()) ?? ''
  record(step, 'the confirm lists the file that will be put back, before anything happens', confirmText.includes(fileName) && existsSync(join(site, fileName)), confirmText.slice(0, 120))
  if (brain === 'DeepSeek') await shot('edit-confirm')
  const from = (await events(id)).length
  await confirm.getByRole('button', { name: 'Roll back and send' }).click()
  const done = await waitTurns(id, 3)
  const answer = await answerSince(id, from)
  const st = await chatState(id)
  const users = st.timeline.filter((i) => i.kind === 'user').map((u) => u.text)
  record(step, `${brain}: ${fileName} was put back (removed)`, !existsSync(join(site, fileName)))
  record(step, 'the old 2nd message and its reply are gone; the edit is in their place', users.length === 2 && users[1] === ASK && !JSON.stringify(st.timeline).includes('banana'), JSON.stringify(users))
  record(step, `${brain} answered from the kept history (knows APPLE)`, done.reason === 'complete' && /APPLE/i.test(answer), answer.slice(0, 80))
  record(step, 'a new session was cut (the old one is left as it was)', !!st.sessionId && st.sessionId !== sessionBefore, `${sessionBefore} -> ${st.sessionId}`)
  if (brain === 'DeepSeek') await shot('edit-done')
  return id
}

async function branchStep(step, chatId, brain) {
  const before = await chatState(chatId)
  const row = page.locator('[data-reply-actions]').first()
  await row.hover()
  await row.getByRole('button', { name: 'Branch from here' }).click()
  await sleep(300)
  const id = await newestChatId(used)
  used.push(id)
  const b = await chatState(id)
  record(step, `${brain}: branch made in the same folder with history up to that reply`, b.branchedFrom === chatId && b.projectId === before.projectId && b.timeline.filter((i) => i.kind === 'user').length === 1 && /^Branch · /.test(b.title), `${b.title}`)
  await type('Also, which secret word did I give you? Reply with just the word.')
  await waitTurns(id, 1)
  const answer = await answerSince(id, 0)
  writeFileSync(join(out, `${step}-branch-events.json`), JSON.stringify((await events(id)).filter((e) => e.type !== 'text-delta'), null, 1))
  const after = await chatState(chatId)
  const nb = await chatState(id)
  record(step, 'the branch knows the history (APPLE)', /APPLE/i.test(answer), answer.slice(0, 80))
  record(step, 'the branch has its own session; the first chat is unchanged', nb.sessionId && nb.sessionId !== after.sessionId && after.timeline.length === before.timeline.length && after.sessionId === before.sessionId, `${after.sessionId} / ${nb.sessionId}`)
  if (brain === 'DeepSeek') await shot('branch')
}

try {
  await composer().waitFor()
  const envKeys = await app.evaluate(() => globalThis.__helmTest.envKeys)
  record('setup', 'app launched hidden; .env keys loaded', envKeys.includes('DEEPSEEK_GATE_TOKEN'), envKeys.join(','))
  await chooseProjectFolder()

  let dsChat
  if (want('r')) dsChat = await editStep('r', 'DeepSeek', 'fruit.txt')
  if (want('br') && dsChat) await branchStep('br', dsChat, 'DeepSeek')
  let clChat
  if (want('rc')) clChat = await editStep('rc', 'Claude', 'fruit-claude.txt')
  if (want('brc') && clChat) await branchStep('brc', clChat, 'Claude')

  for (const [step, brain, file] of [
    ['p', 'DeepSeek', 'plan-check.txt'],
    ['pc', 'Claude', 'plan-check-claude.txt']
  ]) {
    if (!want(step)) continue
    await newTask()
    await pickBrain(brain)
    await type(`/plan Create a file named ${file} in this folder containing exactly: planned. Keep the plan very short.`)
    const id = await newestChatId(used)
    used.push(id)
    const t1 = await waitTurns(id, 1)
    const card = page.locator('[data-plan-card]').last()
    const hasCard = (await card.count()) > 0
    const sections = hasCard ? await card.locator('[data-plan-section]').evaluateAll((els) => els.map((e) => e.getAttribute('data-plan-section'))) : []
    record(step, `${brain}: plan turn ended with a Plan card`, t1.reason === 'complete' && hasCard, sections.join(','))
    record(step, 'nothing was written in plan mode', !existsSync(join(site, file)))
    const user = (await chatState(id)).timeline.find((i) => i.kind === 'user')
    record(step, 'the message went as a plan, the Plan pill stays on', user?.plan === true && (await page.locator('[data-plan-pill]').count()) === 1)
    await card.getByRole('button', { name: 'Save' }).click()
    await sleep(500)
    const plans = existsSync(join(site, 'docs', 'plans')) ? readdirSync(join(site, 'docs', 'plans')) : []
    record(step, 'Save wrote docs/plans/<slug>.md', plans.length > 0 && plans.every((p) => p.endsWith('.md')), plans.join(', '))
    if (step === 'p') await shot('plan-card')
    await card.getByRole('button', { name: 'Approve' }).click()
    const t2 = await waitTurns(id, 2)
    const written = existsSync(join(site, file)) ? readFileSync(join(site, file), 'utf8').trim() : null
    record(step, 'Approve -> plan mode off, it built the plan', t2.reason === 'complete' && /^planned/.test(written ?? '') && (await page.locator('[data-plan-pill]').count()) === 0, `file: ${JSON.stringify(written)}`)
    record(step, 'the card shows Approved', (await page.locator('[data-plan-approved]').count()) > 0)
    if (step === 'p') await shot('plan-approved')
  }

  if (want('an')) {
    await newTask()
    await pickBrain('DeepSeek')
    await type('Reply with just: ready')
    const id = await newestChatId(used)
    used.push(id)
    await waitTurns(id, 1)
    // An earlier step's AI may have opened the browser panel itself (it reads "Hide browser" then): open it only if shut.
    const browserButton = page.getByRole('button', { name: /^(Browser|Hide browser)$/ }).first()
    if ((await browserButton.getAttribute('aria-label')) === 'Browser') await browserButton.click()
    await page.evaluate(([cid, url]) => window.helm.browser.navigate(cid, url), [id, siteUrl])
    await sleep(800)
    await page.locator('[data-annotate-toggle]').click()
    await page.locator('[data-annotate-toggle="on"]').waitFor()
    await page.locator('[data-annotate-hint]').waitFor()
    // Point at the button and click it, like a person (input events into the page).
    const clicked = await app.evaluate(async ({}, cid) => {
      const wc = globalThis.__helmTest.browser.manager.webContentsFor(cid)
      const r = await wc.executeJavaScript('(() => { const b = document.getElementById("hello").getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) } })()')
      wc.sendInputEvent({ type: 'mouseMove', x: r.x, y: r.y })
      await new Promise((res) => setTimeout(res, 150))
      wc.sendInputEvent({ type: 'mouseDown', x: r.x, y: r.y, button: 'left', clickCount: 1 })
      wc.sendInputEvent({ type: 'mouseUp', x: r.x, y: r.y, button: 'left', clickCount: 1 })
      await new Promise((res) => setTimeout(res, 400))
      wc.insertText('Make this button bigger and green')
      await new Promise((res) => setTimeout(res, 200))
      const out = await wc.executeJavaScript('document.getElementById("out").textContent')
      return { out }
    }, id)
    record('an', 'the click was caught by Annotate (the page did not react)', clicked.out === '', `page #out: ${JSON.stringify(clicked.out)}`)
    await shot('annotate-box')
    await app.evaluate(async ({}, cid) => {
      const wc = globalThis.__helmTest.browser.manager.webContentsFor(cid)
      wc.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' })
      wc.sendInputEvent({ type: 'char', keyCode: '\r' })
      wc.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' })
    }, id)
    const chip = page.locator('[data-annotation-chip]').first()
    await chip.waitFor({ timeout: 10_000 })
    const chipText = (await chip.textContent()) ?? ''
    record('an', 'Add put a chip in the composer', /button/i.test(chipText) && /Say hello/.test(chipText), chipText)
    await shot('annotate-chip')
    await page.locator('[data-annotate-toggle="on"]').click()
    const from = (await events(id)).length
    await type('Which element did I mark in the browser, and what did I ask you to change? Answer in one short sentence and quote its visible text.')
    await waitTurns(id, 2)
    const answer = await answerSince(id, from)
    const st = await chatState(id)
    const msg = st.timeline.filter((i) => i.kind === 'user').at(-1)
    const ann = msg?.annotations?.[0]
    record('an', 'the message carries the element: selector, text, html and a cropped screenshot', !!ann && ann.selector === '#hello' && ann.text === 'Say hello' && /<button/.test(ann.html) && !!ann.imagePath && existsSync(ann.imagePath), JSON.stringify({ selector: ann?.selector, text: ann?.text, image: ann?.imagePath?.split('/').pop() }))
    record('an', 'the brain named that element', /say hello/i.test(answer) && /(bigger|green|larger)/i.test(answer), answer.slice(0, 160))
    await shot('annotate-answer')
  }
} catch (err) {
  record('error', 'unexpected failure', false, err instanceof Error ? err.stack?.split('\n').slice(0, 3).join(' ') : String(err))
  await shot('feat-b-failure').catch(() => undefined)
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
console.log(`\ne2e-feat-b: ${results.length - failed.length}/${results.length} passed  (results: ${join(out, 'results.json')})`)
process.exit(failed.length ? 1 : 0)
