#!/usr/bin/env node
/**
 * Hidden test of the Terminal panel's shells (node-pty) and Sites' dev-server cleanup in the
 * PACKAGED app, on Windows or Mac. No AI turns, nothing on screen (HELM_HIDDEN=1), scratch profile.
 *
 *   Mac:      npm run package && node scripts/e2e-pty.mjs
 *   Windows:  node scripts/e2e-pty.mjs --exe=<Helm.exe>
 *   --exe=<Helm executable>  --shots=<dir> --prefix=win
 *
 * Checks: node-pty loads in the packaged app; every shell Helm offers (PowerShell, Git Bash,
 * Command Prompt on Windows; zsh, bash on Mac) starts in the given folder and runs a command;
 * resize reaches the shell; Kill ends it; Ctrl/⌘+J opens the panel and typing runs in it;
 * a shell's end, by itself or by Kill, takes its programs along (scripts/lib/terminal-programs.mjs);
 * a Node dev server (npm run dev) starts, answers, stops; quit leaves no shell or server.
 */
import './lib/forget-dist-on-exit.mjs'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { shellEnds } from './lib/terminal-programs.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const isWin = process.platform === 'win32'
const prefix = arg('prefix') ?? (isWin ? 'win' : 'mac')
const shotDir = arg('shots') ?? join(root, 'test-output', 'screenshots')
const exe = arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm')
if (!existsSync(exe)) {
  console.error(`No app at ${exe}`)
  process.exit(2)
}
mkdirSync(shotDir, { recursive: true })

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'helm-e2e-pty-')))
const work = join(scratch, 'harbor-node')
mkdirSync(join(work, 'node_modules'), { recursive: true })
writeFileSync(join(work, 'package.json'), JSON.stringify({ name: 'harbor-node', private: true, scripts: { dev: 'node server.js' }, dependencies: { express: '5.1.0' } }, null, 2))
writeFileSync(
  join(work, 'server.js'),
  "require('http').createServer((q, s) => s.end('<h1>Harbor node</h1>')).listen(Number(process.env.PORT), process.env.HOST || '127.0.0.1', () => console.log('Local: http://localhost:' + process.env.PORT + '/'))\n"
)

const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete env[k]
// npm for the dev server: the Node running this test (the portable Node on the Windows PC).
const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'PATH'
env[pathKey] = `${dirname(process.execPath)}${delimiter}${env[pathKey] ?? ''}`
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_SCALE: '2',
  HELM_USER_DATA: join(scratch, 'userData'),
  HELM_CHATS_DIR: join(scratch, 'Chats'),
  HELM_HOME: join(scratch, 'Tinihero-Home'),
  HELM_SKILLS_DIR: join(scratch, 'skills'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_ENV_FILE: join(scratch, 'empty.env')
})
writeFileSync(env.HELM_ENV_FILE, '')

const results = []
const record = (name, pass, detail = '') => {
  results.push({ name, pass })
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  -- ${String(detail).slice(0, 240)}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const step = async (name, fn) => {
  try {
    const d = await fn()
    record(name, true, typeof d === 'string' ? d : '')
  } catch (err) {
    record(name, false, err instanceof Error ? err.message.split('\n')[0] : String(err))
  }
}
async function until(fn, ms, what) {
  const t0 = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${typeof what === 'function' ? await what() : what}`)
    await sleep(200)
  }
}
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
// eslint-disable-next-line no-control-regex
const plain = (s) => s.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(\u0007|\u001b\\)|\u001b[()=>][A-Z0-9]?|\r/g, '')

const app = await _electron.launch({ executablePath: exe, args: [], env, timeout: 90_000 })
app.process().once('exit', (code) => console.log(`      Tinihero ended, exit code ${code}`))
const page = await app.firstWindow()
page.setDefaultTimeout(30_000)
await page.waitForFunction(() => !!window.helm)
await page.evaluate(() => {
  window.__td = {}
  window.__tx = {}
  window.helm.terminal.onData(({ id, data }) => (window.__td[id] = (window.__td[id] ?? '') + data))
  window.helm.terminal.onExit(({ id, exitCode }) => (window.__tx[id] = exitCode))
})
const out = async (id) => plain(await page.evaluate((i) => window.__td[i] ?? '', id))

// A command per shell whose OUTPUT differs from what was typed, so the echo of the input never counts.
const probe = {
  powershell: ['Write-Output ("hi" + "-from-" + "pty"); (Get-Location).Path', 'hi-from-pty'],
  cmd: ['echo hi%COMPUTERNAME:~0,0%-from-pty& cd', 'hi-from-pty'],
  gitbash: ['echo "hi-from-$(printf pty)"; pwd', 'hi-from-pty'],
  bash: ['echo "hi-from-$(printf pty)"; pwd', 'hi-from-pty'],
  zsh: ['echo "hi-from-$(printf pty)"; pwd', 'hi-from-pty']
}
const width = {
  powershell: 'Write-Output ("cols=" + $Host.UI.RawUI.WindowSize.Width)',
  gitbash: 'echo "cols=$(tput cols 2>/dev/null || echo $COLUMNS)"',
  bash: 'echo "cols=$(tput cols)"',
  zsh: 'echo "cols=$COLUMNS"',
  cmd: 'mode con | findstr Col'
}

let shells = []
await step('node-pty loads: Tinihero lists this computer\'s shells', async () => {
  shells = await page.evaluate(() => window.helm.terminal.shells())
  const def = shells.find((s) => s.default)
  if (!def) throw new Error('no default shell')
  if (isWin && def.id !== 'powershell') throw new Error(`default is ${def.id}, not PowerShell`)
  return shells.map((s) => `${s.label}${s.default ? ' (default)' : ''} = ${s.path}`).join('; ')
})

for (const sh of shells) {
  await step(`${sh.label}: starts in the folder, runs a command, resizes, Kill ends it`, async () => {
    const t = await page.evaluate(([cwd, shell]) => window.helm.terminal.create({ cwd, shell, cols: 80, rows: 24 }), [work, sh.id])
    try {
    if (!alive(t.pid)) throw new Error('no shell process')
    await sleep(isWin ? 2500 : 1000)
    const [cmd, want] = probe[sh.id]
    await page.evaluate(([id, c]) => window.helm.terminal.write(id, `${c}\r`), [t.id, cmd])
    await until(async () => (await out(t.id)).includes(want), 20_000, `"${want}" (got: ${JSON.stringify((await out(t.id)).slice(-200))})`)
    const o = await out(t.id)
    if (!o.toLowerCase().includes('harbor-node')) throw new Error(`not in the folder: ${o.slice(-200)}`)
    await page.evaluate((id) => window.helm.terminal.resize(id, 101, 30), t.id)
    await sleep(500)
    await page.evaluate(([id, c]) => window.helm.terminal.write(id, `${c}\r`), [t.id, width[sh.id]])
    const seen = async () => {
      const m = /(?:cols=|Columns:\s+)(\d+)/.exec((await out(t.id)).split(width[sh.id]).pop() ?? '')
      return m?.[1]
    }
    const cols = await until(seen, 20_000, async () => `the width (got: ${JSON.stringify((await out(t.id)).slice(-300))})`)
    if (cols !== '101') throw new Error(`shell sees ${cols} columns after resize to 101`)
    await page.evaluate((id) => window.helm.terminal.kill(id), t.id)
    await until(() => !alive(t.pid), 8000, `pid ${t.pid} to end`)
    await until(() => page.evaluate(() => window.helm.terminal.list()).then((l) => l.length === 0), 5000, 'the list to empty')
    return `pid ${t.pid}, cwd ${t.cwd}, cols 101`
    } finally {
      // A failed step must not leave its shell behind for the next one.
      await page.evaluate((id) => window.helm.terminal.kill(id), t.id).catch(() => undefined)
    }
  })
}

// The panel itself: shortcut, xterm draws, typing runs in the shell.
await step(`${isWin ? 'Ctrl' : '⌘'}+J opens the Terminal panel; typing runs in the shell`, async () => {
  await page.locator('main').first().click({ position: { x: 5, y: 5 } }).catch(() => {})
  await page.keyboard.press(isWin ? 'Control+j' : 'Meta+j')
  await page.locator('[data-terminal-panel="open"]').waitFor()
  await page.locator('[data-terminal-host] .xterm').waitFor()
  const list = await until(() => page.evaluate(() => window.helm.terminal.list()).then((l) => (l.length ? l : null)), 15_000, 'a shell')
  await sleep(isWin ? 3000 : 1200)
  await page.locator('[data-terminal-host] .xterm').click()
  const cmd = isWin ? 'Write-Output ("panel-" + "works")' : 'echo "panel-$(printf works)"'
  await page.keyboard.type(cmd)
  await page.keyboard.press('Enter')
  await until(() => page.evaluate(() => document.querySelector('[data-terminal-host] .xterm-rows')?.textContent ?? '').then((t) => t.includes('panel-works')), 20_000, 'panel output')
  await sleep(800)
  const b64 = await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
  const file = join(shotDir, `${prefix}-terminal-dark.png`)
  writeFileSync(file, Buffer.from(b64, 'base64'))
  console.log(`shot: ${file}`)
  return `${list[0].title} pid ${list[0].pid}`
})

let run = null
await step('Sites: a Node dev server (npm run dev) starts, answers, stops with no process left', async () => {
  const found = await page.evaluate((d) => window.helm.sites.list({ dirs: [d] }), work)
  if (!found.some((s) => s.dir === work && s.script === 'dev')) throw new Error(`detected: ${JSON.stringify(found)}`)
  run = await page.evaluate((dir) => window.helm.sites.start({ dir }), work)
  if (run.status !== 'running') {
    const log = await page.evaluate((dir) => window.helm.sites.logs(dir), work)
    throw new Error(`${run.status} ${run.error ?? ''} log: ${log.map((l) => l.text).join(' / ').slice(-300)}`)
  }
  const r = await answers(run.url)
  if (!r?.text.includes('Harbor node')) throw new Error(`no answer at ${run.url}`)
  const pids = await app.evaluate(() => globalThis.__helmTest.sites.manager.pids())
  await page.evaluate((dir) => window.helm.sites.stop(dir), work)
  await sleep(1500)
  if (await answers(run.url)) throw new Error('still answers after Stop')
  if (pids.some(alive)) throw new Error(`still alive: ${pids.join(',')}`)
  return `${run.url} pids ${pids.join(',')}`
})

const programsAfterQuit = await shellEnds({ app, page, step, work, exe })

let quitPids = []
let termPids = []
let quitUrl = ''
await step('Quit with a dev server and two shells running', async () => {
  const r2 = await page.evaluate((dir) => window.helm.sites.start({ dir }), work)
  if (r2.status !== 'running') throw new Error(r2.error ?? r2.status)
  quitUrl = r2.url
  quitPids = await app.evaluate(() => globalThis.__helmTest.sites.manager.pids())
  await page.evaluate((cwd) => window.helm.terminal.create({ cwd, cols: 80, rows: 20 }), work)
  termPids = await page.evaluate(() => window.helm.terminal.list()).then((l) => l.map((t) => t.pid))
  return `server ${quitPids.join(',')} shells ${termPids.join(',')}`
})
await app.close()
const programs = await programsAfterQuit()
record('Quit: a program running in a shell ends too, and the terminal layer with it', programs.pass, programs.detail)
await sleep(isWin ? 4000 : 1500)
record('Quit: no dev server and no shell outlives Tinihero', quitPids.length > 0 && termPids.length >= 2 && ![...quitPids, ...termPids].some(alive) && !(await answers(quitUrl)), `server ${quitPids.join(',')} shells ${termPids.join(',')}`)

// Nothing still running out of the scratch folder.
const ps = isWin
  ? spawnSync('powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }'], { encoding: 'utf8' }).stdout
  : spawnSync('/bin/ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8' }).stdout
const left = ps.split(/\r?\n/).filter((l) => l.toLowerCase().includes(scratch.toLowerCase()) && !l.includes('Get-CimInstance'))
record('No leftover processes from the test folder', left.length === 0, left.join(' | ').slice(0, 240))

rmSync(scratch, { recursive: true, force: true })
const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exit(failed.length ? 1 : 0)
