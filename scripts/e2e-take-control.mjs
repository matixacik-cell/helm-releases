#!/usr/bin/env node
/**
 * Take control, end to end, hidden and free: the dot runner (out/runner, the VM's program) here on
 * 127.0.0.1 with the fake brain, a scratch data folder and a REAL Chromium as the dot's computer
 * (headless here; on the VM it is headed on its own virtual screen), a fake sign-in page, and the
 * REAL Helm app (scratch HOME and profile, dark) paired with it.
 *
 *   c  the dot opens the sign-in page and pauses: "<Dot> needs you: Log in to Fake Mail" card
 *   t  Take control: the window becomes the dot's browser, "You're in control", Done
 *   k  the user's clicks and typing reach the page (the fake site sees the sign-in), frames recorded
 *   d  Done: the card says "Thanks, carrying on." and the dot carries on (it reads the inbox)
 *   s  the password is nowhere in the chat, on the Mac or on the dots computer
 *   w  Watch from the dot's page: view only, no Done
 *   x  Cancel: the dot stops that step and asks
 *
 *   npm run build:runner && npm run build && node scripts/safe-run.mjs node scripts/e2e-take-control.mjs --dev --chromium=<chrome> [--shots=<dir>] [--keep]
 *   (--chromium: any Chromium/Chrome for Testing binary; HELM_TEST_CHROMIUM works too)
 */
import './lib/forget-dist-on-exit.mjs'
import { _electron } from './lib/hidden-app.mjs'
import { execFileSync, spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { createServer as httpServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertSafeRun, sanitizeEnv } from './lib/safe-run.mjs'
import { LinkClient, mirrorOf, pair } from './lib/dots-link-client.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const keep = argv.includes('--keep')
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const shotsDir = arg('shots') ?? join(root, 'test-output', 'screenshots', 'take-control')
const chromium = arg('chromium') ?? process.env.HELM_TEST_CHROMIUM
const runnerJs = join(root, 'out', 'runner', 'dots-runner.mjs')
const exe = dev ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
if (!existsSync(runnerJs)) {
  console.error('No runner. Run `npm run build:runner` first.')
  process.exit(2)
}
if (!chromium || !existsSync(chromium)) {
  console.error('No Chromium. Pass --chromium=<path to a Chromium or Chrome for Testing binary>.')
  process.exit(2)
}
if (exe && !existsSync(exe)) {
  console.error(`No app at ${exe}. Run \`npm run package\` first (or pass --dev).`)
  process.exit(2)
}

const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-takeover-'))
const home = join(scratch, 'home')
const tmp = join(scratch, 'tmp')
mkdirSync(home, { recursive: true })
mkdirSync(tmp, { recursive: true })
mkdirSync(shotsDir, { recursive: true })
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
const freePort = () =>
  new Promise((done) => {
    const s = createServer()
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => done(port))
    })
  })

// ---- a fake mail site: /login (email + password at fixed places), /inbox once signed in
const PASSWORD = 'hunter2-take-control'
const signIns = []
const PAGE = (title, body) =>
  `<!doctype html><html><head><title>${title}</title><style>body{margin:0;font:16px -apple-system,sans-serif;background:#fff;color:#111}h1{position:absolute;left:100px;top:20px;font-size:22px;margin:0}input,button{position:absolute;left:100px;width:300px;height:40px;font-size:16px;box-sizing:border-box;border:1px solid #bbb;border-radius:8px;padding:0 10px}button{background:#1a73e8;color:#fff;border:0}</style></head><body>${body}</body></html>`
const site = httpServer((req, res) => {
  const signedIn = /session=ok/.test(req.headers.cookie ?? '')
  if (req.method === 'POST' && req.url === '/login') {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const form = new URLSearchParams(body)
      const ok = form.get('email') === 'me@example.com' && form.get('password') === PASSWORD
      signIns.push({ ok, email: form.get('email') })
      res.writeHead(303, ok ? { location: '/inbox', 'set-cookie': 'session=ok; Max-Age=86400; Path=/; HttpOnly; SameSite=Lax' } : { location: '/login?wrong=1' })
      res.end()
    })
    return
  }
  if (req.url === '/inbox' && signedIn) {
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end(PAGE('Inbox - Fake Mail', '<h1>Welcome to Fake Mail</h1><p style="position:absolute;left:100px;top:70px">3 new messages: the invoice from Fernhill, lunch on Friday, your parcel.</p>'))
    return
  }
  res.writeHead(200, { 'content-type': 'text/html' })
  res.end(
    PAGE(
      'Sign in - Fake Mail',
      `<h1>Sign in to Fake Mail</h1><form method="post" action="/login"><input name="email" aria-label="Email" placeholder="Email" style="top:100px"><input name="password" type="password" aria-label="Password" placeholder="Password" style="top:160px"><button style="top:220px">Sign in</button></form>`
    )
  )
})
const sitePort = await freePort()
await new Promise((r) => site.listen(sitePort, '127.0.0.1', r))
const siteUrl = `http://127.0.0.1:${sitePort}`

// ---- the dots computer, here
const port = await freePort()
const base = `http://127.0.0.1:${port}`
const runnerEnv = { ...sanitizeEnv(process.env).env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete runnerEnv[k]
Object.assign(runnerEnv, {
  HOME: join(scratch, 'vm-home'),
  HELM_DOTS_DATA: join(scratch, 'vm-data'),
  HELM_DOTS_APP: root,
  HELM_DOTS_HOST: '127.0.0.1',
  HELM_DOTS_PORT: String(port),
  HELM_DOTS_NAME: 'test-vm (dots)',
  HELM_DOTS_CHROMIUM: chromium,
  HELM_FAKE_ENGINE: '1',
  TMPDIR: `${tmp}/`
})
mkdirSync(runnerEnv.HOME, { recursive: true })
assertSafeRun({ env: runnerEnv, cwd: root })
const runner = spawn(process.execPath, [runnerJs, 'serve'], { env: runnerEnv, cwd: root, stdio: ['ignore', 'pipe', 'pipe'] })
let runnerOut = ''
runner.stdout.on('data', (d) => (runnerOut += d))
runner.stderr.on('data', (d) => (runnerOut += d))
const code = () => {
  const out = execFileSync(process.execPath, [runnerJs, 'pair'], { env: runnerEnv, encoding: 'utf8', timeout: 15_000 })
  return /Pairing code: (\d{6})/.exec(out)?.[1]
}

const env = { ...sanitizeEnv(process.env).env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL', 'HELM_FAKE_ENGINE']) delete env[k]
Object.assign(env, {
  HOME: home,
  HELM_HIDDEN: '1',
  HELM_USER_DATA: join(scratch, 'userData'),
  HELM_ENV_FILE: join(scratch, 'helm.env'),
  HELM_CHATS_DIR: join(scratch, 'Chats'),
  HELM_HOME: join(scratch, 'Tinihero-Home'),
  HELM_SKILLS_DIR: join(scratch, 'skills'),
  HELM_CLAUDE_DIR: join(scratch, 'claude'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_AUTOMATIONS_OS: 'off',
  HELM_UPDATE_DELAY_MS: '600000000',
  HELM_CLAUDE_PATH: join(root, 'scripts', 'lib', 'fake-claude.mjs'),
  TMPDIR: `${tmp}/`
})
assertSafeRun({ env, cwd: root })

const script = (steps) => `FAKE BROWSER: ${JSON.stringify(steps)}`
const SIGN_IN = (what) => [
  { command: 'navigate', args: { url: `${siteUrl}/login` } },
  { command: 'needs_you', args: { what } },
  { command: 'navigate', args: { url: `${siteUrl}/inbox` } },
  { command: 'snapshot', args: {} }
]

let app
let watcher
let page
try {
  const hello = await until(async () => (await (await fetch(`${base}/v1/hello`)).json()).helm === true, 20_000)
  check('r', 'the dot runner answers', !!hello, runnerOut)
  const w = await pair(base, code(), 'E2E watcher')
  watcher = new LinkClient(base, w.token, 'E2E watcher')
  await watcher.open()
  watcher.send({ k: 'dots-sub' })
  const vm = mirrorOf(watcher)

  app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 240_000 })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log(`[window error] ${e.message}`))
  page.on('console', (m) => m.type() === 'error' && console.log(`[window console] ${m.text().slice(0, 300)}`))
  page.setDefaultTimeout(30_000)
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
  await page.evaluate(async () => {
    const s = await window.helm.settings.get()
    await window.helm.settings.save({ ...s, appearance: { ...s.appearance, theme: 'dark' } })
  })
  await page.reload()
  await page.waitForFunction(() => !!window.helm)
  await page.setViewportSize?.({ width: 1440, height: 900 }).catch(() => undefined)
  const paired = await page.evaluate((req) => window.helm.dotsRemote.pair(req), { host: '127.0.0.1', port, code: code() })
  await page.evaluate(() => window.helm.dotsRemote.setHome('remote'))
  check('r', 'this Mac is paired with the dots computer', paired.state === 'online' || !!(await until(async () => (await page.evaluate(() => window.helm.dotsRemote.status())).state === 'online', 15_000)), JSON.stringify(paired))

  const penny = await page.evaluate(() => window.helm.dots.create({ name: 'Penny', look: { color: 'blue', shape: 'circle' } }))
  const chatId = `dot_${penny.id}`
  await until(async () => page.locator(`[data-sidebar-dot="${penny.id}"]`).isVisible(), 15_000)
  await page.locator(`[data-sidebar-dot="${penny.id}"]`).click({ force: true })
  const composer = page.locator('[data-dot-composer] textarea')
  await composer.waitFor()
  const shot = (name) => page.screenshot({ path: join(shotsDir, `${name}.png`) })

  // ------------------------------------------------- (c) the dot pauses: the card
  await composer.fill(`Check my Fake Mail inbox. ${script(SIGN_IN('Log in to Fake Mail'))}`)
  await composer.press('Enter')
  const card = page.locator('[data-dot-chat] [data-takeover="waiting"]')
  const asksForControl = await until(async () => {
    if (!(await card.isVisible())) return false
    const label = await card.getAttribute('aria-label')
    return /Penny needs you.*Log in to Fake Mail/.test(label ?? '') && await card.locator('[data-takeover-take]').isVisible()
  }, 30_000)
  check('c', 'the dot pauses: "Penny needs you" card with Take control', !!asksForControl)
  await sleep(400)
  await shot('mac-01-card')

  // ------------------------------------------------- (t) Take control
  await card.locator('[data-takeover-take]').click()
  const screen = page.locator('[data-dot-screen="control"]')
  const status = page.locator('[data-screen-status]')
  const ready = await until(async () => (await screen.count()) > 0 && /You’re in control/.test(await status.innerText()) && (await page.locator('[data-screen-canvas]').isVisible()), 20_000)
  check('t', 'the window becomes the dot’s browser: name, "You’re in control", Done', !!ready && (await page.locator('[data-screen-done]').isVisible()) && /Penny/.test(await screen.innerText()), await screen.innerText().catch(() => ''))
  await sleep(500)
  await shot('mac-02-in-control')

  // ------------------------------------------------- (k) the user clicks and types into the page
  const canvas = page.locator('[data-screen-canvas]')
  const at = async (x, y) => {
    const box = await canvas.boundingBox()
    const [w, h] = (await canvas.evaluate((c) => getComputedStyle(c).aspectRatio)).split('/').map((n) => Number(n.trim()))
    return { x: box.x + (x / w) * box.width, y: box.y + (y / h) * box.height }
  }
  const frames = join(shotsDir, 'mac-frames')
  rmSync(frames, { recursive: true, force: true })
  mkdirSync(frames, { recursive: true })
  let n = 0
  const frame = async () => page.screenshot({ path: join(frames, `${String(++n).padStart(3, '0')}.png`) })
  const typeSlow = async (text) => {
    for (const ch of text) {
      await page.keyboard.type(ch)
      await sleep(40)
      if (n < 120) await frame()
    }
  }
  let p = await at(250, 120)
  await page.mouse.click(p.x, p.y)
  await frame()
  await typeSlow('me@example.com')
  p = await at(250, 180)
  await page.mouse.click(p.x, p.y)
  await frame()
  await typeSlow(PASSWORD)
  await sleep(400)
  await frame()
  await shot('mac-03-typed')
  p = await at(250, 240)
  await page.mouse.click(p.x, p.y)
  const signedIn = await until(async () => signIns.some((s) => s.ok), 15_000)
  check('k', 'the user\'s clicks and typing reached the dot’s page: the fake site saw the user sign in', !!signedIn, JSON.stringify(signIns))
  for (let i = 0; i < 8; i++) {
    await sleep(120)
    await frame()
  }
  await shot('mac-04-signed-in')

  // ------------------------------------------------- (d) Done: the dot carries on
  await page.locator('[data-screen-done]').click()
  await until(async () => (await screen.count()) === 0, 10_000)
  const thanked = await until(async () => /Thanks, carrying on\./.test(await page.locator('[data-dot-chat] [data-takeover="allowed"]').innerText()), 15_000)
  check('d', 'Done: the screen closes and the card says "Thanks, carrying on."', !!thanked)
  const carried = await until(async () => {
    const c = vm.update().get(chatId)
    return c && !c.head.running && c.items.some((i) => i.kind === 'text' && /Welcome to Fake Mail/.test(i.text))
  }, 30_000)
  check('d', 'and the dot carried on: it read the inbox it can now open', !!carried, JSON.stringify(vm.update().get(chatId)?.items?.slice(-3)))
  check('d', 'its answer shows here', !!(await until(async () => /Welcome to Fake Mail/.test(await page.locator('[data-dot-chat]').innerText()), 15_000)))
  await sleep(600)
  await shot('mac-05-carried-on')

  // ------------------------------------------------- (s) the password went nowhere
  const vmFiles = []
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const f = join(dir, e.name)
      if (e.isDirectory()) {
        // The dot's own browser profile keeps the site's cookie (its login), that is its job; never a chat.
        if (e.name === 'computers') continue
        walk(f)
      } else vmFiles.push(f)
    }
  }
  walk(join(scratch, 'vm-data'))
  const leaked = vmFiles.filter((f) => {
    try {
      return readFileSync(f).includes(PASSWORD)
    } catch {
      return false
    }
  })
  check('s', 'the password is in no chat, log or file of the dots computer', leaked.length === 0, leaked.join(', '))
  check('s', 'nor in the chat on the Mac, nor in the runner’s output', !JSON.stringify(vm.update().get(chatId)).includes(PASSWORD) && !(await page.locator('[data-dot-chat]').innerText()).includes(PASSWORD) && !runnerOut.includes(PASSWORD))

  // ------------------------------------------------- (w) Watch
  await page.getByRole('button', { name: 'Watch Penny’s computer' }).click()
  const watch = page.locator('[data-dot-screen="watch"]')
  const watching = await until(async () => (await watch.count()) > 0 && /Watching/.test(await status.innerText()) && (await canvas.isVisible()), 20_000)
  check('w', 'Watch: the dot’s computer, view only (no Done)', !!watching && (await page.locator('[data-screen-done]').count()) === 0)
  const before = signIns.length
  p = await at(250, 240)
  await page.mouse.click(p.x, p.y)
  await sleep(800)
  check('w', 'a click while watching never reaches the page', signIns.length === before)
  await shot('mac-06-watch')
  await page.locator('[data-screen-close]').click()

  // ------------------------------------------------- (x) Cancel
  await composer.fill(`Pay the parcel fee. ${script([{ command: 'needs_you', args: { what: 'Confirm the payment' } }])}`)
  await composer.press('Enter')
  const card2 = page.locator('[data-dot-chat] [data-takeover="waiting"]')
  await until(async () => (await card2.count()) > 0 && /Confirm the payment/.test(await card2.innerText()), 30_000)
  await card2.locator('[data-takeover-cancel]').click()
  const asked = await until(async () => {
    const c = vm.update().get(chatId)
    return c && !c.head.running && c.items.some((i) => i.kind === 'text' && /pressed Cancel/.test(i.text))
  }, 30_000)
  check('x', 'Cancel: the dot stops that step and is told to ask', !!asked)
  await sleep(500)
  await shot('mac-07-cancelled')

  // The host can stay on this Mac while the browser is still private to the Dot on the runner.
  await page.evaluate(() => window.helm.dotsRemote.setHome('mac'))
  const local = await page.evaluate(() => window.helm.dots.create({ name: 'Local Beacon', brain: 'claude', model: 'haiku', look: { color: 'blue', shape: 'circle' } }))
  await page.locator(`[data-sidebar-dot="${local.id}"]`).click({ force: true })
  await composer.fill([
    `mcp helm-browser browser_navigate ${JSON.stringify({ url: `${siteUrl}/inbox` })}`,
    'mcp helm-browser browser_needs_you {"what":"Sign in to the local Dot’s private browser"}',
    'mcp helm-browser browser_snapshot {}'
  ].join('\n'))
  await composer.press('Enter')
  await card2.locator('[data-takeover-take]').click()
  const localReady = await until(async () => /You’re in control/.test(await status.innerText()) && await canvas.isVisible(), 20_000)
  check('l', 'a Mac-hosted Dot hands over its own browser on the runner', !!localReady)
  await shot('mac-08-local-dot-take-control')
  await page.locator('[data-screen-done]').click()
  const localSnapshot = () => {
    const path = join(tmp, 'helm-fake-claude.jsonl')
    if (!existsSync(path)) return null
    return readFileSync(path, 'utf8').trim().split('\n').map((line) => JSON.parse(line)).find((call) => call.tool === 'browser_snapshot')
  }
  const localReply = await until(async () => localSnapshot(), 20_000)
  check('l', 'the Mac-hosted engine reads the remote page after Done, without sharing the hosted Dot’s login',
    localReply?.isError === false && localReply.answer.includes('Sign in - Fake Mail'), localReply?.answer)
  check('l', 'the Mac-hosted Dot never appears as a runner-hosted chat', !vm.update().has(`dot_${local.id}`))

} catch (err) {
  failed++
  console.log(`FAIL  crashed: ${err?.stack ?? err}`)
  await page?.screenshot({ path: join(shotsDir, 'crash.png') }).catch(() => undefined)
  console.log(runnerOut.slice(-3000))
} finally {
  watcher?.close()
  await app?.close().catch(() => undefined)
  runner.kill('SIGTERM')
  site.close()
  await sleep(1500)
  writeFileSync(join(shotsDir, 'runner.log'), runnerOut.replaceAll(PASSWORD, '<password>'))
  if (!keep) rmSync(scratch, { recursive: true, force: true })
  else console.log(`kept ${scratch}`)
}
console.log(failed ? `\n${failed} FAILED` : '\nall passed')
process.exit(failed ? 1 : 0)
