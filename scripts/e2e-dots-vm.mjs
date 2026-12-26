#!/usr/bin/env node
/**
 * The user's dots on the user's dots computer, end to end, hidden and free: the dot runner (out/runner, the same
 * program the VM runs) started here on 127.0.0.1 with the fake brain and a scratch data folder,
 * the REAL Helm app (scratch HOME and profile) linked to it, and with --ios=<signed simulator
 * Helm.app> the iPhone app in a headless simulator (never a window, no sound).
 *
 *   r  the runner starts and answers /v1/hello; `dots-runner pair` hands out a code
 *   p  Settings > Dots: Pair it, CLI approval, paired Mac approval for a second device; --code checks fallback
 *   m  Move: this Mac's dot goes to the runner (its job file too) and is gone from the Mac
 *   s  the Dots screens show the runner's dots; a chat with one runs THERE (the runner's chat has
 *      the user's message and the fake brain's answer) and shows here
 *   a  Ask for approval: the dot's card shows here, Allow from here, the turn finishes there
 *   b  back to This Mac: the runner's dots leave the screens
 *   i  (--ios) the iPhone app pairs with the runner, gets the dots, says something to one
 *
 *   npm run build:runner && npm run package && node scripts/safe-run.mjs node scripts/e2e-dots-vm.mjs [--ios=<app>] [--shots=<dir>] [--keep]
 *   npm run build:runner && npm run build && node scripts/safe-run.mjs node scripts/e2e-dots-vm.mjs --dev
 */
import './lib/forget-dist-on-exit.mjs'
import { _electron } from './lib/hidden-app.mjs'
import { execFileSync, spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertSafeRun, sanitizeEnv } from './lib/safe-run.mjs'
import { LinkClient, mirrorOf, pair } from './lib/dots-link-client.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const keep = argv.includes('--keep')
const useCode = argv.includes('--code')
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const iosApp = arg('ios')
const shotsDir = arg('shots') ?? join(root, 'docs', 'screenshots', 'dots-vm')
const runnerJs = join(root, 'out', 'runner', 'dots-runner.mjs')
const exe = dev ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
if (!existsSync(runnerJs)) {
  console.error('No runner. Run `npm run build:runner` first.')
  process.exit(2)
}
if (exe && !existsSync(exe)) {
  console.error(`No app at ${exe}. Run \`npm run package\` first (or pass --dev).`)
  process.exit(2)
}

const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-dots-vm-'))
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
const freePort = () =>
  new Promise((done) => {
    const s = createServer()
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => done(port))
    })
  })
mkdirSync(shotsDir, { recursive: true })

// ---- the dots computer, here
const port = await freePort()
const base = `http://127.0.0.1:${port}`
const phonePort = await freePort()
const runnerEnv = { ...sanitizeEnv(process.env).env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete runnerEnv[k]
Object.assign(runnerEnv, {
  HOME: join(scratch, 'vm-home'),
  HELM_DOTS_DATA: join(scratch, 'vm-data'),
  HELM_DOTS_APP: root,
  HELM_DOTS_HOST: '127.0.0.1',
  HELM_DOTS_PORT: String(port),
  HELM_DOTS_NAME: 'test-vm (dots)',
  HELM_FAKE_ENGINE: '1',
  HELM_DOTS_TEST_PAIR_LOOPBACK: '1',
  TMPDIR: `${tmp}/`
})
mkdirSync(runnerEnv.HOME, { recursive: true })
assertSafeRun({ env: runnerEnv, cwd: root })
const runner = spawn(process.execPath, [runnerJs, 'serve'], { env: runnerEnv, cwd: root, stdio: ['ignore', 'pipe', 'pipe'] })
let runnerOut = ''
runner.stdout.on('data', (d) => (runnerOut += d))
runner.stderr.on('data', (d) => (runnerOut += d))
const admin = (...args) => execFileSync(process.execPath, [runnerJs, ...args], { env: runnerEnv, encoding: 'utf8', timeout: 15_000 })
const code = () => {
  const out = admin('pair')
  return /Pairing code: (\d{6})/.exec(out)?.[1]
}

const env = { ...sanitizeEnv(process.env).env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL', 'HELM_FAKE_ENGINE']) delete env[k]
Object.assign(env, {
  HOME: home,
  HELM_HIDDEN: '1',
  HELM_PHONE_HOST: '127.0.0.1',
  HELM_PHONE_PORT: String(phonePort),
  HELM_DOTS_TEST_TARGET: `127.0.0.1:${port}`,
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

let app
let watcher
let page
try {
  // ------------------------------------------------- (r) the runner
  const hello = await until(async () => (await (await fetch(`${base}/v1/hello`)).json()).helm === true, 20_000)
  check('r', 'the dot runner answers on its address', !!hello, runnerOut)
  const first = code()
  check('r', '`dots-runner pair` hands out a 6-digit code', !!first, first)
  // A second desktop, to see what really is on the dots computer.
  const w = await pair(base, code(), 'E2E watcher')
  watcher = new LinkClient(base, w.token, 'E2E watcher')
  await watcher.open()
  watcher.send({ k: 'dots-sub' })
  const vm = mirrorOf(watcher)
  const vmDots = async () => (await watcher.call('list')).dots

  app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 240_000 })
  page = await app.firstWindow()
  page.on('pageerror', (e) => console.log(`[window error] ${e.message}`))
  page.on('console', (m) => m.type() === 'error' && console.log(`[window console] ${m.text().slice(0, 300)}`))
  page.setDefaultTimeout(30_000)
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
  await page.reload()
  await page.waitForFunction(() => !!window.helm)

  // A dot on this Mac first (moved later), with its job.
  const iris = await page.evaluate(() => window.helm.dots.create({ name: 'Iris', look: { color: 'pink', shape: 'star4' } }))
  await page.evaluate((id) => window.helm.dots.update({ id, role: 'Inbox helper' }), iris.id).catch(() => undefined)
  const irisJob = join(iris.dir, 'instructions.md')
  check('m', 'a dot on this Mac to move', existsSync(irisJob), iris.dir)

  // ------------------------------------------------- (p) pair in Settings > Dots
  await page.getByRole('button', { name: /^Settings and more/ }).click({ force: true })
  await page.getByRole('menuitem', { name: /^Settings/ }).click({ force: true })
  await page.locator('[data-settings-nav]').waitFor()
  await page.getByRole('button', { name: 'Heroes' }).click({ force: true })
  if (useCode) {
    await page.locator('[data-dots-host]').fill('127.0.0.1')
    await page.locator('[data-dots-port]').fill(String(port))
    await page.locator('[data-dots-code]').fill(code())
    await page.locator('[data-dots-pair]').click()
  } else {
    await page.locator('[data-dots-request-pair]').click()
    await page.getByText('Waiting for approval').waitFor()
    check('p', 'one click leaves the address and code fields empty',
      !await page.locator('[data-dots-host]').inputValue() && !await page.locator('[data-dots-code]').inputValue())
    const req = /^([a-f0-9]{10})  (.+?)  127\.0\.0\.1  expires .+/.exec(admin('requests'))
    check('p', 'the VM lists this Mac by name with an expiry', !!req && req[2].length > 0)
    if (!req) throw new Error('No Mac pairing request on the runner')
    check('p', 'the Mac has saved no pairing credential before approval', !existsSync(join(env.HELM_USER_DATA, 'dots-remote.json')))
    check('p', 'the VM operator can approve the request', /Approved/.test(admin('approve', req[1])))
  }
  const online = await until(async () => /Connected: test-vm \(dots\)/.test(await page.locator('[data-setting="dots-home"]').innerText()), 20_000)
  check('p', 'Pair: Settings says Connected to the dots computer', !!online, await page.locator('[data-setting="dots-home"]').innerText().catch(() => ''))
  await page.screenshot({ path: join(shotsDir, 'settings-dots-paired.png') })
  if (!useCode) {
    check('p', 'the Mac saved the credential after approval', !!JSON.parse(readFileSync(join(env.HELM_USER_DATA, 'dots-remote.json'), 'utf8')).token)
    await page.evaluate(async () => {
      const current = await window.helm.settings.get()
      await window.helm.settings.save({ ...current, phone: { enabled: true } })
    })
    const offer = await until(() => page.evaluate(() => window.helm.phone.pair()))
    if (!offer) throw new Error('The scratch Mac phone link did not start')
    const phoneBase = `http://127.0.0.1:${phonePort}`
    const primary = new LinkClient(phoneBase, (await pair(phoneBase, offer.code, 'Fixture iPhone')).token, 'Fixture iPhone')
    try {
      await primary.open()
      const answer = await primary.act({ k: 'dots-pair-target' })
      check('p', 'the paired iPhone receives the runner address over its Mac link', answer.ok && answer.target?.host === '127.0.0.1' && answer.target?.port === port)
    } finally { primary.close() }
    const pairing = (path, body) => fetch(`${base}/v1/pairing/${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
    }).then((res) => res.json())
    const phone = await pairing('request', { name: 'Fixture iPhone' })
    const verify = { id: phone.id, proof: phone.proof }
    check('p', 'the test iPhone waits for approval', (await pairing('status', verify)).state === 'pending')
    await page.getByText('Pair Fixture iPhone?').waitFor()
    await page.locator(`[data-dots-approve-pair="${phone.id}"]`).click()
    const approved = await until(async () => {
      const answer = await pairing('status', verify)
      return answer.state === 'approved' && answer
    })
    const second = new LinkClient(base, approved.token, 'Fixture iPhone')
    try {
      await second.open()
      check('p', 'the Mac approved the test iPhone and its own token works', !!approved.device)
    } finally { second.close() }
    const audit = readFileSync(join(runnerEnv.HELM_DOTS_DATA, 'state', 'pair-approvals.jsonl'), 'utf8')
    check('p', 'both approvals are audited and the proof and phone token stay out of the log',
      audit.trim().split('\n').length === 2 && audit.includes('Fixture iPhone') && !audit.includes(approved.token) && !audit.includes(phone.proof))
  }

  // ------------------------------------------------- (m) Move
  await page.locator('[data-dots-move]').click()
  await page.locator('[data-dots-move-confirm]').click()
  const moved = await until(async () => (await vmDots()).find((d) => d.name === 'Iris'), 20_000)
  check('m', 'Move: the Mac’s dot is on the dots computer', !!moved, JSON.stringify(await vmDots().catch(() => null)))
  check('m', 'its job file moved with it', !!moved && existsSync(join(moved.dir, 'instructions.md')) && moved.dir.startsWith(join(scratch, 'vm-data')), moved?.dir)
  check('m', 'it is gone from the Mac’s own dots (its folder stays)', (await page.evaluate(() => window.helm.dotsRemote.localCount())) === 0 && existsSync(irisJob))
  const status = await page.evaluate(() => window.helm.dotsRemote.status())
  check('m', 'and the dots now run on the dots computer', status.home === 'remote' && status.state === 'online', JSON.stringify(status))
  await page.screenshot({ path: join(shotsDir, 'settings-dots-moved.png') })
  await page.keyboard.press('Escape')
  await page.locator('[data-settings-nav]').waitFor({ state: 'detached' })

  // ------------------------------------------------- (s) the screens and a chat there
  const made = await page.evaluate(() => window.helm.dots.create({ name: 'Penny', look: { color: 'blue', shape: 'circle' } }))
  check('s', 'a dot created from this Mac is made on the dots computer', !!made?.id && (await vmDots()).some((d) => d.id === made.id), JSON.stringify(made))
  const row = await until(async () => page.locator(`[data-sidebar-dot="${made.id}"]`).isVisible(), 15_000)
  check('s', 'the sidebar lists the dots computer’s dots', !!row && (await page.locator(`[data-sidebar-dot="${moved?.id}"]`).isVisible()))
  await page.locator(`[data-sidebar-dot="${made.id}"]`).click({ force: true })
  const composer = page.locator('[data-dot-composer] textarea')
  await composer.waitFor()
  await composer.fill('hello from the Mac')
  await composer.press('Enter')
  const chatId = `dot_${made.id}`
  const ran = await until(async () => {
    const c = vm.update().get(chatId)
    return c && c.head.running === false && c.items.some((i) => i.kind === 'user' && i.text === 'hello from the Mac') && c.items.some((i) => i.kind === 'text') ? c : null
  }, 30_000)
  check('s', 'the message ran on the dots computer (the user\'s words + the fake brain’s answer there)', !!ran, JSON.stringify(vm.update().get(chatId)?.items?.slice(0, 3)))
  const shown = await until(async () => (await page.locator('[data-dot-chat]').innerText()).includes('hello from the Mac'), 15_000)
  check('s', 'and the chat shows here', !!shown)
  const saved = await page.evaluate(() => window.helm.state.loadSync() ?? '')
  check('s', 'the mirrored chat is never saved on the Mac', !saved.includes('hello from the Mac'))
  await sleep(800)
  await page.screenshot({ path: join(shotsDir, 'dot-chat-remote.png') })

  // ------------------------------------------------- (a) a card answered from here
  watcher.send({ k: 'access', id: 'x1', chat: chatId, access: 'ask' })
  await until(async () => vm.update().get(chatId)?.head.access === 'ask', 10_000)
  await composer.fill('please ask before you run the tests')
  await composer.press('Enter')
  const waitingCard = () => page.locator('[data-dot-chat] [data-approval="waiting"]').first()
  const card = await until(async () => (await waitingCard().count()) > 0, 30_000)
  check('a', 'the dot’s question from the dots computer shows here', !!card)
  await page.screenshot({ path: join(shotsDir, 'dot-ask-remote.png') })
  if (card) {
    await waitingCard().locator('[data-choice-option="0"]').click()
  }
  const allowed = await until(async () => {
    const c = vm.update().get(chatId)
    return c && !c.head.running && c.items.some((i) => i.kind === 'approval' && i.state === 'allowed') && c.items.some((i) => i.kind === 'text' && /All 12 tests pass/.test(i.text))
  }, 30_000)
  check('a', 'Allow from here: the turn finished on the dots computer', !!allowed, JSON.stringify(vm.update().get(chatId)?.items?.filter((i) => i.kind === 'approval')))

  // ------------------------------------------------- (b) back to This Mac
  await page.evaluate(() => window.helm.dotsRemote.setHome('mac'))
  const gone = await until(async () => !(await page.locator(`[data-sidebar-dot="${made.id}"]`).isVisible()), 10_000)
  check('b', 'This Mac: the dots computer’s dots leave the screens', !!gone)
  await page.evaluate(() => window.helm.dotsRemote.setHome('remote'))
  check('b', 'and come back with My dots computer', !!(await until(async () => page.locator(`[data-sidebar-dot="${made.id}"]`).isVisible(), 10_000)))

  // ------------------------------------------------- (i) the iPhone app
  if (iosApp) {
    const { runIosDotsVm } = await import('./lib/phone-ios-dots-vm.mjs')
    await runIosDotsVm({ app: iosApp, port, code, dotId: made.id, chatId, out: shotsDir, check, sleep, until, vm, vmDots })
  }
} catch (err) {
  failed++
  console.log(`FAIL  crashed: ${err?.stack ?? err}`)
  await page?.screenshot({ path: join(shotsDir, 'crash.png') }).catch(() => undefined)
  console.log(runnerOut.slice(-2000))
} finally {
  watcher?.close()
  await app?.close().catch(() => undefined)
  runner.kill('SIGTERM')
  await sleep(500)
  if (!keep) rmSync(scratch, { recursive: true, force: true })
  else console.log(`kept ${scratch}`)
}
console.log(failed ? `\n${failed} FAILED` : '\nall passed')
process.exit(failed ? 1 : 0)
