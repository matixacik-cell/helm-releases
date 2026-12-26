#!/usr/bin/env node
/**
 * Saved logins and My details in the REAL app, hidden and free, with made-up ZZ-TEST entries only.
 *
 *   node scripts/safe-run.mjs node scripts/e2e-logins.mjs [--dev] [--exe=<Helm>] [--shots=<dir>] [--only=k,p,a,r,f,u,l]
 *
 * (k) the lock: this PC's security chip answers, and a file locked on another PC does not open (Windows)
 *     GitHub's machine has no chip. There the real helper has to refuse; then the rest runs with a helm-tools built here
 *     with its key in software (Cargo feature test-key-in-software), put into this throwaway copy of the app.
 * (p) both pages open  (a) add a login and a detail  (r) quit, start again: still there
 * (f) the AI's sign_in tool and a form, in the real Edge on a made-up site on this machine (GitHub's Windows machine; elsewhere
 *     only the refusal, on the fake computer). The "AI" is scripts/lib/fake-claude.mjs, through Helm's real MCP server.
 * (u) another Windows account on this PC cannot open the file (GitHub's Windows machine only)
 * (l) the password is in no file Helm wrote, no log and no chat
 */
import './lib/forget-dist-on-exit.mjs'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:https'
import { tmpdir, userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { assertSafeRun, sanitizeEnv } from './lib/safe-run.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const isWin = process.platform === 'win32'
const github = isWin && process.env.GITHUB_ACTIONS === 'true'
const dev = argv.includes('--dev')
const exe = dev ? undefined : (arg('exe') ?? join(root, 'dist', ...(isWin ? ['win-unpacked', 'Helm.exe'] : ['mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'])))
if (exe && !existsSync(exe)) { console.error(`No app at ${exe}.`); process.exit(2) }
const tools = dev ? join(root, 'native', 'helm-tools', 'target', 'release', 'helm-tools.exe') : join(dirname(exe), 'resources', 'native', 'tinihero-tools.exe')
const shots = arg('shots')
if (shots) mkdirSync(shots, { recursive: true })
const only = arg('only')?.split(',')
const want = (k) => !only || only.includes(k)
const computer = isWin ? 'PC' : 'Mac'

/** A made-up secret, locked by `helm-tools seal wrap` on another of GitHub's machines. It must never open here. */
const LOCKED_ELSEWHERE = 'AQAAANCMnd8BFdERjHoAwE/Cl+sBAAAAJO/Tzb1y1kKgm+2nz0ryygAAAAACAAAAAAAQZgAAAAEAACAAAAAcRIjFa4Viovi3e6C6rwXPDYCyiO37IX2PUKOfk9GjCwAAAAAOgAAAAAIAACAAAAClcxQT0yCJEcGpQ76NylYZ1lXFMFwbsou51DP9y8GgPhABAAB9t3gTtzGwL/tNokPeFw/pypoQvLJWrbPZGtO5VNV/aKxBggv9AawDAxUOxKjvhZAeJUCvrSdokgQ3obAV0RQu/ICErPeZox3vDXakCtXdcBbfjV3ClSk0cvXYoeWzaGr/zkYaJ+9hDKs/KrsCwKnuzylK5uuhVhHhU5LmzN5u9iv3I4EgHV7jbHPJJBV0+VI5uG6ZdYmdwLcsQUQotwF8DXoUqMmNlOZnfzTvpNKWrkWlc2AFp7ACp4HMODpmqQbnmlTRcQgCrAKYaz7IFAS7vM11R3z0iw9ilHrcM1u7x4MUuYbS+kqkNSaIlgCPBcM3dMQgcQPtHDN5JrU6Yn0GerijZEHBrJce5dZSKz88GUAAAACtEOV8DkqN/4o7YXVFDSsqUUD8+cQU08AYDvpEBBiexv5vZN7Aty1ySVMOamHViDdjW19o4epvnoASBkvPU/o1'

const scratch = mkdtempSync(join(tmpdir(), 'zz-logins-'))
const at = (...p) => join(scratch, 'helm', ...p)
for (const d of ['home', 'tmp']) mkdirSync(at(d), { recursive: true })
writeFileSync(at('helm.env'), '')
const env = { ...sanitizeEnv(process.env).env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete env[k]
Object.assign(env, {
  HOME: at('home'), ...(isWin ? {} : { TMPDIR: at('tmp') + '/' }), HELM_HIDDEN: '1', HELM_SCALE: '1', HELM_TEST_VAULT: '1',
  HELM_USER_DATA: at('userData'), HELM_ENV_FILE: at('helm.env'), HELM_CHATS_DIR: at('Chats'), HELM_HOME: at('Tinihero-Home'),
  HELM_SKILLS_DIR: at('skills'), HELM_CLAUDE_DIR: at('claude'), HELM_WORKTREES_DIR: at('worktrees'),
  HELM_AUTOMATIONS_OS: 'off', HELM_UPDATE_DELAY_MS: '600000000',
  HELM_CLAUDE_PATH: join(root, 'scripts', 'lib', 'fake-claude.mjs'),
  ...(github ? { HELM_COMPUTER_HELPER: join(root, 'scripts', 'lib', 'windows-helper.mjs'), HELM_COMPUTER_FAKE_EXE: tools }
    : { HELM_COMPUTER_HELPER: join(root, 'scripts', 'lib', 'fake-sign-in.mjs') })
})
assertSafeRun({ env, cwd: root })

let failed = 0
const record = (step, name, pass, detail = '') => {
  if (!pass) failed++
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail ? `  -- ${String(detail).replace(/\s+/g, ' ').slice(0, 600)}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms = 20_000, every = 100) {
  const t0 = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() - t0 > ms) return null
    await sleep(every)
  }
}

// Letters only: a run of digits could read as a card number, which Helm refuses to save.
const word = () => randomBytes(12).toString('hex').replace(/\d/g, (d) => 'ghijklmnop'[d])
const password = `ZZ-TEST-${word()}`
// Elsewhere: the one sign-in page of the fake computer.
const SITE = github ? 'zz-test.example' : 'accounts.atlas.example'
const USER = 'zz-test-user@zz-test.example'
const PERSON = `ZZ-TEST Person ${word()}`
const sha = (s) => createHash('sha256').update(s).digest('hex').slice(0, 12)
const vaultFile = at('userData', 'logins.enc')
// The sign-in card is "Ask for approval" only.
mkdirSync(at('userData'), { recursive: true })
writeFileSync(at('userData', 'settings.json'), JSON.stringify({ general: { defaultAccess: 'ask' } }))
/** Every way the password could lie in a file. */
const shapes = [Buffer.from(password), Buffer.from(password, 'utf16le'), ...[0, 1, 2].map((n) => Buffer.from(Buffer.from('x'.repeat(n) + password).toString('base64').slice(n ? 4 : 0, -4)))]
const holds = (buf) => shapes.some((s) => buf.includes(s))
const seal = (command, input) => {
  const r = spawnSync(tools, ['seal', command], { input, timeout: 40_000, killSignal: 'SIGKILL', windowsHide: true })
  return { code: r.status, out: r.stdout ?? Buffer.alloc(0), why: `exit ${r.status} ${r.stderr ?? ''}`.trim() }
}

function lockChecks() {
  const secret = randomBytes(32)
  const locked = seal('wrap', secret)
  record('k', 'a key is locked, does not show in its locked form, and opens again', locked.code === 0 && !locked.out.includes(secret) && seal('unwrap', locked.out).out.equals(secret), `${locked.why}, ${locked.out.length} bytes`)
  const bent = Buffer.from(locked.out)
  if (bent.length) bent[bent.length - 20] ^= 1
  record('k', 'a changed file does not open', seal('unwrap', bent).code === 1)
  console.log(`      locked here: ${seal('wrap', Buffer.from('ZZ-TEST')).out.toString('base64')}`)
  if (LOCKED_ELSEWHERE) {
    const other = seal('unwrap', Buffer.from(LOCKED_ELSEWHERE, 'base64'))
    record('k', 'a file locked on another PC does not open here', other.code !== 0 && !other.out.length, other.why)
  }
}

/** GitHub's machine: the same helper with its key in software. Same code, one other key holder. */
function softwareKeyTools() {
  const home = userInfo().homedir
  const chain = '1.99.1-x86_64-pc-windows-gnu'
  const target = join(scratch, 'target')
  const opts = { cwd: join(root, 'native', 'helm-tools'), stdio: 'ignore', timeout: 7 * 60_000,
    env: { ...process.env, RUSTUP_HOME: process.env.RUSTUP_HOME ?? join(home, '.rustup'), CARGO_HOME: process.env.CARGO_HOME ?? join(home, '.cargo'), PATH: `C:\\msys64\\mingw64\\bin;${process.env.PATH ?? process.env.Path}` } }
  // A run that took the helper from the cache has no compiler yet.
  execFileSync('rustup', ['toolchain', 'install', chain, '--profile', 'minimal'], opts)
  if (!existsSync('C:/msys64/mingw64/bin/dlltool.exe')) execFileSync('C:/msys64/usr/bin/bash.exe', ['-lc', 'pacman -Sy --noconfirm --needed mingw-w64-x86_64-binutils'], opts)
  execFileSync('cargo', [`+${chain}`, 'build', '--release', '--locked', '--features', 'test-key-in-software', '--target-dir', target], opts)
  return join(target, 'release', 'helm-tools.exe')
}

let app
let original
let output = ''
const events = []
async function start() {
  app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 90_000 })
  for (const s of ['stdout', 'stderr']) app.process()[s]?.on('data', (d) => (output += d))
  const page = await app.firstWindow()
  page.setDefaultTimeout(20_000)
  await page.waitForFunction(() => !!window.helm)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 820))
  await page.evaluate(() => { window.__ev = []; window.helm.chat.onEvent((e) => window.__ev.push(e)) })
  return page
}
async function quit(page) {
  events.push(JSON.stringify(await page.evaluate(() => window.__ev)))
  await app.close()
  app = undefined
}
async function picture(name) {
  if (!shots) return
  await sleep(500)
  const b64 = await until(() => app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64')).catch(() => ''), 8000, 800)
  if (b64) writeFileSync(join(shots, `${name}.png`), Buffer.from(b64, 'base64'))
}
async function open(page, name) {
  // A window that has only just opened does not hear the shortcut yet.
  const there = () => page.locator('[data-settings-nav]').first().isVisible().catch(() => false)
  await until(async () => (await there()) || (await page.keyboard.press(`${isWin ? 'Control' : 'Meta'}+,`), await until(there, 2000)), 30_000)
  await page.locator('[data-settings-nav] nav button').filter({ hasText: new RegExp(`^\\s*${name}\\s*$`) }).first().click()
  await page.getByRole('heading', { name, exact: true }).first().waitFor()
  await sleep(400)
}
const theme = (page, t) => page.evaluate((v) => { document.documentElement.dataset.theme = v }, t)
const text = (page) => page.locator('body').innerText()
const said = (page) => page.evaluate(() => window.__ev.filter((e) => e.type === 'message-done').map((e) => e.text))
/** One chat: the AI calls sign_in, Helm asks, `allow` is the answer. Gives back what the AI was told, and whether the user was
* asked. */
async function signIn(page, target, allow, done) {
  const n = (await said(page)).length
  const cards = () => page.evaluate(() => window.__ev.filter((e) => e.type === 'approval-request'))
  const before = (await cards()).length
  // Settings closes with Esc.
  const task = page.getByRole('button', { name: /^New Task/ }).first()
  await until(async () => (await task.isVisible()) || (await page.keyboard.press('Escape'), false), 10_000, 700)
  await task.click()
  const box = page.getByLabel('Message').first()
  await box.fill(`computer ${JSON.stringify({ action: 'sign_in', app: target })}`)
  await box.press('Enter')
  let asked
  const line = await until(async () => {
    const card = (await cards())[before]
    if (card && !asked) {
      asked = card
      await picture(`sign-in-card-${allow ? 'yes' : 'no'}`)
      await page.evaluate(([chatId, requestId, allow]) => window.helm.chat.respond({ chatId, requestId, allow }), [card.chatId, card.requestId, allow])
    }
    return (await said(page)).slice(n).find((t) => t.startsWith('TOOL OUTPUT:')) || (done && await done())
  }, 60_000)
  return { asked: !!asked, line: (typeof line === 'string' ? line.replace('TOOL OUTPUT: ', '') : line ? 'its box is open' : `no answer: ${JSON.stringify(await page.evaluate(() => window.__ev.slice(-6)))}`).replaceAll(password, '[password]') }
}
const signInBox = () => app.windows().find((w) => w.url().endsWith('/login.html'))

// ------------------------------------------------------------------ a made-up site on this machine, and Edge on it
let browser
const got = { password: [], person: [] }
async function openEdge() {
  const cert = join(scratch, 'cert.pem'), key = join(scratch, 'key.pem')
  const openssl = 'C:/Program Files/Git/usr/bin/openssl.exe'
  execFileSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', `/CN=${SITE}`, '-addext', `subjectAltName=DNS:${SITE},DNS:zz-other.example`], { stdio: 'ignore', env: { ...process.env, MSYS_NO_PATHCONV: '1', MSYS2_ARG_CONV_EXCL: '*' } })
  const html = (title, body) => `<!doctype html><html lang="en"><title>${title}</title><body style="font:16px Segoe UI;margin:48px"><h1>${title}</h1>${body}</body></html>`
  const server = createServer({ cert: readFileSync(cert), key: readFileSync(key) }, (q, a) => {
    a.setHeader('content-type', 'text/html; charset=utf-8')
    let body = ''
    q.on('data', (d) => (body += d))
    q.on('end', () => {
      const sent = new URLSearchParams(body)
      if (q.method === 'POST' && q.url === '/login') {
        got.password.push({ host: q.headers.host, user: sent.get('email'), sha: sha(sent.get('pass') ?? '') })
        a.writeHead(303, { location: '/shelf' })
        return a.end()
      }
      if (q.url === '/seen') { got.person.push(body); return a.end() }
      a.end(q.url === '/login' ? html('ZZ-TEST Books', '<form method="post" action="/login"><p><label>Email <input name="email" type="email"></label></p><p><label>Password <input name="pass" type="password"></label></p><button>Sign in</button></form>')
        : q.url === '/join' ? html('ZZ-TEST Club', '<form><p><label>Full name <input name="name" oninput="fetch(\'/seen\',{method:\'POST\',body:this.value})"></label></p></form>')
          : q.url === '/shelf' ? html('ZZ-TEST Books', '<p>Your shelf is empty.</p>') : '')
    })
  })
  await new Promise((r, no) => server.listen(443, '127.0.0.1', r).on('error', no))
  const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
  const data = mkdtempSync(join(scratch, 'edge-'))
  const go = (url) => spawn(edge, [`--user-data-dir=${data}`, '--no-first-run', '--no-default-browser-check', '--do-not-de-elevate', '--ignore-certificate-errors',
    `--host-resolver-rules=MAP ${SITE} 127.0.0.1, MAP zz-other.example 127.0.0.1`, '--window-size=1000,760', url], { detached: true, stdio: 'ignore' }).unref()
  browser = { go, server }
}
const helper = (cmd, args) => {
  const r = spawnSync(tools, ['computer'], { input: `${JSON.stringify({ id: 1, cmd, ...args })}\n`, encoding: 'utf8', timeout: 30_000, windowsHide: true, maxBuffer: 1 << 26 })
  const line = (r.stdout ?? '').split('\n').find((l) => l.includes('"id":1'))
  return line ? JSON.parse(line) : { ok: false, error: r.stderr }
}
const onScreen = (re, ms = 60_000) => until(() => { const t = helper('tree', { app: 'msedge' }).result?.text ?? ''; return re.test(t) && t }, ms, 500)
/** The user looks at Edge, then says it in Helm. On a machine with nobody at it, Edge has to be brought to the front.
* */
const toFront = () => helper('act', { app: 'msedge', snapshot: 'none', actions: [{ do: 'focus_app' }] })
/** Helm's own form filling on the app's own file, in a separate Node (see the script). */
async function fillForm(o) {
  const { build } = await import('rolldown')
  const file = join(scratch, 'fill-form.mjs')
  await build({ input: join(root, 'scripts', 'lib', 'fill-form-check.mjs'), platform: 'node', external: ['electron'], logLevel: 'silent',
    resolve: { alias: { '@shared': join(root, 'src', 'shared') } }, output: { file, format: 'esm', codeSplitting: false } })
  const r = spawnSync(process.execPath, [file], { encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL', windowsHide: true, cwd: root,
    env: { ...env, NODE_NO_WARNINGS: '1', HELM_FORM_CHECK: JSON.stringify({ ...o, vault: vaultFile, shots: scratch, words: 'fill in this form' }) } })
  return `${r.stdout}${r.stderr}`.replaceAll(password, '[password]')
}
/** One part that stops does not hide what the next one shows. */
async function part(step, fn) {
  try { await fn() } catch (e) {
    record(step, 'ran to the end', false, String(e?.stack ?? e).replaceAll(password, '[password]'))
    await picture(`FAILED-${step}`).catch(() => undefined)
    if (github) screen(`FAILED-${step}-screen`)
  }
}
const screen = (name) => shots && helper('shot', { screen: true, out: join(shots, `${name}.jpg`), quality: 0.85, max: 1600 })

try {
  let chip = !isWin
  if (isWin && want('k')) {
    const secret = randomBytes(32)
    const t0 = Date.now()
    const locked = seal('wrap', secret)
    const back = seal('unwrap', locked.out)
    chip = locked.code === 0 && back.out.equals(secret)
    if (chip) lockChecks()
    else {
      const tpm = spawnSync('powershell.exe', ['-NoProfile', '-Command', 'Get-Tpm | Select-Object TpmPresent,TpmReady,TpmEnabled | ConvertTo-Json -Compress'], { encoding: 'utf8', timeout: 40_000 })
      const none = /"TpmPresent":false/.test(tpm.stdout)
      record('k', 'no security chip here: the real helper refuses and gives nothing back', none && locked.code === 3 && !locked.out.length && back.code !== 0 && !back.out.length, `${locked.why}; ${tpm.stdout} ${Date.now() - t0} ms`)
    }
  }

  let page = await start()
  if (want('p')) {
    for (const [name, file] of [['Logins', 'logins'], ['My details', 'my-details']]) {
      await open(page, name)
      // The first question to the chip can take a few seconds.
      const empty = name === 'Logins' ? 'No logins yet' : 'No details yet'
      const seen = await until(async () => { const t = await text(page); return (t.includes(empty) || t.includes('Encrypted storage')) && t }, 45_000)
      const pane = seen ?? await text(page)
      record('p', `${name} opens`, pane.includes(`Tinihero encrypts these on this ${computer}. The AI never sees your passwords.`) && pane.includes(chip ? empty : `Encrypted storage doesn’t work on this ${computer}`), chip ? '' : 'no chip here: the page must say it saves nothing')
      for (const t of ['dark', 'light']) { await theme(page, t); await picture(`${file}-empty-${t}`) }
    }
    if (!chip) {
      await open(page, 'Logins')
      record('p', 'without a chip nothing can be added', await page.getByRole('button', { name: 'Add login' }).isDisabled() && !existsSync(vaultFile))
    }
  }

  if (!chip && github && !dev) {
    await quit(page)
    const t0 = Date.now()
    const built = softwareKeyTools()
    original = join(scratch, 'helm-tools.original.exe')
    copyFileSync(tools, original)
    copyFileSync(built, tools)
    console.log(`      from here on: the key in software, because this machine has no chip (built in ${Math.round((Date.now() - t0) / 1000)} s)`)
    lockChecks()
    chip = true
    page = await start()
  }

  if (chip) {
    if (!github && want('f')) {
      const r = await signIn(page, 'Safari', true, signInBox)
      record('f', 'a site without a saved login: Tinihero opens its own box and fills nothing (the fake computer)', !!signInBox(), r.line)
      await signInBox()?.keyboard.press('Escape').catch(() => undefined)
    }
    await open(page, 'Logins')
    await until(async () => (await text(page)).includes('No logins yet'), 45_000)
    await page.getByRole('button', { name: 'Add login' }).click()
    await page.getByLabel('Website', { exact: true }).last().fill(SITE)
    await page.getByLabel('Username or email').fill(USER)
    await page.getByLabel('Password', { exact: true }).fill(password)
    await page.getByLabel('Label (optional)').fill('ZZ-TEST')
    if (isWin) record('a', 'it offers a Windows app, not a Mac app', (await text(page)).includes('Windows app') && !(await text(page)).includes('Mac app'))
    for (const t of ['dark', 'light']) { await theme(page, t); await picture(`add-login-${t}`) }
    await page.locator('form').getByRole('button', { name: 'Add login' }).click()
    const row = await until(async () => { const t = await text(page); return t.includes(SITE) && t.includes('••••••••') && t }, 45_000)
    record('a', 'a made-up login is added, its password shown as dots', !!row, row ? '' : await text(page))
    record('a', 'the page does not hold the password', !(await page.content()).includes(password))
    await open(page, 'My details')
    await page.getByRole('button', { name: 'Add detail' }).click()
    await page.getByLabel('Value').fill(PERSON)
    await page.locator('form').getByRole('button', { name: 'Add detail' }).click()
    record('a', 'a made-up detail is added', !!await until(async () => (await text(page)).includes(PERSON), 45_000))
    const raw = readFileSync(vaultFile)
    record('a', 'the saved file is encrypted', raw.subarray(0, 4).toString() === 'HLM2' && !holds(raw) && !raw.includes(USER) && !raw.includes(PERSON), `${raw.length} bytes`)
    await quit(page)

    page = await start()
    await open(page, 'Logins')
    const again = await until(async () => { const t = await text(page); return t.includes(SITE) && t.includes(USER) && t }, 45_000)
    record('r', 'after quitting and starting again the login is still there', !!again, again ? '' : await text(page))
    for (const t of ['dark', 'light']) { await theme(page, t); await picture(`logins-after-restart-${t}`) }
    await open(page, 'My details')
    record('r', 'and so is the detail', !!await until(async () => (await text(page)).includes(PERSON), 45_000))
    for (const t of ['dark', 'light']) { await theme(page, t); await picture(`my-details-after-restart-${t}`) }
    record('r', 'the saved file was not touched', readFileSync(vaultFile).equals(raw))

    if (!github && want('f')) {
      const refused = await signIn(page, 'Safari', false)
      record('f', 'Ask for approval: Tinihero asks first; "no" fills nothing (the fake computer)', refused.asked && !/^Signed in/.test(refused.line), refused.line)
      const yes = await signIn(page, 'Safari', true)
      record('f', '"yes": Tinihero fills the saved login (the fake computer)', yes.asked && yes.line.startsWith(`Signed in to ${SITE}`), yes.line)
    }
    if (github && want('f')) await part('f', async () => {
      await openEdge()
      // First a site the user never saved: the user's login may not go there.
      browser.go('https://zz-other.example/login')
      const other = await onScreen(/web "ZZ-TEST Books" url "https:\/\/zz-other\.example\/login"/)
      record('f', 'Edge shows the made-up sign-in page', !!other, other ? '' : JSON.stringify(helper('tree', { app: 'msedge' })).slice(0, 500))
      if (other) {
        toFront()
        const no = await signIn(page, 'msedge', true, signInBox)
        if (shots) await signInBox()?.screenshot({ path: join(shots, 'sign-in-box.png') }).catch(() => undefined)
        record('f', 'another site gets nothing: Tinihero opens its own box for it', !!signInBox() && !got.password.length, no.line)
        await signInBox()?.keyboard.press('Escape').catch(() => undefined)
        await until(() => !signInBox(), 5000)

        browser.go(`https://${SITE}/login`)
        await onScreen(/url "https:\/\/zz-test\.example\/login"/)
        toFront()
        const refused = await signIn(page, 'msedge', false)
        const page1 = helper('tree', { app: 'msedge' }).result?.text ?? ''
        record('f', 'Ask for approval: Tinihero asks first; "no" sends nothing', refused.asked && !got.password.length && !/^Signed in/.test(refused.line), `${refused.line} ${page1.includes(USER) ? '(username was filled)' : ''}`)

        toFront()
        const yes = await signIn(page, 'msedge', true)
        const sent = got.password.at(-1)
        screen('edge-after-sign-in')
        record('f', '"yes": Tinihero fills the saved login in Edge and signs in', yes.asked && /^Signed in to zz-test\.example/.test(yes.line), yes.line)
        record('f', 'the site got exactly the saved username and password, once', got.password.length === 1 && sent.user === USER && sent.sha === sha(password) && sent.host === SITE, JSON.stringify(got.password.map((p) => ({ host: p.host, user: p.user, right: p.sha === sha(password) }))))

        browser.go(`https://${SITE}/join`)
        await onScreen(/url "https:\/\/zz-test\.example\/join"/)
        toFront()
        const filled = await fillForm({ helper: [tools, 'computer'], seal: [tools, 'seal'] })
        record('f', 'a form: Tinihero\'s own code fills the saved detail (no button for it on Windows yet)', /^RESULT "Filled 1 field/m.test(filled) && !!await until(() => got.person.includes(PERSON), 3000), filled)
        screen('edge-filled-form')
      }
    })

    if (github && want('u')) await part('u', async () => {
      // A second account on GitHub's throwaway machine, and the same file. `version` shows that account can run the program at all.
      // Windows stops to ask about a password over 14 characters.
      const name = 'zztest', pass = `Zz-1${word().slice(0, 10)}`
      const box = mkdtempSync(join(scratch, 'user-'))
      copyFileSync(tools, join(box, 'helm-tools.exe'))
      const size = raw.readUInt32BE(4)
      writeFileSync(join(box, 'locked'), raw.subarray(8, 8 + size))
      execFileSync('net', ['user', name, pass, '/add'], { stdio: 'ignore' })
      try {
        for (const d of [scratch, box]) execFileSync('icacls', [d, '/grant', `${name}:(OI)(CI)M`], { stdio: 'ignore' })
        const run = (args, own) => {
          const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', `$s = New-Object System.Security.SecureString; $env:ZZ_PASS.ToCharArray() | ForEach-Object { $s.AppendChar($_) }; $c = New-Object System.Management.Automation.PSCredential('${name}', $s); $p = Start-Process -FilePath '${join(box, 'helm-tools.exe')}' -ArgumentList '${args}' -WorkingDirectory '${box}' ${own ? '' : '-Credential $c -LoadUserProfile'} -RedirectStandardInput '${join(box, 'locked')}' -RedirectStandardOutput '${join(box, 'out')}' -RedirectStandardError '${join(box, 'err')}' -PassThru -Wait -WindowStyle Hidden; $p.ExitCode`], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, PSModulePath: '', ZZ_PASS: pass } })
          return { code: Number(`${r.stdout}`.trim() || NaN), bytes: existsSync(join(box, 'out')) ? readFileSync(join(box, 'out')).length : 0, why: `${existsSync(join(box, 'err')) ? readFileSync(join(box, 'err'), 'utf8') : ''}${r.stderr}`.trim() }
        }
        const mine = run('seal unwrap', true), can = run('version'), theirs = run('seal unwrap')
        record('u', 'this account opens the key, another account on the same PC does not', mine.bytes === 32 && can.bytes > 0 && theirs.bytes === 0 && theirs.why.startsWith('account: 0x'), JSON.stringify({ mine, canRun: can, theirs }))
      } finally { spawnSync('net', ['user', name, '/delete'], { stdio: 'ignore' }) }
    })
  }
  await quit(page)

  if (chip) {
    const files = readdirSync(join(scratch, 'helm'), { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name))
    const leaks = files.filter((f) => holds(readFileSync(f)))
    record('l', 'the password is in no file Tinihero wrote, no log and no chat', !leaks.length && !events.some((e) => e.includes(password)) && !output.includes(password), leaks.length ? leaks.join(', ') : `${files.length} files read`)
    // The same search must find something that IS there, or it proves nothing.
    writeFileSync(at('decoy'), `x${password}`)
    record('l', 'the search itself works', holds(readFileSync(at('decoy'))))
  }
} catch (e) {
  record('x', 'ran to the end', false, String(e?.stack ?? e).replaceAll(password, '[password]'))
  await picture('FAILED').catch(() => undefined)
  if (github) screen('FAILED-screen')
} finally {
  await app?.close().catch(() => undefined)
  if (browser) {
    browser.server.closeAllConnections()
    browser.server.close()
    spawnSync('taskkill.exe', ['/F', '/T', '/IM', 'msedge.exe'], { stdio: 'ignore' })
  }
  await sleep(500)
  if (original) copyFileSync(original, tools)
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
}
process.exit(failed ? 1 : 0)
