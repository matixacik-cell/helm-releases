#!/usr/bin/env node
/**
 * Dots v1 on the real app, hidden, free: the bundled Pi brain on the fake OpenAI server, a fake
 * Gmail connector (scripts/lib/fake-gmail-mcp.mjs, a stdio MCP server in the scratch HOME's
 * ~/.claude.json), a fake `gh` (scripts/lib/fake-gh-issues.mjs) and a local web site the test
 * turns off. Nothing reaches Gmail, GitHub or a paid AI.
 *
 *   c  create: the New dot sheet makes the dot (sidebar, its folder) and its chat starts the interview
 *   s  setup: a question card (the answer goes to the dot), then confirm cards saved at once
 *      (job, Gmail, a schedule, three watchers), then its AI and Done
 *   m  memory: the panel shows its job file, an edit is saved to disk
 *   g  the send rule: a GitHub comment and a Gmail send wait for Allow / Deny (Deny = nothing sent),
 *      a merge runs free; the card is in Needs you too
 *   w  watchers: the site going down, a new GitHub issue and a new email each start a turn in its chat
 *   r  a schedule's run (Run now) is a turn in its chat, hidden from the Automations page
 *   p  its Schedules page lists what starts it and the runs
 *
 *   npm run package && node scripts/safe-run.mjs node scripts/e2e-dots.mjs   (--dev: out/ with the dev Electron; --keep)
 */
import './lib/forget-dist-on-exit.mjs'
import { _electron } from './lib/hidden-app.mjs'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startFakeOpenAI } from './lib/fake-openai.mjs'
import { assertSafeRun, sanitizeEnv } from './lib/safe-run.mjs'
import { homeEnv, isWin, nodeExe } from './lib/windows.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const keep = argv.includes('--keep')
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const shotsDir = arg('shots')
const exe = dev ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
if (exe && !existsSync(exe)) {
  console.error(`No app at ${exe}. Run \`npm run package\` first (or pass --dev).`)
  process.exit(2)
}

const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-dots-'))
const home = join(scratch, 'home')
const tmp = join(scratch, 'tmp')
mkdirSync(home, { recursive: true })
mkdirSync(tmp, { recursive: true })
let failed = 0
const check = (step, name, pass, detail = '') => {
  if (!pass) failed++
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail && !pass ? `  -- ${String(detail).slice(0, 400)}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms = 20_000, every = 200) {
  const t0 = Date.now()
  for (;;) {
    const v = await fn().catch(() => null)
    if (v) return v
    if (Date.now() - t0 > ms) return null
    await sleep(every)
  }
}

// ---- the fakes
const ghFile = join(scratch, 'fake-gh.json')
writeFileSync(ghFile, JSON.stringify({ repo: 'tester/site', issues: [{ number: 1, title: 'An old issue' }], log: [] }))
const gh = () => JSON.parse(readFileSync(ghFile, 'utf8'))
const gmailFile = join(scratch, 'fake-gmail.json')
writeFileSync(gmailFile, JSON.stringify({ threads: [{ id: 'm1', from: 'Jess Marlow <jess@oakandember.example>', subject: 'Thanks!' }], sent: [], drafts: [], calls: [] }))
const gmail = () => JSON.parse(readFileSync(gmailFile, 'utf8'))
let siteUp = true
const site = createServer((_req, res) => {
  res.writeHead(siteUp ? 200 : 503, { 'content-type': 'text/plain' })
  res.end(siteUp ? 'ok' : 'down')
})
await new Promise((r) => site.listen(0, '127.0.0.1', r))
const siteUrl = `http://127.0.0.1:${site.address().port}`
const fake = await startFakeOpenAI({ model: 'fake-coder', keepBodies: true })

const envFile = join(scratch, 'helm.env')
writeFileSync(envFile, '')
const env = { ...sanitizeEnv(process.env).env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete env[k]
Object.assign(env, {
  HOME: home,
  HELM_HIDDEN: '1',
  HELM_USER_DATA: join(scratch, 'userData'),
  HELM_ENV_FILE: envFile,
  HELM_CHATS_DIR: join(scratch, 'Chats'),
  HELM_HOME: join(scratch, 'Tinihero-Home'),
  HELM_SKILLS_DIR: join(scratch, 'skills'),
  HELM_CLAUDE_DIR: join(scratch, 'claude'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_AUTOMATIONS_OS: 'off',
  HELM_UPDATE_DELAY_MS: '600000000',
  // Helm's own approval cards come from the computer service: the scripted Mac stands in for the real one.
  HELM_COMPUTER_HELPER: join(root, 'scripts', 'lib', 'fake-computer.mjs'),
  HELM_COMPUTER_FAKE_LOG: join(scratch, 'fake-computer.jsonl'),
  HELM_CLAUDE_PATH: join(root, 'scripts', 'lib', 'fake-claude.mjs'),
  HELM_GH_PATH: isWin ? nodeExe(join(scratch, 'bin', 'gh.exe'), join(root, 'scripts', 'lib', 'fake-gh-issues.mjs')) : join(root, 'scripts', 'lib', 'fake-gh-issues.mjs'),
  FAKE_GH_ISSUES: ghFile,
  HELM_DOTS_POLL_MS: '1500',
  TMPDIR: `${tmp}/`,
  ...homeEnv(home, tmp)
})
assertSafeRun({ env, cwd: root })
// The fake Gmail connector, where Helm finds the user's connectors (written after the check: HOME starts empty).
writeFileSync(join(home, '.claude.json'), JSON.stringify({ mcpServers: { gmail: { type: 'stdio', command: process.execPath, args: [join(root, 'scripts', 'lib', 'fake-gmail-mcp.mjs')], env: { FAKE_GMAIL_STATE: gmailFile } } } }))

const app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 240_000 })
const pid = app.process().pid
const shot = async (page, name) => {
  if (!shotsDir) return
  mkdirSync(shotsDir, { recursive: true })
  await page.screenshot({ path: join(shotsDir, `${name}.png`) }).catch((e) => console.log(`(no shot ${name}: ${e.message})`))
}
let page
try {
  page = await app.firstWindow()
  page.setDefaultTimeout(30_000)
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
  // The fake server as "Other (OpenAI-compatible)" (a cold start can save its own settings over ours: check, and save again).
  let listed = false
  for (let i = 0; i < 4 && !listed; i++) {
    await page.evaluate(async (url) => {
      const s = await window.helm.settings.get()
      await window.helm.settings.save({ ...s, brains: { ...s.brains, custom: { baseUrl: url, model: 'fake-coder' } } })
      await window.helm.brains.setup(true)
    }, fake.url)
    await page.reload()
    await page.waitForFunction(() => !!window.helm)
    listed = !!(await until(() => page.evaluate(async () => JSON.stringify(await window.helm.brains.setup(true)).includes('fake-coder')), 15_000, 1000))
  }
  if (!listed) throw new Error('the fake model server never showed up as a brain')

  // New chats (and so the new dot's interview) run on the fake model: pick it in the composer's model menu.
  await page.getByRole('button', { name: /^New Task/ }).first().click()
  const found = await until(async () => {
    await page.locator('[aria-label^="Brain:"]').click({ force: true })
    const tab = page.locator('[data-provider-tabs] [role="tab"][data-provider="custom"]').first()
    if (await tab.waitFor({ timeout: 2000 }).then(() => true, () => false)) await tab.click({ force: true })
    const item = page.locator('[role^="menuitem"]', { hasText: 'fake-coder' }).first()
    if (await item.waitFor({ timeout: 3000 }).then(() => true, () => false)) {
      await item.click({ force: true })
      return true
    }
    await page.keyboard.press('Escape')
    return false
  }, 90_000, 500)
  if (!found) throw new Error('fake-coder is not in the model menu')

  const state = () => page.evaluate(() => JSON.parse(window.helm.state.loadSync() ?? localStorage.getItem('helm.state.v1') ?? '{}'))
  const dots = () => page.evaluate(() => window.helm.dots.list())
  const chatOf = async (id) => (await state()).chats?.[`dot_${id}`]
  const timeline = async (id) => (await chatOf(id))?.timeline ?? []
  const composer = () => page.locator('[data-dot-composer] textarea')
  const say = async (text) => {
    await until(async () => !(await page.locator('[data-dot-send]').isDisabled().catch(() => true)) || (await composer().isEditable()), 30_000)
    await until(async () => !(await page.locator('[data-dot-composer] textarea').getAttribute('placeholder'))?.includes('is working'), 60_000)
    await composer().fill(text)
    await composer().press('Enter')
  }
  const idle = (id) => until(async () => (await chatOf(id)) && !(await chatOf(id)).running, 60_000)
  const heredoc = (json) => `helm-automation propose-setup <<'JSON'\n${JSON.stringify(json)}\nJSON`
  const fakeCommands = (cmds) => `Please do this. FAKE COMMANDS: ${JSON.stringify(cmds)}`
  // The AI's shell has a fixed PATH (Homebrew first): its gh is the fake, named inside the command (the send rule still sees "gh ...").
  const ghFn = `gh() { FAKE_GH_ISSUES='${ghFile}' node '${join(root, 'scripts', 'lib', 'fake-gh-issues.mjs')}' "$@"; }; `

  // ------------------------------------------------- (c) create
  await page.locator('[data-sidebar-dots] [aria-label="New Hero"]').click({ force: true })
  await page.locator('[data-dots-name]').fill('Penny')
  await page.locator('[data-dots-create]').click()
  const dot = await until(async () => (await dots()).dots[0], 15_000)
  check('c', 'the New dot sheet makes a dot in main', !!dot && dot.name === 'Penny', JSON.stringify(dot))
  if (!dot) throw new Error('no dot')
  const id = dot.id
  check('c', 'it runs on the AI picked for new chats', dot.brain === 'deepseek', dot.brain)
  check('c', 'it has its own folder with a job file', existsSync(join(dot.dir, 'instructions.md')) && dot.dir.startsWith(join(scratch, 'Tinihero-Home', 'Dots')), dot.dir)
  check('c', 'the sidebar lists it', await page.locator(`[data-sidebar-dot="${id}"]`).isVisible())
  const kicked = await until(async () => (await timeline(id)).some((i) => i.kind === 'text' && /Hello from the fake model/.test(i.text)), 60_000)
  check('c', 'its chat starts the interview by itself (a quiet divider, then the dot talks)', !!kicked && (await timeline(id))[0]?.trigger === 'Penny is setting up', JSON.stringify((await timeline(id)).slice(0, 2)).slice(0, 300))
  const recent = await page.evaluate(() => [...document.querySelectorAll('[data-sidebar] [data-chat-id]')].map((e) => e.getAttribute('data-chat-id')))
  check('c', 'its chat is not in Recent tasks', !recent.some((x) => x?.startsWith('dot_')), JSON.stringify(recent))
  await shot(page, 'v1-1-created')

  // ------------------------------------------------- (s) setup cards
  await idle(id)
  await say(fakeCommands([heredoc({ cards: [{ kind: 'question', question: 'What should I do for you?', options: ['Chase late invoices', 'Keep my site up'] }] })]))
  const open = (kind = '') => page.locator(`[data-dot-choice${kind ? `="${kind}"` : ''}][data-answer="waiting"]`)
  // Pick one row of the open card (by its letter key when `key`): one pick answers
  // cards; a row that needs the user's words (`text`) waits for Done.
  const choose = async (row, { key = false, text = '' } = {}) => {
    const card = open().first()
    if (key) {
      await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur())
      await page.keyboard.press('ABCDEFGH'[row])
    } else await card.locator(`[data-choice-option="${row}"]`).click()
    if (text) {
      await card.locator('[data-choice-text]').fill(text)
      await card.locator('[data-choice-done]').click()
    }
  }
  const folded = (kind) => page.locator(`:is([data-dot-folded="${kind}"], [data-dot-choice="${kind}"][data-choice-answered])`)
  const q = await until(async () => (await open('question').count()) > 0, 30_000)
  check('s', 'a question card shows in its chat (no tool row)', !!q)
  check('s', 'while a card is open the composer asks for the user\'s answer', (await page.locator('[data-dot-chat] textarea[aria-placeholder="Pick an answer above or type your own"]').count()) > 0)
  const letters = await open('question').locator('[data-choice-option]').allInnerTexts()
  check('s', 'its options carry letters A, B and a Something else row', letters.length === 3 && /^A/.test(letters[0]) && /Something else/.test(letters[2]), JSON.stringify(letters))
  await idle(id)
  await choose(1, { key: true })
  const answered = await until(async () => (await timeline(id)).some((i) => i.kind === 'user' && i.text === 'Keep my site up'), 15_000)
  check('s', 'pressing B sends that answer to the dot as the user\'s message', !!answered)
  check('s', 'the answered card folds to the picked row', (await folded('question').count()) === 1 && /Keep my site up/.test(await folded('question').innerText()))
  await idle(id)
  await shot(page, 'v1-2-question')
  const cards = [
    { kind: 'job', role: 'Keeps the site up', text: 'Watch the site. When it goes down, find out why and fix it.' },
    { kind: 'app', app: 'gmail', why: 'To read client emails' },
    { kind: 'schedule', schedule: { kind: 'daily', time: '9:00' }, task: 'Check the site and the inbox', why: 'Once a day' },
    { kind: 'watch', watch: 'site', target: siteUrl, task: 'Find out why it is down', why: '', every: 5 },
    { kind: 'watch', watch: 'github', target: 'tester/site', task: 'Triage it', why: '' },
    { kind: 'watch', watch: 'email', target: 'jess@oakandember.example', task: 'Draft a reply', why: '' }
  ]
  await say(fakeCommands([heredoc({ cards })]))
  const first = await until(async () => (await open('job').count()) > 0, 30_000)
  check('s', 'one card at a time: the first of six shows, the rest wait', !!first && (await open().count()) === 1, String(await open().count()))
  await idle(id)
  await shot(page, 'v1-3-cards')
  for (let i = 0; i < 6; i++) {
    await until(async () => (await open().count()) === 1, 15_000)
    const kind = await open().first().getAttribute('data-dot-choice')
    if (i === 3) {
      check('s', 'the site watch card offers how often to check, every 5 minutes picked', /check every 5 minutes/.test(await open().first().locator('[aria-checked="true"]').innerText()))
      await shot(page, 'v1-3b-watch-card')
      await choose(2) // every 15 minutes
    } else {
      // The row the dot suggested (lit when the card opens); one click answers with it.
      const lit = open().first().locator('[data-choice-option][aria-checked="true"]')
      await ((await lit.count()) ? lit.first() : open().first().locator('[data-choice-option="0"]')).click()
    }
    await until(async () => (await folded(kind).count()) > 0, 15_000)
  }
  const saved = await until(async () => {
    const d = (await dots()).dots[0]
    return d.connectors.includes('gmail') && d.watches.length === 3 && d.schedules.length === 1 && d.role ? d : null
  }, 15_000)
  check('s', 'each card was saved at once (job, Gmail, schedule, 3 watchers)', !!saved, JSON.stringify((await dots()).dots[0]).slice(0, 400))
  check('s', 'the site watcher checks every 15 minutes, the others every 5', saved?.watches.map((w) => w.every).join(',') === '15,5,5', JSON.stringify(saved?.watches))
  check('s', 'its job is in its job file', readFileSync(join(dot.dir, 'instructions.md'), 'utf8').includes('find out why and fix it'))
  const told = await until(async () => (await timeline(id)).some((i) => i.kind === 'user' && i.trigger === 'You confirmed 6 of 6' && /confirmed and saved/.test(i.text)), 30_000)
  check('s', 'then the dot hears all the answers in one quiet message', !!told)
  await idle(id)
  await say(fakeCommands([heredoc({ cards: [{ kind: 'ai', brain: 'deepseek', model: dot.model || 'fake-coder', why: 'Free' }, { kind: 'done', summary: 'Watching your site, GitHub and inbox.' }] })]))
  await until(async () => (await open('ai').count()) > 0, 30_000)
  await idle(id)
  await shot(page, 'v1-3c-ai-card')
  await open('ai').locator('[data-choice-option="0"]').click()
  const ready = await until(async () => (await dots()).dots[0].setupDone && (await dots()).dots[0].aiChosen, 15_000)
  check('s', 'choosing its AI (with its job saved) ends setup', !!ready)
  const row = await until(async () => {
    const t = await page.locator(`[data-sidebar-dot="${id}"]`).innerText()
    return /Setting up/.test(t) ? null : t
  }, 15_000)
  check('s', 'the sidebar no longer says Setting up', !!row, row ?? '')
  await until(async () => (await open('done').count()) > 0, 15_000)
  await open('done').locator('[data-choice-option="0"]').click()
  await idle(id)

  // ------------------------------------------------- (i) how often a watcher checks, from the panel
  if (await page.getByRole('button', { name: 'Show details' }).isVisible().catch(() => false)) await page.getByRole('button', { name: 'Show details' }).click()
  const every = page.locator('[data-dot-every]').first()
  if (await until(async () => (await every.count()) > 0, 10_000)) {
    await every.click()
    await page.getByRole('menuitemradio', { name: 'Check every hour' }).click()
    const hourly = await until(async () => (await dots()).dots[0].watches.some((w) => w.every === 60), 10_000)
    check('i', 'the panel changes how often a watcher checks', !!hourly, JSON.stringify((await dots()).dots[0].watches))
  } else check('i', 'the panel shows how often each watcher checks', false)

  // ------------------------------------------------- (m) memory
  // Once it is set up its details panel is open; open it if not.
  if (await page.getByRole('button', { name: 'Show details' }).isVisible().catch(() => false)) await page.getByRole('button', { name: 'Show details' }).click()
  await page.getByRole('radio', { name: 'Memory' }).click({ force: true }).catch(() => page.getByText('Memory', { exact: true }).click())
  const editor = page.locator('[data-dot-note-editor]')
  const shown = await until(async () => (await editor.inputValue()).includes('find out why and fix it'), 10_000)
  check('m', 'the Memory panel shows its job file', !!shown)
  await editor.fill('Watch the site. Never touch the pricing page.\n')
  await page.locator('[data-dot-memory]').getByRole('button', { name: 'Save', exact: true }).click()
  const disk = await until(async () => readFileSync(join(dot.dir, 'instructions.md'), 'utf8').includes('Never touch the pricing page'), 10_000)
  check('m', 'an edit is saved to its file', !!disk)
  await shot(page, 'v1-4-memory')

  // ------------------------------------------------- (g) the send rule
  const waitingCard = () => page.locator('[data-dot-chat] [data-approval="waiting"]').first()
  await say(fakeCommands([`${ghFn}gh issue comment 7 --body "Fixed in the last push"`]))
  const card = await until(async () => (await waitingCard().count()) > 0, 30_000)
  check('g', 'a GitHub comment waits for the user\'s OK', !!card, JSON.stringify((await timeline(id)).slice(-3)).slice(0, 300))
  await shot(page, 'v1-5-send-card')
  const inbox = await page.evaluate(() => window.helm.state.loadSync())
  check('g', 'the dot shows Needs you in the sidebar', (await page.locator(`[data-sidebar-dot="${id}"]`).innerText()).includes('Needs you'), inbox?.slice(0, 1))
  const opts = await waitingCard().locator('[data-choice-option]').allInnerTexts()
  check('g', 'the ask is one question: Post it / Make changes / Don’t post', /Post it/.test(opts[0]) && /Make changes/.test(opts[1]) && /Don.t post/.test(opts[2]), JSON.stringify(opts))
  await waitingCard().locator('[data-choice-option="2"]').click()
  await idle(id)
  check('g', 'Deny: nothing was posted', !gh().log.some((a) => a[0] === 'issue'), JSON.stringify(gh().log))
  await say(fakeCommands([`${ghFn}gh issue comment 7 --body "Fixed in the last push"`]))
  await until(async () => (await waitingCard().count()) > 0, 30_000)
  await waitingCard().locator('[data-choice-option="0"]').click()
  await idle(id)
  check('g', 'Allow: the comment is posted', !!(await until(async () => gh().log.some((a) => a[0] === 'issue' && a[1] === 'comment'), 20_000)), JSON.stringify(gh().log))
  await say(fakeCommands([`${ghFn}gh pr merge 4 --squash`]))
  await idle(id)
  check('g', 'a merge runs without asking', !!(await until(async () => gh().log.some((a) => a[0] === 'pr' && a[1] === 'merge'), 20_000)) && (await waitingCard().count()) === 0, JSON.stringify(gh().log))
  await say('mcp find send message')
  const mailCard = await until(async () => ((await waitingCard().count()) > 0 ? await waitingCard().innerText() : null), 60_000)
  check('g', 'a Gmail send through its connector waits for the user\'s OK', !!mailCard && /Send an email/.test(mailCard), mailCard ?? JSON.stringify((await timeline(id)).slice(-2)).slice(0, 300))
  if (mailCard) {
    await shot(page, 'v1-6-email-ask')
    await waitingCard().locator('[data-choice-option="1"]').click()
    await waitingCard().locator('[data-choice-text]').fill('Make it shorter')
    await shot(page, 'v1-6b-email-make-changes')
    await waitingCard().locator('[data-choice-done]').click()
  }
  await idle(id)
  check('g', 'Make changes: no email was sent', gmail().sent.length === 0, JSON.stringify(gmail().sent))
  const change = await until(async () => (await timeline(id)).some((i) => i.kind === 'user' && /Make it shorter/.test(i.text)), 30_000)
  check('g', 'and the user\'s change went to the dot', !!change)
  await idle(id)

  // ------------------------------------------------- (w) watchers
  const triggers = async () => (await timeline(id)).filter((i) => i.kind === 'user' && i.trigger && i.text.startsWith('(Hero trigger:')).map((i) => i.trigger)
  siteUp = false
  const down = await until(async () => (await triggers()).find((t) => /stopped answering/.test(t)), 30_000)
  check('w', 'the site going down starts a turn in its chat (after two failed checks)', !!down, JSON.stringify(await triggers()))
  siteUp = true
  await idle(id)
  const g0 = gh()
  writeFileSync(ghFile, JSON.stringify({ ...g0, issues: [...g0.issues, { number: 2, title: 'Contact form is broken' }] }))
  const issue = await until(async () => (await triggers()).find((t) => /New issue #2 in tester\/site/.test(t)), 30_000)
  check('w', 'a new GitHub issue starts a turn (the old one never did)', !!issue && !(await triggers()).some((t) => /#1\b/.test(t)), JSON.stringify(await triggers()))
  await idle(id)
  const m0 = gmail()
  writeFileSync(gmailFile, JSON.stringify({ ...m0, threads: [{ id: 'm2', from: 'Jess Marlow <jess@oakandember.example>', subject: 'Winter hours' }, ...m0.threads] }))
  const mail = await until(async () => (await triggers()).find((t) => /New email from Jess Marlow: Winter hours/.test(t)), 30_000)
  check('w', 'a new email from a client starts a turn', !!mail, JSON.stringify(await triggers()))
  check('w', 'the email check used the connector’s search, the AI never polled', gmail().calls.filter((c) => c.name === 'search_threads').length >= 2)
  await idle(id)

  // ------------------------------------------------- (r) a schedule's run
  const autos = await page.evaluate(() => window.helm.automations.list())
  const mine = autos.automations.find((a) => a.dot === id)
  check('r', 'its schedule is an Automations entry marked as the dot’s', !!mine)
  if (mine) {
    await page.evaluate((aid) => window.helm.automations.runNow(aid), mine.id)
    const ran = await until(async () => (await triggers()).find((t) => t.startsWith('Run now')), 30_000)
    check('r', 'Run now is a turn in its chat', !!ran, JSON.stringify(await triggers()))
    const done = await until(async () => (await page.evaluate(() => window.helm.automations.list())).runs.find((r) => r.automationId === mine.id && r.status === 'done'), 60_000)
    check('r', 'the run finishes as done', !!done)
  }
  await idle(id)

  // ------------------------------------------------- (p) its Schedules page
  await page.getByRole('button', { name: 'Schedules and events' }).click()
  await page.locator('[data-dot-schedule]').waitFor()
  check('p', 'its Schedules page lists the schedule and the 3 watchers', (await page.locator('[data-dot-schedule] [data-dot-trigger]').count()) === 4)
  const runsText = await page.locator('[data-dot-schedule]').innerText()
  check('p', 'and the runs they started', /stopped answering/.test(runsText) && /New issue #2/.test(runsText), runsText.slice(-600))
  await shot(page, 'v1-6-schedules')
} catch (err) {
  failed++
  console.log(`FAIL  ${err instanceof Error ? err.stack : err}`)
  if (page) await page.screenshot({ path: join(shotsDir ?? scratch, 'failed.png') }).catch(() => undefined)
} finally {
  await app.close().catch(() => undefined)
  try {
    process.kill(pid, 0)
    process.kill(pid, 'SIGKILL')
  } catch {
    // already gone
  }
  site.close()
  await fake.close?.()
  if (!keep) rmSync(scratch, { recursive: true, force: true })
  else console.log(`kept ${scratch}`)
}
console.log(failed ? `\n${failed} FAILED` : '\nALL PASSED')
process.exit(failed ? 1 : 0)
