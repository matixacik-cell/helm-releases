#!/usr/bin/env node
/**
 * Setting up the Heroes' own computer inside the app, end to end, hidden and free: the REAL app (scratch HOME and
 * profile), the REAL Heroes program (out/runner, fake brain) on 127.0.0.1, and in between a fake SSH server and a fake
 * DigitalOcean (src/main/hero-computer/testing.ts). The server's scripts really run, in a scratch home; setup.sh and
 * the making of the user need a real Linux root and are stand-ins.
 *
 *   o  Use my own: address, password, fingerprint, a computer that is too small, the install, a line that drops
 *      in the middle, Claude's code, one key, the Hero moves in, and it comes back by itself after another drop
 *   r  Get one for me: sign-in, live prices, one rented, Done says what it costs; then a failed one is deleted
 *
 *   npm run build:runner && npm run build && node scripts/dots-vm/pack.mjs --no-build --archive=out/heroes-computer.tgz
 *   npm run e2e:hero-computer -- --dev [--only=o,r] [--shots=<dir>] [--keep]
 */
import './lib/forget-dist-on-exit.mjs'
import { _electron } from './lib/hidden-app.mjs'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { rolldown } from 'rolldown'
import { assertSafeRun, sanitizeEnv } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const dev = argv.includes('--dev')
const only = arg('only')?.split(',')
const exe = dev ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
const shots = arg('shots') ?? join(root, 'docs', 'screenshots', 'hero-computer')
const runnerJs = join(root, 'out', 'runner', 'dots-runner.mjs')
for (const f of [runnerJs, exe ?? join(root, 'out', 'heroes-computer.tgz')]) {
  if (existsSync(f)) continue
  console.error(`Missing ${f}. The commands are at the top of this script.`)
  process.exit(2)
}
const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-hero-computer-'))
mkdirSync(shots, { recursive: true })
let failed = 0
const check = (step, name, pass, detail = '') => {
  if (!pass) failed++
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail && !pass ? `  -- ${String(detail).slice(0, 500)}` : ''}`)
}
const until = async (fn, ms = 25_000) => {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await new Promise((r) => setTimeout(r, 60))) {
    const v = await Promise.resolve().then(fn).catch(() => null)
    if (v) return v
  }
  return null
}
const freePort = () => new Promise((done) => {
  const s = createServer()
  s.listen(0, '127.0.0.1', () => {
    const { port } = s.address()
    s.close(() => done(port))
  })
})

// The fakes are TypeScript next to the code they stand in for.
const bundle = await rolldown({ input: join(root, 'src/main/hero-computer/testing.ts'), platform: 'node', external: ['ssh2'], resolve: { alias: { '@shared': join(root, 'src/shared') } } })
const fakes = join(root, 'out', 'e2e-hero-computer', 'testing.mjs')
await bundle.write({ file: fakes, format: 'esm' })
const { fakeBox, fakeOcean } = await import(pathToFileURL(fakes).href)

const cleanups = []
let last
const PRIVATE = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL', 'HELM_FAKE_ENGINE']
const plainEnv = () => {
  const env = { ...sanitizeEnv(process.env).env }
  for (const k of PRIVATE) delete env[k]
  return env
}

/** A fake server with the real Heroes program behind it. */
async function world(name) {
  const dir = join(scratch, name)
  for (const d of ['vm-home', 'vm-data', 'tmp']) mkdirSync(join(dir, d), { recursive: true })
  const port = await freePort()
  const env = { ...plainEnv(), HOME: join(dir, 'vm-home'), HELM_DOTS_DATA: join(dir, 'vm-data'), HELM_DOTS_APP: root, HELM_DOTS_HOST: '127.0.0.1', HELM_DOTS_PORT: String(port), HELM_DOTS_NAME: 'Heroes computer', HELM_FAKE_ENGINE: '1', TMPDIR: `${join(dir, 'tmp')}/` }
  assertSafeRun({ env, cwd: root })
  const runner = spawn(process.execPath, [runnerJs, 'serve'], { env, cwd: root, stdio: 'ignore' })
  cleanups.push(() => runner.kill('SIGKILL'))
  await until(async () => (await (await fetch(`http://127.0.0.1:${port}/v1/hello`)).json()).helm === true)
  const box = await fakeBox(join(dir, 'vm-home'))
  cleanups.push(() => box.close())
  box.program = port
  box.helmDots = (cmd) => (cmd === 'pair' ? execFileSync(process.execPath, [runnerJs, 'pair'], { env, encoding: 'utf8', timeout: 15_000 }) : null)
  return { dir, box, vmData: join(dir, 'vm-data') }
}

let homes = 0
async function launch(w, more = {}) {
  const home = join(w.dir, `home-${++homes}`)
  mkdirSync(home)
  const env = {
    ...plainEnv(), HOME: home, HELM_HIDDEN: '1', HELM_PHONE_HOST: '127.0.0.1', HELM_PHONE_PORT: String(await freePort()),
    HELM_USER_DATA: join(w.dir, 'userData'), HELM_ENV_FILE: join(w.dir, 'helm.env'), HELM_CHATS_DIR: join(w.dir, 'Chats'), HELM_HOME: join(w.dir, 'Tinihero-Home'),
    HELM_SKILLS_DIR: join(w.dir, 'skills'), HELM_CLAUDE_DIR: join(w.dir, 'claude'), HELM_WORKTREES_DIR: join(w.dir, 'worktrees'), HELM_AUTOMATIONS_OS: 'off',
    HELM_UPDATE_DELAY_MS: '600000000', HELM_CLAUDE_PATH: join(root, 'scripts', 'lib', 'fake-claude.mjs'), HELM_TEST_HERO_VAULT: join(w.dir, 'vault.json'), TMPDIR: `${join(w.dir, 'tmp')}/`, ...more
  }
  writeFileSync(env.HELM_ENV_FILE, 'DEEPSEEK_API_KEY=sk-fake-deepseek-77aa\nOPENAI_API_KEY=sk-fake-openai-55bb\n')
  assertSafeRun({ env, cwd: root })
  const app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 60_000 })
  cleanups.push(() => app.close().catch(() => undefined))
  const page = await app.firstWindow()
  page.on('pageerror', (e) => console.log(`[window error] ${e.message}`))
  page.setDefaultTimeout(12_000)
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
  await page.reload()
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => window.helm.dots.create({ name: 'Iris', look: { color: 'pink', shape: 'star4' } }))
  const at = (name) => page.locator(`[data-hero-computer-${name}]`)
  const state = () => page.evaluate(() => window.helm.heroComputer.state())
  const settings = async () => {
    await page.getByRole('button', { name: /^Settings and more/ }).click({ force: true })
    await page.getByRole('menuitem', { name: /^Settings/ }).click({ force: true })
    await page.locator('[data-settings-nav]').waitFor()
    await page.getByRole('button', { name: 'Heroes' }).click({ force: true })
  }
  last = { page, state }
  return {
    app, page, at, state, settings, userData: env.HELM_USER_DATA,
    shot: async (name) => { await page.waitForTimeout(250); await page.screenshot({ path: join(shots, `${name}.png`) }) },
    phase: (p, ms) => until(async () => (await state()).phase === p, ms),
    open: async () => {
      await settings()
      await page.locator('[data-dots-set-up]').click({ force: true })
      await page.locator('[data-hero-computer="start"]').waitFor()
    }
  }
}

/** Every text file under a folder, for secrets that must not be there. */
const holds = (dir, needle) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name)).filter((f) => statSync(f).size < 20_000_000 && readFileSync(f).includes(needle))

async function own() {
  const w = await world('own')
  const a = await launch(w)
  await a.open()
  const ways = await a.at('way').count()
  check('o', 'two ways are a choice; one way is the address at once, never a choice of one', ways === ((await a.state()).canRent ? 2 : 0), ways)
  if (ways) await a.page.locator('[data-hero-computer-way="own"]').click()
  await a.at('address').fill(`127.0.0.1:${w.box.port}`)
  await a.at('user').fill('root')
  await a.at('password').fill('not it')
  await a.shot('01-own-address')
  await a.at('find').click()
  await a.phase('own')
  await a.at('connect').click()
  check('o', 'a wrong password is said plainly', !!(await until(async () => /did not accept/.test(await a.at('problem').innerText()))))
  const good = w.box.look
  w.box.look = good.replace('memory=4000000', 'memory=900000')
  await a.at('password').fill(w.box.password)
  await a.at('connect').click()
  check('o', 'a computer that is too small is said plainly', !!(await until(async () => /0\.9 GB of memory/.test(await a.at('problem').innerText()))))
  await a.shot('02-own-too-small')
  w.box.look = good
  await a.at('password').fill(w.box.password)
  await a.shot('03-own-sign-in')
  await a.at('connect').click()
  await until(async () => (await a.state()).step === 'install')
  await a.shot('04-moving-in')
  w.box.drop()
  check('o', 'it installs, survives a dropped line and pairs', !!(await a.phase('subscriptions', 60_000)), JSON.stringify(await a.state()))
  await a.page.locator('[data-hero-computer-sub-start="claude"]').click()
  await a.at('paste').waitFor()
  await a.shot('05-claude-code')
  await a.at('paste').fill('code-from-page#1')
  await a.page.keyboard.press('Enter')
  check('o', 'Claude signs in there with its own code', !!(await until(async () => (await a.state()).subscriptions.find((x) => x.id === 'claude').state === 'on')))
  const keyRows = await a.at('api-key').count()
  await a.page.locator('[data-hero-computer-api-key="deepseek"]').click()
  await until(async () => (await a.state()).keys.find((k) => k.id === 'deepseek').saved)
  check('o', 'only the ticked key went there', keyRows === 2 && w.box.stdin['key deepseek'] === 'sk-fake-deepseek-77aa' && !('key openai' in w.box.stdin), JSON.stringify([keyRows, Object.keys(w.box.stdin)]))
  await a.shot('06-subscriptions')
  await a.at('finish').click()
  await a.at('move').waitFor().catch(() => undefined)
  await a.shot('07-ready')
  await a.page.getByRole('button', { name: /^Move/ }).last().click()
  const there = await until(() => holds(w.vmData, 'Iris').length > 0)
  check('o', 'the Hero moved to that computer', !!there)
  const status = await until(async () => { const s = await a.page.evaluate(() => window.helm.dotsRemote.status()); return s.state === 'online' && s.home === 'remote' && s })
  check('o', 'and Heroes run there, reached through SSH', status?.ssh === true && w.box.forwards.every((f) => f.ip === '127.0.0.1' && f.port === 47861), JSON.stringify(status))
  await a.shot('08-heroes-computer')
  const before = w.box.logins
  w.box.drop()
  check('o', 'after the line drops it comes back by itself', !!(await until(async () => w.box.logins > before && (await a.page.evaluate(() => window.helm.dotsRemote.status())).state === 'online')))
  check('o', 'the password and Claude’s code are in no file here or there', holds(w.dir, w.box.password).length + holds(w.dir, 'code-from-page').length === 0, holds(w.dir, w.box.password).join(' '))
  check('o', 'the app’s own key is in no file but the secure storage (here the test’s vault)', holds(a.userData, 'OPENSSH PRIVATE KEY').length === 0)
  await a.settings()
  await a.shot('09-settings')
  await a.app.close()

  // The next start finds its way back with no hands.
  const b = await launch(w)
  check('o', 'the next start connects by itself', !!(await until(async () => (await b.page.evaluate(() => window.helm.dotsRemote.status())).state === 'online')))
  await b.app.close()
}

async function rent() {
  const w = await world('rent')
  const ocean = await fakeOcean()
  cleanups.push(() => ocean.close())
  const keys = setInterval(() => w.box.keys.set('root', ocean.sshKeys.map((k) => k.public_key)), 20)
  cleanups.push(() => clearInterval(keys))
  const a = await launch(w, { HELM_TEST_DIGITALOCEAN: ocean.url, HELM_TEST_SSH_PORT: String(w.box.port) })
  const signIn = async () => {
    await a.page.locator('[data-hero-computer-way="rent"]').click()
    const url = await until(async () => (await a.state()).signInUrl)
    await a.shot('11-rent-sign-in')
    await fetch(url)
    await a.phase('offer')
  }
  await a.open()
  await a.shot('10-start')
  await signIn()
  await a.shot('12-rent-offer')
  check('r', 'the button says what it costs, and nothing exists yet', /Rent it for \$24 a month/.test(await a.at('buy').innerText()) && ocean.droplets.length === 0, await a.at('buy').innerText())
  // A first one that fails: it says so, and deletes it.
  w.box.prepareCode = 9
  await a.at('buy').click()
  await a.phase('problem')
  check('r', 'when a step fails it says the computer exists and costs money', /exists\. DigitalOcean bills \$24 a month/.test(await a.at('exists').innerText()))
  await a.shot('13-rent-stopped')
  await a.at('delete').click()
  await a.shot('14-rent-delete')
  await a.at('delete-sure').click()
  check('r', 'Delete it deletes it', !!(await a.phase('start')) && ocean.droplets.length === 0)
  w.box.prepareCode = 0
  await signIn()
  await a.at('buy').click()
  check('r', 'the next one is rented once and set up', !!(await a.phase('subscriptions', 60_000)) && ocean.droplets.length === 1, JSON.stringify(await a.state()))
  await a.at('finish').click()
  await a.phase('done')
  await a.shot('15-rent-ready')
  check('r', 'the last screen says the bill goes on', /DigitalOcean bills you \$24 a month/.test(await a.at('bill').innerText()))
  await a.at('move').click()
  await until(async () => (await a.page.evaluate(() => window.helm.dotsRemote.status())).home === 'remote')
  await a.settings()
  check('r', 'Forget says that the bill goes on', !!(await until(async () => /DigitalOcean keeps billing \$24 a month/.test(await a.page.locator('[data-setting="dots-move"]').innerText()))))
  check('r', 'the access to DigitalOcean is given back', ocean.revoked.length >= 1)
  await a.app.close()
}

try {
  if (!only || only.includes('o')) await own()
  if (!only || only.includes('r')) await rent()
} catch (e) {
  failed++
  console.log(`FAIL  ${e?.stack ?? e}`)
  console.log(JSON.stringify(await last?.state().catch(String)))
  await last?.page.screenshot({ path: join(shots, 'failed.png') }).catch(() => undefined)
} finally {
  for (const c of cleanups.reverse()) await c()
  if (!argv.includes('--keep')) rmSync(scratch, { recursive: true, force: true, maxRetries: 5 })
}
console.log(failed ? `\n${failed} failed` : '\nAll passed')
process.exit(failed ? 1 : 0)
