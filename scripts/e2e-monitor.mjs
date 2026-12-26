#!/usr/bin/env node
/**
 * Hidden end-to-end test of the task monitor (fm/helm-task-monitor) on the REAL app
 * and the FREE Pi path: a local fake OpenAI-compatible server (scripts/lib/fake-openai.mjs)
 * plays the model, so Pi (bundled) really runs `helm-plan`, writes a file and fetches a page.
 *
 *   npm run package && npm run e2e:monitor           (drives dist/mac-arm64/Helm.app)
 *   npm run build && node scripts/e2e-monitor.mjs --dev
 *   Windows: node scripts/e2e-monitor.mjs --exe=<Helm.exe>
 *   --only=m,r,p,s,a,k  --no-shots
 *
 * (c) one tiny REAL Claude turn (haiku, the user's Max usage; skip with --no-claude): its
 * TaskCreate / TaskUpdate calls fill the checklist.
 * Steps: (m) a monitored task fills every section (plan done, steps, tools, files changed,
 * made for you, web pages); (r) the panel and plan survive a reload; (p) a long command shows
 * under "Running in the background" and Stop ends it; (a) "+" adds a source the brain hears
 * about; (k) an older two-turn task gets a recap from its brain (Pi one-shot) once, cached;
 * (s) Settings > General: the one switch it has; (w) Pi's helm-web: a fetch and a
 * search get calm step titles (the raw command only in the detail), the page is a source.
 * Never on screen (HELM_HIDDEN), no AI usage, scratch profile and folders only.
 */
import './lib/forget-dist-on-exit.mjs'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { guardRun } from './lib/safe-run.mjs'
import { startFakeOpenAI } from './lib/fake-openai.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const only = arg('only')?.split(',')
const want = (s) => !only || only.includes(s)
const dev = argv.includes('--dev')
const withClaude = !argv.includes('--no-claude')
const shots = !argv.includes('--no-shots')
const isWin = process.platform === 'win32'
const prefix = arg('prefix') ?? (isWin ? 'win-monitor' : 'real-monitor')
const shotDir = arg('shots') ?? join(root, 'test-output', 'screenshots')
const exe = dev ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
if (exe && !existsSync(exe)) {
  console.error(`No app at ${exe}. Run \`npm run package\` first (or pass --dev).`)
  process.exit(2)
}
mkdirSync(shotDir, { recursive: true })

// ------------------------------------------------------------- scratch world
const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-monitor-'))
const chatsDir = join(scratch, 'Chats')
const envFile = join(scratch, 'helm.env')
writeFileSync(envFile, '')
// The "docs page" the fake model fetches with curl.
const docs = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>Docs</title><h1>Bakery docs</h1>'))
await new Promise((r) => docs.listen(0, '127.0.0.1', r))
const docsUrl = `http://127.0.0.1:${docs.address().port}/guide`
const fake = await startFakeOpenAI({ model: 'fake-coder' })

const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete env[k]
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_SCALE: '1',
  HELM_USER_DATA: join(scratch, 'userData'),
  HELM_ENV_FILE: envFile,
  HELM_CHATS_DIR: chatsDir,
  HELM_HOME: join(scratch, 'Tinihero-Home'),
  HELM_SKILLS_DIR: join(scratch, 'skills'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_CLAUDE_MODEL: 'haiku',
  HELM_UPDATE_DELAY_MS: '600000000'
})

const results = []
const record = (step, name, pass, detail = '') => {
  results.push({ step, name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail ? `  -- ${String(detail).slice(0, 240)}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// The no-real-files rule: its real Claude step only ever runs caged; --no-claude is the free path.

guardRun(env, { scratch, cwd: root, realModel: withClaude && want('c') })

const app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 90_000 })
const page = await app.firstWindow()
page.setDefaultTimeout(30_000)
await page.waitForFunction(() => !!window.helm)

async function listen() {
  await page.evaluate(() => {
    window.__ev = []
    window.helm.chat.onEvent((e) => window.__ev.push(e))
  })
}
const events = (id) => page.evaluate((cid) => window.__ev.filter((e) => e.chatId === cid), id)
async function shot(name) {
  if (!shots) return
  await sleep(700)
  const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
  const file = join(shotDir, `${prefix}-${name}.png`)
  writeFileSync(file, Buffer.from(b64, 'base64'))
  console.log(`shot: ${file}`)
}
const state = () => page.evaluate(() => JSON.parse(window.helm.state.loadSync() ?? '{}'))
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
async function waitTurnN(id, n, ms = 120_000) {
  const t0 = Date.now()
  for (;;) {
    const d = (await events(id)).filter((e) => e.type === 'turn-done')
    if (d.length >= n) return d[n - 1]
    if (Date.now() - t0 > ms) throw new Error(`turn ${n} of ${id} did not finish`)
    await sleep(250)
  }
}
const composer = () => page.getByLabel('Message')
async function send(text) {
  await composer().fill(text)
  await composer().press('Enter')
  await sleep(300)
}
async function sendNew(text) {
  const before = await chatIds()
  await send(text)
  return newestChatId(before)
}
async function sendWait(id, text) {
  const n = (await events(id)).filter((e) => e.type === 'turn-done').length
  await send(text)
  return waitTurnN(id, n + 1)
}
async function newTask() {
  await page.getByRole('button', { name: /^New Task/ }).first().click()
  await composer().waitFor()
}
/** A new chat on the fake server: Helm never moves to your own server by itself, so its tab is opened first. */
async function newFakeTask() {
  await newTask()
  await page.locator('[aria-label^="Brain:"]').click()
  await page.locator('[role="tab"][data-provider="custom"]').click()
  await page.locator('[role^="menuitem"]', { hasText: 'fake-coder' }).first().click()
}
const mod = isWin ? 'Control' : 'Meta'
const panel = () => page.locator('[data-task-monitor]')
const text = async (sel) => ((await page.locator(sel).first().textContent({ timeout: 4000 }).catch(() => '')) ?? '').replace(/\s+/g, ' ')
try {
  // ----------------------------------------------------------- setup: onboarded, the fake server as "your own server"
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
  await page.reload()
  await page.waitForFunction(() => !!window.helm)
  await listen()
  await composer().waitFor()
  // Settings > Subscriptions > Your own server (the same way a friend adds it; works on Mac and Windows).
  await page.keyboard.press(`${mod}+,`)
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
  await page.keyboard.press('Escape')
  await page.locator('[data-settings-nav]').waitFor({ state: 'detached' })

  let chat = ''
  // ----------------------------------------------------------- (m) a monitored task fills the panel
  if (want('m') || want('r') || want('a') || want('k')) {
    await newFakeTask()
    chat = await sendNew(`monitor task ${docsUrl}`)
    // ⌘I / Ctrl+I opens it on this task.
    await page.locator('body').click({ position: { x: 600, y: 300 } }).catch(() => undefined)
    await page.keyboard.press(`${mod}+i`)
    await panel().waitFor({ timeout: 10_000 })
    const done = await waitTurnN(chat, 1)
    await sleep(800)
    const evs = await events(chat)
    const todos = evs.filter((e) => e.type === 'todos')
    const errors = evs.filter((e) => e.type === 'error').map((e) => e.message)
    record('m', 'the turn completes on the fake server (Pi, helm-plan on PATH)', done.reason === 'complete', errors.join(' | '))
    record('m', 'helm-plan calls become plan events, never tool rows', todos.length >= 5 && !evs.some((e) => e.type === 'tool-start' && /helm-plan/.test(e.detail ?? '')), `${todos.length} todos events`)
    const plan = await page.locator('[data-monitor="plan"] [data-plan-item]').evaluateAll((els) => els.map((e) => `${e.getAttribute('data-plan-item')}:${e.textContent}`))
    record('m', 'Progress: the plan is a checklist, all 3 done', plan.length === 3 && plan.every((p) => p.startsWith('done:')) && /Write the notes page/.test(plan[0] ?? ''), JSON.stringify(plan))
    record('m', 'Progress: the goal is the first message', /monitor task/.test(await text('[data-monitor="goal"]')))
    const calm = await text('[data-monitor="steps"]')
    record('m', 'Activity: a step row is one line, its command stays behind a click', !calm.includes('curl -s'), calm.slice(0, 200))
    await page.locator('[data-monitor="steps"] button[aria-expanded]', { hasText: 'Checked the local site' }).first().click()
    const steps = await text('[data-monitor="steps"]')
    record('m', 'Activity: the steps in plain words with the exact command', /Checked the local site/.test(steps) && steps.includes(`curl -s ${docsUrl}`) && /notes\.md/.test(steps), steps.slice(0, 200))
    const tools = await text('[data-monitor="tools"]')
    // helm-plan calls are not counted (no rows); curl counts as Web.
    record('m', 'Activity: tools this turn with counts', /Edit ?1/.test(tools) && /Web ?1/.test(tools) && !/Terminal/.test(tools), tools)
    const files = await text('[data-monitor="files"]')
    record('m', 'Results: files changed (notes.md, +3)', /notes\.md/.test(files) && /\+3/.test(files), files)
    record('m', 'Results: made for you (notes.md)', /notes\.md/.test(await text('[data-monitor="artifacts"]')))
    const pages = await text('[data-monitor="pages"]')
    record('m', 'Sources: the fetched web page', pages.includes(`127.0.0.1:${docs.address().port}/guide`), pages)
    const order = await page.locator('[data-monitor-section]').evaluateAll((els) => els.map((e) => e.getAttribute('data-monitor-section')))
    record('m', 'all four sections show, in order', JSON.stringify(order) === JSON.stringify(['progress', 'activity', 'results', 'sources']), JSON.stringify(order))
    await shot('after')
    // Collapse a section and open it again.
    await page.locator('[data-monitor-section="activity"] button[aria-expanded]').first().click()
    await sleep(400)
    const folded = (await page.locator('[data-monitor="steps"]').count()) === 0
    await page.locator('[data-monitor-section="activity"] button[aria-expanded]').first().click()
    await sleep(400)
    record('m', 'a section folds and opens', folded && (await page.locator('[data-monitor="steps"]').count()) === 1)
  }

  // ----------------------------------------------------------- (r) survives a reload
  if (want('r') && chat) {
    await page.reload()
    await page.waitForFunction(() => !!window.helm)
    await listen()
    // Helm opens on the home screen; opening the task brings its panel back (remembered on the task).
    await page.locator('button', { hasText: 'monitor task' }).first().click()
    await page.locator(`[data-monitor-chat="${chat}"]`).waitFor({ timeout: 15_000 }).catch(() => undefined)
    const plan = await page.locator('[data-monitor="plan"] [data-plan-item="done"]').count()
    record('r', 'after a restart, opening the task shows its panel and plan again', plan === 3, `${plan} done items`)
    await page.keyboard.press(`${mod}+i`)
    await sleep(900)
    const closed = (await page.locator(`[data-monitor-chat="${chat}"]`).count()) === 0
    const saved = (await state()).chats[chat]?.monitor?.open
    record('r', '⌘I closes it, remembered on the task', closed && saved === false, `open=${saved}`)
    await page.locator('[data-monitor-toggle]').click()
    await page.locator(`[data-monitor-chat="${chat}"]`).waitFor({ timeout: 5_000 })
    await sleep(700)
    record('r', 'the header checklist button opens it again', (await state()).chats[chat]?.monitor?.open === true && (await page.locator('[data-monitor-toggle]').getAttribute('aria-pressed')) === 'true')
  }

  // ----------------------------------------------------------- (a) "+" adds a source the brain hears about
  if (want('a') && chat) {
    await page.locator('[data-monitor-section="sources"]').getByRole('button', { name: 'Add a source' }).click()
    await page.getByLabel('Source link').fill('docs.example.com/menus')
    await page.locator('[data-monitor="add-source"]').getByRole('button', { name: 'Add' }).click()
    await sleep(300)
    const added = await text('[data-monitor="added"]')
    record('a', 'the link shows under "Added by you"', /docs\.example\.com\/menus/.test(added), added)
    const before = fake.log.length
    await sendWait(chat, 'hi')
    const told = fake.log.slice(before).some((l) => /added a web page as a source for this task: https:\/\/docs\.example\.com\/menus/.test(l.body ?? ''))
    record('a', 'the next message tells the brain about it', told)
  }

  // ----------------------------------------------------------- (k) an older task gets a recap from its brain, once
  if (want('k') && chat) {
    // Two finished turns now ("monitor task" + "hi"). Make the task 2 hours old, then open it again
    // (after Helm's own 400 ms save settles, so it does not write the old time back).
    await sleep(1500)
    await page.evaluate(async (cid) => {
      const s = JSON.parse(window.helm.state.loadSync())
      s.chats[cid].updatedAt = Date.now() - 2 * 3600_000
      delete s.chats[cid].monitor.recap
      await window.helm.state.save({ chats: { [cid]: JSON.stringify(s.chats[cid]) } })
    }, chat)
    const before = fake.log.length
    await page.reload()
    await page.waitForFunction(() => !!window.helm)
    await listen()
    await page.locator('button', { hasText: 'monitor task' }).first().click()
    const card = page.locator('[data-monitor="recap"]')
    await card.waitFor({ timeout: 30_000 }).catch(() => undefined)
    const recap = ((await card.textContent().catch(() => '')) ?? '').replace(/\s+/g, ' ')
    const by = await card.getAttribute('data-recap-by').catch(() => null)
    record('k', '"Where you left off" comes from the brain (one cheap Pi call)', by === 'brain' && /fake model wrote notes\.md/.test(recap), `${by}: ${recap}`)
    const calls = fake.log.slice(before).filter((l) => /chat\/completions/.test(l.url)).length
    record('k', 'exactly one model call made it', calls === 1, `${calls} calls`)
    await shot('recap')
    await sleep(1200) // Helm's save (400 ms) keeps the recap with the task
    const before2 = fake.log.length
    await page.reload()
    await page.waitForFunction(() => !!window.helm)
    await page.locator('button', { hasText: 'monitor task' }).first().click()
    await card.waitFor({ timeout: 10_000 }).catch(() => undefined)
    await sleep(1500)
    const again = fake.log.slice(before2).filter((l) => /chat\/completions/.test(l.url)).length
    record('k', 'cached: opening it again makes no new call', again === 0 && (await card.count()) === 1, `${again} new model calls`)
    await listen()
  }

  // ----------------------------------------------------------- (p) a long command: listed, then stopped
  if (want('p')) {
    await newFakeTask()
    const slow = await sendNew('slow task')
    await page.locator(`[data-monitor-chat="${slow}"]`).waitFor({ timeout: 5_000 }).catch(async () => {
      await page.locator('[data-monitor-toggle]').click()
    })
    const row = page.locator('[data-monitor-row="process"]', { hasText: 'sleep 30' })
    await row.waitFor({ timeout: 30_000 }).catch(() => undefined)
    const listed = (await row.count()) > 0
    record('p', 'the long command shows under "Running in the background"', listed, await text('[data-monitor="processes"]'))
    const current = await page.locator('[data-plan-item="in_progress"]').count()
    record('p', 'mid-turn: the current plan step is in progress', current === 1)
    await shot('running')
    const t0 = Date.now()
    if (listed) {
      await row.hover()
      await row.getByRole('button', { name: 'Stop this command' }).click()
    }
    const done = await waitTurnN(slow, 1, 40_000).catch(() => null)
    record('p', 'Stop ends the command early and the turn finishes', !!done && Date.now() - t0 < 20_000, done ? `${Date.now() - t0} ms` : 'no turn-done')
  }

  // ----------------------------------------------------------- (w) helm-web fetch + search on Pi (calm steps)
  if (want('w')) {
    await newFakeTask()
    const wc = await sendNew(`web check ${docsUrl} bakery opening hours`)
    const done = await waitTurnN(wc, 1, 90_000).catch(() => null)
    const evs = await events(wc)
    const starts = evs.filter((e) => e.type === 'tool-start')
    const ends = evs.filter((e) => e.type === 'tool-end')
    const answer = evs.filter((e) => e.type === 'message-done').map((e) => e.text).join(' ')
    record('w', 'the web turn completes (helm-web on PATH for Pi)', done?.reason === 'complete', answer.slice(0, 200))
    const fetchStep = starts.find((e) => /helm-web(\.cmd)? fetch/.test(e.detail ?? ''))
    const searchStep = starts.find((e) => /helm-web(\.cmd)? search/.test(e.detail ?? ''))
    record('w', 'fetch: a calm title (never the raw command), the command in the detail', !!fetchStep && !/helm-web/.test(fetchStep.title) && /127\.0\.0\.1|local site/.test(fetchStep.title), JSON.stringify(fetchStep && { title: fetchStep.title, detail: fetchStep.detail }))
    record('w', 'search: "Searched the web for ..."', !!searchStep && /^Searched the web for "bakery opening hours"/.test(searchStep.title), JSON.stringify(searchStep && { title: searchStep.title }))
    record('w', 'the fetched page text reached the model', /PAGE: .*Bakery docs/i.test(answer), answer.slice(0, 200))
    const searchOk = ends.find((e) => e.id === searchStep?.id)?.ok === true && !/SEARCH: (Error|$)/i.test(answer)
    record('w', 'helm-web search returned results (live web search from this computer)', searchOk, (/SEARCH: (.*)$/.exec(answer)?.[1] ?? '').slice(0, 200))
    await page.locator(`[data-monitor-chat="${wc}"]`).waitFor({ timeout: 3_000 }).catch(async () => {
      await page.locator('[data-monitor-toggle]').click()
    })
    await sleep(800)
    const pages = await text('[data-monitor="pages"]')
    record('w', 'Sources: the fetched page', pages.includes(`127.0.0.1:${docs.address().port}/guide`), pages)
    const rows = await page.locator('[data-step-title], [data-tool-title]').allTextContents().catch(() => [])
    record('w', 'the chat shows no raw helm-web command as a step title', !rows.some((t) => /^\s*helm-web/.test(t)), rows.slice(0, 6).join(' | '))
    await shot('web')
  }

  // ----------------------------------------------------------- (c) a real Claude turn keeps a plan
  if (want('c') && withClaude) {
    await newTask()
    await page.locator('[aria-label^="Brain:"]').click()
    await page.locator('[role^="menuitem"]', { hasText: /Claude|Haiku|Sonnet|Opus/ }).first().click()
    const c = await sendNew('Three steps, keep a plan for them: 1) write a.txt containing "a", 2) write b.txt containing "b", 3) reply with the word done.')
    await page.locator(`[data-monitor-chat="${c}"]`).waitFor({ timeout: 5_000 }).catch(async () => {
      await page.locator('[data-monitor-toggle]').click()
    })
    const done = await waitTurnN(c, 1, 180_000)
    await sleep(800)
    const evs = await events(c)
    const todos = evs.filter((e) => e.type === 'todos')
    const items = await page.locator('[data-monitor="plan"] [data-plan-item]').evaluateAll((els) => els.map((e) => e.getAttribute('data-plan-item')))
    record('c', 'Claude (haiku) keeps its plan with TaskCreate/TaskUpdate -> the checklist', done.reason === 'complete' && todos.length >= 2 && items.length >= 2, `${todos.length} todos events, items ${JSON.stringify(items)}`)
    record('c', 'no tool rows for the plan tools', !evs.some((e) => e.type === 'tool-start' && /^Task(Create|Update|List|Get)$/.test(e.tool ?? '')))
    await shot('claude')
  }

  // ----------------------------------------------------------- (s) Settings > General: opens by itself, on or off
  if (want('s')) {
    await page.keyboard.press(`${mod}+,`)
    await page.locator('[data-settings-nav]').waitFor()
    await page.getByRole('button', { name: 'General', exact: true }).click()
    record('s', 'it has no page of its own', (await page.getByRole('button', { name: 'Task monitor', exact: true }).count()) === 0)
    await page.locator('[data-setting="monitor-long-jobs"]').getByRole('switch').click()
    await sleep(400)
    await shot('settings')
    const saved = await page.evaluate(() => window.helm.settings.get())
    record('s', 'the switch is saved; the rest stays as it always is', saved.taskMonitor.openOnLongJobs === false && saved.taskMonitor.mode === 'fixed' && saved.taskMonitor.sections.plan === true, JSON.stringify(saved.taskMonitor).slice(0, 160))
    await page.keyboard.press('Escape')
  }
} catch (err) {
  record('!', 'run finished without a crash', false, err instanceof Error ? err.stack : String(err))
} finally {
  await app.close().catch(() => undefined)
  fake.close?.()
  docs.close()
}

// Light look shots of the same states come from `npm run shots -- monitor-* --light` (FakeEngine).
const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} passed. Scratch: ${scratch} (${existsSync(chatsDir) ? readdirSync(chatsDir).length : 0} day folders)`)
process.exit(failed.length ? 1 : 0)
