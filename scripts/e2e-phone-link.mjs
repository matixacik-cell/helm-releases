#!/usr/bin/env node
/**
 * Hidden end-to-end test of Settings > Phone ("Reach this Mac from my phone") on the REAL app,
 * FakeEngine (no AI usage), scratch profile and folders, a Node test client standing in for the
 * iPhone (the same HTTP + WebSocket protocol, src/shared/phone-link.ts):
 *
 *   npm run package && node scripts/e2e-phone-link.mjs
 *   npm run build && node scripts/e2e-phone-link.mjs --dev [--no-shots] [--keep]
 *
 * HELM_PHONE_HOST=127.0.0.1 stands in for the Tailscale address (hidden runs only).
 * Steps: off = nothing listens; on = listening; Pair a phone shows a QR + code; a wrong code is
 * refused, the right one pairs once; hello with the token; the chat list; open a chat and watch
 * it stream; an approval card answered from the phone; a message from the phone; model and
 * effort; Stop; a turn's diff; the live preview through Helm's own proxy (its secret link,
 * refused without it); a picture the AI made served over the link (token only); a new chat
 * started from the phone; Remove closes the phone out; off stops listening. Never on screen (HELM_HIDDEN), never the user's real
 * profile.
 */
import './lib/forget-dist-on-exit.mjs'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { addWorkspace } from './lib/add-workspace.mjs'
import { _electron } from './lib/hidden-app.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const shots = !argv.includes('--no-shots')
const keep = argv.includes('--keep')
const out = mkdtempSync(join(tmpdir(), 'helm-e2e-phone-'))
const shotDir = arg('shots') ?? join(root, 'test-output', 'screenshots', 'phone')
mkdirSync(shotDir, { recursive: true })
const PORT = 48000 + Math.floor(Math.random() * 1500)

// The workspace: a tiny static site, so Preview has something to serve.
const site = join(out, 'harbor-bakery')
mkdirSync(site)
writeFileSync(
  join(site, 'index.html'),
  '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Harbor Bakery</title>' +
    '<body style="font:17px/1.5 -apple-system,system-ui,sans-serif;margin:0;padding:40px 24px;background:#f7f2ea;color:#2a2018">' +
    '<h1 style="font:600 36px/1.1 Georgia,serif;margin:0 0 12px">Harbor Bakery</h1><p>Fresh bread every morning.</p>' +
    '<p style="margin-top:28px;font-weight:600">Open 7 to 3, every day but Monday.</p></body>\n'
)
execFileSync('git', ['init', '-q'], { cwd: site })
execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', 'add', '.'], {
  cwd: site
})
execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', 'commit', '-qm', 'site'], { cwd: site })

const userData = join(out, 'userData')
mkdirSync(userData)
// "Ask for approval", so the fake brain's approval card shows up.
writeFileSync(join(userData, 'settings.json'), JSON.stringify({ general: { defaultAccess: 'ask' } }))

const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[k]
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_SCALE: '1',
  HELM_FAKE_ENGINE: '1',
  HELM_PHONE_HOST: '127.0.0.1',
  HELM_PHONE_PORT: String(PORT),
  HELM_TEST_FOLDER: site,
  HELM_USER_DATA: userData,
  HELM_ENV_FILE: join(out, 'empty.env'),
  HELM_CHATS_DIR: join(out, 'chats'),
  HELM_HOME: join(out, 'Helm'),
  HELM_SKILLS_DIR: join(out, 'skills'),
  HELM_CLAUDE_DIR: join(out, 'claude'),
  HELM_WORKTREES_DIR: join(out, 'worktrees'),
  HELM_AUTOMATIONS_OS: 'off',
  HELM_UPDATE_DELAY_MS: '600000000'
})
writeFileSync(env.HELM_ENV_FILE, '')
const executablePath = dev ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
if (executablePath && !existsSync(executablePath)) {
  console.error('No packaged app. Run `npm run package` first (or pass --dev).')
  process.exit(2)
}

const results = []
const record = (step, name, pass, detail = '') => {
  results.push({ step, name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail ? `  -- ${detail}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const base = `http://127.0.0.1:${PORT}`
const reachable = async () => {
  try {
    return (await fetch(`${base}/v1/hello`, { signal: AbortSignal.timeout(1500) })).ok
  } catch {
    return false
  }
}
async function until(fn, ms = 15_000, step = 100) {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > end) return v
    await sleep(step)
  }
}

/** The stand-in iPhone: keeps the list and one open chat the way the app does. */
class Phone {
  constructor(token) {
    this.token = token
    this.list = []
    this.chat = null
    this.acks = new Map()
    this.other = []
    this.closedCode = null
  }
  connect() {
    return new Promise((resolveOpen, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${PORT}/v1/link`)
      this.ws = ws
      this.closed = new Promise((r) => (ws.onclose = (e) => r((this.closedCode = e.code))))
      ws.onerror = () => reject(new Error('socket error'))
      ws.onmessage = (e) => this.on(JSON.parse(String(e.data)))
      ws.onopen = () => {
        ws.send(
          JSON.stringify({
            k: 'hello',
            token: this.token,
            v: 1,
            name: 'E2E iPhone'
          })
        )
        resolveOpen()
      }
    })
  }
  send(m) {
    this.ws.send(JSON.stringify(m))
  }
  on(m) {
    if (m.k === 'hello') this.hello = m
    else if (m.k === 'list') {
      this.list = m.chats
      this.workspaces = m.workspaces ?? []
    } else if (m.k === 'ack') this.acks.set(m.id, m)
    else if (m.k === 'page' && m.tail)
      this.chat = {
        id: m.chat,
        head: m.head,
        from: m.from,
        items: m.items,
        rev: m.rev
      }
    else if (m.k === 'delta' && this.chat?.id === m.chat) {
      let items = this.chat.items
      for (const op of m.ops) {
        if (op.op === 'splice') items = [...items.slice(0, op.at - this.chat.from), ...op.items]
        else if (op.op === 'text')
          items = items.map((x) =>
            x.id === op.id && x.kind === 'text'
              ? {
                  ...x,
                  text: x.text + op.add,
                  ...(op.done !== undefined ? { done: op.done } : {})
                }
              : x
          )
        else
          items = items.map((x) =>
            x.id === op.id && x.kind === 'tools'
              ? {
                  ...x,
                  steps: [...x.steps.slice(0, op.from), ...op.steps],
                  ...(op.endedAt !== undefined ? { endedAt: op.endedAt } : {})
                }
              : x
          )
      }
      this.chat = {
        ...this.chat,
        items,
        rev: m.rev,
        ...(m.head ? { head: m.head } : {})
      }
      this.deltas = (this.deltas ?? 0) + 1
    } else this.other.push(m)
  }
  ack(id) {
    return until(() => this.acks.get(id))
  }
}

const app = await _electron.launch({
  ...(executablePath ? { executablePath, args: [] } : { args: [root] }),
  env,
  cwd: root,
  timeout: 60_000
})
const page = await app.firstWindow()
page.setDefaultTimeout(15_000)
async function shot(name) {
  if (!shots) return
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
  await sleep(400)
  const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
  writeFileSync(join(shotDir, `${name}.png`), Buffer.from(b64, 'base64'))
}
const openPhoneSettings = async () => {
  if ((await page.locator('[data-settings-nav]').count()) === 0) await page.keyboard.press('Meta+,')
  await page.locator('[data-settings-nav] button', { hasText: 'Phone' }).first().click()
  await page.locator('[data-setting="phone-on"]').waitFor()
}
const closeSettings = async () => {
  await page.keyboard.press('Escape')
  await page.locator('[data-settings-nav]').waitFor({ state: 'detached' })
}
const phoneSwitch = () => page.getByRole('switch', { name: 'Reach this Mac from my phone' })
/** The app's saved chats (main keeps them; the save is debounced). */
const macChat = async (id) => {
  await sleep(800)
  return page.evaluate((id) => Object.values(JSON.parse(window.helm.state.loadSync() ?? '{}').chats ?? {}).find((c) => c.id === id), id)
}
const statusText = async () => (await page.locator('[data-setting="phone-on"]').textContent()) ?? ''

let failed = false
let phone = null
try {
  await page.locator('textarea[aria-label="Message"]').waitFor()

  // ------------------------------------------------------------ off by default
  await openPhoneSettings()
  record('off', 'the switch is off by default', (await phoneSwitch().getAttribute('aria-checked')) === 'false')
  record('off', 'nothing listens while it is off', !(await reachable()))
  record('off', 'Pair a phone is disabled while off', await page.locator('[data-phone-pair]').isDisabled())

  // ------------------------------------------------------------ on + pair
  await phoneSwitch().click()
  await until(async () => /Listening on 127\.0\.0\.1/.test(await statusText()))
  record('on', 'on: Settings says where it listens', /Listening on 127\.0\.0\.1:\d+/.test(await statusText()), await statusText())
  record('on', 'on: the server answers', await until(reachable, 5000))
  await page.locator('[data-phone-pair]').click()
  await page.locator('[data-phone-offer]').waitFor()
  const code = await page.locator('[data-phone-offer]').getAttribute('data-phone-offer')
  const link = await page.locator('[data-phone-offer] [data-qr]').getAttribute('data-qr')
  const u = new URL(link)
  record(
    'pair',
    'the QR holds the address, port and the code',
    u.protocol === 'helm-phone:' && u.searchParams.get('host') === '127.0.0.1' && u.searchParams.get('port') === String(PORT) && u.searchParams.get('code') === code,
    link
  )
  record('pair', 'the code is 6 digits, also shown as text', /^\d{6}$/.test(code) && (await page.locator('[data-phone-code]').textContent()).replace(/\s/g, '') === code)
  await shot('phone-settings-pair')
  const pairPost = (c) =>
    fetch(`${base}/v1/pair`, {
      method: 'POST',
      body: JSON.stringify({ code: c, name: 'E2E iPhone' })
    })
  const wrong = await pairPost(code === '000000' ? '111111' : '000000')
  record('pair', 'a wrong code is refused', wrong.status === 403, String(wrong.status))
  const right = await (await pairPost(code)).json()
  record('pair', 'the right code pairs and gets a token', right.ok === true && typeof right.token === 'string' && right.token.length >= 40)
  const again = await pairPost(code)
  record('pair', 'the same code never works twice', again.status === 403)
  await page.locator('[data-phone-paired]').waitFor()
  record('pair', 'Settings says it paired', /Paired with E2E iPhone/.test(await page.locator('[data-phone-paired]').textContent()))

  // ------------------------------------------------------------ a phone with a bad token
  const intruder = new Phone('not-a-token')
  await intruder.connect()
  record('auth', 'a wrong token is closed out (4401)', (await Promise.race([intruder.closed, sleep(4000).then(() => 0)])) === 4401)

  // ------------------------------------------------------------ connect + list
  phone = new Phone(right.token)
  await phone.connect()
  await until(() => phone.hello)
  record('link', 'hello answers with the Mac name and the device id', phone.hello?.device === right.device && typeof phone.hello?.mac === 'string')
  await until(async () => /Connected now/.test(await page.locator('[data-setting="phone-devices"]').textContent()), 5000)
  record('link', 'Settings shows the phone as connected', /Connected now/.test(await page.locator('[data-setting="phone-devices"]').textContent()))
  await shot('phone-settings-connected')
  await closeSettings()

  // ------------------------------------------------------------ a chat in the site's workspace (the app's own clicks)
  await addWorkspace(page)
  await page.locator('[data-workspace="harbor-bakery"]').first().hover()
  await page.getByRole('button', { name: 'New task in harbor-bakery' }).click()
  await page.getByLabel('Message').fill('Please ask before you run the tests')
  await page.getByLabel('Message').press('Enter')
  const listed = await until(() => phone.list.find((c) => /ask before you run/i.test(c.title)))
  record('list', 'the new chat reaches the phone list with its workspace', listed?.workspace === 'harbor-bakery', JSON.stringify(listed ?? null))
  phone.send({ k: 'open', chat: listed.id })
  await until(() => phone.chat?.id === listed.id)
  record('open', 'open: the newest page arrives with the head', phone.chat?.head?.id === listed.id && phone.chat.head.hasDir === true)
  const card = await until(() => phone.chat?.items.find((i) => i.kind === 'approval' && i.state === 'waiting'), 20_000)
  record('stream', 'the approval card streams in as a real card', card?.title === 'Run the tests' && card?.detail === 'npm test', JSON.stringify(card ?? null))
  const waitingRow = await until(() => phone.list.find((c) => c.id === listed.id && c.waiting))
  record('list', 'the list marks the chat as waiting for an OK', !!waitingRow)

  // ------------------------------------------------------------ Allow from the phone
  phone.send({
    k: 'respond',
    id: 'r1',
    chat: listed.id,
    request: card.id,
    allow: true
  })
  record('approve', 'Allow is acknowledged', (await phone.ack('r1'))?.ok === true)
  const answer = await until(() => phone.chat?.items.find((i) => i.kind === 'text' && /All 12 tests pass/.test(i.text) && i.done), 20_000)
  record('approve', 'the turn carries on: the card is allowed and the answer arrives', !!answer && phone.chat.items.some((i) => i.id === card.id && i.state === 'allowed'))
  record('stream', 'it came as running updates, not whole pages', (phone.deltas ?? 0) >= 3, String(phone.deltas))
  const appCard = (await macChat(listed.id))?.timeline.find((i) => i.kind === 'approval')?.state
  record('approve', 'the Mac shows the card as allowed too', appCard === 'allowed', String(appCard))
  await until(() => phone.list.find((c) => c.id === listed.id && !c.running && !c.waiting))

  // ------------------------------------------------------------ a message from the phone
  phone.send({
    k: 'prompt',
    id: 'p1',
    chat: listed.id,
    text: 'Thanks. Now add a footer with the opening hours.'
  })
  record('send', 'the message is acknowledged', (await phone.ack('p1'))?.ok === true)
  const mine = await until(() => phone.chat?.items.find((i) => i.kind === 'user' && /opening hours/.test(i.text)))
  record('send', 'it shows in the chat as the user\'s own message', !!mine && !mine.from)
  await until(() => phone.list.find((c) => c.id === listed.id && c.running), 5000)
  await until(() => phone.list.find((c) => c.id === listed.id && !c.running), 30_000, 200)
  const onMac = (await macChat(listed.id))?.timeline.some((i) => i.kind === 'user' && /opening hours/.test(i.text))
  record('send', 'the Mac ran it in the same chat', onMac === true)
  phone.send({
    k: 'prompt',
    id: 'p1',
    chat: listed.id,
    text: 'Thanks. Now add a footer with the opening hours.'
  })
  await sleep(800)
  const count = phone.chat.items.filter((i) => i.kind === 'user' && /opening hours/.test(i.text)).length
  record('send', 'a repeated request id does not run twice', count === 1, String(count))

  // ------------------------------------------------------------ model + effort
  phone.send({
    k: 'model',
    id: 'm1',
    chat: listed.id,
    brain: 'claude',
    model: 'sonnet'
  })
  record('model', 'a model change is acknowledged', (await phone.ack('m1'))?.ok === true)
  record('model', 'the chat head shows the new model', !!(await until(() => phone.chat?.head?.model === 'sonnet', 5000)))
  phone.send({ k: 'effort', id: 'e1', chat: listed.id, effort: 'high' })
  record('model', 'an effort change is acknowledged and shows', (await phone.ack('e1'))?.ok === true && !!(await until(() => phone.chat?.head?.effort === 'high', 5000)))
  phone.send({
    k: 'model',
    id: 'm2',
    chat: listed.id,
    brain: 'claude',
    model: 'gpt-1'
  })
  record('model', 'an unknown model is refused', (await phone.ack('m2'))?.ok === false)
  const picked = (await macChat(listed.id))?.model
  record('model', 'the Mac chat has the model the phone picked', picked === 'sonnet', String(picked))

  // ------------------------------------------------------------ Stop
  phone.send({
    k: 'prompt',
    id: 'p2',
    chat: listed.id,
    text: 'Write a long story slowly'
  })
  await until(() => phone.list.find((c) => c.id === listed.id && c.running), 5000)
  phone.send({ k: 'stop', id: 's1', chat: listed.id })
  record('stop', 'Stop is acknowledged', (await phone.ack('s1'))?.ok === true)
  record('stop', 'the turn stops', !!(await until(() => phone.list.find((c) => c.id === listed.id && !c.running), 15_000)))

  // ------------------------------------------------------------ a turn's diff
  // The fake brain makes no save points (index.ts gives it no saver), so no turn here has a changes
  // card; the phone's diff path is checked with a turn Helm does not know (the same IPC as Review).
  phone.send({ k: 'diff', chat: listed.id, turn: 'no-such-turn' })
  const empty = await until(() => phone.other.find((m) => m.k === 'diff' && m.turn === 'no-such-turn'))
  record('diff', 'an unknown turn answers with an empty diff, not an error', empty?.text === '')

  // ------------------------------------------------------------ the live preview
  phone.send({ k: 'preview', chat: listed.id })
  const prev = await until(() => phone.other.find((m) => m.k === 'preview'), 30_000)
  const pu = prev?.url ? new URL(prev.url) : null
  record(
    'preview',
    "preview answers with Tinihero's own address on the Mac's link host, with a secret",
    pu?.hostname === '127.0.0.1' && (pu?.searchParams.get('helm-preview') ?? '').length >= 30,
    pu ? `${pu.host}${pu.pathname}` : JSON.stringify(prev ?? null)
  )
  let html = ''
  if (pu) {
    const first = await fetch(prev.url, { redirect: 'manual' }).catch(() => null)
    const cookie = first?.headers.get('set-cookie')?.split(';')[0] ?? ''
    record('preview', 'the secret link turns into a cookie and a clean address', first?.status === 302 && /^helm-preview-\d+=/.test(cookie) && first.headers.get('location') === '/')
    html = await (await fetch(`${pu.origin}/`, { headers: { cookie } })).text().catch(() => '')
    const stranger = await fetch(`${pu.origin}/`).catch(() => null)
    record('preview', 'without the secret the site is refused (403)', stranger?.status === 403, String(stranger?.status))
  }
  record('preview', 'the phone can load the live site through Tinihero', /Harbor Bakery/.test(html))

  // ------------------------------------------------------------ a picture the AI made
  phone.send({ k: 'prompt', id: 'img1', chat: listed.id, text: 'Draw a picture of a boat at sunset for the hero' })
  const pic = await until(() => phone.chat?.items.find((i) => i.kind === 'image'), 20_000)
  record('image', 'the picture reaches the phone as an image item (no Mac path)', !!pic && !JSON.stringify(pic).includes('/'), JSON.stringify(pic ?? null))
  await until(() => phone.list.find((c) => c.id === listed.id && !c.running), 20_000)
  if (pic) {
    const imgUrl = `${base}/v1/image?chat=${encodeURIComponent(listed.id)}&item=${encodeURIComponent(pic.id)}`
    const got = await fetch(imgUrl, { headers: { authorization: `Bearer ${right.token}` } })
    const bytes = Buffer.from(await got.arrayBuffer())
    record(
      'image',
      'the Mac serves its bytes to the paired phone',
      got.status === 200 && got.headers.get('content-type') === 'image/png' && bytes.subarray(1, 4).toString() === 'PNG',
      `${got.status} ${bytes.length} bytes`
    )
    record('image', 'without the token it is refused (401)', (await fetch(imgUrl)).status === 401)
    const other = await fetch(`${base}/v1/image?chat=${encodeURIComponent(listed.id)}&item=nope`, { headers: { authorization: `Bearer ${right.token}` } })
    record('image', 'an item that is no picture is not found (404)', other.status === 404)
  }

  // ------------------------------------------------------------ a new chat from the phone
  const ws = phone.workspaces?.find((w) => w.name === 'harbor-bakery')
  record('new', 'the list names the folders a new chat can start in', !!ws, JSON.stringify(phone.workspaces ?? null))
  phone.send({ k: 'new', id: 'n1', workspace: ws?.id, brain: 'claude', model: 'sonnet', text: 'Make the opening hours bold' })
  const made = await phone.ack('n1')
  record('new', 'a new chat is acknowledged with its id', made?.ok === true && typeof made.chat === 'string', JSON.stringify(made ?? null))
  const newRow = await until(() => phone.list.find((c) => c.id === made?.chat), 10_000)
  record('new', 'it shows in the phone list in that folder', newRow?.workspace === 'harbor-bakery', JSON.stringify(newRow ?? null))
  const onMacNew = await until(
    async () => {
      const c = await macChat(made?.chat)
      return c?.timeline?.some((i) => i.kind === 'user' && /opening hours bold/.test(i.text)) ? c : null
    },
    15_000,
    500
  )
  record('new', 'the Mac has the chat, on the model picked, with the message', onMacNew?.model === 'sonnet', String(onMacNew?.model))
  phone.send({ k: 'new', id: 'n1', workspace: ws?.id, brain: 'claude', model: 'sonnet', text: 'Make the opening hours bold' })
  await sleep(800)
  const twins = phone.list.filter((c) => /opening hours bold/i.test(c.title)).length
  record('new', 'the same request again does not make a second chat', twins === 1, String(twins))
  await until(() => phone.list.find((c) => c.id === made?.chat && !c.running), 20_000)

  // ------------------------------------------------------------ a new chat with no folder (the home screen's default)
  phone.send({ k: 'new', id: 'n2', brain: 'claude', model: 'sonnet', text: 'Write a short poem about bread' })
  const loose = await phone.ack('n2')
  record('nofolder', 'a chat with no folder starts at once (no folder to pick)', loose?.ok === true && typeof loose.chat === 'string', JSON.stringify(loose ?? null))
  const looseRow = await until(() => phone.list.find((c) => c.id === loose?.chat), 10_000)
  record('nofolder', 'it shows in the phone list with no workspace', !!looseRow && !looseRow.workspace, JSON.stringify(looseRow ?? null))
  if (loose?.chat) {
    phone.send({ k: 'open', chat: loose.chat })
    const looseAnswer = await until(() => phone.chat?.id === loose.chat && phone.chat.items.find((i) => i.kind === 'text' && i.done), 30_000)
    record('nofolder', 'its answer streams to the phone', !!looseAnswer, JSON.stringify(phone.chat?.items?.slice(-2) ?? null))
    const onMacLoose = await until(async () => {
      const c = await macChat(loose.chat)
      return c?.projectId === null && c.timeline?.some((i) => i.kind === 'user' && /poem about bread/.test(i.text)) ? c : null
    }, 15_000, 500)
    record('nofolder', 'the Mac has it as a No folder chat with the message', !!onMacLoose)
    await until(() => phone.list.find((c) => c.id === loose.chat && !c.running), 20_000)
    // Back to the first chat.
    phone.send({ k: 'open', chat: listed.id })
    await until(() => phone.chat?.id === listed.id, 10_000)
  }

  // ------------------------------------------------------------ the chat menu (Pin, Rename, Archive)
  phone.send({ k: 'chat-pin', id: 'cm1', chat: listed.id, pinned: true })
  record('menu', 'Pin from the phone is acknowledged', (await phone.ack('cm1'))?.ok === true)
  record('menu', 'the chat is pinned in the list and on the Mac', !!(await until(() => phone.list.find((c) => c.id === listed.id && c.pinned), 5000)) && (await macChat(listed.id))?.pinned === true)
  phone.send({ k: 'chat-rename', id: 'cm2', chat: listed.id, title: 'Bakery tests' })
  await phone.ack('cm2')
  record('menu', 'Rename from the phone: the list and the Mac have the new name', !!(await until(() => phone.list.find((c) => c.id === listed.id && c.title === 'Bakery tests'), 5000)) && (await macChat(listed.id))?.title === 'Bakery tests')
  phone.send({ k: 'chat-pin', id: 'cm3', chat: listed.id, pinned: false })
  await phone.ack('cm3')
  record('menu', 'Unpin', !!(await until(() => phone.list.find((c) => c.id === listed.id && !c.pinned), 5000)))
  if (loose?.chat) {
    phone.send({ k: 'chat-archive', id: 'cm4', chat: loose.chat })
    record('menu', 'Archive from the phone is acknowledged', (await phone.ack('cm4'))?.ok === true)
    record('menu', 'it leaves the phone list and is archived on the Mac (kept, not deleted)', !!(await until(() => !phone.list.some((c) => c.id === loose.chat), 5000)) && typeof (await macChat(loose.chat))?.archivedAt === 'number')
  }

  // ------------------------------------------------------------ projects from the phone
  // HOME is safe-run's scratch home: a folder there to find, and one already a git project.
  const home = process.env.HOME
  mkdirSync(join(home, 'Developer', 'bakery-menu', '.git'), { recursive: true })
  mkdirSync(join(home, 'Developer', '.hidden'), { recursive: true })
  const folders = async (path) => {
    phone.other = phone.other.filter((m) => !(m.k === 'folders' && m.path === path))
    phone.send({ k: 'folders', path })
    return until(() => phone.other.find((m) => m.k === 'folders' && m.path === path), 5000)
  }
  const start = await folders('')
  record('project', "the phone sees where to start on the Mac (the user's common folders)", !!start?.folders.some((f) => f.path === '~/Developer'), JSON.stringify(start ?? null))
  const dev = await folders('~/Developer')
  record('project', 'and the folders inside, never a hidden one, never a full path', dev?.folders.map((f) => f.name).join(',') === 'bakery-menu' && dev.folders[0].git === true && !JSON.stringify(dev).includes(home), JSON.stringify(dev ?? null))
  const away = await folders('~/../..')
  record('project', 'a folder outside the user\'s home is refused', !!away?.why && away.folders.length === 0)
  phone.send({ k: 'project-add', id: 'pa1', path: '~/Developer/bakery-menu' })
  const added = await phone.ack('pa1')
  record('project', 'a folder the user picked becomes a project', added?.ok === true && typeof added.workspace === 'string', JSON.stringify(added ?? null))
  record('project', 'it is in the phone list of projects and in the Mac sidebar', !!(await until(() => phone.workspaces?.some((w) => w.id === added?.workspace && w.name === 'bakery-menu'), 5000)) && (await page.locator('[data-workspace="bakery-menu"]').count()) > 0)
  const marked = await folders('~/Developer')
  record('project', 'the browser marks it as a project now', marked?.folders[0]?.project === added?.workspace, JSON.stringify(marked ?? null))
  phone.send({ k: 'project-new', id: 'pn1', name: 'Phone project' })
  const fresh = await phone.ack('pn1')
  const freshDir = join(out, 'Helm', 'Projects', 'Phone project')
  record('project', "a new project from the phone: a git folder in Tinihero's Projects, and a project on the Mac", fresh?.ok === true && existsSync(join(freshDir, '.git')) && !!(await until(() => phone.workspaces?.some((w) => w.id === fresh.workspace && w.name === 'Phone project'), 5000)), JSON.stringify(fresh ?? null))
  phone.send({ k: 'new', id: 'n3', workspace: fresh?.workspace, brain: 'claude', model: 'sonnet', text: 'Start the phone project' })
  const inFresh = await phone.ack('n3')
  record('project', 'and a new chat runs in it', inFresh?.ok === true && !!(await until(() => phone.list.find((c) => c.id === inFresh.chat && c.workspace === 'Phone project'), 8000)))
  if (inFresh?.chat) await until(() => phone.list.find((c) => c.id === inFresh.chat && !c.running), 20_000)

  // ------------------------------------------------------------ Remove + off
  await openPhoneSettings()
  await page.locator(`[data-phone-remove="${right.device}"]`).click()
  record('remove', 'Remove closes the phone out at once (4401)', (await Promise.race([phone.closed, sleep(4000).then(() => 0)])) === 4401)
  const back = new Phone(right.token)
  await back.connect()
  record('remove', 'the removed token no longer gets in', (await Promise.race([back.closed, sleep(4000).then(() => 0)])) === 4401)
  await phoneSwitch().click()
  record('off', 'off again: the server is gone', !!(await until(async () => !(await reachable()), 5000)))
} catch (err) {
  failed = true
  console.error('FAIL ', err)
} finally {
  try {
    phone?.ws?.close()
  } catch {}
  await app.close().catch(() => undefined)
  if (!keep) rmSync(out, { recursive: true, force: true })
}
const bad = results.filter((r) => !r.pass)
console.log(`\n${results.length - bad.length}/${results.length} passed`)
process.exit(failed || bad.length ? 1 : 0)
