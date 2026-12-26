#!/usr/bin/env node
/**
 * Hidden end-to-end test of subagents on a Pi chat (src/main/engines/pi/subagent.ts), in the real app.
 * FREE: the bundled Pi against scripts/lib/fake-openai.mjs, with a made-up key through the key relay.
 *
 *   npm run build && node scripts/safe-run.mjs node scripts/e2e-pi-subagents.mjs --dev
 *   (without --dev: the packaged app)   --shots=<dir>   --keep (leave the scratch folder)
 *
 *   b  Bypass permissions: two at once, no card, each one step, running and then done with its report to open
 *   a  Ask for approval: the card is in the chat, Allow runs the command
 *   s  Stop ends them and leaves nothing running
 *   k  the made-up key reached neither the screen nor the disk
 */
import './lib/forget-dist-on-exit.mjs'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { failurePicture } from './lib/failure-picture.mjs'
import { startFakeOpenAI } from './lib/fake-openai.mjs'
import { homeEnv } from './lib/windows.mjs'
import { assertSafeRun, sanitizeEnv } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const dev = argv.includes('--dev')
const keep = argv.includes('--keep')
const shotDir = arg('shots')
const exe = dev ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
if (exe && !existsSync(exe)) {
  console.error('No packaged app. Run `npm run package` first (or pass --dev).')
  process.exit(2)
}

const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-pi-subagents-'))
const home = join(scratch, 'home')
const tmp = join(scratch, 'tmp')
const userData = join(scratch, 'userData')
mkdirSync(home, { recursive: true })
const KEY = 'sk-e2e-custom-key-not-real-7d2c9'
writeFileSync(join(scratch, 'helm.env'), '')
const env = { ...sanitizeEnv(process.env).env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete env[k]
Object.assign(env, {
  HOME: home,
  HELM_HIDDEN: '1',
  HELM_SCALE: '2',
  HELM_USER_DATA: userData,
  HELM_ENV_FILE: join(scratch, 'helm.env'),
  HELM_CHATS_DIR: join(scratch, 'Chats'),
  HELM_HOME: join(scratch, 'Tinihero-Home'),
  HELM_SKILLS_DIR: join(scratch, 'skills'),
  HELM_CLAUDE_DIR: join(scratch, 'claude'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_AUTOMATIONS_OS: 'off',
  HELM_UPDATE_DELAY_MS: '600000000',
  TMPDIR: `${tmp}/`,
  ...homeEnv(home, tmp)
})
assertSafeRun({ env, cwd: root })
mkdirSync(tmp, { recursive: true })

const fake = await startFakeOpenAI({ model: 'fake-coder', keepBodies: true })
const results = []
const record = (step, name, pass, detail = '') => {
  results.push({ step, name, pass, ...(detail ? { detail: String(detail).slice(0, 400) } : {}) })
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail ? `  -- ${String(detail).slice(0, 300)}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const t0 = Date.now()
const app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 90_000 })
const page = await app.firstWindow()
page.setDefaultTimeout(30_000)
await page.waitForFunction(() => !!window.helm)

async function shot(name) {
  if (!shotDir) return
  mkdirSync(shotDir, { recursive: true })
  await sleep(500)
  const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
  const file = join(shotDir, `${name}.png`)
  writeFileSync(file, Buffer.from(b64, 'base64'))
  console.log(`shot: ${file}`)
}
const events = (id) => page.evaluate((cid) => window.__ev.filter((e) => e.chatId === cid), id)
const state = () => page.evaluate(() => JSON.parse(window.helm.state.loadSync() ?? localStorage.getItem('helm.state.v1') ?? '{}')) // chats are saved by main now
const chatIds = async () => Object.keys((await state()).chats ?? {})
async function until(fn, ms = 20_000, every = 150) {
  const t = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() - t > ms) return null
    await sleep(every)
  }
}
async function newestChatId(exclude) {
  const id = await until(async () => {
    const chats = Object.values((await state()).chats ?? {}).filter((c) => !exclude.includes(c.id))
    chats.sort((a, b) => b.createdAt - a.createdAt)
    return chats[0]?.id
  }, 20_000, 200)
  if (!id) throw new Error('no chat appeared')
  return id
}
async function waitTurnN(id, n, ms = 90_000) {
  const ok = await until(async () => (await events(id)).filter((e) => e.type === 'turn-done')[n - 1], ms, 200)
  if (!ok) throw new Error(`turn ${n} of ${id} did not finish`)
  return ok
}
const composer = () => page.getByLabel('Message')
async function send(text) {
  await composer().fill(text)
  await composer().press('Enter')
}
async function setAccess(label) {
  const now = await page.locator('[aria-label^="Access:"]').first().getAttribute('aria-label')
  if (now === `Access: ${label}`) return
  await page.locator('[aria-label^="Access:"]').first().click()
  await page.locator('[role^="menuitem"]', { hasText: label }).first().click()
}
async function newTask(access) {
  await page.getByRole('button', { name: /^New Task/ }).first().click()
  await composer().waitFor()
  await page.locator('[aria-label^="Brain:"]').click()
  await page.locator('[data-provider="custom"]').click({ force: true, timeout: 5000 }).catch(() => undefined) // his own server has its own tab
  await page.locator('[role^="menuitem"]', { hasText: 'fake-coder' }).first().click({ force: true, timeout: 8000 })
  await setAccess(access)
}
const card = () => page.locator('[data-approval="waiting"]').last()
const lastText = async (id) => (await events(id)).filter((e) => e.type === 'message-done').at(-1)?.text ?? ''
async function saveSettings(patch) {
  await page.evaluate(async (p) => {
    const s = await window.helm.settings.get()
    await window.helm.settings.save({ ...s, ...p, brains: { ...s.brains, ...(p.brains ?? {}) } })
  }, patch)
}

try {
  // ------------------------------------------------------------------ s: setup
  await page.evaluate(() => window.helm.onboarding.finish({ name: 'Tester', about: '' }))
  await page.reload()
  await page.waitForFunction(() => !!window.helm)
  // The app saves its own settings right after onboarding: save ours until they stick.
  const wanted = { brains: { custom: { baseUrl: fake.url, model: 'fake-coder' } } }
  const ready = await until(async () => {
    const s = await page.evaluate(() => window.helm.settings.get())
    if (s.brains?.custom?.model !== 'fake-coder') {
      await saveSettings(wanted)
      return false
    }
    return page.evaluate(async () => JSON.stringify(await window.helm.brains.setup(true)).includes('fake-coder'))
  }, 60_000, 1000)
  record('s', 'Pi is set up on the fake server', !!ready, ready ? '' : JSON.stringify(await page.evaluate(async () => ({ setup: await window.helm.brains.setup(true), custom: (await window.helm.settings.get()).brains }))))
  await page.evaluate((key) => window.helm.brains.setKey('custom', key), KEY)
  await page.reload()
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => {
    window.__ev = []
    window.helm.chat.onEvent((e) => window.__ev.push(e))
  })

  const agent = (description, ...cmds) => ({ tool: 'Agent', args: { description, prompt: `FAKE COMMANDS: ${JSON.stringify(cmds)}` } })
  const together = (...calls) => `FAKE TOGETHER: ${JSON.stringify(calls)}`
  const ends = async (id) => (await events(id)).filter((e) => e.type === 'tool-end')
  const marked = (mark) => execFileSync('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).split('\n').filter((l) => l.includes(mark))

  // ------------------------------------------------------------------ b: Bypass permissions
  await newTask('Bypass permissions')
  let before = await chatIds()
  await send(together(agent('Check the prices', 'echo prices > prices.txt; sleep 5; echo The prices are right.'), agent('Write the footer', 'echo footer > footer.txt; sleep 5; echo The footer is in footer.txt.')))
  const id = await newestChatId(before)
  await until(async () => (await events(id)).filter((e) => e.type === 'tool-start').length === 2, 30_000)
  const running = await until(async () => {
    const t = await page.locator('main').innerText().catch(() => '')
    return /Running a subagent: Check the prices/.test(t) && /Running a subagent: Write the footer/.test(t) ? t : null
  })
  record('b', 'both are on screen while they run', !!running, running ?? await page.locator('body').innerText())
  await sleep(1500)
  await shot('1-running')
  await waitTurnN(id, 1)
  const done = await ends(id)
  record('b', 'each is one step, done, with its report', done.length === 2 && done.every((e) => e.ok && /^Ran a subagent: /.test(e.title) && /DONE\. OUTPUTS/.test(e.detail ?? '')), JSON.stringify(done))
  record('b', 'they ran at the same time', Math.abs(new Set(done.map((e) => e.id)).size - 2) === 0 && (await events(id)).findIndex((e) => e.type === 'tool-end') > (await events(id)).findLastIndex((e) => e.type === 'tool-start'))
  record('b', 'nothing asked', !(await events(id)).some((e) => e.type === 'approval-request'))
  await sleep(800)
  for (const roll of await page.locator('main button[aria-expanded="false"]', { hasText: /subagent/i }).all()) await roll.click().catch(() => undefined)
  await sleep(400)
  await shot('2-done')
  const row = page.locator('main button', { hasText: 'Ran a subagent: Write the footer' }).last()
  await row.click()
  record('b', 'a click opens the report', !!(await until(async () => /The footer is in footer\.txt/.test(await page.locator('main').innerText()), 5000)))
  await shot('3-report')

  // ------------------------------------------------------------------ a: Ask for approval
  await newTask('Ask for approval')
  before = await chatIds()
  await send(together(agent('Tidy the notes', 'echo tidy; mkdir -p notes')))
  const asked = await newestChatId(before)
  await card().waitFor({ timeout: 60_000 })
  const label = (await card().getAttribute('aria-label')) ?? ''
  record('a', "the subagent's question is a card in the chat", /mkdir -p notes|Run echo tidy/.test(label), label)
  record('a', 'it waits for the answer', (await ends(asked)).length === 0)
  await shot('4-ask')
  await card().getByRole('button', { name: 'Allow', exact: true }).click()
  await waitTurnN(asked, 1)
  record('a', 'after Allow it ran', (await ends(asked)).every((e) => e.ok) && /tidy/.test(await lastText(asked)), await lastText(asked))

  // ------------------------------------------------------------------ s: Stop
  await newTask('Bypass permissions')
  before = await chatIds()
  const mark = `helm_subagent_${process.pid}`
  await send(together(agent('Long job one', `sleep 60; echo ${mark}`), agent('Long job two', `sleep 60; echo ${mark}`)))
  const stopped = await newestChatId(before)
  await until(() => marked(`sleep 60; echo ${mark}`).length >= 2, 30_000)
  const up = marked(mark).length
  const tStop = Date.now()
  await page.evaluate((cid) => window.helm.chat.cancel(cid), stopped)
  const reason = (await waitTurnN(stopped, 1, 20_000)).reason
  record('s', 'Stop ends the turn', reason === 'cancelled', `${reason} after ${Date.now() - tStop} ms`)
  const quiet = await until(() => marked(mark).length === 0, 6000)
  record('s', 'nothing of theirs is left running', up >= 2 && !!quiet, `${up} before; ${marked(mark).join(' | ')}`)
  const cut = await ends(stopped)
  record('s', 'both say Stopped', cut.length === 2 && cut.every((e) => !e.ok && e.summary === 'Stopped'), JSON.stringify(cut))
  await sleep(500)
  await shot('5-stopped')

  // ------------------------------------------------------------------ k: the key
  const where = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && readFileSync(join(f.parentPath, f.name)).includes(KEY)).map((f) => f.name)
  record('k', 'the key is not in what the screen got or in any file of the app', !JSON.stringify(await page.evaluate(() => window.__ev)).includes(KEY) && where(userData).length === 0, where(userData).join(','))
  const odd = fake.log.filter((l) => l.method === 'POST' && l.auth !== `Bearer ${KEY}`)
  record('k', 'every request carried it (through the relay)', odd.length === 0, odd.map((l) => `${l.url} ${l.auth} ${(l.body ?? '').slice(0, 160)}`).join(' | '))
} catch (err) {
  record('x', 'the run finished', false, err?.stack ?? String(err))
  await failurePicture(app, page, 'pi-subagents')
} finally {
  console.log(`${Date.now() - t0} ms`)
  await app.close().catch(() => undefined)
  fake.close()
  if (!keep) rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  else console.log(`kept: ${scratch}`)
}
const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)
