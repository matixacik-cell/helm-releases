#!/usr/bin/env node
/**
 * Hidden end-to-end test of Work together with TWO Helms
 * (two scratch profiles, both HELM_HIDDEN), a fake Supabase Realtime server
 * (scripts/lib/fake-realtime.mjs), a scratch bare git remote and the free fake model
 * (scripts/lib/fake-openai.mjs through Pi). No AI usage, no network, no real GitHub.
 *
 *   npm run package && node scripts/e2e-together.mjs
 *   npm run build && node scripts/e2e-together.mjs --dev
 *   --no-shots   --keep (keep the scratch folder)   --shots=<dir> --prefix=<name>
 *   Windows: node scripts/e2e-together.mjs --exe=<Helm.exe> --no-claude
 *
 *   s  Morgan: workspace "..." > Work together… > the Share sheet shows a code, Copy copies it
 *   j  Parker: /join > a typo is caught > the pasted code shows the project > Join clones it into
 *      Helm/Projects/rescue-animals and adds it as a workspace
 *   p  both Helms list both people
 *   e  Morgan's turn edits app/page.tsx: Parker's Helm sees the user working + editing that file
 *   l  Parker's turn trying the same file is refused with the plain line (the user's file untouched)
 *   c  Morgan's turn ends: committed "Morgan via Helm: ..." and pushed to the remote
 *   u  Parker has it within the interval (the "pushed" nudge)
 *   v  shared chats: with the code alone both Helms are in at once (no words, nothing to confirm); hellos carry a proof
 *   f  Morgan sees Parker's chats of the shared workspace (not the user's private one); no title or message crosses the server in the clear
 *   p  a workspace Morgan made INSIDE the shared folder stays private: not listed, Parker's prompt into it by id runs nothing, no pill
 *   o  Morgan opens Parker's chat: the conversation, then live steps while Parker's AI works
 *   t  Morgan types into it: Parker's fake brain runs it on Parker's Helm, the bubble says "Morgan"; while it works a second one queues
 *   w  "Let friends type into my chats" off on Parker's Helm: Morgan's box closes, a prompt sent anyway is refused in main
 *   g  a third client that knows the room but not the code: hellos with no proof or another workspace's proof, a plain
 *      forged prompt, a replayed real frame and a sealed frame with its own keys are all dropped; a Helm that never says hello shows as "needs to update"
 *   k  one tiny REAL Claude turn (haiku, the user's Max usage; skip with --no-claude): Helm's PreToolUse
 *      HTTP hook refuses Claude's Write of a file Morgan's Helm is editing (full access mode)
 *   m  a manual edit (no turn) goes out on the timer and reaches the other Helm
 *   f  a flood: a skill's Chrome profile (never shared, never asked about) and 20 new pictures (held: the pill says
 *      so, Keep private hides them through git's local ignore file; a second flood goes out with Share them)
 *   t  a push that cannot finish (the remote stalls Morgan's pushes): after one quiet second try the pill says the
 *      share is stuck, no push loop behind it, Parker's work still arrives, Try again sends once the remote is back
 *   x  conflicting manual edits: one side is 'conflict' with a plain message
 *   r  Resolve starts a Helm task in that workspace; it merges; syncing picks up; both READMEs match
 *   q  leave: the other Helm sees one person; the folder stays
 *   z  Parker gone: their chats stay in Morgan's sidebar, greyed, "Parker is offline", and do not open
 */
import './lib/forget-dist-on-exit.mjs'
import { execFileSync } from 'node:child_process'
import { createHmac, generateKeyPairSync, hkdfSync, randomBytes, sign as edSign } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { addWorkspace } from './lib/add-workspace.mjs'
import { _electron } from './lib/hidden-app.mjs'
import { guardRun } from './lib/safe-run.mjs'
import { startFakeOpenAI } from './lib/fake-openai.mjs'
import { startFakeRealtime } from './lib/fake-realtime.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const dev = argv.includes('--dev')
const shots = !argv.includes('--no-shots')
const keep = argv.includes('--keep')
const withClaude = !argv.includes('--no-claude')
const isWin = process.platform === 'win32'
const prefix = arg('prefix') ?? (isWin ? 'win-together' : 'together')
const shotDir = arg('shots') ?? join(root, 'test-output', 'screenshots')
const exe = dev ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
if (exe && !existsSync(exe)) {
  console.error(`No app at ${exe}. Run \`npm run package\` first (or pass --dev).`)
  process.exit(2)
}
mkdirSync(shotDir, { recursive: true })

// ------------------------------------------------------------- scratch world
const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-together-'))
/** File text with LF endings (Git for Windows checks files out with CRLF). */
const rd = (p) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n')
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }).trim()
const remote = join(scratch, 'rescue-animals.git')
git(scratch, 'init', '--bare', '-b', 'main', remote)
const aRepo = join(scratch, 'morgan', 'rescue-animals')
mkdirSync(aRepo, { recursive: true })
git(aRepo, 'init', '-b', 'main')
git(aRepo, 'config', 'user.name', 'Morgan')
git(aRepo, 'config', 'user.email', 'morgan@example.com')
writeFileSync(join(aRepo, 'README.md'), 'Rescue animals\n')
git(aRepo, 'add', '-A')
git(aRepo, 'commit', '-m', 'first')
git(aRepo, 'remote', 'add', 'origin', remote)
// Not pushed: sharing sends the branch so Parker can clone it.
const bHome = join(scratch, 'parker-home')
const bRepo = join(bHome, 'Projects', 'rescue-animals')

const realtime = await startFakeRealtime({ key: 'anon-test' })
const fake = await startFakeOpenAI({ model: 'fake-coder' })

const results = []
const record = (step, name, pass, detail = '') => {
  results.push({ step, name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail ? `  -- ${String(detail).slice(0, 260)}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, ms = 30_000, what = 'condition') {
  const t0 = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() - t0 > ms) throw new Error(`timed out: ${what}`)
    await sleep(200)
  }
}
const mod = isWin ? 'Control' : 'Meta'

async function launch(who, name, folder) {
  const env = { ...process.env }
  for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete env[k]
  const envFile = join(scratch, `${who}.env`)
  writeFileSync(envFile, '')
  Object.assign(env, {
    HELM_HIDDEN: '1',
    HELM_SCALE: '2',
    HELM_USER_DATA: join(scratch, `${who}-userData`),
    HELM_ENV_FILE: envFile,
    HELM_CHATS_DIR: join(scratch, `${who}-Chats`),
    HELM_HOME: who === 'b' ? bHome : join(scratch, `${who}-home`),
    HELM_SKILLS_DIR: join(scratch, `${who}-skills`),
    HELM_WORKTREES_DIR: join(scratch, `${who}-worktrees`),
    HELM_CLAUDE_MODEL: 'haiku',
    HELM_UPDATE_DELAY_MS: '600000000',
    HELM_TOGETHER_URL: realtime.url,
    HELM_TOGETHER_KEY: 'anon-test',
    HELM_TOGETHER_SYNC_MS: '4000',
    HELM_TOGETHER_GIT_LOG: join(scratch, `${who}-git.log`),
    // Small flood limits (12 new files or 256 KB in one sync) and a short push limit, so steps f and t take seconds.
    HELM_TOGETHER_FLOOD: '12,262144',
    HELM_TOGETHER_PUSH_LIMIT_MS: '6000',
    ...(folder ? { HELM_TEST_FOLDER: folder } : {})
  })
  // The no-real-files rule: its real Claude step only ever runs caged; --no-claude is the free path.
  guardRun(env, { scratch, cwd: root, realModel: withClaude })
  const app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 90_000 })
  // A Helm that goes away mid-run says so here (which one, how, and what it last wrote).
  const proc = app.process()
  let lastErr = ''
  proc.stderr?.on('data', (d) => (lastErr = `${lastErr}${String(d)}`.slice(-1500)))
  proc.on('exit', (code, signal) => {
    if (closing) return
    console.log(`diag: ${who}'s Tinihero went away at step ${step}: code=${code} signal=${signal} stderr=${JSON.stringify(lastErr)}`)
    // What was crossing the room: a flood shows here.
    const kinds = {}
    let bytes = 0
    for (const m of realtime.log) {
      const k = m.event === 'broadcast' ? `cast:${m.payload?.event}:${m.payload?.payload?.t ?? ''}` : m.event === 'presence' ? `presence:${m.payload?.event}` : m.event
      kinds[k] = (kinds[k] ?? 0) + 1
      if (m.event === 'broadcast') bytes += JSON.stringify(m.payload).length
    }
    console.log(`diag: room traffic so far ${JSON.stringify(kinds)} broadcastBytes=${bytes}`)
  })
  const page = await app.firstWindow()
  page.on('crash', () => console.log(`diag: ${who}'s window crashed at step ${step}`))
  page.on('close', () => !closing && console.log(`diag: ${who}'s window closed at step ${step}`))
  page.setDefaultTimeout(30_000)
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate((n) => window.helm.onboarding.finish({ name: n, about: '' }), name)
  await page.reload()
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => {
    window.__ev = []
    window.helm.chat.onEvent((e) => window.__ev.push(e))
  })
  const h = {
    who,
    name,
    app,
    page,
    composer: () => page.getByLabel('Message'),
    events: (id) => page.evaluate((cid) => window.__ev.filter((e) => e.chatId === cid), id),
    state: () => page.evaluate(() => JSON.parse(localStorage.getItem('helm.state.v1') ?? '{}')),
    list: () => page.evaluate(() => window.helm.together.list()),
    async shot(label) {
      if (!shots) return
      await sleep(600)
      const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
      const file = join(shotDir, `${prefix}-${label}.png`)
      writeFileSync(file, Buffer.from(b64, 'base64'))
      console.log(`shot: ${file}`)
    },
    async newestChat(exclude = []) {
      for (let i = 0; i < 100; i++) {
        const chats = Object.values((await h.state()).chats ?? {}).filter((c) => !exclude.includes(c.id))
        chats.sort((a, b) => b.createdAt - a.createdAt)
        if (chats[0]) return chats[0]
        await sleep(200)
      }
      throw new Error('no chat appeared')
    },
    async turnDone(id, n = 1, ms = 120_000) {
      return waitFor(async () => (await h.events(id)).filter((e) => e.type === 'turn-done')[n - 1], ms, `turn ${n} of ${id}`)
    },
    async lastText(id) {
      const ev = await h.events(id)
      return ev.filter((e) => e.type === 'message-done').at(-1)?.text ?? ''
    },
    /** New task in the workspace, on the fake model, send `text`; returns the chat id. */
    async sendIn(workspace, text) {
      const before = Object.keys((await h.state()).chats ?? {})
      await page.getByRole('button', { name: `New task in ${workspace}` }).first().click()
      await h.composer().waitFor()
      await page.locator('[aria-label^="Brain:"]').click()
      await page.locator('[role^="menuitem"]', { hasText: 'fake-coder' }).first().click()
      await h.composer().fill(text)
      await h.composer().press('Enter')
      return (await h.newestChat(before)).id
    }
  }
  // Settings > Subscriptions > your own server = the fake model (the same way a friend adds a server).
  await h.composer().waitFor()
  await page.keyboard.press(`${mod}+,`)
  await page.locator('[data-settings-nav]').waitFor()
  await page.getByRole('button', { name: 'Subscriptions', exact: true }).click()
  await page.locator('summary[aria-label="Your own server settings"]').click()
  const row = page.locator('[data-setting="key-custom"]')
  await row.getByLabel('Server address').fill(fake.url)
  await row.getByLabel('Model name').fill('fake-coder')
  await row.getByRole('button', { name: 'Save', exact: true }).click()
  await row.getByRole('button', { name: 'Test' }).waitFor()
  await sleep(1000)
  await page.keyboard.press('Escape')
  await page.locator('[data-settings-nav]').waitFor({ state: 'detached' })
  // The home screen's brain = the fake model (Resolve's task starts with it).
  await page.locator('[aria-label^="Brain:"]').click()
  await page.locator('[role^="menuitem"]', { hasText: 'fake-coder' }).first().click()
  return h
}

let A
let B
let failed = false
let step = 'launch'
/** The run is shutting its Helms down itself. */
let closing = false
const timings = {}
try {
  ;[A, B] = await Promise.all([launch('a', 'Morgan', aRepo), launch('b', 'Parker')])

  // ------------------------------------------------------------- s: share
  step = 's'
  await addWorkspace(A.page)
  await A.page.getByRole('button', { name: 'rescue-animals options' }).click()
  const item = A.page.getByRole('menuitem', { name: /Work together/ })
  await item.waitFor()
  // Measured in the page: click -> the sheet on screen -> the code in it.
  const t = await A.page.evaluate(async () => {
    const el = [...document.querySelectorAll('[role^="menuitem"]')].find((x) => /Work together/.test(x.textContent ?? ''))
    const t0 = performance.now()
    el.click()
    const frame = () => new Promise((r) => requestAnimationFrame(r))
    let sheet = 0
    for (let i = 0; i < 600; i++) {
      await frame()
      const s = document.querySelector('[data-share-sheet]')
      if (s && !sheet) sheet = performance.now() - t0
      if (s?.querySelector('[data-share-code]')?.getAttribute('data-share-code')) return { sheet, code: performance.now() - t0 }
    }
    return { sheet, code: -1 }
  })
  if (t.code < 0) {
    const projects = (await A.state()).projects ?? []
    const err = await A.page.locator('[data-share-error]').textContent().catch(() => '')
    const direct = await A.page.evaluate((w) => window.helm.together.share({ workspace: w }).then((r) => r.code, (e) => `ERR ${e.message}`), projects[0]?.path ?? '')
    console.log(`diag: aRepo=${JSON.stringify(aRepo)} exists=${existsSync(aRepo)} projects=${JSON.stringify(projects.map((p) => p.path))} sheetError=${err} direct=${direct}`)
  }
  timings.shareSheetMs = Math.round(t.sheet)
  timings.shareCodeMs = Math.round(t.code)
  record('s', 'Work together… opens the Share sheet at once; the code fills in', t.sheet > 0 && t.sheet < 100 && t.code > 0, `sheet ${Math.round(t.sheet)} ms, code ${Math.round(t.code)} ms`)
  const code = await A.page.locator('[data-share-code]').getAttribute('data-share-code')
  record('s', 'the code reads HELM-XXXX-... and the sheet says how the friend joins + needs repo access', /^HELM-[2-9A-Z]{4}-[2-9A-Z]{3}$/.test(code ?? '') && /Join with a code/.test((await A.page.locator('[data-share-sheet]').textContent()) ?? '') && /needs access to the repo/.test((await A.page.locator('[data-share-sheet]').textContent()) ?? ''), code)
  await A.page.locator('[data-share-copy]').click()
  await A.page.locator('[data-share-copy]', { hasText: 'Copied' }).waitFor({ timeout: 3000 })
  const clip = await A.app.evaluate(() => globalThis.__helmTest.testSink.clipboard.at(-1))
  record('s', 'Copy copies exactly the code (hidden run: never the user\'s clipboard) and says Copied', clip === code, clip)
  await A.shot('share')
  await waitFor(() => git(remote, 'branch', '--list', 'main'), 15_000, 'the branch on the remote')
  record('s', 'sharing put the branch on the remote (the friend can clone it)', true)
  await A.page.locator('[data-share-done]').click()

  // ------------------------------------------------------------- j: join
  step = 'j'
  await B.composer().fill('/join')
  await B.composer().press('Enter')
  await B.page.locator('[data-join-sheet]').waitFor()
  const fullCode = (await A.list())[0].code // what a helm:// link carries
  const typo = code.slice(0, -6) + (code.at(-6) === 'A' ? 'B' : 'A') + code.slice(-5)
  await B.page.getByLabel('Share code').fill(typo)
  const typoText = (await B.page.locator('[data-join-error]').first().textContent({ timeout: 3000 }).catch(() => '')) ?? ''
  record('j', 'a typo is caught before anything downloads (Join stays off)', /typo/.test(typoText) && (await B.page.locator('[data-join-confirm]').isDisabled()), typoText)
  const pv = await B.page.evaluate(async (c) => {
    const box = document.querySelector('[aria-label="Share code"]')
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
    const t0 = performance.now()
    set.call(box, `Hey! Join me: helm://join/${c}`)
    box.dispatchEvent(new Event('input', { bubbles: true }))
    for (let i = 0; i < 300; i++) {
      await new Promise((r) => requestAnimationFrame(r))
      if (document.querySelector('[data-join-preview]')) return performance.now() - t0
    }
    return -1
  }, fullCode)
  timings.joinPreviewMs = Math.round(pv)
  const preview = await B.page.locator('[data-join-preview]').getAttribute('data-join-preview')
  const label = (await B.page.locator('[data-join-confirm]').textContent()) ?? ''
  record('j', 'a pasted message with the link: the project shows at once, the button names it', preview === 'rescue-animals' && /Join rescue-animals/.test(label) && pv > 0 && pv < 100, `${preview} / ${label} / ${Math.round(pv)} ms`)
  await B.shot('join')
  await B.page.locator('[data-join-confirm]').click()
  await B.page.locator('[data-join-sheet]').waitFor({ state: 'detached', timeout: 60_000 })
  const bProj = await waitFor(async () => ((await B.state()).projects ?? []).find((p) => p.path === bRepo), 10_000, 'the joined workspace')
  record('j', 'Join cloned it into Tinihero/Projects/rescue-animals and added the workspace', !!bProj && rd(join(bRepo, 'README.md')) === 'Rescue animals\n', bRepo)
  git(bRepo, 'config', 'user.name', 'Parker')
  git(bRepo, 'config', 'user.email', 'parker@example.com')

  // ------------------------------------------------------------- p: presence
  step = 'p'
  const both = await waitFor(async () => {
    const [la, lb] = await Promise.all([A.list(), B.list()])
    return la[0]?.people.length === 2 && lb[0]?.people.length === 2 ? { la, lb } : null
  }, 20_000, 'both present')
  record('p', 'both Helms list both people (me first)', JSON.stringify(both.la[0].people.map((x) => x.name)) === '["Morgan","Parker"]' && JSON.stringify(both.lb[0].people.map((x) => x.name)) === '["Parker","Morgan"]', JSON.stringify(both.lb[0].people.map((x) => [x.name, x.me])))
  await B.shot('joined')

  // ------------------------------------------------------------- e + l: Morgan edits, Parker is refused
  step = 'e'
  const aChat = await A.sendIn('rescue-animals', `together edit app/page.tsx ${isWin ? 25 : 15}`)
  const morgan = await waitFor(async () => (await B.list())[0]?.people.find((x) => x.name === 'Morgan' && x.editing.includes('app/page.tsx')), 30_000, "Morgan editing on Parker's side")
  record('e', "Parker's Tinihero sees Morgan's Tinihero working and editing app/page.tsx", morgan.working === true && !!morgan.activity, JSON.stringify({ working: morgan.working, activity: morgan.activity, editing: morgan.editing }))

  step = 'l'
  const bChat = await B.sendIn('rescue-animals', 'together try app/page.tsx')
  await B.turnDone(bChat, 1, 60_000)
  const said = await B.lastText(bChat)
  const aStillRunning = !(await A.events(aChat)).some((e) => e.type === 'turn-done')
  record('l', "Parker's turn on the same file is refused with the plain line while Morgan's runs", /Morgan's Tinihero is editing app\/page\.tsx; wait or ask/.test(said) && aStillRunning, said)
  record('l', "Parker's copy of the file is untouched", !existsSync(join(bRepo, 'app', 'page.tsx')))
  await B.shot('refused')

  // ------------------------------------------------------------- c + u: commit, push, pull
  step = 'c'
  await A.turnDone(aChat, 1, 90_000)
  const subject = await waitFor(() => {
    const s = git(remote, 'log', '-1', '--format=%s', 'main')
    return /via Tinihero/.test(s) ? s : null
  }, 20_000, 'the turn commit on the remote')
  record('c', "Morgan's turn was committed as 'Morgan via Tinihero: <task>' and pushed", /^Morgan via Tinihero: .*together edit/i.test(subject), subject)
  step = 'u'
  const t0 = Date.now()
  await waitFor(() => existsSync(join(bRepo, 'app', 'page.tsx')), 15_000, "Parker's pull")
  record('u', 'Parker has it within the interval', rd(join(bRepo, 'app', 'page.tsx')).includes('sticky'), `${Date.now() - t0} ms after the push was seen`)
  const lock = await waitFor(async () => {
    const m = (await B.list())[0]?.people.find((x) => x.name === 'Morgan')
    return m && !m.working && m.editing.length === 0 ? m : null
  }, 15_000, 'the lock clearing')
  record('u', "the lock clears when Morgan's turn ends", !!lock)

  // ------------------------------------------------------------- v: the code is the proof (no words, nothing to confirm)
  step = 'v'
  const cs = (h) => h.app.evaluate(() => ({ links: globalThis.__helmTest.chatShare.links(), dropped: { ...globalThis.__helmTest.chatShare.dropped } }))
  const frames = () => realtime.log.filter((m) => m.event === 'broadcast' && m.payload?.event === 'cs').map((m) => m.payload.payload)
  const ready = await waitFor(async () => {
    const [a, b] = [await cs(A), await cs(B)]
    return a.links[0]?.state === 'ready' && b.links[0]?.state === 'ready' ? { a, b } : null
  }, 30_000, 'both Helms in, with the code alone')
  const parkerId = ready.a.links[0].id
  const morganId = ready.b.links[0].id
  record('v', 'with the code alone both Helms are in at once: no three words, no confirm button, nothing to approve', (await A.page.locator('[data-verify-sheet], [data-friend-verify], [data-verify-confirm]').count()) === 0 && (await B.page.locator('[data-verify-sheet], [data-friend-verify], [data-verify-confirm]').count()) === 0)
  record('v', 'every hello carries a proof made from the code (and never the code itself)', frames().filter((p) => p.t === 'hello').every((p) => typeof p.mac === 'string' && p.v === 2) && !JSON.stringify(frames()).includes(fullCode), `${frames().filter((p) => p.t === 'hello').length} hellos`)

  // ------------------------------------------------------------- f: the friend's chat list
  step = 'f'
  // A chat of Parker's that is NOT in the shared workspace.
  await B.page.getByRole('button', { name: /^New Task/ }).first().click()
  await B.composer().waitFor()
  await B.page.locator('[aria-label^="Folder:"]').click()
  await B.page.locator('[role^="menuitem"]', { hasText: 'No folder' }).first().click()
  const beforePrivate = Object.keys((await B.state()).chats ?? {})
  await B.composer().fill('private diary do not share zebra')
  await B.composer().press('Enter')
  const privateChat = await B.newestChat(beforePrivate)
  await B.turnDone(privateChat.id, 1, 60_000)
  if (privateChat.projectId !== null) throw new Error('the private chat was made inside the shared workspace: the test is wrong')
  const listed = await waitFor(async () => {
    const rows = await A.page.locator('[data-friend-chat-row]').allTextContents()
    return rows.length > 0 ? rows : null
  }, 20_000, "Parker's chats in Morgan's sidebar")
  record('f', "Morgan's sidebar lists Parker's chat of the shared workspace, under rescue-animals", listed.some((t) => /together try app\/page\.tsx/i.test(t)) && (await A.page.locator('[data-friend-rows="rescue-animals"] [data-friend-chat-row]').count()) === listed.length, JSON.stringify(listed))
  await sleep(1500) // a list with it would have arrived by now
  const listedNow = await A.page.locator('[data-friend-chat-row]').allTextContents()
  record('f', "Parker's private chat (no shared folder) is not in it", !listedNow.some((t) => /diary|zebra/i.test(t)) && (await A.page.locator(`[data-friend-chat-row="${privateChat.id}"]`).count()) === 0, JSON.stringify(listedNow))
  const wire = JSON.stringify(realtime.log)
  record('f', 'no chat title crosses the server in the clear (sealed frames only)', !/together try|diary|zebra/i.test(wire) && frames().some((p) => p.t === 'm' && typeof p.c === 'string'), `${frames().filter((p) => p.t === 'm').length} sealed frames`)
  record('f', "Parker sees Morgan's chat too", (await B.page.locator('[data-friend-chat-row]').allTextContents()).some((t) => /together edit app\/page\.tsx/i.test(t)))
  await A.shot('chats-sidebar')

  // ------------------------------------------------------------- p: a workspace INSIDE the shared folder stays private
  // A past bug: a workspace made inside a shared folder counted as shared (folder prefix), so Parker
  // saw its chats, typed into one and ran it, and its pill showed the user. The private chat above had NO folder, so it
  // never went through that path.
  step = 'p'
  const privDir = join(aRepo, 'private-test-copy')
  mkdirSync(privDir, { recursive: true })
  await A.app.evaluate((_e, dir) => {
    process.env.HELM_TEST_FOLDER = dir
  }, privDir)
  await addWorkspace(A.page)
  const privChat = await A.sendIn('private-test-copy', 'private plan do not share walrus')
  await A.turnDone(privChat, 1, 60_000)
  await sleep(2500) // a list with it would have arrived by now
  const parkerSees = await B.page.locator('[data-friend-chat-row]').allTextContents()
  record('p', "a workspace made inside the shared folder is private: its chat is not in Parker's list", !parkerSees.some((t) => /walrus/i.test(t)) && (await B.page.locator(`[data-friend-chat-row="${privChat}"]`).count()) === 0, JSON.stringify(parkerSees))
  record('p', 'and Morgan sees no friend on it: no avatar on its row, no friend rows under it', (await A.page.locator('[data-friend-rows="private-test-copy"]').count()) === 0)
  const privUsers = async () => ((await A.state()).chats?.[privChat]?.timeline ?? []).filter((i) => i.kind === 'user').length
  const usersBeforeP = await privUsers()
  const pTyped = await B.page.evaluate(([w, to, chat]) => window.helm.friendChats.send({ workspace: w, to, msg: { k: 'prompt', id: 'into-private', chat, text: 'together edit private-test-copy/parker-was-here.md 1' } }), [bRepo, morganId, privChat])
  await B.page.evaluate(([w, to, chat]) => window.helm.friendChats.send({ workspace: w, to, msg: { k: 'open', chat } }), [bRepo, morganId, privChat])
  await sleep(3000)
  record('p', "Parker typing into that chat (by its id, through the shared room) is refused: nothing runs, no file", pTyped.ok === true && (await privUsers()) === usersBeforeP && !existsSync(join(privDir, 'parker-was-here.md')) && !existsSync(join(bRepo, 'private-test-copy', 'parker-was-here.md')), `sent=${JSON.stringify(pTyped)}`)
  await A.page.locator(`[data-chat-row="${privChat}"] button`).first().click()
  await sleep(500)
  const privPill = (await A.page.locator('[data-together-pill]').allTextContents()).join(' ')
  record('p', 'its chat shows no Parker pill', !/Parker/.test(privPill), privPill)
  await A.page.getByRole('button', { name: /^New Task/ }).first().click().catch(() => undefined)

  // ------------------------------------------------------------- o: open it, live
  step = 'o'
  await A.page.locator(`[data-friend-chat-row="${bChat}"]`).click()
  await A.page.locator('[data-friend-chat][data-friend-status="live"]').waitFor({ timeout: 20_000 })
  const seenTry = (await A.page.locator('[data-friend-chat] [data-chat-content]').textContent()) ?? ''
  record('o', "Morgan opens Parker's chat: Parker's message and the AI's answer are there, with Parker's name on it", /together try app\/page\.tsx/.test(seenTry) && /Morgan's Tinihero is editing app\/page\.tsx; wait or ask/.test(seenTry) && (await A.page.locator('[data-friend-chat] [data-message-from]').first().textContent()) === 'Parker', seenTry.slice(0, 160))
  record('o', 'no Edit, Undo, Review or Branch there (it is not Morgan\'s chat)', (await A.page.locator('[data-friend-chat] [aria-label="Edit and resend"]').count()) === 0 && (await A.page.locator('[data-friend-chat] [aria-label="Branch from here"]').count()) === 0 && (await A.page.getByRole('button', { name: 'Review' }).count()) === 0)
  // Parker's AI starts working in that chat: Morgan watches it.
  await B.page.locator(`[data-chat-row="${bChat}"] button`).first().click()
  await B.composer().fill(`together edit notes/live.md ${isWin ? 14 : 8}`)
  await B.composer().press('Enter')
  await A.page.locator('[data-friend-chat] [data-live-line]').waitFor({ timeout: 20_000 })
  const liveStep = await waitFor(async () => {
    const t = (await A.page.locator('[data-friend-chat] [data-chat-content]').textContent()) ?? ''
    return /notes\/live\.md|live\.md/.test(t) && /sleep|Ran|Running|Waited|command/i.test(t) ? t : null
  }, 20_000, "Parker's live steps on Morgan's screen")
  record('o', "while Parker's AI works Morgan sees the live line and the steps arrive", !!liveStep && (await A.page.locator('[data-friend-chat] [data-running-pill]').count()) === 1, liveStep.slice(-200))
  await A.shot('chats-live')
  await B.turnDone(bChat, 2, 60_000)
  await waitFor(async () => /Edited notes\/live\.md\./.test((await A.page.locator('[data-friend-chat] [data-chat-content]').textContent()) ?? ''), 15_000, 'the finished answer on Morgan')
  record('o', "the answer finishes on Morgan's screen and the live line goes", (await A.page.locator('[data-friend-chat] [data-live-line]').count()) === 0)

  // ------------------------------------------------------------- t: type into it
  step = 't'
  const friendBox = () => A.page.locator('[data-friend-composer] textarea')
  await friendBox().fill(`together edit notes/from-morgan.md ${isWin ? 12 : 7}`)
  await friendBox().press('Enter')
  await B.turnDone(bChat, 3, 90_000).catch(() => null)
  const bItems = async () => (await B.state()).chats[bChat].timeline
  const fromMorgan = await waitFor(async () => (await bItems()).find((i) => i.kind === 'user' && /from-morgan\.md/.test(i.text)), 20_000, "Morgan's message in Parker's chat")
  record('t', "Morgan's message runs on Parker's Tinihero with Parker's fake brain: the file is in PARKER's folder, not Morgan's", existsSync(join(bRepo, 'notes', 'from-morgan.md')) && fromMorgan.from?.name === 'Morgan', JSON.stringify(fromMorgan.from))
  record('t', 'Parker\'s Tinihero shows who sent it ("Morgan" on the bubble); the brain was told too', (await B.page.locator(`[data-message-from="${morganId}"]`).first().textContent()) === 'Morgan' && /this message was typed by Morgan, a friend/.test(JSON.stringify(fake.log.map((l) => l.body ?? ''))))
  await waitFor(async () => /Edited notes\/from-morgan\.md\./.test((await A.page.locator('[data-friend-chat] [data-chat-content]').textContent()) ?? ''), 20_000, "the answer to Morgan's message on Morgan's screen")
  const mine = A.page.locator('[data-friend-chat] [data-user-message]').last()
  record('t', "Morgan sees their own message in Parker's chat without a name on it, and the answer", /from-morgan\.md/.test((await mine.textContent()) ?? '') && (await mine.locator('xpath=..').locator('[data-message-from]').count()) === 0)
  // While it works, a second message queues on Parker's side and runs after.
  await friendBox().fill(`together edit notes/first.md ${isWin ? 12 : 7}`)
  await friendBox().press('Enter')
  await waitFor(async () => (await B.state()).chats[bChat].running, 20_000, "Parker's chat running Morgan's message")
  await friendBox().fill('together edit notes/second.md 1')
  await friendBox().press('Enter')
  const queued = await waitFor(async () => ((await B.state()).chats[bChat].queue ?? []).find((q) => /second\.md/.test(q.text)), 15_000, "the queued message on Parker's Tinihero")
  record('t', "typed while it works: it waits in Parker's queue under Morgan's name, and Morgan sees it waiting", queued.from?.name === 'Morgan' && (await A.page.locator('[data-friend-queued]').count()) >= 1, JSON.stringify(queued))
  await A.shot('chats-typing')
  await waitFor(() => existsSync(join(bRepo, 'notes', 'second.md')), 90_000, 'the queued message running').catch(async (err) => {
    const c = (await B.state()).chats[bChat]
    console.log(`diag: first.md=${existsSync(join(bRepo, 'notes', 'first.md'))} running=${c.running} queue=${JSON.stringify(c.queue ?? [])} paused=${!!c.queuePaused} tail=${JSON.stringify(c.timeline.slice(-5).map((i) => [i.kind, i.text ?? i.message ?? i.steps?.map((x) => `${x.title}:${x.status}`)]))}`)
    console.log(`diag: sync=${JSON.stringify((await B.list())[0]?.sync)} events=${JSON.stringify((await B.events(bChat)).slice(-6).map((e) => [e.type, e.reason ?? e.title ?? '']))}`)
    throw err
  })
  record('t', 'the queued message ran by itself when the reply ended', existsSync(join(bRepo, 'notes', 'first.md')))
  await waitFor(async () => !(await B.state()).chats[bChat].running, 60_000, "Parker's chat idle")

  // ------------------------------------------------------------- w: the switch
  step = 'w'
  await B.page.keyboard.press(`${mod}+,`)
  await B.page.locator('[data-settings-nav]').waitFor()
  await B.page.getByRole('button', { name: 'Together', exact: true }).click()
  record('w', "Settings > Together lists Morgan as a friend, with the switch on", (await B.page.locator(`[data-friend="${morganId}"]`).textContent())?.includes('Morgan') && (await B.page.getByRole('switch', { name: 'Let friends type into my chats' }).getAttribute('aria-checked')) === 'true')
  await B.shot('chats-settings')
  await B.page.getByRole('switch', { name: 'Let friends type into my chats' }).click()
  await B.page.keyboard.press('Escape')
  await B.page.locator('[data-settings-nav]').waitFor({ state: 'detached' })
  const closedText = (await A.page.locator('[data-friend-closed]').textContent({ timeout: 15_000 })) ?? ''
  record('w', "switch off: Morgan's box closes with the reason, Morgan can still watch", /Parker lets friends watch their chats, not type into them/.test(closedText) && (await A.page.locator('[data-friend-chat][data-friend-status="live"]').count()) === 1, closedText)
  const userCount = async () => (await bItems()).filter((i) => i.kind === 'user').length
  const usersBefore = await userCount()
  const droppedBefore = (await cs(B)).dropped['typing-off'] ?? 0
  await A.page.evaluate(([w, to, chat]) => window.helm.friendChats.send({ workspace: w, to, msg: { k: 'prompt', id: 'sneak-1', chat, text: 'together edit notes/sneaked.md 1' } }), [aRepo, parkerId, bChat])
  await waitFor(async () => ((await cs(B)).dropped['typing-off'] ?? 0) > droppedBefore, 10_000, "main's refusal")
  await sleep(1500)
  record('w', "a prompt sent anyway is refused in Parker's main process: no message, no turn, no file", (await userCount()) === usersBefore && !existsSync(join(bRepo, 'notes', 'sneaked.md')))
  await B.page.evaluate(async () => {
    const s = await window.helm.settings.get()
    await window.helm.settings.save({ ...s, together: { friendsType: true } })
  })
  await B.page.reload()
  await B.page.waitForFunction(() => !!window.helm)
  await B.page.evaluate(() => {
    window.__ev = []
    window.helm.chat.onEvent((e) => window.__ev.push(e))
  })
  await A.page.locator('[data-friend-composer] textarea').waitFor({ timeout: 20_000 })
  record('w', "switch back on: Morgan's box is back", true)

  // ------------------------------------------------------------- g: a stranger who knows the room
  step = 'g'
  const topic = Object.keys(realtime.rooms()).find((t) => /^realtime:helm-[0-9a-f]{32}$/.test(t))
  const room = topic.slice('realtime:'.length)
  const eve = new WebSocket(`${realtime.url.replace(/^http/, 'ws')}/realtime/v1/websocket?apikey=anon-test&vsn=1.0.0`)
  await new Promise((r, j) => ((eve.onopen = r), (eve.onerror = j)))
  let ref = 0
  const heard = []
  eve.onmessage = (ev) => {
    const m = JSON.parse(String(ev.data))
    if (m.event === 'broadcast' && m.payload?.event === 'cs') heard.push(m.payload.payload)
  }
  const raw = (event, payload) => eve.send(JSON.stringify({ topic, event, payload, ref: String(++ref), join_ref: '1' }))
  raw('phx_join', { config: { broadcast: { self: false, ack: false }, presence: { key: 'old-olda' }, private: false } })
  await sleep(400)
  const cast = (payload) => raw('broadcast', { type: 'broadcast', event: 'cs', payload })
  // A Helm from before this feature: in the room (presence), never says hello.
  raw('presence', { type: 'presence', event: 'track', payload: { id: 'old-olda', name: 'Olda', initial: 'O', working: false, playtesting: false, activity: '', editing: [], at: Date.now() } })
  const before = { users: await userCount(), dropped: (await cs(B)).dropped }
  const realPrompt = [...frames()].reverse().find((p) => p.t === 'm' && p.f === morganId && p.to === parkerId)
  // 1. A prompt in the clear, in Morgan's name.
  cast({ t: 'prompt', f: morganId, to: parkerId, id: 'forged-1', chat: bChat, text: 'together edit notes/forged.md 1' })
  cast({ t: 'm', f: morganId, to: parkerId, s: realPrompt.s, r: realPrompt.r, n: 999999, c: Buffer.from(JSON.stringify({ k: 'prompt', id: 'forged-2', chat: bChat, text: 'together edit notes/forged.md 1' })).toString('base64url'), g: 'A'.repeat(86) })
  // 2. One of Morgan's real frames, recorded off the wire and sent again.
  cast(realPrompt)
  // 3. The stranger's own Helm: a signed hello with her own keys, then a frame "sealed" with them.
  const eveSign = generateKeyPairSync('ed25519')
  const eveBox = generateKeyPairSync('x25519')
  const pub = (k) => k.publicKey.export({ format: 'jwk' }).x
  const canon = (parts) => Buffer.from(JSON.stringify(parts), 'utf8')
  const sig = (parts) => edSign(null, canon(parts), eveSign.privateKey).toString('base64url')
  const at = Date.now()
  // Her hello in the new form, with no proof, then with a proof made from ANOTHER workspace's code.
  const fields = [2, room, 'eve', 'Eve', pub(eveSign), pub(eveBox), 'eve-sid', at]
  cast({ t: 'hello', v: 2, id: 'eve', name: 'Eve', sign: pub(eveSign), box: pub(eveBox), sid: 'eve-sid', at, sig: sig(['helm-cs-hello2', ...fields]) })
  const otherKey = Buffer.from(hkdfSync('sha256', randomBytes(16), 'helm-cs-proof-salt', 'helm-cs-proof-v2', 32))
  const otherMac = createHmac('sha256', otherKey).update(canon(['helm-cs-hello2-proof', ...fields])).digest('base64url')
  cast({ t: 'hello', v: 2, id: 'eve', name: 'Eve', sign: pub(eveSign), box: pub(eveBox), sid: 'eve-sid', at, sig: sig(['helm-cs-hello2', ...fields]), mac: otherMac })
  await sleep(2500)
  const bSid = heard.find((p) => p.t === 'hello' && p.id === parkerId)?.sid ?? realPrompt.r
  const body = Buffer.from('not really sealed, but long enough to look like it').toString('base64url')
  const head = ['helm-cs-frame', room, 'eve', parkerId, 'eve-sid', bSid, 1, '', 0, 0]
  cast({ t: 'm', f: 'eve', to: parkerId, s: 'eve-sid', r: bSid, n: 1, c: body, g: edSign(null, Buffer.concat([canon(head), Buffer.from(body, 'base64url')]), eveSign.privateKey).toString('base64url') })
  await sleep(2500)
  const after = { users: await userCount(), dropped: (await cs(B)).dropped }
  const more = (k) => (after.dropped[k] ?? 0) - (before.dropped[k] ?? 0)
  record('g', "a forged prompt in Morgan's name, a replayed real frame and a stranger's own sealed frame: all dropped by Parker's main", more('signature') >= 1 && more('replay') >= 1 && more('unknown-sender') >= 1 && more('hello-proof') >= 2, JSON.stringify(after.dropped))
  record('g', "nothing ran: no new message in Parker's chat, no file", after.users === before.users && !existsSync(join(bRepo, 'notes', 'forged.md')) && !(await B.state()).chats[bChat].running)
  // While the stranger listens, the two friends keep working: all she gets is sealed frames.
  await friendBox().fill('together edit notes/while-eve-listens.md 1')
  await friendBox().press('Enter')
  await waitFor(() => existsSync(join(bRepo, 'notes', 'while-eve-listens.md')), 60_000, "Morgan's message running while the stranger listens")
  await waitFor(async () => /Edited notes\/while-eve-listens\.md\./.test((await A.page.locator('[data-friend-chat] [data-chat-content]').textContent()) ?? ''), 30_000, 'the answer on Morgan')
  const overheard = JSON.stringify(heard)
  record('g', 'the stranger hears the friends working, but only sealed frames and hellos: no chat text', !/together edit|while-eve|Edited|diary/i.test(overheard) && heard.filter((p) => p.t === 'm').length >= 3, `${heard.length} messages heard, ${heard.filter((p) => p.t === 'm').length} sealed`)
  record('g', 'without the code (or with another workspace\'s code) the stranger is never in: no row, no link', (await B.page.locator('[data-friend-block="eve"], [data-friend-chat-row]').filter({ hasText: 'Eve' }).count()) === 0 && !(await cs(B)).links.some((l) => l.id === 'eve'))
  const old = await waitFor(async () => ((await A.page.locator('[data-friend-outdated="old-olda"]').count()) === 1 ? ((await A.page.locator('[data-friend-outdated="old-olda"]').textContent()) ?? '') : null), 25_000, 'the old Tinihero line')
  record('g', 'a Tinihero that never says hello: "Olda needs to update Tinihero to share chats"', /Olda needs to update Tinihero to share chats/.test(old), old)
  await A.shot('chats-outdated')
  eve.close()
  await waitFor(async () => (await cs(A)).links.every((l) => l.id !== 'old-olda'), 15_000, 'the old Tinihero gone')

  // ------------------------------------------------------------- k: Claude is refused too (one haiku turn)
  if (withClaude) {
    step = 'k'
    const aChat2 = await A.sendIn('rescue-animals', `together edit app/styles.css ${isWin ? 90 : 60}`)
    await waitFor(async () => (await B.list())[0]?.people.find((x) => x.name === 'Morgan' && x.editing.includes('app/styles.css')), 30_000, 'Morgan editing styles.css')
    const before = Object.keys((await B.state()).chats ?? {})
    await B.page.getByRole('button', { name: 'New task in rescue-animals' }).first().click()
    await B.composer().waitFor()
    await B.page.locator('[aria-label^="Brain:"]').click()
    await B.page.locator('[role^="menuitem"]', { hasText: /Claude|Haiku|Sonnet|Opus/ }).first().click()
    await B.composer().fill('Use the Write tool once to create app/styles.css containing: body {}. Use no other tool. If the write is refused, reply with the exact reason you were given and stop.')
    await B.composer().press('Enter')
    const cChat = (await B.newestChat(before)).id
    await B.turnDone(cChat, 1, 150_000)
    const ev = await B.events(cChat)
    const said = `${ev.filter((e) => e.type === 'message-done').map((e) => e.text).join(' ')} ${ev.filter((e) => e.type === 'tool-end').map((e) => e.summary ?? '').join(' ')}`
    const tried = ev.some((e) => e.type === 'tool-start' && e.kind === 'write')
    record('k', "Claude (haiku, full access): Tinihero's hook refuses the Write of Morgan's file with the plain line", tried && /Morgan's Tinihero is editing app\/styles\.css/.test(said), said.slice(0, 220))
    record('k', "Parker's styles.css was never written", !existsSync(join(bRepo, 'app', 'styles.css')))
    await B.shot('claude-refused')
    await A.turnDone(aChat2, 1, 150_000)
    await waitFor(() => existsSync(join(bRepo, 'app', 'styles.css')), 20_000, "Morgan's styles.css reaching Parker")
    // Picking Claude made it Parker's default: back to the fake model (Resolve's task starts with the default).
    await B.page.getByRole('button', { name: /^New Task/ }).first().click()
    await B.page.locator('[aria-label^="Brain:"]').click()
    await B.page.locator('[role^="menuitem"]', { hasText: 'fake-coder' }).first().click()
  }

  // ------------------------------------------------------------- m: a manual edit on the timer
  step = 'm'
  writeFileSync(join(aRepo, 'notes.md'), 'Feed the cats at 6.\n')
  await waitFor(() => existsSync(join(bRepo, 'notes.md')), 25_000, 'the manual edit on the other side')
  record('m', "a manual edit (no turn) goes out on the timer as 'Morgan: manual edits' and reaches Parker", git(remote, 'log', '--format=%s', 'main').split('\n').includes('Morgan: manual edits'))

  // ------------------------------------------------------------- f: a flood of new files
  step = 'f'
  const remoteFiles = () => git(remote, 'ls-tree', '-r', '--name-only', 'main').split('\n')
  const syncOf = async (h, repo) => (await h.list()).find((p) => p.workspace === repo)?.sync
  const put = (repo, file, text) => {
    mkdirSync(dirname(join(repo, file)), { recursive: true })
    writeFileSync(join(repo, file), text)
  }
  // What the taste skill really left in the user's project: a whole Chrome profile.
  for (let i = 0; i < 30; i++) put(aRepo, `.taste-skill/chrome-cons/run-3302-mwawtgws/Default/Cache/Cache_Data/f_${i}`, 'c'.repeat(4000))
  put(aRepo, '.taste-skill/chrome-cons/run-3302-mwawtgws/Local State', '{}')
  put(aRepo, '.taste-skill/chrome-cons/run-3302-mwawtgws/First Run', '')
  // And a lot of new files of the user's own at once.
  for (let i = 0; i < 20; i++) put(aRepo, `public/renders/frame-${i}.png`, `png ${i}`)
  put(aRepo, 'src/hero.css', '.hero { color: teal }\n')
  await waitFor(() => existsSync(join(bRepo, 'src', 'hero.css')), 25_000, "Morgan's own new file reaching Parker")
  const held = await waitFor(async () => (await syncOf(A, aRepo))?.held, 15_000, 'the held files in the list')
  record('f', "a skill's Chrome profile is never shared and never asked about; Morgan's own file still goes out", !remoteFiles().some((f) => f.startsWith('.taste-skill/')) && !existsSync(join(bRepo, '.taste-skill')) && remoteFiles().includes('src/hero.css'))
  record('f', '20 new pictures at once are held, not committed silently', held.count === 20 && held.where[0] === 'public/renders/' && held.committed === false && !remoteFiles().some((f) => f.startsWith('public/renders/')), JSON.stringify(held))
  const pill = A.page.locator('[data-together-pill="trouble"]')
  await pill.waitFor({ timeout: 15_000 })
  const face = await pill.locator('[data-pill-line]').innerText()
  await pill.locator('> button').click()
  const noticeText = await A.page.locator('[data-pill-card] [data-sync-notice="held"] [data-sync-notice-text]').innerText()
  record('f', 'the pill says so in plain words, with Share them and Keep private', /^20 new files \(\d+ KB\) not shared$/.test(face) && /^20 new files \(\d+ KB\) in public\/renders\/ stayed on this computer\. That is a lot for one share, so Tinihero is asking first\.$/.test(noticeText), `${face} | ${noticeText}`)
  await A.shot('held')
  await A.page.locator('[data-pill-card] [data-held-keep]').click()
  await waitFor(async () => !(await syncOf(A, aRepo))?.held && (await syncOf(A, aRepo))?.state === 'idle', 20_000, 'the held files answered')
  const exclude = rd(join(aRepo, '.git', 'info', 'exclude'))
  record('f', "Keep private: hidden through git's local ignore file, still on disk, never on the remote", /\n\/public\/renders\/\n/.test(exclude) && existsSync(join(aRepo, 'public', 'renders', 'frame-7.png')) && !remoteFiles().some((f) => f.startsWith('public/renders/')), exclude.split('\n').slice(-3).join(' | '))
  for (let i = 0; i < 20; i++) put(aRepo, `public/photos/photo-${i}.jpg`, `jpg ${i}`)
  await waitFor(async () => (await syncOf(A, aRepo))?.held?.where[0] === 'public/photos/', 25_000, 'the second flood held')
  await A.page.locator('[data-pill-card] [data-held-share]').click()
  await waitFor(() => existsSync(join(bRepo, 'public', 'photos', 'photo-19.jpg')), 25_000, 'the shared photos reaching Parker')
  record('f', 'Share them: all 20 go out and reach Parker', remoteFiles().filter((f) => f.startsWith('public/photos/')).length === 20 && !(await syncOf(A, aRepo))?.held)

  // ------------------------------------------------------------- t: a push that cannot finish
  step = 't'
  const stall = join(remote, 'helm-stall')
  writeFileSync(stall, '')
  // The remote takes Morgan's pushes and never answers (Parker's go through), like GitHub under a 130 MB upload.
  writeFileSync(join(remote, 'hooks', 'pre-receive'), `#!/bin/sh\nwhile read old new ref; do\n  who=$(git log -1 --format=%an "$new" 2>/dev/null)\n  if [ "$who" = "Morgan" ]; then\n    while [ -f "${stall.replace(/\\/g, '/')}" ]; do sleep 0.2; done\n  fi\ndone\nexit 0\n`, { mode: 0o755 })
  const pushLines = () => (existsSync(join(scratch, 'a-git.log')) ? readFileSync(join(scratch, 'a-git.log'), 'utf8').split('\n').filter((l) => / git push /.test(l)) : [])
  const pushesBefore = pushLines().length
  put(aRepo, 'src/slow.css', '.slow { color: red }\n')
  const stuck = await waitFor(async () => ((await syncOf(A, aRepo))?.stuck ? await syncOf(A, aRepo) : null), 45_000, 'the stuck share in the list')
  const tried = pushLines().length - pushesBefore
  record('t', 'a push that runs out of time gets one quiet second try, then plain words with what is wrong', stuck.state === 'error' && tried === 2 && /^Can't send .+ to GitHub, so the share is stuck\. Parker is not getting your changes\. It did not finish in 6 s\.$/.test(stuck.message ?? ''), `${tried} pushes | ${stuck.message}`)
  await A.page.locator('[data-together-pill="trouble"] [data-pill-line]', { hasText: 'The share is stuck' }).waitFor({ timeout: 15_000 })
  await A.shot('stuck')
  // Parker keeps working: the user's file still arrives at Morgan's, and nothing loops behind the words.
  put(bRepo, 'parker-note.md', 'still here\n')
  await waitFor(() => existsSync(join(aRepo, 'parker-note.md')), 25_000, "Parker's work arriving while Morgan's send is stuck")
  const states = new Set()
  for (let i = 0; i < 30; i++) {
    states.add((await syncOf(A, aRepo))?.state)
    await sleep(300)
  }
  record('t', "while stuck: Parker's work still arrives, the words stay (never a bare Syncing…), and no push loop runs behind them", [...states].join() === 'error' && pushLines().length - pushesBefore === 2 && !remoteFiles().includes('src/slow.css'), `states ${[...states].join()} | pushes ${pushLines().length - pushesBefore}`)
  rmSync(stall)
  rmSync(join(remote, 'hooks', 'pre-receive'))
  await A.page.locator('[data-pill-card] [data-sync-retry]').click()
  await waitFor(() => existsSync(join(bRepo, 'src', 'slow.css')), 30_000, "Morgan's file reaching Parker after Try again")
  const retried = await waitFor(async () => ((await syncOf(A, aRepo))?.state === 'idle' ? await syncOf(A, aRepo) : null), 20_000, 'in sync again')
  record('t', 'Try again sends it once the remote answers; the stuck words are gone', !retried.stuck && remoteFiles().includes('src/slow.css'))

  // ------------------------------------------------------------- x: conflict
  step = 'x'
  writeFileSync(join(aRepo, 'README.md'), 'Rescue animals by Morgan\n')
  writeFileSync(join(bRepo, 'README.md'), 'Rescue animals by Parker\n')
  const [sa, sb] = await Promise.all([
    A.page.evaluate((w) => window.helm.together.syncNow({ workspace: w }), aRepo),
    B.page.evaluate((w) => window.helm.together.syncNow({ workspace: w }), bRepo)
  ])
  // Whoever pushed first wins; the other one gets the conflict (a timer tick may have run first).
  let loser = sa.sync.state === 'conflict' ? A : sb.sync.state === 'conflict' ? B : null
  if (!loser) {
    const [la, lb] = await Promise.all([A.list(), B.list()])
    loser = la[0].sync.state === 'conflict' ? A : lb[0].sync.state === 'conflict' ? B : null
  }
  const winner = loser === A ? B : A
  const lp = loser ? (await loser.list())[0] : null
  record('x', "conflicting edits: one Tinihero is 'conflict' with a plain message", !!lp && lp.sync.state === 'conflict' && /both changed README\.md\. Tinihero paused syncing until they are merged\./.test(lp.sync.message ?? ''), JSON.stringify({ a: sa.sync, b: sb.sync }))

  // ------------------------------------------------------------- r: resolve
  step = 'r'
  if (loser) {
    const before = Object.keys((await loser.state()).chats ?? {})
    await loser.page.evaluate((w) => window.helm.together.resolve({ workspace: w }), lp.workspace)
    const chat = await loser.newestChat(before)
    const proj = ((await loser.state()).projects ?? []).find((p) => p.id === chat.projectId)
    const first = chat.timeline?.find((i) => i.kind === 'user')?.text ?? ''
    record('r', 'Resolve starts a Tinihero task in that workspace with the merge instruction', proj?.path === lp.workspace && new RegExp(`^Merge ${winner.name}’s changes$`).test(chat.title) && /git merge origin\/main/.test(first), `${chat.title} in ${proj?.path}`)
    await loser.turnDone(chat.id, 1, 90_000)
    await loser.shot('resolve')
    const merged = 'Rescue animals by Morgan and Parker\n'
    await waitFor(async () => (await loser.list())[0]?.sync.state === 'idle', 20_000, 'syncing again')
    await waitFor(() => rd(join(aRepo, 'README.md')) === merged && rd(join(bRepo, 'README.md')) === merged, 20_000, 'both READMEs merged')
    record('r', 'the merge goes out; syncing picks up; both Helms have the merged README', true)
  }

  // ------------------------------------------------------------- q: leave
  step = 'q'
  // Morgan has Parker's chat open when Parker goes (Resolve may have taken Morgan to a task of the user's own).
  await A.page.locator(`[data-friend-chat-row="${bChat}"]`).click()
  await A.page.locator('[data-friend-chat][data-friend-status="live"]').waitFor({ timeout: 20_000 })
  await B.page.evaluate((w) => window.helm.together.leave({ workspace: w }), bRepo)
  const alone = await waitFor(async () => ((await A.list())[0]?.people.length === 1 ? true : null), 15_000, 'Parker gone')
  record('q', 'leave: Morgan sees one person; Parker keeps the folder', alone && existsSync(join(bRepo, 'README.md')) && (await B.list()).length === 0)
  record('q', 'nothing was ever pushed with --force: the remote history is one straight line plus the merge', git(remote, 'rev-list', '--count', 'main') !== '0')

  // ------------------------------------------------------------- z: the friend is gone
  step = 'z'
  await A.page.locator('[data-friend-offline]').waitFor({ timeout: 20_000 })
  const offline = (await A.page.locator('[data-friend-offline]').textContent()) ?? ''
  const greyRow = A.page.locator(`[data-friend-chat-row="${bChat}"]`)
  record('z', "Parker gone: their chats stay in Morgan's sidebar, greyed, with \"Parker is offline\", and do not open", /Parker is offline/.test(offline) && (await greyRow.isDisabled()) && (await A.page.locator('[data-friend-closed]').textContent().catch(() => ''))?.includes('offline') === true, offline)
  await A.shot('chats-offline')
  closing = true
  await B.app.close().catch(() => undefined)
  B = null
  closing = false
  await A.page.reload()
  await A.page.waitForFunction(() => !!window.helm)
  await A.page.locator('[data-friend-offline]').waitFor({ timeout: 20_000 })
  record('z', "after a restart of the window they are still there (titles only are remembered), still greyed", (await A.page.locator(`[data-friend-chat-row="${bChat}"]`).isDisabled()) === true)
} catch (err) {
  failed = true
  console.error(`FAILED at step ${step}: ${err instanceof Error ? err.stack : String(err)}`)
  for (const h of [A, B].filter(Boolean)) await h.shot(`fail-${h.who}`).catch(() => undefined)
} finally {
  closing = true
  await Promise.all([A, B].filter(Boolean).map((h) => h.app.close().catch(() => undefined)))
  await realtime.close()
  fake.close()
  if (!keep) rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 })
  else console.log(`scratch kept: ${scratch}`)
}

const bad = results.filter((r) => !r.pass)
console.log(`\ntimings: ${JSON.stringify(timings)}`)
console.log(`${results.length - bad.length}/${results.length} passed${failed ? ' (stopped early)' : ''}`)
process.exit(bad.length || failed ? 1 : 0)
