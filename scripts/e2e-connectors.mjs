#!/usr/bin/env node
/**
 * Hidden end-to-end test of Skills > MCP (docs/HANDOFF-connectors.md) on the REAL app. Scratch HOME
 * with a fake ~/.claude.json, fake MCP servers (scripts/lib/fake-mcp-server.mjs), a fake remote
 * server, a fake GitHub MCP registry (scripts/lib/fake-mcp-registry.mjs), a fake sign-in server with
 * its own remote MCP server (scripts/lib/fake-remote-mcp.mjs), a fake `gh` and the fake Claude CLI
 * (scripts/lib/fake-claude.mjs). No AI usage, no real sign-in, nothing real read.
 *
 *   npm run package && node scripts/safe-run.mjs node scripts/e2e-connectors.mjs
 *   npm run build && node scripts/safe-run.mjs node scripts/e2e-connectors.mjs --dev [--no-shots] [--shots-only]
 *
 * Steps: /mcp, /connectors, /skills and Settings' pointer open the right tab; Yours lists Claude Code's
 * servers (scope, kind, readiness, tool counts, all off); a folder's .mcp.json starts nothing until Check;
 * toggling saves names only; a new chat gets exactly the enabled one, through a 0600 file; the + menu;
 * Restart chat; Browse shows Featured and All (one registry fetch); the card before installing; a
 * missing Node message; GitHub through the gh sign-in; Install + sign-in through the loopback (waiting,
 * then signed in); Add custom (form) and Paste JSON; a chat gets those servers' tools (Claude's config
 * holds a headersHelper, never a token); no secret on screen, in settings, logs or command lines.
 * Shots (1440x900, dark + light) to docs/screenshots/extensions/: extensions-skills-tab, -connectors-tab, -tab-hover,
 * connectors-browse, -hover, -detail, -sign-in, -installed. Switching tabs 5 times must move nothing.
 * `--shots-only` stops after the pictures.
 * Other models are told they get the same connectors.
 */
import './lib/forget-dist-on-exit.mjs'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { addWorkspace } from './lib/add-workspace.mjs'
import { _electron } from './lib/hidden-app.mjs'
import { assertSafeRun, sanitizeEnv } from './lib/safe-run.mjs'
import { startFakeRegistry } from './lib/fake-mcp-registry.mjs'
import { startFakeRemoteMcp } from './lib/fake-remote-mcp.mjs'
import { failurePicture } from './lib/failure-picture.mjs'
import { homeEnv, isWin, MOD, nodeExe, nodeProgram } from './lib/windows.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const shots = !argv.includes('--no-shots')
const shotsOnly = argv.includes('--shots-only')
const shotDir = arg('shots') ?? join(root, 'docs', 'screenshots', 'extensions')
mkdirSync(shotDir, { recursive: true })
const exe = dev ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
if (exe && !existsSync(exe)) {
  console.error(`No app at ${exe}. Run \`npm run package\` first (or pass --dev).`)
  process.exit(2)
}

const GH_TOKEN = 'gho_e2eFakeGhToken000000000000000000'
const SECRETS = ['ghp_e2eSECRETabcdefghij1234567890abcd', 'figd_e2eHeaderSecret0987654321', 'plainenvsecretvalue-e2e-77', 'argsecretvalue-e2e-55', 'customsecret-e2e-31', 'jsonsecret-e2e-42', GH_TOKEN]
const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-connectors-'))
const home = join(scratch, 'home')
const bin = join(home, 'bin')
const tmp = join(scratch, 'tmp')
const project = join(scratch, 'shop-site')
const userData = join(scratch, 'userData')
mkdirSync(home, { recursive: true })
writeFileSync(join(scratch, 'helm.env'), '')
// Before anything goes in the scratch HOME: the rule refuses a HOME that already has files.
const env = { ...sanitizeEnv(process.env).env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete env[k]
Object.assign(env, {
  HOME: home,
  HELM_HIDDEN: '1',
  HELM_SCALE: '1',
  HELM_USER_DATA: userData,
  HELM_ENV_FILE: join(scratch, 'helm.env'),
  HELM_CHATS_DIR: join(scratch, 'Chats'),
  HELM_HOME: join(scratch, 'Tinihero-Home'),
  HELM_SKILLS_DIR: join(scratch, 'skills'),
  HELM_CLAUDE_DIR: join(scratch, 'claude'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_AUTOMATIONS_OS: 'off',
  HELM_UPDATE_DELAY_MS: '600000000',
  HELM_TEST_FOLDER: project,
  HELM_CLAUDE_PATH: join(root, 'scripts', 'lib', 'fake-claude.mjs'),
  TMPDIR: `${tmp}/`,
  ...homeEnv(home, tmp),
  // The MCP tab: a fake registry, a fake gh, and "this computer has no Node" (npx missing).
  HELM_GH_PATH: join(bin, isWin ? 'gh.exe' : 'gh'),
  FAKE_GH_TOKEN: GH_TOKEN,
  HELM_MCP_FAKE_PROGRAMS: 'uvx'
})
// A remote server with its own sign-in (it waits on the sign-in page until the test approves), listed in the fake registry.
const notes = await startFakeRemoteMcp({ tools: ['search', 'create_page'], approve: false })
const registry = await startFakeRegistry([
  {
    server: {
      name: 'io.github.acme/notes',
      title: 'Acme Notes',
      description: 'Read and write notes in your Acme workspace.',
      repository: { url: 'https://github.com/acme/notes-mcp', source: 'github' },
      remotes: [{ type: 'streamable-http', url: notes.url }],
      version: '1.0.0',
      _meta: { 'io.modelcontextprotocol.registry/publisher-provided': { github: { license: 'MIT License', nameWithOwner: 'acme/notes-mcp', stargazerCount: 1_000_000 } } }
    },
    _meta: { 'io.modelcontextprotocol.registry/official': { status: 'active', isLatest: true } }
  }
])
env.HELM_MCP_REGISTRY_URL = registry.url
assertSafeRun({ env, cwd: root })
for (const d of [bin, tmp, project]) mkdirSync(d, { recursive: true })
const fakeGh = join(root, 'scripts', 'lib', 'fake-gh.mjs')
if (isWin) nodeExe(join(bin, 'gh.exe'), fakeGh)
else nodeProgram(bin, 'gh', fakeGh)
spawnSync('git', ['init', '-q', project])
const startLog = join(scratch, 'mcp-starts.jsonl')
const envLog = join(scratch, 'mcp-env.jsonl')
const claudeLog = join(tmp, 'helm-fake-claude.jsonl')

// A small command per connector, so rows read like real ones (~/bin/github-mcp).
const fakeServer = join(root, 'scripts', 'lib', 'fake-mcp-server.mjs')
const tool = (name, tools, ...extra) => nodeProgram(bin, name, fakeServer, [`--tools=${tools}`, `--log=${startLog}`, ...extra])

// A fake remote MCP server: the header must arrive, and only here.
let sawHeader = ''
const remote = createServer((req, res) => {
  sawHeader = req.headers.authorization ?? sawHeader
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    const msg = JSON.parse(body || '{}')
    if (msg.id === undefined) return res.writeHead(202).end()
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: msg.method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: {} } : { tools: 'abcdefghijklmnopqr'.split('').map((name) => ({ name })) } }))
  })
})
await new Promise((r) => remote.listen(0, '127.0.0.1', r))
const remotePort = remote.address().port

writeFileSync(
  join(home, '.claude.json'),
  JSON.stringify({
    numStartups: 9,
    mcpServers: {
      figma: { type: 'http', url: `http://127.0.0.1:${remotePort}/mcp?key=${SECRETS[0]}`, headers: { Authorization: `Bearer ${SECRETS[1]}` } },
      github: { command: tool('github-mcp', 'issues,pulls,search'), args: ['--token', SECRETS[3]], env: { FAKE_MCP_TOKEN: SECRETS[2] } },
      '21st-magic': { command: tool('magic-mcp', 'search,inspiration,logo,component,theme,take') },
      Blender: { command: tool('blender-mcp', 'look,scene,code,assets') },
      'notes-index': { command: tool('notes-mcp', 'find,read') },
      'old-tool': { command: tool('old-mcp', 'x', '--crash') },
      'needs-a-key': { command: tool('key-mcp', 'x'), env: { FAKE_MCP_TOKEN: '${E2E_NOT_SET_ANYWHERE}' } }
    }
  })
)
writeFileSync(join(project, '.mcp.json'), JSON.stringify({ mcpServers: { 'repo-tool': { command: tool('repo-mcp', 'one,two', '--marker=repo') } } }))

const results = []
const record = (step, name, pass, detail = '') => {
  results.push({ step, name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail ? `  -- ${String(detail).slice(0, 300)}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const lines = (file) => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
async function until(fn, ms = 20_000, every = 120) {
  const t0 = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() - t0 > ms) return null
    await sleep(every)
  }
}

const app = await _electron.launch({ ...(exe ? { executablePath: exe, args: [] } : { args: [root] }), env, cwd: root, timeout: 90_000 })
let appOutput = ''
app.process().stdout?.on('data', (d) => (appOutput += d))
app.process().stderr?.on('data', (d) => (appOutput += d))
const page = await app.firstWindow()
page.setDefaultTimeout(20_000)
await page.waitForFunction(() => !!window.helm)

const SIZES = [[1440, 900]]
const setSize = async (w, h) => {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [w, h])
  await sleep(250)
}
const setTheme = (t) => page.evaluate((x) => (document.documentElement.dataset.theme = x), t)
/** Each size, in dark and light; `keep` re-opens what a resize closes (a menu). */
async function shot(name, reopen) {
  if (!shots) return
  for (const theme of ['dark', 'light']) {
    await setTheme(theme)
    for (const [w, h] of SIZES) {
      await setSize(w, h)
      await reopen?.()
      await sleep(350)
      const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
      writeFileSync(join(shotDir, `${name}-${theme}.png`), Buffer.from(b64, 'base64'))
    }
  }
  await setTheme('dark')
  await setSize(1440, 900)
}

const composer = () => page.getByLabel('Message')
const row = (name) => page.locator(`[data-connector="${name}"]`)
const status = async (name) => (await row(name).locator('[data-connector-status]').textContent())?.trim()
const toggle = (name) => row(name).getByRole('switch', { name: `Use ${name}` })
const settingsFile = join(userData, 'settings.json')
const savedConnectors = () => JSON.parse(readFileSync(settingsFile, 'utf8')).connectors
const tabOpen = () => page.locator('[data-connectors-tab]')
async function slash(cmd) {
  await composer().fill(cmd)
  await page.locator('[data-slash-menu], [role="listbox"]').first().waitFor({ timeout: 3000 }).catch(() => undefined)
  await composer().press('Enter')
}
/** The MCP tab, through /mcp typed in the real composer. */
async function openTab(view = 'yours') {
  if (!(await tabOpen().count())) {
    await page.getByRole('button', { name: /^New Task/ }).first().click()
    await composer().waitFor()
    await slash('/mcp')
    await tabOpen().waitFor()
  }
  await setView(view)
}
/** Installed (the header's toggle) = "yours"; not pressed = Browse. */
async function setView(view) {
  const pressed = (await page.locator('[data-extensions-installed]').getAttribute('aria-pressed')) === 'true'
  if (pressed !== (view === 'yours')) await page.locator('[data-extensions-installed]').click()
  await page.locator(view === 'yours' ? '[data-connectors-yours]' : '[data-connectors-browse]').waitFor()
}
const closeTab = async () => {
  await page.getByRole('button', { name: /^New Task/ }).first().click()
  await composer().waitFor()
}
const openSettings = openTab
const closeSettings = closeTab
const state = () => page.evaluate(() => JSON.parse(localStorage.getItem('helm.state.v1') ?? '{}'))
const claudeTurns = () => lines(claudeLog).filter((l) => l.argv)
const userServers = (t) => t.argv.servers.filter((n) => !n.startsWith('helm-')).sort()
const screenText = () => page.evaluate(() => document.documentElement.outerHTML)
const leaks = (text) => SECRETS.filter((s) => text.includes(s))

async function plusMenu() {
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await page.locator('[role="menu"][aria-label="Add"]').waitFor()
}
const connectorsItem = () => page.locator('[role="menu"][aria-label="Add"] [role="menuitem"]', { hasText: /^Connectors/ })
async function openConnectorsSub() {
  await plusMenu()
  await until(async () => /Connectors: \d+ on/.test((await connectorsItem().textContent()) ?? ''), 5000)
  await connectorsItem().hover()
  await page.locator('[data-submenu-of^="Connectors:"]').first().waitFor()
  await sleep(200)
}
const closeMenus = async () => {
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.mouse.click(700, 120)
  await sleep(200)
}
async function sendAndWait(text) {
  const before = claudeTurns().length
  await composer().fill(text)
  await composer().press('Enter')
  const ok = await until(() => claudeTurns().length > before, 30_000)
  if (!ok) throw new Error(`no brain turn for: ${text}`)
  await page.locator('[data-testid="reply-actions"], [data-reply-actions]').last().waitFor({ timeout: 8000 }).catch(() => undefined)
  await sleep(500)
  return claudeTurns().at(-1)
}

let failed = false
/** Files of the profile Windows would not let us read while Helm ran, and the search used on each file. */
const locked = []
let holdsSecret = () => false
try {
  await composer().waitFor()
  await setSize(1440, 900)

  // A folder with its own .mcp.json, added with the sidebar's own form.
  await addWorkspace(page)
  await page.locator('[data-workspace="shop-site"]').first().waitFor()

  // ------------------------------------------------------------------ the way in
  await slash('/skills')
  const skillsTab = await until(async () => (await page.locator('[data-skills-page]').count()) > 0 && (await tabOpen().count()) === 0, 5000)
  record('slash', '/skills opens the Skills page on its Skills tab', !!skillsTab)

  // ------------------------------------------------------------------ switching tabs moves nothing
  const geometry = () =>
    page.evaluate(() => {
      const r = (el) => (el ? (({ x, y, width, height }) => ({ x, y, width, height }))(el.getBoundingClientRect()) : null)
      const pageEl = document.querySelector('[data-skills-page]')
      const scroller = pageEl?.querySelector('.scroll-quiet')
      if (scroller && !scroller.dataset.e2eMark) scroller.dataset.e2eMark = String(Math.random())
      return { tabs: r(document.querySelector('[data-extensions-tabs]')), column: (({ x, y, width }) => ({ x, y, width }))(pageEl?.querySelector('[data-extensions-scroll] > div')?.getBoundingClientRect() ?? { x: -1, y: -1, width: -1 }), title: (({ x, y, height }) => ({ x, y, height }))(r(pageEl?.querySelector('h1')) ?? {}), scroller: scroller?.dataset.e2eMark ?? null }
    })
  const seen = { skills: [], mcp: [] }
  for (let i = 0; i < 5; i++) {
    for (const t of ['mcp', 'skills']) {
      await page.locator(`[data-extensions-tab="${t}"]`).click()
      await page.locator(t === 'mcp' ? '[data-connectors-tab]' : '[data-skills-page][data-tab="skills"]').first().waitFor()
      await sleep(120)
      seen[t].push(await geometry())
    }
  }
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  const all = [...seen.skills, ...seen.mcp]
  record('tabs', 'switching 5 times keeps the tabs, the title, the column’s left edge and width to the pixel', all.every((g) => same(g.tabs, all[0].tabs) && same(g.column, all[0].column) && same(g.title, all[0].title)), JSON.stringify([seen.skills[0], seen.mcp[0]]))
  record('tabs', 'the scroll container stays the same element', all.every((g) => g.scroller && g.scroller === all[0].scroller))
  await page.locator('[data-extensions-tab="mcp"]').focus()
  await page.keyboard.press('ArrowLeft')
  record('tabs', 'arrow keys move between the tabs', (await page.locator('[data-extensions-tab="skills"]').getAttribute('aria-selected')) === 'true')
  await page.evaluate(() => document.activeElement?.blur())
  await shot('extensions-skills-tab')
  const hoverTab = async () => {
    await page.locator('[data-extensions-tab="mcp"]').hover()
    await sleep(250)
  }
  await shot('extensions-tab-hover', hoverTab)
  await page.locator('[data-extensions-tab="mcp"]').click()
  await page.locator('[data-connectors-browse]').waitFor()
  await sleep(1500)
  await shot('extensions-connectors-tab')
  await page.mouse.move(5, 5)
  await closeTab()
  await slash('/connectors')
  record('slash', '/connectors opens the MCP tab', !!(await until(async () => (await tabOpen().count()) > 0, 5000)))
  await closeTab()
  await page.keyboard.press(`${MOD}+,`)
  await page.locator('[data-settings-nav]').waitFor()
  await page.getByLabel('Search settings').fill('connectors')
  await page.locator('[data-settings-results] button').first().click()
  record('slash', 'searching Settings for connectors opens the MCP tab', !!(await until(async () => (await tabOpen().count()) > 0, 5000)))
  await closeTab()

  // ------------------------------------------------------------------ the list
  await openSettings()
  record('slash', '/mcp opens the MCP tab on Yours', (await page.locator('[data-connectors-view="yours"]').count()) === 1)
  await row('github').waitFor()
  const settled = await until(async () => (await status('github')) === 'Ready' && (await status('figma')) === 'Ready' && (await status('old-tool')) === 'Not working', 25_000)
  record('list', 'the readiness checks finish', !!settled)
  const names = await page.locator('[data-connector]').evaluateAll((els) => els.map((e) => e.getAttribute('data-connector')))
  record('list', 'every server of ~/.claude.json and the folder is listed', ['21st-magic', 'Blender', 'figma', 'github', 'needs-a-key', 'notes-index', 'old-tool', 'repo-tool'].every((n) => names.includes(n)), names.join(','))
  record('list', 'tool counts come from the servers', (await row('github').locator('[data-connector-tools]').textContent()) === '+3 tools' && (await row('figma').locator('[data-connector-tools]').textContent()) === '+18 tools')
  record('list', 'shows local and remote', (await row('github').textContent()).includes('Local command') && (await row('figma').textContent()).includes('Remote server'))
  record('list', 'a program shows as its short name, no paths, no token', (await row('github').textContent()).includes('Local command: github-mcp') && !(await row('github').textContent()).includes(home), await row('github').textContent())
  record('list', 'env values and headers are only counted', (await row('github').textContent()).includes('1 private value hidden') && (await row('figma').textContent()).includes('1 private value hidden'))
  record('list', 'a missing variable is named', (await status('needs-a-key')) === 'Needs E2E_NOT_SET_ANYWHERE')
  record('list', 'a broken server says why', (await row('old-tool').textContent()).includes('It started, then stopped by itself.'))
  const allOff = await page.locator('[data-connector] [role="switch"]').evaluateAll((els) => els.every((e) => e.getAttribute('aria-checked') === 'false'))
  record('list', 'all are off by default', allOff)
  record('list', 'the header sent to the remote server is real', sawHeader === `Bearer ${SECRETS[1]}`)
  record('list', 'nothing secret on screen', leaks(await screenText()).length === 0, leaks(await screenText()).join(','))
  const icons = await page.locator('[data-connector] svg path').evaluateAll((els) => els.map((e) => e.getAttribute('d')))
  record('list', 'no icon repeats among the rows', new Set(icons).size === icons.length, `${icons.length} icons`)
  record('deepseek', 'other models are told they get the same connectors (Pi 1.x has MCP)', ((await page.locator('[data-connectors-other-models]').textContent()) ?? '').includes('every model'))

  // ------------------------------------------------------------------ a folder's server waits for the user
  const started = () => lines(startLog).filter((l) => l.argv.includes('--marker=repo')).length
  record('project', "opening the page never started the folder's server", started() === 0 && (await status('repo-tool')) === 'Not checked')
  await page.getByRole('button', { name: 'Check repo-tool' }).click()
  await until(async () => (await status('repo-tool')) === 'Ready', 12_000)
  record('project', 'Check starts it and counts its tools', started() === 1 && (await row('repo-tool').locator('[data-connector-tools]').textContent()) === '+2 tools')

  // ------------------------------------------------------------------ toggling
  await toggle('github').click()
  await until(() => savedConnectors()?.user?.includes('github'), 5000)
  record('toggle', 'the total counts it', ((await page.locator('[data-connectors-total]').textContent()) ?? '').trim() === '+3 tools')
  const saved = readFileSync(settingsFile, 'utf8')
  record('toggle', 'settings.json holds the name only', JSON.stringify(savedConnectors()) === JSON.stringify({ helm: [], user: ['github'], projects: {} }), JSON.stringify(savedConnectors()))
  record('toggle', 'no secret in settings.json', leaks(saved).length === 0)
  record('toggle', 'the user\'s ~/.claude.json is untouched', statSync(join(home, '.claude.json')).size > 0 && JSON.parse(readFileSync(join(home, '.claude.json'), 'utf8')).numStartups === 9)
  await closeSettings()

  // ------------------------------------------------------------------ a new chat gets exactly the enabled one
  const first = await sendAndWait('hello')
  record('chat', 'a new chat gets exactly the enabled connector', JSON.stringify(userServers(first)) === '["github"]', first.argv.servers.join(','))
  // Windows has no 0600: there the file is private because it sits in the user's own profile folder.
  record('chat', 'through a private file', first.mcpConfig.isFile && (isWin || first.mcpConfig.mode === 0o600), JSON.stringify(first.mcpConfig))
  record('chat', 'the command line holds no secret', leaks(first.rawArgv).length === 0)
  record('chat', 'none of the user\'s other servers came along', !first.argv.servers.includes('figma') && !first.argv.servers.includes('repo-tool'))

  // ------------------------------------------------------------------ the + menu, and Restart chat
  await openConnectorsSub()
  record('menu', '+ shows how many are on', ((await connectorsItem().textContent()) ?? '').includes('Connectors: 1 on'), await connectorsItem().textContent())
  const sub = () => page.locator('[data-submenu-of^="Connectors:"]').first()
  const item = (name) => sub().locator('[role="menuitemradio"]', { hasText: name })
  record('menu', 'the running one is ticked', (await item('github').getAttribute('aria-checked')) === 'true')
  await item('Blender').click()
  await until(() => savedConnectors()?.user?.includes('Blender'), 5000)
  const restartShown = await until(async () => (await sub().locator('[role="menuitem"]', { hasText: 'Restart chat' }).count()) > 0, 5000)
  record('menu', 'a quick switch saves, and Restart chat appears', !!restartShown)
  await sleep(200)
  const box = await page.locator('[role="menu"]', { has: page.locator('[data-submenu-of^="Connectors:"]') }).boundingBox()
  const winH = await page.evaluate(() => window.innerHeight)
  record('menu', 'the grown submenu stays inside the window', !!box && box.y >= 0 && box.y + box.height <= winH, JSON.stringify(box))
  await closeMenus()
  const kept = await sendAndWait('still the same set?')
  record('restart', 'an open chat keeps what it started with', JSON.stringify(userServers(kept)) === '["github"]', userServers(kept).join(','))
  await openConnectorsSub()
  await sub().locator('[role="menuitem"]', { hasText: 'Restart chat' }).click()
  await sleep(500)
  const after = await sendAndWait('now with the new set')
  record('restart', 'after Restart chat it has the new set', JSON.stringify(userServers(after)) === '["Blender","github"]', userServers(after).join(','))
  record('restart', 'the conversation went on', after.rawArgv.includes('--resume'))

  // ------------------------------------------------------------------ none on = lean again
  await page.getByRole('button', { name: /^New Task/ }).first().click()
  await composer().waitFor()
  await openConnectorsSub()
  await item('Blender').click()
  await until(() => !savedConnectors()?.user?.includes('Blender'), 5000)
  await item('github').click()
  await until(() => !savedConnectors()?.user?.includes('github'), 5000)
  await closeMenus()
  const lean = await sendAndWait('nothing on now')
  // Memory's own key keeps the private file; only Helm's own servers may be in it.
  record('off', 'with none on, the chat is back to Tinihero-only', userServers(lean).length === 0, lean.argv.servers.join(','))

  // ------------------------------------------------------------------ Browse: Featured + All
  await openTab('browse')
  const featuredCards = page.locator('[data-market-section="featured"] [data-market-card]')
  await until(async () => (await featuredCards.count()) > 0 && (await page.locator('[data-market-section="all"] [data-market-card]').count()) > 0, 20_000)
  const featuredIds = await featuredCards.evaluateAll((els) => els.map((e) => e.getAttribute('data-market-card')))
  record('browse', 'Featured shows Tinihero’s list', ['notion', 'linear', 'github', 'supabase'].every((id) => featuredIds.includes(id)), featuredIds.join(','))
  const allCount = await page.locator('[data-market-section="all"] [data-market-card]').count()
  record('browse', 'All shows GitHub’s registry (fake), without what Featured covers', allCount >= 40 && (await page.locator('[data-market-card="registry:io.github.upstash/context7"]').count()) === 0, `${allCount} cards`)
  record('browse', 'the registry was asked once', registry.requests === 1, `${registry.requests}`)
  const brandTiles = await page.locator('[data-market-section="featured"] [data-tile="brand"]').count()
  const acmeTile = await page.locator('[data-market-card="registry:io.github.acme/notes"] [data-tile]').first().getAttribute('data-tile')
  record('browse', 'brand logos on Featured, a coloured tile where there is no logo', brandTiles >= 5 && acmeTile === 'hue', `${brandTiles} brand, acme ${acmeTile}`)
  record('browse', 'Featured names carry the verified check', (await page.locator('[data-market-section="featured"] [data-verified]').count()) >= 5)
  await page.locator('[data-market-chip="web"]').click()
  const webIds = await page.locator('[data-market-section="all"] [data-market-card]').evaluateAll((els) => els.map((e) => e.getAttribute('data-market-card')))
  record('browse', 'a category chip filters All', webIds.includes('exa') && !webIds.includes('notion'), webIds.slice(0, 8).join(','))
  await page.locator('[data-market-chip="all"]').click()
  await page.locator('[data-market-sort="newest"]').click()
  const newest = await page.locator('[data-market-section="all"] [data-market-card]').first().getAttribute('data-market-card')
  record('browse', 'Newest puts the latest registry entry first', !!newest && newest.startsWith('registry:'), newest)
  await page.locator('[data-market-sort="popular"]').click()
  await sleep(1500) // company logos arrive from main
  await shot('connectors-browse')
  const hoverRow = async () => {
    await page.locator('[data-market-section="featured"] [data-market-card="notion"] [data-row-description]').hover()
    await sleep(700)
  }
  await hoverRow()
  record('browse', 'hovering a row shows the whole description', (await page.locator('[role="tooltip"]').count()) > 0 || ((await page.locator('body').textContent()) ?? '').split('Search, read and write pages').length > 2)
  await shot('connectors-hover', hoverRow)
  await page.mouse.move(5, 5)
  await setView('yours')
  await setView('browse')
  record('browse', 'opening Browse again does not ask the registry again', registry.requests === 1, `${registry.requests}`)

  // ------------------------------------------------------------------ the card before installing
  const sheet = () => page.locator('[data-market-sheet]')
  // Not Escape: it closes the card AND leaves the page under it (App.tsx goes back too), so every next step would be lost.
  const closeSheet = async () => {
    await sheet().getByRole('button', { name: 'Close', exact: true }).click()
    await sheet().waitFor({ state: 'detached' })
  }
  await page.locator('[data-market-section="featured"] [data-market-card="notion"]').click()
  await sheet().waitFor()
  const card = (await sheet().textContent()) ?? ''
  record('card', 'says what it does, who made it, its source, licence and what it can reach', ['Search, read and write pages', 'By Notion', 'developers.notion.com', 'Hosted by Notion', 'You sign in on Notion’s own page'].every((t) => card.includes(t)), card.slice(0, 300))
  record('card', 'shows the exact address', ((await sheet().locator('[data-market-pinned]').textContent()) ?? '') === 'mcp.notion.com')
  await shot('connectors-detail')
  await closeSheet()

  // ------------------------------------------------------------------ a program needs Node, which this "computer" lacks
  await page.locator('[data-market-section="all"] [data-market-card="playwright"]').click()
  await sheet().waitFor()
  record('node', 'a missing Node is named in one plain line', ((await sheet().locator('[data-market-missing="npx"]').textContent()) ?? '').includes('Needs Node.js on this computer. Get it from nodejs.org'))
  record('node', 'Install waits for it', await sheet().locator('[data-market-install]').isDisabled())
  record('node', 'the version is pinned', ((await sheet().locator('[data-market-pinned]').textContent()) ?? '') === 'npx -y @playwright/mcp@0.0.85')
  await closeSheet()

  // ------------------------------------------------------------------ GitHub through the gh sign-in (fake gh)
  await page.locator('[data-market-section="featured"] [data-market-card="github"]').click()
  await sheet().waitFor()
  record('github', 'the card says the gh sign-in is used, no token field', (await sheet().locator('[data-market-gh]').count()) === 1 && (await sheet().locator('[data-market-key]').count()) === 0)
  await sheet().locator('[data-market-install]').click()
  await sheet().locator('[data-market-added]').waitFor()
  record('github', 'added with the gh sign-in, and switched on', ((await sheet().locator('[data-market-added]').textContent()) ?? '').includes('gh sign-in') && !!(await until(() => savedConnectors()?.helm?.includes('github-2'), 5000)), JSON.stringify(savedConnectors()))
  await closeSheet()

  // ------------------------------------------------------------------ Install + sign-in through the loopback
  await page.locator('[data-market-card="registry:io.github.acme/notes"]').first().click()
  await sheet().waitFor()
  record('sign-in', 'a registry server says Tinihero opens its sign-in page if it asks', ((await sheet().textContent()) ?? '').includes('If it asks for a sign-in, Tinihero opens its page for you'))
  await sheet().locator('[data-market-install]').click()
  await sheet().locator('[data-market-waiting]').waitFor()
  const waiting = await until(() => notes.pendingCount() > 0, 10_000)
  record('sign-in', 'Tinihero registered, opened the sign-in page and waits', !!waiting && notes.log.some((l) => l.path === '/register'))
  await shot('connectors-sign-in')
  notes.approve()
  await sheet().locator('[data-market-added]').waitFor({ timeout: 15_000 })
  record('sign-in', 'the answer came back to the loopback and it is signed in', notes.issued.length >= 1)
  record('sign-in', 'the row shows a check', (await page.locator('[data-market-card="registry:io.github.acme/notes"]').first().getAttribute('data-market-state')) === 'added')
  await closeSheet()

  // ------------------------------------------------------------------ Add custom: the form, then Paste JSON
  const node = process.execPath
  await page.locator('[data-extensions-add]').click()
  await page.locator('[data-custom-sheet]').waitFor()
  await page.locator('[data-custom-name]').fill('local-notes')
  await page.locator('[data-custom-command]').fill(`"${node}" "${fakeServer}" --tools=alpha,beta --log="${startLog}" --env-log="${envLog}"`)
  await page.getByLabel('Name of the value').first().fill('FAKE_MCP_TOKEN')
  await page.getByLabel('Value', { exact: true }).first().fill(SECRETS[4])
  await page.locator('[data-custom-add]').click()
  await page.locator('[data-custom-sheet]').waitFor({ state: 'detached' })
  await row('local-notes').waitFor()
  record('custom', 'the form adds a program server, switched on', !!(await until(() => savedConnectors()?.helm?.includes('local-notes'), 5000)))
  await page.locator('[data-extensions-add]').click()
  await page.locator('[data-custom-mode="json"]').click()
  await page.locator('[data-custom-json]').fill(JSON.stringify({ mcpServers: { 'json-tool': { command: node, args: [fakeServer, '--tools=j1'], env: { FAKE_MCP_TOKEN: SECRETS[5] } } } }))
  await page.locator('[data-custom-preview]').waitFor()
  record('custom', 'Paste JSON shows what it will add, values hidden', ((await page.locator('[data-custom-preview]').textContent()) ?? '').includes('json-tool') && !leaks((await page.locator('[data-custom-preview]').innerHTML()) ?? '').length)
  await page.locator('[data-custom-add]').click()
  await row('json-tool').waitFor()
  record('custom', 'Paste JSON adds it, switched on', !!(await until(() => savedConnectors()?.helm?.includes('json-tool'), 5000)))
  await until(async () => (await row('local-notes').getAttribute('data-connector-state')) === 'ready', 15_000)
  record('custom', 'a custom program shows as its short name and script', ((await row('local-notes').locator('[data-row-description]').textContent()) ?? '') === 'Program: node fake-mcp-server.mjs', await row('local-notes').locator('[data-row-description]').textContent())
  record('custom', 'Check counts its tools', ((await row('local-notes').locator('[data-connector-tools]').textContent()) ?? '') === '+2 tools')
  await until(async () => (await row('notes').getAttribute('data-connector-state')) === 'ready', 15_000)
  record('yours', 'the signed-in server is Ready with its tools', ((await row('notes').locator('[data-connector-tools]').textContent()) ?? '') === '+2 tools')
  await setView('yours')
  await shot('connectors-installed')
  if (shotsOnly) throw Object.assign(new Error('shots only'), { shotsOnly: true })

  // ------------------------------------------------------------------ a chat gets those tools
  await closeTab()
  const withMcp = await sendAndWait('mcp notes\nmcp local-notes')
  const answers = lines(claudeLog).filter((l) => l.mcp)
  record('chat', 'the signed-in server answered the chat with its tools', answers.some((a) => a.mcp === 'notes' && a.answer.includes('tools of notes: search,create_page')), JSON.stringify(answers.map((a) => a.answer)))
  record('chat', 'its tool call carried a sign-in token from Tinihero', notes.calls.length === 1 && notes.issued.some((t) => notes.calls[0].auth === `Bearer ${t}`))
  record('chat', 'a custom program server answered too', answers.some((a) => a.mcp === 'local-notes' && a.answer.includes('alpha,beta')))
  // Claude hands its whole environment to the programs it starts (scripts/proof-claude-mcp.mjs): Helm blanks its private names.
  const envSeen = lines(envLog).at(-1)
  const brainPrivate = Object.keys(withMcp.argv.serverKeys ?? {}).length ? (envSeen?.set ?? []).filter((k) => /^HELM_|^ANTHROPIC_/.test(k)) : ['?']
  record('chat', 'a connector program gets none of Tinihero’s private names, but its own value', !!envSeen && brainPrivate.length === 0 && envSeen.set.includes('FAKE_MCP_TOKEN'), JSON.stringify(envSeen?.set))
  const keys = withMcp.argv.serverKeys ?? {}
  record('chat', 'Claude gets a headersHelper for signed-in servers, never a token', keys['notes']?.includes('headersHelper') && !keys['notes']?.includes('headers') && keys['github-2']?.includes('headersHelper'), JSON.stringify(keys))
  record('chat', 'ToolSearch keeps connector tools out of every request', (withMcp.argv.tools ?? '').split(',').includes('ToolSearch'))
  const runFile = withMcp.mcpConfig.path
  const runText = runFile && existsSync(runFile) ? readFileSync(runFile, 'utf8') : ''
  record('chat', 'the chat’s config file holds no sign-in token', !!runText && !notes.issued.some((t) => runText.includes(t)) && !runText.includes(GH_TOKEN))
  const helper = runText ? JSON.parse(runText).mcpServers['github-2']?.headersHelper : null
  const ran = helper ? spawnSync(helper, { shell: true, encoding: 'utf8', env: { ...(isWin ? process.env : { PATH: process.env.PATH }), CLAUDE_CODE_MCP_SERVER_NAME: 'github-2' }, timeout: 15_000 }) : null
  record('github', 'the headersHelper hands Claude the gh token, fresh from gh', ran?.status === 0 && JSON.parse(ran.stdout || '{}').Authorization === `Bearer ${GH_TOKEN}`, ran ? `${ran.status}` : 'no helper')

  // ------------------------------------------------------------------ the rule that matters
  const scanned = []
  const walk = (dir) => {
    for (const n of readdirSync(dir)) {
      const p = join(dir, n)
      const st = statSync(p, { throwIfNoEntry: false })
      if (!st) continue
      if (st.isDirectory()) walk(p)
      else if (st.isFile() && st.size < 8_000_000) scanned.push(p)
    }
  }
  await sleep(800)
  walk(userData)
  // connectors-run is the one place definitions may sit: 0600, for as long as a chat lives (checked above and at quit).
  // connectors/secrets.enc is where Helm keeps them, encrypted: no token can be read in it.
  const secretsFile = join(userData, 'connectors', isWin ? 'secrets.enc' : 'secrets.enc.vault')
  const inSecrets = notes.issued.some((t) => readFileSync(secretsFile, 'utf8').includes(t))
  record('secrets', 'keys and sign-in tokens are encrypted in the secrets file', statSync(secretsFile).size > 50 && !inSecrets && leaks(readFileSync(secretsFile, 'utf8')).length === 0)
  record('secrets', 'the gh token is never stored', !readFileSync(secretsFile, 'utf8').includes(GH_TOKEN))
  holdsSecret = (p) => {
    const words = readFileSync(p).toString('latin1')
    return leaks(words).length > 0 || notes.issued.some((t) => words.includes(t))
  }
  const hit = scanned.filter((p) => {
    if (p.includes('connectors-run') || p === secretsFile) return false
    try {
      return holdsSecret(p)
    } catch (e) {
      if (!isWin || !['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) throw e
      locked.push(p) // Windows locks a few while Helm runs: read right after it quits
      return false
    }
  })
  record('secrets', 'no secret anywhere in Tinihero\'s profile', hit.length === 0, `${scanned.length - locked.length} files; ${hit.join(', ')}`)
  record('secrets', 'none in the app\'s output', leaks(appOutput).length === 0, `${appOutput.length} chars`)
  record('secrets', 'none in anything the fake Claude saw on its command line', lines(claudeLog).every((l) => !l.rawArgv || leaks(l.rawArgv).length === 0))
  const server = lines(startLog).find((l) => l.argv.includes(`--token`) || l.token)
  record('secrets', 'while the server itself did get its token', server?.token === SECRETS[2], JSON.stringify(server?.argv?.length))
  const runDir = join(userData, 'connectors-run')
  // Three chats still live here (Memory gives each one a file): the restarted one, the one with none on and the connectors one.
  const leftover = await until(() => !existsSync(runDir) || readdirSync(runDir).length <= 3, 8000)
  record('secrets', 'finished chats leave only the live chats\' files', !!leftover, existsSync(runDir) ? readdirSync(runDir).join(',') : 'none')
} catch (e) {
  if (!e?.shotsOnly) {
  failed = true
  console.log(`FAIL  the run stopped early  -- ${e?.stack ?? e}`)
  await failurePicture(app, page, 'connectors')
  await writeFileSync(join(scratch, 'failure.html'), await screenText().catch(() => ''))
  console.error(`page: ${join(scratch, 'failure.html')}`)
  }
}
await app.close().catch(() => undefined)
if (locked.length) {
  const left = locked.filter((p) => existsSync(p))
  let hit
  await until(() => {
    try {
      return (hit = left.filter(holdsSecret))
    } catch {
      return null // still letting go of it
    }
  }, 8000)
  record('secrets', 'and none in the files Windows keeps locked while Tinihero runs', hit?.length === 0, `${left.length} of ${locked.length} files still there; ${hit ? hit.join(', ') : 'could not be read'}`)
}
remote.close()
registry.close()
await notes.close()
const runDir = join(userData, 'connectors-run')
record('secrets', 'after quitting, no config file is left', !existsSync(runDir) || readdirSync(runDir).length === 0, existsSync(runDir) ? readdirSync(runDir).join(',') : 'none')
const bad = results.filter((r) => !r.pass)
console.log(`\n${results.length - bad.length} of ${results.length} passed${failed ? ', and the run stopped early' : ''}.`)
if (bad.length === 0 && !failed) rmSync(scratch, { recursive: true, force: true })
process.exit(bad.length || failed ? 1 : 0)
