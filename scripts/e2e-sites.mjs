#!/usr/bin/env node
/**
 * Hidden end-to-end test of Sites + the Terminal panel in the REAL app. No AI turns
 * (free): the AI's side is driven through the real `helm-sites` CLI.
 *
 *   npm run package && npm run e2e:sites          (drives dist/mac-arm64/Helm.app)
 *   npm run build && node scripts/e2e-sites.mjs --dev
 *   ... --no-shots   skip screenshots
 *
 * Never on screen (HELM_HIDDEN=1), scratch profile, scratch fixture sites:
 *   - a real Vite site (its node_modules links to Helm's own Vite) and a plain HTML site
 *   - Sites page lists both, each with a picture of its own page (the Vite one once it runs); Start the Vite site -> Running on localhost:PORT -> the page answers
 *   - open it in the built-in browser panel; phone preview shows a QR code for the Wi-Fi address
 *   - the log sheet shows the dev server's output; Stop -> the port is free, no process left
 *   - the AI's CLI starts/stops the HTML site (the card follows)
 *   - Terminal: ⌘J opens it, "echo" runs in a real shell, the panel resizes (the shell sees the
 *     new size), a localhost link opens the browser panel, Kill ends the shell
 *   - Quit with a site running: the dev server dies with Helm (no leftover servers)
 * Screenshots (2x): test-output/screenshots/sites-*.png, terminal-*.png (dark + light).
 */
import './lib/forget-dist-on-exit.mjs'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const isWin = process.platform === 'win32'
const shots = !argv.includes('--no-shots')
const shotDir = arg('shots') ?? join(root, 'test-output', 'screenshots')
const shotPrefix = arg('prefix') ? `${arg('prefix')}-` : ''
mkdirSync(shotDir, { recursive: true })
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'helm-e2e-sites-')))

// ---------------------------------------------------------------- fixture sites
const vite = join(scratch, 'bakery-vite')
mkdirSync(join(vite, 'public'), { recursive: true })
writeFileSync(join(vite, 'package.json'), JSON.stringify({ name: 'bakery-vite', private: true, type: 'module', scripts: { dev: 'vite', build: 'vite build' }, devDependencies: { vite: '8.3.5' } }, null, 2))
writeFileSync(join(vite, 'index.html'), '<!doctype html><html><head><title>Harbor Bakery (Vite)</title><link rel="icon" href="/favicon.svg"></head><body><h1>Harbor Bakery</h1><p id="msg">Fresh bread daily.</p><script type="module" src="/main.js"></script></body></html>\n')
writeFileSync(join(vite, 'main.js'), "document.querySelector('#msg').textContent += ' (served by Vite)'\n")
writeFileSync(join(vite, 'public', 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#c8642c"/><path d="M8 20c2-8 14-8 16 0z" fill="#fff"/></svg>')
// Real Vite, no install: link Helm's own node_modules (Windows: the test folder's, a junction needs no admin).
symlinkSync(join(root, 'node_modules'), join(vite, 'node_modules'), isWin ? 'junction' : 'dir')
const html = join(scratch, 'harbor-static')
mkdirSync(html, { recursive: true })
writeFileSync(join(html, 'index.html'), '<!doctype html><title>Harbor Static</title><h1>Static harbor</h1>\n')

// ---------------------------------------------------------------- launch hidden
const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[k]
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_SCALE: '2',
  HELM_USER_DATA: join(scratch, 'userData'),
  HELM_CHATS_DIR: join(scratch, 'Chats'),
  HELM_HOME: join(scratch, 'Tinihero-Home'),
  HELM_SKILLS_DIR: join(scratch, 'skills'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_ENV_FILE: join(scratch, 'empty.env'),
  ...(isWin ? {} : { SHELL: '/bin/zsh' })
})
// npm for the dev server: the Node running this test (the portable Node on the Windows PC).
if (isWin) {
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'PATH'
  env[pathKey] = `${dirname(process.execPath)};${env[pathKey] ?? ''}`
}
writeFileSync(env.HELM_ENV_FILE, '')
// Helm's own look: a hidden run draws the Classic layout unless its saved settings and this say otherwise.
env.HELM_TEST_LAYOUT = 'codex'
const executablePath = dev ? undefined : (arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm'))
if (executablePath && !existsSync(executablePath)) {
  console.error('No packaged app. Run `npm run package` first (or pass --dev).')
  process.exit(2)
}
const app = await _electron.launch({ ...(executablePath ? { executablePath, args: [] } : { args: [root] }), env, cwd: root, timeout: 60_000 })
const page = await app.firstWindow()
page.setDefaultTimeout(30_000)
// A hidden window copies a full 2x bitmap to the main process per frame: 60 a second grew past 4 GB.

const results = []
const record = (name, pass, detail = '') => {
  results.push({ name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  -- ${detail}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const step = async (name, fn) => {
  try {
    const detail = await fn()
    record(name, true, typeof detail === 'string' ? detail : '')
  } catch (err) {
    record(name, false, err instanceof Error ? err.message.split('\n')[0] : String(err))
  }
}
async function until(fn, ms = 30_000, what = 'condition') {
  const t0 = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`)
    await sleep(200)
  }
}
async function shot(name) {
  if (!shots) return
  await sleep(500)
  // A capture can fail once in hidden mode on Windows ("UnknownVizError" from the compositor): retry, never crash.
  let b64 = ''
  for (let i = 0; i < 3 && !b64; i++) {
    b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64')).catch((e) => (console.log(`shot ${name}: ${String(e).split('\n')[0]}`), ''))
    if (!b64) await sleep(800)
  }
  if (!b64) return
  const file = join(shotDir, `${shotPrefix}${name}.png`)
  writeFileSync(file, Buffer.from(b64, 'base64'))
  console.log(`shot: ${file}`)
}
const setTheme = (t) => page.evaluate((theme) => (document.documentElement.dataset.theme = theme), t)
const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const answers = async (url) => {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(2000) })
    return { status: r.status, text: await r.text() }
  } catch {
    return null
  }
}

// Seed two workspaces (as if the user had opened them) and collect browser states.
await page.waitForFunction(() => !!window.helm)
await page.evaluate(
  ([a, b]) => {
    const raw = localStorage.getItem('helm.state.v1')
    const s = raw ? JSON.parse(raw) : {}
    s.projects = [
      { id: 'p-vite', name: 'bakery-vite', path: a, color: 'orange' },
      { id: 'p-html', name: 'harbor-static', path: b, color: 'blue' }
    ]
    // One quiet chat in the HTML workspace (never sent: no AI turn), so the terminal has a folder
    // and the browser panel a chat.
    const now = Date.now()
    s.chats = { 'c-seed': { id: 'c-seed', projectId: 'p-html', title: 'Static site chat', brain: 'claude', access: 'full', timeline: [], running: false, needsYou: false, createdAt: now, updatedAt: now } }
    localStorage.setItem('helm.state.v1', JSON.stringify(s))
  },
  [vite, html]
)
await page.reload()
await page.waitForFunction(() => !!window.helm)
await page.evaluate(() => {
  window.__bs = []
  window.helm.browser.onState((s) => window.__bs.push({ chatId: s.chatId, url: s.url }))
})
const card = (name) => page.locator(`[data-site="${name}"]`)
/** A choice in a site's "..." menu. */
const pick = async (name, label) => {
  await card(name).getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: label }).click()
}

await step('Sites page lists the Vite and the HTML site (kind, favicon, a picture of the HTML one)', async () => {
  await page.locator('[data-rail-item="sites"], [data-nav-item="sites"]').first().click()
  await card('bakery-vite').waitFor()
  await card('harbor-static').waitFor()
  const kinds = await page.locator('[data-page="sites"] article').evaluateAll((all) => all.map((el) => el.dataset.siteKind))
  if (!kinds.includes('Vite') || !kinds.includes('HTML')) throw new Error(`kinds: ${kinds.join(' | ')}`)
  await card('harbor-static').locator('[data-site-picture="page"]').waitFor()
  // Its code is never started for a picture.
  if (await card('bakery-vite').locator('[data-site-picture="page"]').count()) throw new Error('a picture of a site that never ran')
  if (!(await card('bakery-vite').locator('img').count())) throw new Error('no favicon on the Vite card')
})
if (shots) {
  await shot('sites-stopped-dark')
  await setTheme('light')
  await shot('sites-stopped-light')
  await setTheme('dark')
}

let viteUrl = ''
await step('Start the Vite site: Running on localhost:PORT, the page answers', async () => {
  await card('bakery-vite').getByRole('button', { name: 'Start', exact: true }).click()
  await card('bakery-vite').locator('[data-site-status="running"]').waitFor({ timeout: 60_000 })
  const run = await page.evaluate(async (dir) => (await window.helm.sites.runs()).find((r) => r.id === dir), vite)
  viteUrl = run.url
  const r = await answers(viteUrl)
  if (!r || r.status !== 200 || !r.text.includes('Harbor Bakery')) throw new Error(`page: ${JSON.stringify(r)?.slice(0, 120)}`)
  await card('bakery-vite').locator('[data-site-picture="page"]').waitFor({ timeout: 45_000 })
  const windows = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.isVisible()).length)
  if (windows) throw new Error('a window is on screen')
  return viteUrl
})

await step('Open it in the built-in browser panel', async () => {
  await card('bakery-vite').getByRole('button', { name: 'Open bakery-vite in the browser panel' }).click()
  await page.locator('aside[aria-label="Preview of bakery-vite"]').waitFor()
  await until(() => page.evaluate((u) => window.__bs.some((s) => s.chatId === 'helm-sites' && s.url.startsWith(u.replace(/\/$/, ''))), viteUrl), 20_000, 'the browser to load the site')
})
if (shots) {
  await sleep(1200)
  await shot('sites-running-dark')
  await setTheme('light')
  await shot('sites-running-light')
  await setTheme('dark')
}

await step('Log sheet shows the dev server output', async () => {
  await page.locator('aside[aria-label="Preview of bakery-vite"]').getByRole('button', { name: 'Close preview' }).click()
  await pick('bakery-vite', 'Show log')
  const log = page.locator('[data-site-log]')
  await until(async () => /Running on/.test(await log.innerText()), 10_000, 'the log')
  const text = await log.innerText()
  if (!/vite|VITE|Local/.test(text)) throw new Error('no Vite output in the log')
})
if (shots) {
  await shot('sites-log-dark')
  await setTheme('light')
  await shot('sites-log-light')
  await setTheme('dark')
}
await page.keyboard.press('Escape')

await step('Phone preview: restarts on the Wi-Fi and shows a QR code for the LAN address', async () => {
  await pick('bakery-vite', 'Open on your phone')
  const dialog = page.getByRole('dialog', { name: 'Open on your phone' })
  await dialog.waitFor()
  const qr = dialog.locator('[data-qr]')
  const err = dialog.locator('.text-err')
  await until(async () => (await qr.count()) || (await err.count()), 60_000, 'the QR code')
  if (!(await qr.count())) return `no Wi-Fi on this machine: ${await err.innerText()}`
  const url = await qr.getAttribute('data-qr')
  if (!/^http:\/\/(10|192\.168|172\.(1[6-9]|2\d|3[01]))\.[\d.]+:\d+\/$/.test(url ?? '')) throw new Error(`QR url ${url}`)
  const r = await answers(url)
  if (!r || r.status !== 200) throw new Error(`the LAN address does not answer: ${url}`)
  return url
})
if (shots) {
  await shot('sites-phone-dark')
  await setTheme('light')
  await shot('sites-phone-light')
  await setTheme('dark')
}
await page.keyboard.press('Escape')

await step('Stop: the port is free and no dev server process is left', async () => {
  const pids = await app.evaluate(() => globalThis.__helmTest.sites.manager.pids())
  await card('bakery-vite').getByRole('button', { name: 'Stop', exact: true }).click()
  await card('bakery-vite').locator('[data-site-status="stopped"]').waitFor()
  const runNow = await page.evaluate(async (dir) => (await window.helm.sites.runs()).find((r) => r.id === dir), vite)
  if (runNow.status !== 'stopped') throw new Error(runNow.status)
  await sleep(500)
  if (await answers(viteUrl)) throw new Error('the old address still answers')
  if (pids.some(alive)) throw new Error(`still alive: ${pids.join(',')}`)
  const left = await app.evaluate(() => globalThis.__helmTest.sites.manager.pids())
  if (left.length) throw new Error(`manager still lists ${left}`)
})

await step("The AI's helm-sites CLI starts and stops the HTML site (the card follows)", async () => {
  const access = await app.evaluate(() => globalThis.__helmTest.sites.access)
  const cli = (args) =>
    JSON.parse(
      execFileSync(join(access.binDir, isWin ? 'helm-sites.cmd' : 'helm-sites'), args, {
        cwd: html,
        env: { ...(isWin ? { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toLowerCase() !== 'path')), PATH: `${process.env.SystemRoot}\\System32` } : { PATH: '/usr/bin:/bin' }), HELM_SITES_URL: access.url, HELM_SITES_TOKEN: access.token, HELM_SITES_NODE: access.nodePath },
        encoding: 'utf8',
        // A .cmd needs a shell on Windows (Node refuses to spawn it directly).
        ...(isWin ? { shell: true } : {})
      })
    )
  const started = cli(['start'])
  if (started.status !== 'running' || !started.url) throw new Error(JSON.stringify(started))
  await card('harbor-static').locator('[data-site-status="running"]').waitFor()
  const r = await answers(started.url)
  if (!r?.text.includes('Static harbor')) throw new Error('static page did not answer')
  const stopped = cli(['stop'])
  if (stopped.status !== 'stopped') throw new Error(JSON.stringify(stopped))
  await card('harbor-static').locator('[data-site-status="stopped"]').waitFor()
  return started.url
})

// ---------------------------------------------------------------- terminal
const termText = () => page.evaluate(() => document.querySelector('[data-terminal-host] .xterm-rows')?.textContent ?? '')
let shellPid = 0
await step(`Terminal: ${isWin ? 'Ctrl' : '⌘'}+J opens it in the chat\'s folder with a real shell; "echo" runs`, async () => {
  // The Sites page fills the window: the task list is on Home.
  await page.locator('[data-rail-item="home"]').click()
  await page.getByText('Static site chat').first().click()
  await page.locator('h1', { hasText: 'Static site chat' }).waitFor()
  await page.keyboard.press(isWin ? 'Control+j' : 'Meta+j')
  await page.locator('[data-terminal-panel="open"]').waitFor()
  await page.locator('[data-terminal-host] .xterm').waitFor()
  const list = await until(() => page.evaluate(() => window.helm.terminal.list()).then((l) => (l.length ? l : null)), 10_000, 'a shell')
  shellPid = list[0].pid
  await sleep(isWin ? 3000 : 1200)
  await page.locator('[data-terminal-host] .xterm').click()
  // Windows: the default shell is PowerShell.
  await page.keyboard.type(isWin ? 'Write-Output ("helm-says-" + (40+2)); (Get-Location).Path' : 'echo helm-says-$((40+2)); pwd')
  await page.keyboard.press('Enter')
  await until(async () => (await termText()).includes('helm-says-42'), 15_000, 'echo output')
  if (!(await termText()).includes('harbor-static')) throw new Error(`not in the chat folder: ${list[0].cwd}`)
  return `${list[0].title} pid ${shellPid} in ${list[0].cwd}`
})

await step('Terminal resizes: dragging its edge changes the shell size', async () => {
  const before = (await page.locator('[data-terminal-panel]').boundingBox()).height
  const sep = page.getByRole('separator', { name: 'Resize terminal' })
  const box = await sep.boundingBox()
  await page.mouse.move(box.x + 200, box.y + 3)
  await page.mouse.down()
  await page.mouse.move(box.x + 200, box.y - 140, { steps: 8 })
  await page.mouse.up()
  await sleep(400)
  const after = (await page.locator('[data-terminal-panel]').boundingBox()).height
  if (after < before + 100) throw new Error(`height ${before} -> ${after}`)
  await page.locator('[data-terminal-host] .xterm').click()
  await page.keyboard.type(isWin ? 'Write-Output ("rows=" + $Host.UI.RawUI.WindowSize.Height)' : 'echo "rows=$LINES"')
  await page.keyboard.press('Enter')
  const rows = await until(async () => /rows=(\d+)/.exec((await termText()).split(isWin ? 'WindowSize.Height)' : 'rows=$LINES').pop() ?? '')?.[1], 10_000, 'rows')
  return `${Math.round(before)}px -> ${Math.round(after)}px, shell rows ${rows}`
})

await step('Terminal: clicking a localhost link opens it in the chat\'s browser panel', async () => {
  const run = await page.evaluate((dir) => window.helm.sites.start({ dir }), html)
  const link = `${run.url}?from=terminal-link`
  await page.keyboard.type(isWin ? `Clear-Host; Write-Output '${link}'` : `clear; echo '${link}'`)
  await page.keyboard.press('Enter')
  const row = page.locator('[data-terminal-host] .xterm-rows > div', { hasText: link }).last()
  await until(async () => (await page.locator('[data-terminal-host] .xterm-rows > div', { hasText: link }).count()) >= 1, 5000, 'link output')
  await sleep(300)
  const b = await row.boundingBox()
  await page.mouse.move(b.x + 40, b.y + b.height / 2)
  await sleep(200)
  await page.mouse.move(b.x + 60, b.y + b.height / 2)
  await sleep(200)
  await page.mouse.click(b.x + 60, b.y + b.height / 2)
  await until(() => page.evaluate((u) => window.__bs.some((s) => s.chatId === 'c-seed' && s.url.includes('terminal-link')), link), 10_000, 'the browser panel to load the link')
  await page.locator('aside[aria-label="Browser"]').waitFor()
  await page.evaluate((dir) => window.helm.sites.stop(dir), html)
  return link
})
if (shots) {
  await page.keyboard.type(isWin ? 'Get-ChildItem' : 'ls -la')
  await page.keyboard.press('Enter')
  await sleep(600)
  await shot('terminal-dark')
  await setTheme('light')
  await sleep(300)
  await shot('terminal-light')
  await setTheme('dark')
}

await step('Kill terminal ends the shell process', async () => {
  await page.getByRole('button', { name: 'Kill terminal' }).click()
  await until(() => page.evaluate(() => window.helm.terminal.list()).then((l) => l.length === 0), 5000, 'no shells')
  await until(() => !alive(shellPid), 5000, 'shell pid gone')
})

// ---------------------------------------------------------------- quit with a site running
let quitPids = []
let quitUrl = ''
await step('Start the Vite site again, then quit Tinihero', async () => {
  const run = await page.evaluate((dir) => window.helm.sites.start({ dir }), vite)
  if (run.status !== 'running') throw new Error(run.error ?? run.status)
  quitUrl = run.url
  quitPids = await app.evaluate(() => globalThis.__helmTest.sites.manager.pids())
  await page.evaluate(() => window.helm.terminal.create({ cols: 80, rows: 20 }))
})
const termPids = await page.evaluate(() => window.helm.terminal.list()).then((l) => l.map((t) => t.pid)).catch(() => [])
await app.close()
await sleep(1500)
record(
  'Quit: no dev server and no shell outlives Tinihero',
  quitPids.length > 0 && !quitPids.some(alive) && !termPids.some(alive) && !(await answers(quitUrl)),
  `dev pids ${quitPids.join(',')} shells ${termPids.join(',')}`
)

// Nothing of ours left: no process still serving out of the scratch folders.
const leftovers = (isWin
  ? spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }'], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
  : spawnSync('/bin/ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8' })
)
  .stdout.split(/\r?\n/)
  .filter((l) => l.includes(scratch))
record('No leftover processes from the test folders', leftovers.length === 0, leftovers.join(' | ').slice(0, 200))

rmSync(scratch, { recursive: true, force: true })
const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)
