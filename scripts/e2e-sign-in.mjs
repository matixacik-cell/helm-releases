#!/usr/bin/env node
/**
 * "Yeah, sign in" in the REAL app, hidden and free: a fake Mac with a made-up two-step sign-in page
 * (scripts/lib/fake-sign-in.mjs), the fake Claude program, a scratch profile and a fresh HOME.
 *
 *   node scripts/safe-run.mjs node scripts/e2e-sign-in.mjs [--dev] [--exe=<Helm>] [--next=<Helm of another build>] [--shots=<dir>]
 *
 * (b) nothing saved: Helm's own box opens, saves and signs in
 * (n) the next start, or with --next the next BUILD: the saved login opens again and nothing is asked
 * (l) the password is in no log, chat, event or file
 */
import './lib/forget-dist-on-exit.mjs'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { assertSafeRun, sanitizeEnv } from './lib/safe-run.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const exe = argv.includes('--dev') ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
const next = arg('next') ?? exe
const shots = arg('shots')
if (shots) mkdirSync(shots, { recursive: true })
for (const f of [exe, next]) if (f && !existsSync(f)) { console.error(`No app at ${f}. Run \`npm run package\` first (or pass --dev).`); process.exit(2) }

const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-sign-in-'))
const at = (...p) => join(scratch, ...p)
const log = at('fake-computer.jsonl')
for (const d of ['home', 'tmp']) mkdirSync(at(d))
writeFileSync(at('helm.env'), '')
const env = { ...sanitizeEnv(process.env).env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete env[k]
Object.assign(env, {
  HOME: at('home'), TMPDIR: at('tmp') + '/', HELM_HIDDEN: '1', HELM_SCALE: '2', HELM_TEST_VAULT: '1',
  HELM_USER_DATA: at('userData'), HELM_ENV_FILE: at('helm.env'), HELM_CHATS_DIR: at('Chats'), HELM_HOME: at('Tinihero-Home'),
  HELM_SKILLS_DIR: at('skills'), HELM_CLAUDE_DIR: at('claude'), HELM_WORKTREES_DIR: at('worktrees'),
  HELM_AUTOMATIONS_OS: 'off', HELM_UPDATE_DELAY_MS: '600000000',
  HELM_COMPUTER_HELPER: join(root, 'scripts', 'lib', 'fake-sign-in.mjs'), HELM_COMPUTER_FAKE_LOG: log,
  HELM_CLAUDE_PATH: join(root, 'scripts', 'lib', 'fake-claude.mjs')
})
assertSafeRun({ env, cwd: root })

let failed = 0
const record = (step, name, pass, detail = '') => {
  if (!pass) failed++
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail ? `  -- ${String(detail).slice(0, 300)}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms = 20_000) {
  const t0 = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() - t0 > ms) return null
    await sleep(50)
  }
}
const acts = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((l) => ['click', 'type', 'password'].includes(l.do)) : [])
const password = `Aa1-${randomBytes(12).toString('hex')}`
const sha = createHash('sha256').update(password).digest('hex').slice(0, 16)
const file = at('userData', 'logins.enc')
const boxOf = (app) => app.windows().find((w) => w.url().endsWith('/login.html'))
let app

async function start(executablePath) {
  app = await _electron.launch({ ...(executablePath ? { executablePath, args: [] } : { args: [root] }), env, cwd: root, timeout: 60_000 })
  const page = await app.firstWindow()
  page.setDefaultTimeout(20_000)
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => { window.__ev = []; window.helm.chat.onEvent((e) => window.__ev.push(e)) })
  await page.getByRole('button', { name: /^New Task/ }).first().click()
  return page
}
async function ask(page, text) {
  const box = page.getByLabel('Message')
  await box.fill(text)
  const t0 = Date.now()
  await box.press('Enter')
  return t0
}
const said = (page) => page.evaluate(() => window.__ev.filter((e) => e.type === 'message-done').map((e) => e.text))

try {
  let page = await start(exe)
  await ask(page, 'yeah, sign in')
  const box = await until(() => boxOf(app))
  record('b', 'nothing saved: Tinihero opens its own box', !!box, JSON.stringify(await said(page)))
  if (!box) throw new Error('no box')
  await box.waitForSelector('input[type=password]')
  const form = await box.evaluate(() => ({ text: document.body.innerText, place: document.querySelector('[data-login-place]').textContent, helm: typeof window.helm, theme: document.documentElement.dataset.theme }))
  record('b', 'the site is filled in and fixed', form.place === 'accounts.atlas.example', form.text.replace(/\s+/g, ' '))
  record('b', 'the box has no way into the rest of Tinihero', form.helm === 'undefined')
  const win = await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith('/login.html'))
    return { visible: w.isVisible(), size: w.getSize(), safe: w.isContentProtected?.() }
  })
  record('b', 'it stays hidden in a test, and is as tall as its form', !win.visible && win.size[0] === 380 && win.size[1] > 200, JSON.stringify(win))
  await box.locator('input').first().fill('jo@school.example')
  if (shots) for (const theme of ['dark', 'light']) {
    await box.evaluate((t) => { document.documentElement.dataset.theme = t }, theme)
    await sleep(400)
    await box.screenshot({ path: join(shots, `sign-in-box-${theme}.png`) })
  }
  await box.locator('input[type=password]').fill(password)
  await box.getByRole('button', { name: 'Save and sign in' }).click()
  const done = await until(async () => (await said(page)).find((t) => t.startsWith('Signed in')))
  record('b', 'Save and sign in: signed in through both steps', !!done, JSON.stringify(await said(page)))
  record('b', 'address, Next, then exactly the user\'s password', JSON.stringify(acts().map((a) => a.do)) === '["type","click","password"]' && acts().at(-1)?.sha === sha, JSON.stringify(acts().map((a) => a.label ?? a.field ?? a.do)))
  record('b', 'the box is gone', !boxOf(app))
  const raw = readFileSync(file)
  record('b', 'the saved file is encrypted', raw.subarray(0, 4).toString() === 'HLM2' && !raw.includes(password) && !raw.includes('jo@school'), `${raw.length} bytes`)
  const events = [JSON.stringify(await page.evaluate(() => window.__ev))]
  await app.close()

  const same = readFileSync(file)
  page = await start(next)
  const before = acts().length
  const t0 = await ask(page, 'sign in')
  const again = await until(async () => (await said(page)).find((t) => t.startsWith('Signed in')) || boxOf(app))
  const what = arg('next') ? 'the next build' : 'the next start'
  record('n', `${what} opens the saved login and asks nothing`, typeof again === 'string', JSON.stringify(await said(page)))
  const typed = acts().slice(before).at(-1)
  record('n', 'with the same password', typed?.sha === sha, typed && `${typed.at - t0} ms from "sign in" to sent, two steps`)
  record('n', 'the saved file is untouched', readFileSync(file).equals(same))
  events.push(JSON.stringify(await page.evaluate(() => window.__ev)))
  await app.close()
  app = undefined

  const leaks = []
  for (const f of readdirSync(scratch, { recursive: true, withFileTypes: true })) {
    if (f.isFile() && readFileSync(join(f.parentPath, f.name)).includes(password)) leaks.push(f.name)
  }
  record('l', 'the password is in no file, log, chat or event', !leaks.length && !events.some((e) => e.includes(password)), leaks.join(', '))
} catch (e) {
  record('x', 'ran to the end', false, e?.stack ?? e)
} finally {
  await app?.close().catch(() => undefined)
  rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
}
console.log(failed ? `${failed} failed` : 'All passed')
process.exit(failed ? 1 : 0)
