#!/usr/bin/env node
/**
 * Hidden end-to-end test of connectors (MCP) on a Pi chat, through Pi 1.x's built-in MCP and tool
 * search. FREE: the bundled Pi against scripts/lib/fake-openai.mjs, the connector is
 * scripts/lib/fake-mcp-server.mjs with 30 tools. No key, no cost, no Claude usage.
 *
 *   npm run package && npm run e2e:pi-mcp
 *   npm run build && npm run e2e:pi-mcp -- --dev
 *   --exe=<Helm binary>   --no-shots   --keep (leave the scratch folder)
 *
 * Never on screen, never a sound: HELM_HIDDEN=1, scratch HOME (the connector lives in its
 * ~/.claude.json), scratch profile / ~/Helm / chats / .env. Runs through safe-run.
 *
 *   s  setup: Pi on the fake server, the connector "fake" switched on
 *   f  "Ask for approval": tool_search finds weather_lookup among 30 tools, the card asks
 *      "Use weather lookup in fake", Allow -> the server ran it, the answer shows its output;
 *      only that one tool's definition ever reached the model
 *   d  Deny on the next one -> the server never ran it
 *   n  a chat without the connector has only Helm's own tools (no tool_search, no MCP note)
 *   k  no key reached the server, the private server file is gone, nothing in ~/.pi
 */
import './lib/forget-dist-on-exit.mjs'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { failurePicture } from './lib/failure-picture.mjs'
import { startFakeOpenAI } from './lib/fake-openai.mjs'
import { homeEnv, nodeProgram } from './lib/windows.mjs'
import { assertSafeRun, sanitizeEnv } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const dev = argv.includes('--dev')
const shots = !argv.includes('--no-shots')
const keep = argv.includes('--keep')
const shotDir = arg('shots') ?? join(root, 'test-output', 'screenshots', 'pi-mcp')
const exe = dev ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
if (exe && !existsSync(exe)) {
  console.error('No packaged app. Run `npm run package` first (or pass --dev).')
  process.exit(2)
}

const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-pi-mcp-'))
const home = join(scratch, 'home')
const tmp = join(scratch, 'tmp')
const userData = join(scratch, 'userData')
mkdirSync(home, { recursive: true })
const KEY = 'sk-e2e-custom-key-not-real-7d2c9'
writeFileSync(join(scratch, 'helm.env'), `HELM_CUSTOM_API_KEY=${KEY}\n`)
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

// The connector: a fake MCP server with 30 tools (one is weather_lookup), set up the way Claude Code keeps it.
const TOOLS = ['alpha_report', 'beta_sync', 'gamma_export', 'delta_import', 'epsilon_archive', 'zeta_merge', 'eta_split', 'theta_rename', 'iota_copy', 'kappa_move', 'lambda_list', 'mu_count', 'nu_sort', 'xi_filter', 'omicron_map', 'pi_reduce', 'rho_join', 'sigma_sum', 'tau_tag', 'upsilon_untag', 'phi_find', 'chi_check', 'psi_ping', 'omega_open', 'weather_lookup', 'stock_quote', 'calendar_add', 'email_draft', 'ticket_create', 'invoice_send']
const callLog = join(scratch, 'mcp-calls.jsonl')
const envLog = join(scratch, 'mcp-env.jsonl')
const bin = join(home, 'bin')
mkdirSync(bin, { recursive: true })
const server = nodeProgram(bin, 'fake-mcp', join(root, 'scripts', 'lib', 'fake-mcp-server.mjs'), [`--tools=${TOOLS.join(',')}`, `--calls=${callLog}`, `--env-log=${envLog}`])
writeFileSync(join(home, '.claude.json'), JSON.stringify({ mcpServers: { fake: { command: server, args: [] } } }))

const fake = await startFakeOpenAI({ model: 'fake-coder', keepBodies: true })
const results = []
const record = (step, name, pass, detail = '') => {
  results.push({ step, name, pass, ...(detail ? { detail: String(detail).slice(0, 400) } : {}) })
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail ? `  -- ${String(detail).slice(0, 300)}` : ''}`)
}
const timings = {}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const lines = (f) => (existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
const posts = () => fake.log.filter((l) => l.method === 'POST' && l.body).map((l) => JSON.parse(l.body))
const declared = (body) => (body.tools ?? []).map((t) => t.function?.name ?? t.name)
const mcpNote = (body) => JSON.stringify(body.messages ?? []).includes('<mcp_servers>')

const t0 = Date.now()
const app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 90_000 })
const page = await app.firstWindow()
page.setDefaultTimeout(30_000)
await page.waitForFunction(() => !!window.helm)

async function shot(name) {
  if (!shots) return
  mkdirSync(shotDir, { recursive: true })
  await page.locator('[data-approval="waiting"]').last().scrollIntoViewIfNeeded({ timeout: 1000 }).catch(() => undefined)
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
  await page.locator('[data-provider="custom"]').click({ force: true, timeout: 5000 }).catch(() => undefined) // the user's own server has its own tab
  await page.locator('[role^="menuitem"]', { hasText: 'fake-coder' }).first().click({ force: true, timeout: 8000 })
  await setAccess(access)
}
const card = () => page.locator('[data-approval="waiting"]').last()
const lastText = async (id) => (await events(id)).filter((e) => e.type === 'message-done').at(-1)?.text ?? ''
const steps = async (id) => {
  const ev = await events(id)
  const ends = new Map(ev.filter((e) => e.type === 'tool-end').map((e) => [e.id, e]))
  return ev.filter((e) => e.type === 'tool-start').map((s) => ({ kind: s.kind, title: s.title, ok: ends.get(s.id)?.ok, summary: ends.get(s.id)?.summary }))
}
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
  const wanted = { brains: { custom: { baseUrl: fake.url, model: 'fake-coder' } }, connectors: { user: ['fake'], projects: {} } }
  const ready = await until(async () => {
    const s = await page.evaluate(() => window.helm.settings.get())
    if (s.brains?.custom?.model !== 'fake-coder' || !s.connectors?.user?.includes('fake')) {
      await saveSettings(wanted)
      return false
    }
    return page.evaluate(async () => JSON.stringify(await window.helm.brains.setup(true)).includes('fake-coder'))
  }, 60_000, 1000)
  record('s', 'Pi is set up on the fake server', !!ready, ready ? '' : JSON.stringify(await page.evaluate(async () => ({ setup: await window.helm.brains.setup(true), custom: (await window.helm.settings.get()).brains }))))
  await page.reload()
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => {
    window.__ev = []
    window.helm.chat.onEvent((e) => window.__ev.push(e))
  })
  timings.bootMs = Date.now() - t0

  // ------------------------------------------------------------------ f: find and call one tool, "Ask for approval"
  await newTask('Ask for approval')
  const before = await chatIds()
  const tSend = Date.now()
  await send('mcp find weather lookup')
  const id = await newestChatId(before)
  await card().waitFor({ timeout: 60_000 })
  timings.sendToCardMs = Date.now() - tSend
  const label = (await card().getAttribute('aria-label')) ?? ''
  record('f', 'Ask for approval shows a card for the connector tool', /Use weather lookup in fake/.test(label), label)
  const reqs = (await events(id)).filter((e) => e.type === 'approval-request')
  record('f', 'exactly one card: tool search itself never asks', reqs.length === 1, reqs.map((r) => r.title).join(' | '))
  await shot('ask-card')
  await card().getByRole('button', { name: 'Allow', exact: true }).click()
  await waitTurnN(id, 1)
  timings.findAndCallTurnMs = Date.now() - tSend
  const answer = await lastText(id)
  record('f', 'the server ran it and the answer shows its output', /TOOL OUTPUT: fake weather_lookup ran with \{"note":"from helm"\}/.test(answer), answer)
  const calls = lines(callLog)
  record('f', 'the fake server saw exactly that one call', calls.length === 1 && calls[0].tool === 'weather_lookup', JSON.stringify(calls))
  const s1 = await steps(id)
  record('f', 'step rows: "Looked for tools", then "Used weather lookup in fake"', s1.some((s) => s.title === 'Looked for tools: weather lookup' && s.ok && s.summary === '1 tool ready') && s1.some((s) => s.title === 'Used weather lookup in fake' && s.ok), JSON.stringify(s1))
  const bodies = posts()
  const firstReq = bodies[0]
  record('f', 'the first request declares tool_search and none of the 30 tools (they wait behind the search)', declared(firstReq).includes('tool_search') && !declared(firstReq).some((n) => n.startsWith('mcp__fake__')) && mcpNote(firstReq), declared(firstReq).join(','))
  const everMcp = new Set(bodies.flatMap((b) => declared(b).filter((n) => n.startsWith('mcp__fake__'))))
  record('f', 'only the one tool it loaded ever reached the model', everMcp.size === 1 && everMcp.has('mcp__fake__weather_lookup'), [...everMcp].join(','))
  timings.firstRequestChars = JSON.stringify(firstReq).length
  await shot('allowed')

  // ------------------------------------------------------------------ d: Deny
  const nBefore = lines(callLog).length
  await send('mcp find stock quote')
  await card().waitFor({ timeout: 60_000 })
  record('d', 'the next connector call asks too', /Use stock quote in fake/.test((await card().getAttribute('aria-label')) ?? ''))
  await card().getByRole('button', { name: 'Deny', exact: true }).click()
  await waitTurnN(id, 2)
  record('d', 'Deny: the server never ran it', lines(callLog).length === nBefore, JSON.stringify(lines(callLog)))
  const s2 = await steps(id)
  record('d', 'the denied step ends not-ok', s2.some((s) => s.title === 'Used stock quote in fake' && s.ok === false), JSON.stringify(s2.slice(-1)))

  // ------------------------------------------------------------------ n: a chat without the connector
  // Switched off the way the screen does it: saved, then the window reads it back.
  await until(async () => {
    await saveSettings({ connectors: { user: [], projects: {} } })
    return (await page.evaluate(() => window.helm.settings.get())).connectors.user.length === 0
  }, 20_000, 500)
  await page.reload()
  await page.waitForFunction(() => !!window.helm)
  await page.evaluate(() => {
    window.__ev = []
    window.helm.chat.onEvent((e) => window.__ev.push(e))
  })
  const nPosts = posts().length
  await newTask('Bypass permissions')
  const before2 = await chatIds()
  await send('list my tools')
  const id2 = await newestChatId(before2)
  await waitTurnN(id2, 1)
  const text2 = await lastText(id2)
  const body2 = posts()[nPosts]
  record('n', 'no tool_search and no connector tool in a chat without the connector', /^TOOLS: /.test(text2) && !/tool_search|mcp__fake/.test(text2), text2)
  record('n', 'no MCP note in its system prompt either', !!body2 && !mcpNote(body2))

  // ------------------------------------------------------------------ k: keys and leftovers
  const seen = lines(envLog)
  record('k', "the connector started, and no key or Tinihero token reached it (Pi holds them; Tinihero blanks them for servers)", seen.length >= 1 && seen.every((e) => e.secretNames.length === 0), JSON.stringify(seen))
  const runDir = join(userData, 'connectors-run')
  const left = existsSync(runDir) ? readdirSync(runDir) : []
  record('k', 'the private server file is gone once Pi has read it', left.length === 0, left.join(','))
  const agentDir = join(userData, 'pi-agent')
  const agentFiles = existsSync(agentDir) ? readdirSync(agentDir) : []
  record('k', 'nothing saved: no mcp.json or mcp-auth.json in Tinihero\'s Pi folder, no ~/.pi', !agentFiles.some((f) => /^mcp(-auth)?\.json$/.test(f)) && !existsSync(join(home, '.pi')), agentFiles.join(','))
  const leak = JSON.stringify(await page.evaluate(() => window.__ev)).includes(KEY)
  record('k', 'the key never appears in what the screen got', !leak)
} catch (err) {
  record('x', 'the run finished', false, err?.stack ?? String(err))
  await failurePicture(app, page, 'pi-mcp')
} finally {
  timings.totalMs = Date.now() - t0
  console.log(`timings: ${JSON.stringify(timings)}`)
  await app.close().catch(() => undefined)
  fake.close()
  if (!keep) rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  else console.log(`kept: ${scratch}`)
}
const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)
