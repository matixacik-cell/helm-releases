#!/usr/bin/env node
/**
 * The user's dots on the user's phone, end to end, hidden and free: the REAL app (scratch HOME and profile), a
 * dot on the bundled Pi brain against the fake OpenAI server (scripts/lib/fake-openai.mjs runs
 * the FAKE COMMANDS it is given), a fake `gh`, and a Node stand-in for the iPhone on the phone
 * link (the same WebSocket protocol, src/shared/phone-link.ts). With --ios=<Helm.app built for the
 * simulator> the iPhone app itself does it too, in a headless simulator (never a window, no sound).
 *
 *   l  list: the phone gets the user's dots (status, what it does); a dot's chat is never in the chat list
 *   q  a setup question on the phone: its lettered answer goes to the dot as the user's message
 *   c  confirm cards from the phone (job, schedule): saved at once on the Mac, then the dot hears them
 *   d  its AI and Done cards from the phone: setup ends
 *   n  memory: its job read on the phone, an edit saved to its file
 *   a  an ask (a GitHub comment): Make changes = refused + the user's words to the dot; Send it = posted
 *   x  Ask for approval / Bypass permissions from the phone
 *   k  a character picked on the phone (with glasses and a bow tie): kept and drawn on the Mac, back on the phone
 *   v  (--calls=<file>) a voice request held for approval, an explicit end and a dropped call over the phone link
 *   i  (--ios) the iPhone app: its dots, a setup answer, an ask, a note, screenshots
 *
 *   npm run package && node scripts/safe-run.mjs node scripts/e2e-phone-dots.mjs [--ios=<app>] [--shots=<dir>] [--frames=<dir>] [--keep]
 *   (--frames: a streamed dot answer from tap to done, a frame every 50 ms, dark + light; --frames-only skips the
 *   rest of the iPhone steps; HELM_SIM=iphone16e = an iPhone 16e)
 *   npm run build && node scripts/safe-run.mjs node scripts/e2e-phone-dots.mjs --dev
 */
import './lib/forget-dist-on-exit.mjs'
import { _electron } from './lib/hidden-app.mjs'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startFakeOpenAI } from './lib/fake-openai.mjs'
import { assertSafeRun, sanitizeEnv } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const keep = argv.includes('--keep')
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const iosApp = arg('ios')
const shotsDir = arg('shots') ?? join(root, 'docs', 'screenshots', 'phone-dots')
const framesDir = arg('frames')
const callProof = arg('calls')
const exe = dev ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
if (exe && !existsSync(exe)) {
  console.error(`No app at ${exe}. Run \`npm run package\` first (or pass --dev).`)
  process.exit(2)
}
const PORT = 49600 + Math.floor(Math.random() * 300)

const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-phone-dots-'))
const home = join(scratch, 'home')
const tmp = join(scratch, 'tmp')
const userData = join(scratch, 'userData')
for (const d of [home, tmp, userData]) mkdirSync(d, { recursive: true })
// The phone link on from the start (Settings > Phone), on 127.0.0.1 instead of the Tailscale address.
writeFileSync(join(userData, 'settings.json'), JSON.stringify({ phone: { enabled: true } }))
let failed = 0
const check = (step, name, pass, detail = '') => {
  if (!pass) failed++
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail && !pass ? `  -- ${String(detail).slice(0, 400)}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms = 20_000, every = 200) {
  const t0 = Date.now()
  for (;;) {
    const v = await Promise.resolve()
      .then(fn)
      .catch(() => null)
    if (v) return v
    if (Date.now() - t0 > ms) return null
    await sleep(every)
  }
}

const ghFile = join(scratch, 'fake-gh.json')
writeFileSync(ghFile, JSON.stringify({ repo: 'tester/site', issues: [], log: [] }))
const gh = () => JSON.parse(readFileSync(ghFile, 'utf8'))
const fake = await startFakeOpenAI({ model: 'fake-coder', keepBodies: true })

const envFile = join(scratch, 'helm.env')
writeFileSync(envFile, '')
const env = { ...sanitizeEnv(process.env).env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete env[k]
Object.assign(env, {
  HOME: home,
  HELM_HIDDEN: '1',
  HELM_USER_DATA: userData,
  HELM_ENV_FILE: envFile,
  HELM_CHATS_DIR: join(scratch, 'Chats'),
  HELM_HOME: join(scratch, 'Tinihero-Home'),
  HELM_SKILLS_DIR: join(scratch, 'skills'),
  HELM_CLAUDE_DIR: join(scratch, 'claude'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_AUTOMATIONS_OS: 'off',
  HELM_UPDATE_DELAY_MS: '600000000',
  HELM_CLAUDE_PATH: join(root, 'scripts', 'lib', 'fake-claude.mjs'),
  HELM_GH_PATH: join(root, 'scripts', 'lib', 'fake-gh-issues.mjs'),
  FAKE_GH_ISSUES: ghFile,
  HELM_PHONE_HOST: '127.0.0.1',
  HELM_PHONE_PORT: String(PORT),
  ...(iosApp ? { HELM_PHONE_BONJOUR: '_helm-e2e._tcp' } : {}),
  TMPDIR: `${tmp}/`
})
assertSafeRun({ env, cwd: root })

/** The stand-in iPhone: the list, the user's dots, one open chat, acks and notes, the way the app keeps them. */
class Phone {
  constructor(token) {
    this.token = token
    this.list = []
    this.dots = []
    this.notes = {}
    this.chat = null
    this.acks = new Map()
  }
  connect() {
    return new Promise((ok, bad) => {
      const ws = new WebSocket(`ws://127.0.0.1:${PORT}/v1/link`)
      this.ws = ws
      ws.onerror = () => bad(new Error('socket error'))
      ws.onmessage = (e) => this.on(JSON.parse(String(e.data)))
      ws.onopen = () => {
        ws.send(JSON.stringify({ k: 'hello', token: this.token, v: 1, name: 'E2E iPhone' }))
        ok()
      }
    })
  }
  send(m) {
    this.ws.send(JSON.stringify(m))
  }
  on(m) {
    if (m.k === 'hello') this.hello = m
    else if (m.k === 'list') this.list = m.chats
    else if (m.k === 'dots') this.dots = m.dots
    else if (m.k === 'notes') this.notes[m.dot] = m.notes
    else if (m.k === 'ack') this.acks.set(m.id, m)
    else if (m.k === 'gone' && this.chat?.id === m.chat) this.chat = null
    else if (m.k === 'page' && m.tail) this.chat = { id: m.chat, head: m.head, from: m.from, items: m.items }
    else if (m.k === 'delta' && this.chat?.id === m.chat) {
      let items = this.chat.items
      for (const op of m.ops) {
        if (op.op === 'splice') items = [...items.slice(0, op.at - this.chat.from), ...op.items]
        else if (op.op === 'text') items = items.map((x) => (x.id === op.id && x.kind === 'text' ? { ...x, text: x.text + op.add, ...(op.done !== undefined ? { done: op.done } : {}) } : x))
        else items = items.map((x) => (x.id === op.id && x.kind === 'tools' ? { ...x, steps: [...x.steps.slice(0, op.from), ...op.steps] } : x))
      }
      this.chat = { ...this.chat, items, ...(m.head ? { head: m.head } : {}) }
    }
  }
  ack(id) {
    return until(() => this.acks.get(id), 30_000)
  }
  dot(id) {
    return this.dots.find((d) => d.id === id)
  }
}

const app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 240_000 })
const pid = app.process().pid
let page
let phone
try {
  page = await app.firstWindow()
  page.setDefaultTimeout(30_000)
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
  // The fake server as "Other (OpenAI-compatible)" (the same dance as e2e-dots.mjs).
  let listed = false
  for (let i = 0; i < 4 && !listed; i++) {
    await page.evaluate(async (url) => {
      const s = await window.helm.settings.get()
      await window.helm.settings.save({ ...s, phone: { enabled: true }, brains: { ...s.brains, custom: { baseUrl: url, model: 'fake-coder' } } })
      await window.helm.brains.setup(true)
    }, fake.url)
    await page.reload()
    await page.waitForFunction(() => !!window.helm)
    listed = !!(await until(() => page.evaluate(async () => JSON.stringify(await window.helm.brains.setup(true)).includes('fake-coder')), 15_000, 1000))
  }
  if (!listed) throw new Error('the fake model server never showed up as a brain')
  await page.getByRole('button', { name: /^New Task/ }).first().click()
  const picked = await until(
    async () => {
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
    },
    90_000,
    500
  )
  if (!picked) throw new Error('fake-coder is not in the model menu')

  const state = () => page.evaluate(() => JSON.parse(window.helm.state.loadSync() ?? '{}'))
  const dotsOnMac = () => page.evaluate(() => window.helm.dots.list())
  const chatOf = async (id) => (await state()).chats?.[`dot_${id}`]
  const timeline = async (id) => (await chatOf(id))?.timeline ?? []
  const idle = (id, ms = 60_000) => until(async () => (await chatOf(id)) && !(await chatOf(id)).running, ms, 300)
  const heredoc = (json) => `helm-automation propose-setup <<'JSON'\n${JSON.stringify(json)}\nJSON`
  const fakeCommands = (cmds) => `Please do this. FAKE COMMANDS: ${JSON.stringify(cmds)}`
  const ghFn = `gh() { FAKE_GH_ISSUES='${ghFile}' node '${join(root, 'scripts', 'lib', 'fake-gh-issues.mjs')}' "$@"; }; `

  // A dot, made on the Mac the way the user makes one (the New dot sheet).
  await page.locator('[data-sidebar-dots] [aria-label="New Hero"]').click({ force: true })
  await page.locator('[data-dots-name]').fill('Penny')
  await page.locator('[data-dots-create]').click()
  const made = await until(async () => (await dotsOnMac()).dots[0], 15_000)
  if (!made) throw new Error('no dot')
  const id = made.id
  const chatId = `dot_${id}`
  await until(async () => (await timeline(id)).some((i) => i.kind === 'text' && /Hello from the fake model/.test(i.text)), 60_000)
  await idle(id)

  // The phone pairs (the code Settings > Phone shows) and connects.
  const offer = await until(() => page.evaluate(() => window.helm.phone.pair()), 15_000, 500)
  if (!offer) throw new Error('the phone link is not listening')
  const paired = await (await fetch(`http://127.0.0.1:${PORT}/v1/pair`, { method: 'POST', body: JSON.stringify({ code: offer.code, name: 'E2E iPhone' }) })).json()
  if (!paired.ok) throw new Error(`pairing failed: ${JSON.stringify(paired)}`)
  phone = new Phone(paired.token)
  await phone.connect()
  await until(() => phone.hello)

  // ------------------------------------------------- (l) the list
  const listedDot = await until(() => phone.dot(id), 15_000)
  check('l', 'the phone gets the user\'s dot with its name, look and chat', listedDot?.name === 'Penny' && !!listedDot.look?.shape && listedDot.chat === chatId, JSON.stringify(listedDot))
  check('l', 'a new dot is setting up', listedDot?.status === 'setup' && listedDot.setupDone === false, JSON.stringify(listedDot))
  await until(() => phone.list.length >= 0)
  check('l', "a dot's chat is never in the phone's chat list", !phone.list.some((c) => c.id.startsWith('dot_')), JSON.stringify(phone.list.map((c) => c.id)))

  // ------------------------------------------------- (q) a setup question answered on the phone
  phone.send({ k: 'open', chat: chatId })
  await until(() => phone.chat?.id === chatId, 10_000)
  phone.send({ k: 'dot-say', id: 'q0', dot: id, text: fakeCommands([heredoc({ cards: [{ kind: 'question', question: 'What should I do for you?', options: ['Chase late invoices', 'Keep my site up'] }] })]) })
  check('q', 'a message to the dot from the phone is acknowledged', (await phone.ack('q0'))?.ok === true)
  const question = await until(() => phone.chat?.items.find((i) => i.kind === 'setup' && i.current === 0), 40_000)
  check('q', 'the question reaches the phone as a lettered card, never a tool row', question?.cards[0]?.title === 'What should I do for you?' && question.cards[0].options.join('|') === 'Chase late invoices|Keep my site up' && question.cards[0].other === true, JSON.stringify(question ?? phone.chat?.items.slice(-3)))
  await idle(id)
  // The fake model quotes the tool's whole answer in its reply ("DONE. OUTPUTS: [...]"), the
  // `[helm-dot-setup] {"cards":...}` line included: on the Mac it is in the dot's words, on the phone never.
  const quoted = await until(async () => (await timeline(id)).some((i) => i.kind === 'text' && i.done && i.text.includes('[helm-dot-setup]')), 20_000)
  await until(() => (phone.chat?.items ?? []).some((i) => i.kind === 'text' && /Shown to the user as a question card/.test(i.text)), 10_000)
  const leaked = (phone.chat?.items ?? []).filter((i) => i.kind === 'text' && /helm-dot-|"cards"/.test(i.text))
  check('q', "the dot's reply quoted the setup tool's markup, yet the phone gets its words without it (the card is the card)", quoted && leaked.length === 0 && (phone.chat?.items ?? []).some((i) => i.kind === 'text' && /Shown to the user as a question card/.test(i.text)), JSON.stringify(leaked))
  phone.send({ k: 'pick', id: 'q1', chat: chatId, item: question.id, card: 0, option: 1 })
  check('q', 'picking B is acknowledged', (await phone.ack('q1'))?.ok === true)
  const said = await until(async () => (await timeline(id)).some((i) => i.kind === 'user' && i.text === 'Keep my site up'), 15_000)
  check('q', 'the answer goes to the dot as the user\'s message', !!said)
  const folded = await until(() => phone.chat?.items.find((i) => i.kind === 'setup' && i.id === question.id && i.current === -1), 10_000)
  check('q', 'the card folds to its answer on the phone', /Keep my site up/.test(folded?.cards[0]?.answered ?? ''), JSON.stringify(folded))
  await idle(id)

  // ------------------------------------------------- (c) confirm cards from the phone
  phone.send({
    k: 'dot-say',
    id: 'c0',
    dot: id,
    text: fakeCommands([
      heredoc({
        cards: [
          { kind: 'job', role: 'Keeps the site up', text: 'Watch the site. When it goes down, find out why and fix it.' },
          { kind: 'schedule', schedule: { kind: 'daily', time: '9:00' }, task: 'Check the site', why: 'Once a day' }
        ]
      })
    ])
  })
  await phone.ack('c0')
  const set = await until(() => phone.chat?.items.find((i) => i.kind === 'setup' && i.cards.length === 2), 40_000)
  check('c', 'the job card is first: Save it / Not now, with its text to read', set?.current === 0 && set.cards[0].options.join('|') === 'Save it|Not now' && /find out why/.test(set.cards[0].preview ?? ''), JSON.stringify(set))
  await idle(id)
  phone.send({ k: 'pick', id: 'c1', chat: chatId, item: set.id, card: 0, option: 0 })
  check('c', 'Save it is acknowledged', (await phone.ack('c1'))?.ok === true)
  phone.send({ k: 'pick', id: 'c1b', chat: chatId, item: set.id, card: 0, option: 0 })
  check('c', 'the same card again is refused (already answered)', (await phone.ack('c1b'))?.ok === false)
  phone.send({ k: 'pick', id: 'c2', chat: chatId, item: set.id, card: 1, option: 0 })
  check('c', 'the schedule is confirmed', (await phone.ack('c2'))?.ok === true)
  const saved = await until(async () => {
    const d = (await dotsOnMac()).dots[0]
    return d.role === 'Keeps the site up' && d.schedules.length === 1 ? d : null
  }, 15_000)
  check('c', 'both were saved on the Mac at once (its job, its schedule)', !!saved, JSON.stringify((await dotsOnMac()).dots[0]).slice(0, 400))
  check('c', 'its job is in its job file', readFileSync(join(made.dir, 'instructions.md'), 'utf8').includes('find out why and fix it'))
  const told = await until(async () => (await timeline(id)).some((i) => i.kind === 'user' && i.trigger === 'You confirmed 2 of 2'), 30_000)
  check('c', 'then the dot hears the user\'s answers in one quiet message (no window open on that dot)', !!told)
  const line = await until(() => phone.chat?.items.find((i) => i.kind === 'marker' && i.label === 'You confirmed 2 of 2'), 15_000)
  check('c', 'the phone shows that as a quiet line, not the words the AI was told', !!line)
  const sched = await until(() => phone.dot(id)?.triggers.find((t) => t.kind === 'schedule'), 15_000)
  check('c', "the phone's dot shows the schedule with its next run", sched?.title === 'Check the site' && typeof sched.next === 'number', JSON.stringify(sched))
  await idle(id)

  // ------------------------------------------------- (d) its AI and Done: setup ends from the phone
  phone.send({ k: 'dot-say', id: 'd0', dot: id, text: fakeCommands([heredoc({ cards: [{ kind: 'ai', brain: 'deepseek', model: 'fake-coder', why: 'Free' }, { kind: 'done', summary: 'Watching your site.' }] })]) })
  await phone.ack('d0')
  const last = await until(() => phone.chat?.items.find((i) => i.kind === 'setup' && i.cards.length === 2 && i.id !== set.id), 40_000)
  check('d', 'the AI card offers its pick (the model menu stays on the Mac)', last?.current === 0 && last.cards[0].options.length >= 1 && !last.cards[0].options.some((o) => /another/i.test(o)), JSON.stringify(last))
  await idle(id)
  phone.send({ k: 'pick', id: 'd1', chat: chatId, item: last.id, card: 0, option: 0 })
  check('d', 'its AI is chosen from the phone', (await phone.ack('d1'))?.ok === true)
  phone.send({ k: 'pick', id: 'd2', chat: chatId, item: last.id, card: 1, option: 0 })
  await phone.ack('d2')
  check('d', 'setup is done on the Mac', !!(await until(async () => (await dotsOnMac()).dots[0].setupDone, 15_000)))
  const ready = await until(() => phone.dot(id)?.setupDone && phone.dot(id).status !== 'setup' && phone.dot(id), 15_000)
  check('d', 'and the phone no longer says it is setting up', !!ready, JSON.stringify(phone.dot(id)))
  await idle(id)

  // ------------------------------------------------- (n) memory
  phone.send({ k: 'notes', dot: id })
  const notes = await until(() => phone.notes[id], 10_000)
  check('n', 'the phone reads its job', notes?.some((n) => n.file === 'instructions.md' && /find out why/.test(n.text)), JSON.stringify(notes))
  phone.send({ k: 'note', id: 'n1', dot: id, file: 'instructions.md', text: 'Watch the site. Never touch the pricing page.\n' })
  check('n', 'an edit from the phone is acknowledged', (await phone.ack('n1'))?.ok === true)
  check('n', 'and saved to its file on the Mac', !!(await until(() => readFileSync(join(made.dir, 'instructions.md'), 'utf8').includes('Never touch the pricing page'), 10_000)))
  phone.send({ k: 'note', id: 'n2', dot: id, file: '../../escape.md', text: 'no' })
  check('n', 'a file outside its folder is refused', (await phone.ack('n2'))?.ok === false && !existsSync(join(made.dir, '..', '..', 'escape.md')))

  // ------------------------------------------------- (a) an ask: Make changes, then Send it
  const ask = async (tag) => {
    phone.send({ k: 'dot-say', id: `${tag}0`, dot: id, text: fakeCommands([`${ghFn}gh issue comment 7 --body "Fixed in the last push"`]) })
    await phone.ack(`${tag}0`)
    return until(() => phone.chat?.items.find((i) => i.kind === 'approval' && i.state === 'waiting'), 40_000)
  }
  const first = await ask('a')
  check('a', 'a GitHub comment waits for the user\'s OK, on the phone as a real card', !!first && /Post on GitHub/.test(first.title), JSON.stringify(phone.chat?.items.slice(-3)))
  const waitingDot = await until(() => phone.dot(id)?.status === 'waiting' && phone.dot(id), 10_000)
  check('a', 'the dot says it needs approval, with the ask in its list', !!waitingDot && waitingDot.asks[0]?.state === 'waiting' && waitingDot.asks[0].kind === 'post', JSON.stringify(waitingDot?.asks))
  phone.send({ k: 'change', id: 'a1', chat: chatId, request: first.id, text: 'Say which commit fixed it' })
  check('a', 'Make changes is acknowledged', (await phone.ack('a1'))?.ok === true)
  await idle(id)
  check('a', 'Make changes: nothing was posted', !gh().log.some((x) => x[0] === 'issue'), JSON.stringify(gh().log))
  const change = await until(async () => (await timeline(id)).some((i) => i.kind === 'user' && /Say which commit fixed it/.test(i.text)), 30_000)
  check('a', 'and the user\'s words went to the dot', !!change)
  await idle(id)
  const second = await ask('b')
  phone.send({ k: 'respond', id: 'b1', chat: chatId, request: second.id, allow: true })
  check('a', 'Send it is acknowledged', (await phone.ack('b1'))?.ok === true)
  check('a', 'Send it: the comment is posted', !!(await until(() => gh().log.some((x) => x[0] === 'issue' && x[1] === 'comment'), 30_000)), JSON.stringify(gh().log))
  await idle(id)
  const history = await until(() => (phone.dot(id)?.asks.length ?? 0) >= 2 && phone.dot(id), 10_000)
  check('a', 'its asks list keeps the answered ones (allowed, denied)', history?.asks.map((a) => a.state).join(',') === 'allowed,denied', JSON.stringify(history?.asks))

  // ------------------------------------------------- (x) Ask for approval / Bypass permissions
  phone.send({ k: 'access', id: 'x1', chat: chatId, access: 'ask' })
  check('x', 'Ask for approval from the phone is acknowledged', (await phone.ack('x1'))?.ok === true)
  check('x', 'the Mac chat now asks first', !!(await until(async () => (await chatOf(id))?.access === 'ask', 10_000)))
  phone.send({ k: 'access', id: 'x2', chat: chatId, access: 'full' })
  await phone.ack('x2')
  check('x', 'and back to Bypass permissions', !!(await until(async () => (await chatOf(id))?.access === 'full', 10_000)))

  // ------------------------------------------------- (k) a character from the phone's Characters picker
  phone.send({ k: 'dot-look', id: 'k1', dot: id, look: { color: 'amber', shape: 'triangle', extra: 'glasses+bowtie+cape' }, name: 'Penny Lane' })
  check('k', 'a character from the phone is acknowledged', (await phone.ack('k1'))?.ok === true)
  const kept = await until(async () => (await dotsOnMac()).dots.find((d) => d.id === id && d.look.extra), 10_000)
  check('k', 'the Mac keeps it, what it wears cleaned (no unknown things)', kept?.name === 'Penny Lane' && kept.look.color === 'amber' && kept.look.shape === 'triangle' && kept.look.extra === 'glasses+bowtie', JSON.stringify(kept))
  const drawn = await until(() => page.evaluate(() => document.querySelectorAll('[data-wear="glasses"]').length > 0 && document.querySelectorAll('[data-wear="bowtie"]').length > 0), 10_000)
  check('k', 'the Mac draws its glasses and bow tie', !!drawn)
  const back = await until(() => phone.dot(id)?.look?.extra === 'glasses+bowtie' && phone.dot(id), 10_000)
  check('k', 'and the phone gets it back in its list', back?.name === 'Penny Lane', JSON.stringify(back?.look))
  phone.send({ k: 'dot-look', id: 'k2', dot: 'nope', look: { color: 'red', shape: 'circle' } })
  check('k', 'a dot that is not on the Mac is refused', (await phone.ack('k2'))?.ok === false)

  if (callProof) {
    const call = randomUUID()
    const line = { id: randomUUID(), speaker: 'you', text: `call-proof: ${fakeCommands([`${ghFn}gh issue comment 7 --body "Draft from the call"`])}` }
    const checkpoint = async (id, value) => {
      phone.send({ k: 'dot-call', id, dot: made.id, checkpoint: value })
      check('v', `${id} checkpoint is acknowledged`, (await phone.ack(id))?.ok === true)
    }
    const spoken = { call, revision: 1, state: 'live', lines: [line], partial: '' }
    await checkpoint('live', spoken)
    const card = await until(() => phone.chat?.items.find((i) => i.kind === 'approval' && i.state === 'waiting'))
    check('v', 'work starts while the call is open and waits to post', !!card)
    if (!card) throw new Error('call approval did not appear')
    await checkpoint('ended', { ...spoken, revision: 2, state: 'ended' })
    check('v', 'ending does not post the draft', !gh().log.some((e) => JSON.stringify(e).includes('Draft from the call')))
    phone.send({ k: 'respond', id: 'denycall', chat: chatId, request: card.id, allow: false })
    check('v', 'the approval remains answerable after hang-up', (await phone.ack('denycall'))?.ok === true)
    const recap = await until(() => phone.chat?.head.calls?.find((record) => record.id === call && record.summary?.startsWith('From our call:')))
    check('v', 'the call ended card carries the recap', !!recap)

    const dropped = randomUUID()
    const partial = 'call-proof: Potrebujem poslať Jess…'
    await checkpoint('dropped', { call: dropped, revision: 1, state: 'dropped', lines: [], partial })
    const followup = await until(() => phone.dot(id)?.callFollowup?.id === dropped && phone.dot(id).callFollowup)
    const record = phone.chat?.head.calls?.find((item) => item.id === dropped)
    check('v', 'the phone gets the Slovak question and the saved partial line', /Čo si potreboval/.test(followup?.text ?? '') && record?.lines[0]?.text === partial)
    writeFileSync(callProof, JSON.stringify({
      approval: { title: card.title, initially: card.state, answer: 'denied' },
      recap: recap?.summary,
      partial: record?.lines[0]?.text,
      followup: followup?.text
    }, null, 2) + '\n')
  }

  // ------------------------------------------------- (i) the iPhone app itself
  if (iosApp) {
    mkdirSync(shotsDir, { recursive: true })
    const { runIosDots } = await import('./lib/phone-ios-dots.mjs')
    await runIosDots({
      app: iosApp,
      dotId: id,
      chatId,
      out: shotsDir,
      frames: framesDir,
      framesOnly: argv.includes('--frames-only'),
      check,
      sleep,
      until,
      newOffer: () => page.evaluate(() => window.helm.phone.pair()),
      devices: () => page.evaluate(() => window.helm.phone.status().then((s) => s.devices)),
      timeline: () => timeline(id),
      idle: () => idle(id),
      say: async (text) => {
        const users = async () => (await timeline(id)).filter((i) => i.kind === 'user').length
        const n = await users()
        phone.send({ k: 'dot-say', id: `s${Date.now()}`, dot: id, text })
        await until(async () => (await users()) > n, 15_000)
        await idle(id)
      },
      readJob: () => readFileSync(join(made.dir, 'instructions.md'), 'utf8'),
      dotsOnMac,
      gh,
      fakeCommands,
      heredoc,
      ghFn
    })
  }
} catch (err) {
  failed++
  console.log(`FAIL  ${err instanceof Error ? err.stack : err}`)
} finally {
  try {
    phone?.ws?.close()
  } catch {}
  await app.close().catch(() => undefined)
  try {
    process.kill(pid, 0)
    process.kill(pid, 'SIGKILL')
  } catch {
    // already gone
  }
  await fake.close?.()
  if (!keep) rmSync(scratch, { recursive: true, force: true })
  else console.log(`kept ${scratch}`)
}
console.log(failed ? `\n${failed} FAILED` : '\nALL PASSED')
process.exit(failed ? 1 : 0)

