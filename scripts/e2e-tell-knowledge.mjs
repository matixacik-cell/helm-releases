#!/usr/bin/env node
/**
 * Hidden end-to-end test of Tell Helm (filling a knowledge base by talking) and the "Open link?" popup, on the PACKAGED app.
 * Free: Pi on scripts/lib/fake-openai.mjs and the REAL Claude program (temp HOME, made-up key) on scripts/lib/fake-anthropic.mjs.
 *
 *   npm run package && npm run e2e:tell-knowledge
 *   npm run build && node scripts/safe-run.mjs node scripts/e2e-tell-knowledge.mjs --dev
 *   --no-shots   --keep (leave the scratch folder)   --no-claude
 *
 * Steps: b = the button (chip, base attached, nothing sent); s = saved rows, the page refreshes, it is searchable; n = by name from a chat with no base; c = a new base
 * only with --create; a = Ask for approval asks, Deny adds nothing, reading never asks; x = secrets; r = no remove tool; l = links; k = Claude's add tool and card; z = what it costs a chat.
 */
import './lib/forget-dist-on-exit.mjs'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { startFakeAnthropic } from './lib/fake-anthropic.mjs'
import { startFakeOpenAI } from './lib/fake-openai.mjs'
import { assertSafeRun, sanitizeEnv } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const shots = !argv.includes('--no-shots')
const noClaude = argv.includes('--no-claude')
const linksOnly = argv.includes('--links-only')
const shotDir = join(root, 'test-output', 'screenshots', 'tell-knowledge')
const exe = dev ? undefined : join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm')
if (exe && !existsSync(exe)) {
  console.error('No packaged app. Run `npm run package` first (or pass --dev).')
  process.exit(2)
}
mkdirSync(shotDir, { recursive: true })

const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-tell-'))
const tmp = join(scratch, 'tmp')
const home = join(scratch, 'home')
const docs = join(scratch, 'docs')
mkdirSync(tmp, { recursive: true })
mkdirSync(join(docs, 'kit'), { recursive: true })
mkdirSync(home, { recursive: true })
writeFileSync(join(docs, 'rules.md'), '# Hackathon rules\n\nTeams of four. Judging starts at noon on Sunday.\n')
writeFileSync(join(docs, '.env'), 'NOT_A_REAL_KEY=abc\n')
writeFileSync(join(docs, 'kit', 'guide.md'), '# Guide\n\nThe badge printer is by the door.\n')
writeFileSync(join(docs, 'kit', 'secrets.txt'), 'nothing real\n')
const envFile = join(scratch, 'helm.env')
writeFileSync(envFile, '')

const page1 = '<!doctype html><html><head><title>Harbor Hackathon</title></head><body><main><h1>Harbor Hackathon</h1><p>Prizes are lighthouse shaped and given out at noon.</p></main></body></html>'
const web = createServer((_q, s) => {
  s.writeHead(200, { 'content-type': 'text/html' })
  s.end(page1)
})
await new Promise((r) => web.listen(0, '127.0.0.1', r))
const pageUrl = `http://127.0.0.1:${web.address().port}/harbor.html`

const fake = await startFakeOpenAI({ model: 'fake-coder' })
const api = noClaude ? null : await startFakeAnthropic()
const wrapper = join(tmp, 'claude-real.sh')
if (api) writeFileSync(wrapper, `#!/bin/sh\nexport HOME='${home}' ANTHROPIC_BASE_URL='${api.url}' ANTHROPIC_API_KEY=sk-ant-local-fake CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_AUTOUPDATER=1 DISABLE_TELEMETRY=1\nexec /opt/homebrew/bin/claude "$@" 2>>'${tmp}/claude.stderr'\n`, { mode: 0o755 })

const env = { ...sanitizeEnv(process.env).env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete env[k]
Object.assign(env, {
  HOME: home,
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
  ...(api ? { HELM_CLAUDE_PATH: wrapper, HELM_CLAUDE_MODEL: 'haiku' } : {}),
  TMPDIR: `${tmp}/`
})
assertSafeRun({ env, cwd: root })
// Only after the check: HOME must start empty.
writeFileSync(join(home, 'from-home.md'), '# From home\n\nA file found through the tilde.\n')

const results = []
const record = (step, name, pass, detail = '') => {
  results.push({ step, name, pass })
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail && !pass ? `  -- ${String(detail).slice(0, 400)}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, ms = 30_000, what = 'condition') {
  const t0 = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() - t0 > ms) throw new Error(`timed out: ${what}`)
    await sleep(100)
  }
}

const app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 90_000 })
const page = await app.firstWindow()
page.setDefaultTimeout(30_000)
await page.waitForFunction(() => !!window.helm)

const setSize = (w, h) => app.evaluate(({ BrowserWindow }, [a, b]) => BrowserWindow.getAllWindows().find((x) => x.isVisible() || true).setContentSize(a, b), [w, h])
const state = () => page.evaluate(() => JSON.parse(localStorage.getItem('helm.state.v1') ?? '{}'))
const composer = () => page.getByLabel('Message')
const events = (id) => page.evaluate((cid) => window.__ev.filter((e) => e.chatId === cid), id)
const turnsDone = async (id) => (await events(id)).filter((e) => e.type === 'turn-done').length
const cards = async (id) => (await events(id)).filter((e) => e.type === 'approval-request')
const bases = () => page.evaluate(() => window.helm.knowledge.list())
const baseNamed = async (n) => (await bases()).find((b) => b.name === n)
const titles = async (n) => (await baseNamed(n))?.sources.map((s) => s.title) ?? []
const external = () => app.evaluate(() => globalThis.__helmTest.testSink.external.slice())
const popup = () => page.locator('[data-open-link-address]')
const popupOpen = async () => (await popup().count()) === 1
async function shot(name) {
  if (!shots) return
  await sleep(3400)
  for (const theme of ['dark', 'light']) {
    await page.evaluate((t) => (document.documentElement.dataset.theme = t), theme)
    await sleep(500)
    const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
    writeFileSync(join(shotDir, `${name}${theme === 'light' ? '--light' : ''}.png`), Buffer.from(b64, 'base64'))
  }
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  console.log(`shot: test-output/screenshots/tell-knowledge/${name}{,--light}.png`)
}
async function openKnowledge() {
  if (await page.locator('[data-feature-page="knowledge"]').count()) return
  await page.locator('[data-nav-item="knowledge"]').click()
  await page.locator('[data-feature-page="knowledge"]').waitFor()
}
async function newTask() {
  await page.getByRole('button', { name: /^New Task/ }).first().click()
  await composer().waitFor()
}
async function pickBrain(text) {
  const item = page.locator('[role^="menuitem"]', { hasText: text }).first()
  await waitFor(async () => {
    await page.locator('[aria-label^="Brain:"]').click()
    if (await item.waitFor({ timeout: 3_000 }).then(() => true, () => false)) return true
    await page.keyboard.press('Escape')
    await sleep(500)
    return false
  }, 40_000, `${text} in the brain menu`)
  await item.click()
}
async function setAccess(label) {
  await page.locator('[aria-label^="Access:"]').first().click()
  await page.locator('[role^="menuitem"]', { hasText: label }).first().click()
}
/** Send in the open composer; returns the new chat's id once its turn ended (or at once with waitCard). */
async function sendNew(text, { waitCard = false } = {}) {
  const before = Object.keys((await state()).chats ?? {})
  await composer().fill(text)
  await composer().press('Enter')
  const id = await waitFor(async () => Object.keys((await state()).chats ?? {}).find((c) => !before.includes(c)), 15_000, 'the new chat')
  if (waitCard) await waitFor(async () => (await cards(id)).length > 0, 60_000, 'the card')
  else await waitFor(async () => (await turnsDone(id)) >= 1, 90_000, 'the turn')
  return id
}
async function run(brain, access, text, opts) {
  await newTask()
  await pickBrain(brain)
  await setAccess(access)
  return sendNew(text, opts)
}
const commands = (...cmds) => `FAKE COMMANDS: ${JSON.stringify(cmds)}`
const answer = async (id) => (await events(id)).filter((e) => e.type === 'message-done').map((e) => e.text).join('\n')
const toolEnds = async (id) => (await events(id)).filter((e) => e.type === 'tool-end')
const toolStarts = async (id) => (await events(id)).filter((e) => e.type === 'tool-start')

try {
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
  await page.reload()
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => {
    window.__ev = []
    window.__kb = 0
    window.helm.chat.onEvent((e) => window.__ev.push(e))
    window.helm.knowledge.onChanged(() => window.__kb++)
  })
  await setSize(1440, 900)
  await composer().waitFor()
  await page.getByRole('button', { name: /^Settings and more/ }).click()
  await page.getByRole('menuitem', { name: /^Settings/ }).click()
  await page.getByRole('button', { name: 'Subscriptions', exact: true }).click()
  await page.locator('summary[aria-label="Your own server settings"]').click()
  const row = page.locator('[data-setting="key-custom"]')
  await row.getByLabel('Server address').fill(fake.url)
  await row.getByLabel('Model name').fill('fake-coder')
  await row.getByRole('button', { name: 'Save', exact: true }).click()
  await row.getByRole('button', { name: 'Test' }).waitFor()
  await sleep(800)
  await page.keyboard.press('Escape')
  await page.locator('[data-settings-nav]').waitFor({ state: 'detached' })

  if (!linksOnly) {
  // ----------------------------------------------------------- b: the button
  await page.evaluate(() => window.helm.knowledge.create('Hackathon'))
  await openKnowledge()
  await page.locator('[data-kb-card="Hackathon"]').click()
  await page.locator('[data-kb-base-empty]').waitFor()
  record('b', 'the empty state has a Tell Tinihero button', (await page.locator('[data-kb-base-empty] [data-kb-tell]').count()) === 1)
  await shot('knowledge-empty')
  await setSize(640, 800)
  await sleep(400)
  const fits = await page.evaluate(() => {
    const card = document.querySelector('[data-kb-base-empty]').getBoundingClientRect()
    return [...document.querySelectorAll('[data-kb-base-empty] button')].every((b) => {
      const r = b.getBoundingClientRect()
      return r.left >= card.left && r.right <= card.right
    }) && document.documentElement.scrollWidth <= window.innerWidth
  })
  record('b', 'the row of buttons still fits at a narrow window', fits)
  await setSize(1440, 900)
  await sleep(300)
  await page.locator('[data-kb-add]').click()
  await page.getByRole('menuitem', { name: /Tell Tinihero/ }).waitFor()
  await shot('add-menu')
  await page.keyboard.press('Escape')
  await page.locator('[data-kb-base-empty] [data-kb-tell]').click()
  await composer().waitFor()
  await page.locator('[data-intent-chip="knowledge"]').waitFor()
  const chips = await page.locator('[data-knowledge-chip="Hackathon"]').count()
  record('b', 'a new task opens with the Tell Tinihero chip and the base attached', chips === 1)
  record('b', 'nothing is sent until the person types', Object.keys((await state()).chats ?? {}).length === 0 && (await composer().inputValue()) === '')
  record('b', 'the placeholder says to say what you have', /Say what you have/.test((await composer().getAttribute('placeholder')) ?? ''))
  await shot('new-chat-chip')

  // ----------------------------------------------------------- s: a web page saved through Tell Helm
  await pickBrain('fake-coder')
  await page.locator('[data-knowledge-chip="Hackathon"]').waitFor()
  const before = await page.evaluate(() => window.__kb)
  const tellId = await sendNew(`save ${pageUrl} to Hackathon`)
  const end = (await toolEnds(tellId))[0]
  record('s', 'one calm step row: Added "<page>" to Hackathon', end?.ok === true && end?.title === 'Added "Harbor Hackathon" to Hackathon', JSON.stringify(end))
  record('s', 'the base is attached from the start and nothing was refused', (await baseNamed('Hackathon')).chats.includes(tellId) && (await titles('Hackathon')).includes('Harbor Hackathon'), JSON.stringify(await titles('Hackathon')))
  const lastBody = fake.log.filter((l) => l.body && /chat\/completions$/.test(l.url)).at(-1)?.body ?? ''
  record('s', 'the brain got the hidden line naming the base; the bubble did not', lastBody.includes('the knowledge base \\"Hackathon\\"') && !(await page.locator('[data-chat-text]').first().textContent()).includes('(Tinihero:'))
  record('s', 'the Knowledge page refresh fired by itself', (await page.evaluate(() => window.__kb)) > before)
  const hits = await page.evaluate(() => window.helm.knowledge.search('lighthouse shaped', undefined))
  record('s', 'the page is searchable', hits.some((h) => h.title === 'Harbor Hackathon'), JSON.stringify(hits))
  record('s', 'it is a normal task in Recent tasks', !!(await state()).chats[tellId] && (await page.locator(`[data-chat-row="${tellId}"]`).count()) === 1)
  await page.getByText(/^Ran 1 tool/).first().click().catch(() => undefined)
  await page.getByText(/Added "Harbor Hackathon"/).first().waitFor({ timeout: 5_000 }).catch(() => undefined)
  await shot('saved-row')

  // ----------------------------------------------------------- n: by name from a chat with no base attached
  const nId = await run('fake-coder', 'Bypass permissions', commands(
    `helm-knowledge add --base hackathon --title "Deadline" --note "Hand in by noon on Sunday."`,
    `helm-knowledge add --base Hackathon ${join(docs, 'rules.md')}`,
    `helm-knowledge add --base HACKATHON ~/from-home.md`,
    'helm-knowledge search noon',
    'helm-knowledge add --base Hackathon missing-file.pdf'
  ))
  const nTitles = await titles('Hackathon')
  record('n', 'a note and files by name, any case, ~ paths', ['Deadline', 'rules.md', 'from-home.md'].every((t) => nTitles.includes(t)), JSON.stringify(nTitles))
  record('n', 'the save does not attach the base', !(await baseNamed('Hackathon')).chats.includes(nId))
  const nAnswer = await answer(nId)
  record('n', 'and the chat still cannot read it', /No knowledge base is attached/.test(nAnswer), nAnswer)
  record('n', 'a file that is not there is one plain line', /missing-file\.pdf: not found/.test(nAnswer), nAnswer)
  const nEnds = await toolEnds(nId)
  record('n', 'the step rows say what happened', nEnds[0]?.title === 'Added "Deadline" to Hackathon' && nEnds[1]?.title === 'Added "rules.md" to Hackathon' && nEnds[4]?.title === 'Did not save to Hackathon', JSON.stringify(nEnds.map((e) => e.title)))
  const rulesHit = await page.evaluate(() => window.helm.knowledge.search('Teams of four', undefined))
  record('n', 'the file is searchable', rulesHit.some((h) => h.title === 'rules.md'))
  await openKnowledge()
  await page.locator('[data-kb-card="Hackathon"]').click().catch(() => undefined)
  const shown = await page.locator('[data-kb-source="rules.md"]').count()
  record('n', 'the Knowledge page shows them', shown === 1, await page.locator('[data-feature-page="knowledge"]').textContent())

  // ----------------------------------------------------------- c: a new base needs --create
  const cId = await run('fake-coder', 'Bypass permissions', commands(
    `helm-knowledge add --base "Junction ideas" --title "One" --note "An idea."`,
    `helm-knowledge add --base "Junction ideas" --create --title "One" --note "An idea." ${join(docs, 'kit', 'guide.md')}`
  ))
  const cEnds = await toolEnds(cId)
  const cText = await answer(cId)
  record('c', 'without create it lists the names and makes nothing', /no knowledge base called \\?"Junction ideas\\?".*\\?"Hackathon\\?"/.test(cText) && cEnds[0]?.ok === false, cText)
  record('c', 'with create it makes the base', cEnds[1]?.title === 'Made Junction ideas and added 2 items' && !!(await baseNamed('Junction ideas')), JSON.stringify(cEnds.map((e) => e.title)))
  record('c', 'exactly one base by that name', (await bases()).filter((b) => /junction/i.test(b.name)).length === 1)

  // ----------------------------------------------------------- a: Ask for approval
  const aId = await run('fake-coder', 'Ask for approval', commands(`helm-knowledge add --base Hackathon --title "Deny me" --note "Should not land."`), { waitCard: true })
  const aCard = (await cards(aId))[0]
  record('a', 'a normal card names what and which base', aCard?.title === 'Add "Deny me" to Hackathon', JSON.stringify(aCard))
  await page.locator('[data-approval="waiting"]').getByRole('button', { name: 'Deny' }).click()
  await waitFor(async () => (await turnsDone(aId)) >= 1, 60_000, 'after Deny')
  record('a', 'Deny adds nothing', !(await titles('Hackathon')).includes('Deny me'), JSON.stringify(await titles('Hackathon')))
  await page.locator('[aria-label^="Access:"]').first().waitFor()
  const a2 = await run('fake-coder', 'Ask for approval', commands(`helm-knowledge add --base Hackathon --title "Allow me" --note "Should land."`), { waitCard: true })
  await page.locator('[data-approval="waiting"]').getByRole('button', { name: 'Allow' }).click()
  await waitFor(async () => (await turnsDone(a2)) >= 1, 60_000, 'after Allow')
  record('a', 'Allow saves it', (await titles('Hackathon')).includes('Allow me'))
  const a3 = await run('fake-coder', 'Ask for approval', `@Hackathon ${commands('helm-knowledge search noon')}`)
  record('a', 'reading never asks, even on Ask for approval', (await cards(a3)).length === 0 && /Judging starts/.test(await answer(a3)), await answer(a3))

  // ----------------------------------------------------------- x: secrets
  const beforeX = (await titles('Hackathon')).length
  const xId = await run('fake-coder', 'Bypass permissions', commands(`helm-knowledge add --base Hackathon ${join(docs, '.env')}`, `helm-knowledge add --base Hackathon ${join(docs, 'kit')}`))
  const xText = await answer(xId)
  const xEnds = await toolEnds(xId)
  record('x', '.env is refused in one plain sentence', /Helm never saves secrets/.test(xText) && xEnds[0]?.ok === false, xText)
  const xTitles = await titles('Hackathon')
  record('x', 'a folder keeps the readable file and leaves out the secret', xTitles.includes('guide.md') && !xTitles.includes('secrets.txt') && !xTitles.includes('.env') && /secrets\.txt/.test(xText) && xTitles.length === beforeX + 1, JSON.stringify(xTitles))

  // ----------------------------------------------------------- r: no remove tool
  const rId = await run('fake-coder', 'Bypass permissions', commands('helm-knowledge remove Hackathon', 'helm-knowledge help'))
  const rText = await answer(rId)
  record('r', 'there is no remove command', /Unknown command/.test(rText) && !/\b(remove|delete|rename)\b/i.test(rText.slice(rText.indexOf('helm-knowledge: search'))), rText)

  }

  // ----------------------------------------------------------- l: links
  const linkText = 'Look at https://example.com/page?q=1, the docs (www.example.org/docs). Local one http://localhost:4599/x and a plain example.net name.'
  const lId = await run('fake-coder', 'Bypass permissions', linkText)
  const link = page.locator('[data-user-link]', { hasText: 'example.com/page' })
  await link.waitFor()
  const hrefs = await page.locator('[data-user-link]').evaluateAll((els) => els.map((e) => e.getAttribute('href')))
  record('l', 'links: http, www (as https), no trailing punctuation, no bare domain', JSON.stringify(hrefs) === JSON.stringify(['https://example.com/page?q=1', 'https://www.example.org/docs', 'http://localhost:4599/x']), JSON.stringify(hrefs))
  await link.click()
  await popup().waitFor()
  record('l', 'the popup shows the full real address', (await popup().textContent())?.trim() === 'https://example.com/page?q=1', await popup().textContent())
  await shot('open-link-popup')
  await page.locator('[data-open-link-cancel]').click()
  await popup().waitFor({ state: 'detached' })
  record('l', 'Cancel opens nothing', (await external()).length === 0, JSON.stringify(await external()))
  await link.click()
  await popup().waitFor()
  await page.locator('[data-open-link-open]').click()
  await waitFor(async () => (await external()).includes('https://example.com/page?q=1'), 5_000, 'Open reaching the sink')
  record('l', 'Open reaches the normal browser', true)
  const www = page.locator('[data-user-link]', { hasText: 'www.example.org' })
  await www.click({ modifiers: ['Meta'] })
  await popup().waitFor()
  record('l', 'Cmd-click gets the popup', (await popup().textContent())?.trim() === 'https://www.example.org/docs')
  await page.keyboard.press('Escape')
  await popup().waitFor({ state: 'detached' })
  record('l', 'Esc cancels', (await external()).length === 1, JSON.stringify(await external()))
  await www.click({ button: 'middle' })
  await popup().waitFor()
  record('l', 'middle click gets the popup', await popupOpen())
  await page.keyboard.press('Escape')
  await popup().waitFor({ state: 'detached' })
  // A real drag inside the link selects words and opens nothing.
  await page.evaluate(() => {
    window.__dragLog = []
    for (const t of ['mousedown', 'mouseup', 'click', 'selectstart', 'dragstart']) document.addEventListener(t, (e) => window.__dragLog.push(`${t}:${e.target.nodeName}`), true)
  })
  const box = await link.boundingBox()
  await page.mouse.move(box.x + 10, box.y + box.height / 2)
  await page.mouse.down()
  // Paced like a hand: the hidden window merges quick moves into one, which starts no selection.
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 5 })
  await sleep(120)
  await page.mouse.move(box.x + box.width - 10, box.y + box.height / 2, { steps: 5 })
  await sleep(150)
  await page.mouse.up()
  await sleep(300)
  const selected = await page.evaluate(() => window.getSelection()?.toString() ?? '')
  const dragLog = await page.evaluate(() => window.__dragLog)
  record('l', 'selecting text does nothing', selected.length > 3 && !(await popupOpen()), `selection "${selected}" popup ${await popupOpen()} ${JSON.stringify(dragLog)} ${JSON.stringify(box)}`)
  if (await popupOpen()) await page.keyboard.press('Escape')
  await page.evaluate(() => window.getSelection()?.removeAllRanges())
  const sinkBefore = (await external()).length
  await page.locator('[data-user-link]', { hasText: 'localhost:4599' }).click()
  await page.locator('[data-browser-panel], [data-side-panel="browser"], [data-panel="browser"]').first().waitFor({ timeout: 5_000 }).catch(() => undefined)
  await sleep(300)
  record('l', 'a local address skips it (Tinihero\'s Browser panel)', !(await popupOpen()) && (await external()).length === sinkBefore, JSON.stringify(await external()))
  await page.keyboard.press('Meta+f')
  await page.locator('[data-find-input]').fill('example.org')
  await page.waitForFunction(() => /\bof\b/.test(document.querySelector('[data-find-count]')?.textContent ?? ''))
  const count = (await page.locator('[data-find-count]').textContent())?.trim()
  const lit = await page.evaluate(() => CSS.highlights.get('helm-find')?.size ?? 0)
  record('l', 'Find in chat counts and highlights text inside a link', count === '1 of 1' && lit === 1, `${count}, ${lit} highlights`)
  await page.keyboard.press('Escape')
  await sleep(200)

  // The Browser panel's page is a native view drawn over everything: it must step aside for the popup.
  const panelId = await run('fake-coder', 'Bypass permissions', `Local ${pageUrl} and web https://example.com/over-panel`)
  void panelId
  const viewShown = () => app.evaluate(() => !!globalThis.__helmTest.browser.manager.visibleView())
  await page.locator('[data-user-link]', { hasText: '127.0.0.1' }).click()
  await waitFor(viewShown, 15_000, 'the local page in the Browser panel')
  await page.locator('[data-user-link]', { hasText: 'over-panel' }).click()
  await popup().waitFor()
  await waitFor(async () => !(await viewShown()), 5_000, 'the panel to step aside')
  record('l', 'the Browser panel steps aside while the popup is up', true)
  await page.locator('[data-open-link-cancel]').click()
  await popup().waitFor({ state: 'detached' })
  await waitFor(viewShown, 5_000, 'the panel to come back')
  record('l', 'and comes back after', true)

  // A web link in an answer: a chip in the reply, then Sources in the task monitor.
  const answerId = await run('fake-coder', 'Bypass permissions', 'run: echo see https://docs.example.com/guide')
  void answerId
  const chip = page.locator('[data-source-chip="docs.example.com"]').first()
  await chip.waitFor()
  await chip.click()
  await popup().waitFor()
  record('l', 'a source chip in an answer gets the popup', (await popup().textContent())?.trim().startsWith('https://docs.example.com/guide') === true, await popup().textContent())
  await page.locator('[data-open-link-cancel]').click()
  await popup().waitFor({ state: 'detached' })
  const opened = (await external()).length
  await chip.click({ modifiers: ['Meta'] })
  await popup().waitFor()
  await page.locator('[data-open-link-cancel]').click()
  await popup().waitFor({ state: 'detached' })
  record('l', 'Cmd-click on a chip gets the popup and opens nothing on Cancel', (await external()).length === opened)
  await page.keyboard.press('Meta+i')
  const mon = page.locator('[data-monitor-row="page"]').first()
  if (await mon.waitFor({ timeout: 8_000 }).then(() => true, () => false)) {
    await mon.click()
    await popup().waitFor({ timeout: 5_000 }).catch(() => undefined)
    record('l', 'the task monitor\'s web source gets the popup', await popupOpen())
    if (await popupOpen()) await page.locator('[data-open-link-cancel]').click()
    await popup().waitFor({ state: 'detached' })
  } else record('l', 'the task monitor\'s web source gets the popup', false, 'no [data-monitor-row="page"] row')
  await page.keyboard.press('Meta+i').catch(() => undefined)

  // ----------------------------------------------------------- k: Claude
  if (api && !linksOnly) {
    const call = (input) => `call-tool mcp__helm-knowledge__knowledge_add ${JSON.stringify(input)}`
    const k1 = await run('Claude', 'Bypass permissions', call({ base: 'Hackathon', title: 'From Claude', note: 'Saved by the real Claude program.' }))
    const k1Ends = await toolEnds(k1)
    const reqs = api.requests.filter((r) => !r.summary && r.result === undefined)
    const names = reqs.at(-1)?.toolNames ?? []
    record('k', 'a no-base Claude chat has the add tool and no read tools', names.includes('mcp__helm-knowledge__knowledge_add') && !names.some((n) => /knowledge_(search|read|list)/.test(n)), JSON.stringify(names))
    record('k', 'Claude\'s add tool runs on Bypass permissions', (await titles('Hackathon')).includes('From Claude') && k1Ends[0]?.title === 'Added "From Claude" to Hackathon', JSON.stringify(k1Ends))
    const k2 = await run('Claude', 'Ask for approval', call({ base: 'Hackathon', title: 'Claude deny', note: 'Should not land.' }), { waitCard: true })
    const k2Card = (await cards(k2))[0]
    record('k', 'on Ask for approval Claude shows the card naming what and which base', k2Card?.title === 'Add "Claude deny" to Hackathon', JSON.stringify(k2Card))
    await page.locator('[data-approval="waiting"]').getByRole('button', { name: 'Deny' }).click()
    await waitFor(async () => (await turnsDone(k2)) >= 1, 60_000, 'after Deny')
    record('k', 'Deny adds nothing on Claude', !(await titles('Hackathon')).includes('Claude deny'))
    const k2Ends = await toolEnds(k2)
    record('k', 'the Claude step says it did not save', k2Ends[0]?.title === 'Did not save to Hackathon', JSON.stringify(k2Ends))
    const defs = reqs.at(-1)?.toolDefs ?? []
    const note = (reqs.at(-1)?.system ?? '').split('\n').filter((l) => l.startsWith('## Knowledge bases') || l.includes('knowledge_add')).join('\n')
    const toolChars = JSON.stringify(defs).length
    console.log(`[z] Claude, no-base chat: ${toolChars} chars of tool definition + ${note.length} chars of note = ${toolChars + note.length}`)
  }
  const piBody = fake.log.filter((l) => l.body && /chat\/completions$/.test(l.url)).map((l) => l.body).at(-1) ?? '{}'
  const piSystem = (JSON.parse(piBody).messages ?? []).filter((m) => m.role === 'system' || m.role === 'developer').map((m) => (typeof m.content === 'string' ? m.content : m.content.map((p) => p.text ?? '').join(''))).join('\n')
  const piNote = piSystem.split('\n').filter((l) => l.startsWith('## Knowledge bases') || l.includes('helm-knowledge add')).join('\n')
  console.log(`[z] Pi, chat note: ${piNote.length} chars, no tool definition (a command on PATH)`)

  // What it costs to start: the extra MCP server a Claude chat now launches.
  const bin = exe ? join(dirname(dirname(exe)), 'Resources', 'app.asar.unpacked', 'src', 'main', 'knowledge', 'bin', 'helm-knowledge-mcp.mjs') : join(root, 'src', 'main', 'knowledge', 'bin', 'helm-knowledge-mcp.mjs')
  const ms = await new Promise((done) => {
    const t0 = Date.now()
    const c = spawn(exe ?? process.execPath, [bin], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', HELM_KNOWLEDGE_TOOLS: 'add' }, stdio: ['pipe', 'pipe', 'ignore'] })
    let out = ''
    c.stdout.on('data', (d) => {
      out += d
      if (out.split('\n').filter(Boolean).length >= 2) {
        c.stdin.end()
        done(Date.now() - t0)
      }
    })
    c.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`)
  })
  console.log(`[z] the add-only MCP server answered initialize + tools/list in ${ms} ms (started alongside Tinihero's other servers)`)
} catch (err) {
  record('!', 'unexpected error', false, err instanceof Error ? err.stack : String(err))
  await page.screenshot({ path: join(scratch, 'error.png') }).catch(() => undefined)
} finally {
  const passed = results.filter((r) => r.pass).length
  console.log(`\n${passed}/${results.length} passed`)
  await app.close().catch(() => undefined)
  fake.close()
  api?.close()
  web.close()
  if (argv.includes('--keep')) writeFileSync(join(scratch, 'results.json'), JSON.stringify(results, null, 2))
  else rmSync(scratch, { recursive: true, force: true })
  process.exitCode = passed === results.length ? 0 : 1
}
