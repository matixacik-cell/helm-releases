#!/usr/bin/env node
/**
 * Hidden test: Helm really quits (and closing the window does NOT quit it).
 *
 *   npm run package && node scripts/e2e-quit.mjs      (dist/mac-arm64/Helm.app)
 *   node scripts/e2e-quit.mjs --dev                  (out/, after npm run build)
 *   --exe=<Helm executable>   --only=c,a,m,k,b
 *
 *   c  closing the window only hides it: Helm keeps running
 *   a  a quit Apple event (what `tell application "Helm" to quit` and the Dock's Quit send),
 *      addressed to THIS Helm's pid (never by name: that could hit the user's real Helm), quits it
 *   m  the app menu has Quit (⌘Q / Ctrl+Q) and choosing it quits Helm (Mac: the item's native
 *      action `terminate:`)
 *   k  Mac: a real ⌘Q key event (CGEventPostToPid to THIS Helm, never to the front app) quits it;
 *      Windows: Ctrl+Q sent into the window
 *   b  a busy Helm (a terminal shell, a dev server, a chat turn) quits on the Apple event
 *      within seconds and leaves no shell or server behind
 *
 * HELM_HIDDEN=1 (offscreen, no Dock icon, muted) + HELM_TEST_REAL_CLOSE=1, so the window keeps
 * the real app's "close = hide" rule. FakeEngine (no AI usage). Scratch profile, scratch folders.
 */
import './lib/forget-dist-on-exit.mjs'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const only = arg('only')?.split(',')
const want = (s) => !only || only.includes(s)
const dev = argv.includes('--dev')
const isWin = process.platform === 'win32'
const isMac = process.platform === 'darwin'
const executablePath = dev ? undefined : arg('exe') ?? join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm')
if (executablePath && !existsSync(executablePath)) {
  console.error(`No app at ${executablePath}. Run \`npm run package\` first (or pass --dev).`)
  process.exit(2)
}

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'helm-e2e-quit-')))
const work = join(scratch, 'harbor-node')
mkdirSync(join(work, 'node_modules'), { recursive: true })
writeFileSync(join(work, 'package.json'), JSON.stringify({ name: 'harbor-node', private: true, scripts: { dev: 'node server.js' }, dependencies: { express: '5.1.0' } }, null, 2))
writeFileSync(
  join(work, 'server.js'),
  "require('http').createServer((q, s) => s.end('<h1>Harbor node</h1>')).listen(Number(process.env.PORT), process.env.HOST || '127.0.0.1', () => console.log('Local: http://localhost:' + process.env.PORT + '/'))\n"
)

const env = { ...process.env }
for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL']) delete env[k]
const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'PATH'
env[pathKey] = `${dirname(process.execPath)}${delimiter}${env[pathKey] ?? ''}`
writeFileSync(join(scratch, 'empty.env'), '')

const results = []
const record = (step, name, pass, detail = '') => {
  results.push({ step, name, pass })
  console.log(`${pass ? 'PASS' : 'FAIL'}  [${step}] ${name}${detail ? `  -- ${String(detail).slice(0, 240)}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

let n = 0
/** One fresh hidden Helm (own profile) per check: a quit ends it. */
async function launch() {
  const dir = join(scratch, `run${++n}`)
  const e = {
    ...env,
    HELM_HIDDEN: '1',
    HELM_TEST_REAL_CLOSE: '1',
    HELM_FAKE_ENGINE: '1',
    HELM_SCALE: '1',
    HELM_USER_DATA: join(dir, 'userData'),
    HELM_CHATS_DIR: join(dir, 'Chats'),
    HELM_HOME: join(dir, 'Tinihero-Home'),
    HELM_SKILLS_DIR: join(dir, 'skills'),
    HELM_WORKTREES_DIR: join(dir, 'worktrees'),
    HELM_ENV_FILE: join(scratch, 'empty.env'),
    HELM_TEST_FOLDER: work
  }
  const app = await _electron.launch({ ...(executablePath ? { executablePath, args: [] } : { args: [root] }), env: e, cwd: root, timeout: 90_000 })
  const page = await app.firstWindow()
  page.setDefaultTimeout(30_000)
  await page.waitForFunction(() => !!window.helm)
  const proc = app.process()
  const exit = new Promise((r) => proc.once('exit', (code, signal) => r({ code, signal, at: Date.now() })))
  return { app, page, pid: proc.pid, exit }
}

/** Waits for the process to end; null if it did not within `ms`. */
const ended = (h, ms) => Promise.race([h.exit, sleep(ms).then(() => null)])
async function forceEnd(h) {
  if (alive(h.pid)) {
    try {
      // Windows: the whole tree (GPU/renderer helpers, shells, dev servers), like Helm's own killTree.
      if (isWin) spawnSync('taskkill', ['/PID', String(h.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      else process.kill(h.pid, 'SIGKILL')
    } catch {
      // gone
    }
  }
  await ended(h, 3000)
}

/**
 * The quit Apple event ('aevt'/'quit', the same event AppleScript's `quit` sends) to one pid,
 * through AppleScript's own runtime (JXA + the ObjC bridge). Returns the reply's error, if any.
 */
function appleEventQuit(pid) {
  const js = `
ObjC.import('Foundation')
var target = $.NSAppleEventDescriptor.descriptorWithProcessIdentifier(${pid})
var ev = $.NSAppleEventDescriptor.appleEventWithEventClassEventIDTargetDescriptorReturnIDTransactionID(0x61657674, 0x71756974, target, -1, 0)
var err = Ref()
var reply = ev.sendEventWithOptionsTimeoutError(0x3, 10, err)
reply.isNil() ? 'error ' + (err[0].isNil() ? '?' : err[0].code) : 'sent'
`
  return execFileSync('osascript', ['-l', 'JavaScript', '-e', js], { encoding: 'utf8', timeout: 20_000 }).trim()
}

/** Windows: Ctrl+Q sent into THIS Helm's window (never a system-wide key press). */
async function ctrlQ(h) {
  await h.app
    .evaluate(({ BrowserWindow }) => {
      const wc = BrowserWindow.getAllWindows()[0].webContents
      wc.focus()
      setTimeout(() => {
        wc.sendInputEvent({ type: 'keyDown', keyCode: 'Q', modifiers: ['control'] })
        wc.sendInputEvent({ type: 'keyUp', keyCode: 'Q', modifiers: ['control'] })
      }, 50)
    })
    .catch(() => undefined)
  return 'Ctrl+Q sent'
}

const mainWindowState = (app) =>
  app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]
    return w ? { destroyed: w.isDestroyed(), visible: w.isVisible() } : null
  })

try {
  // ---- (c) Windows: close = quit when idle, minimise while a turn runs (src/main/index.ts)
  if (want('c') && isWin) {
    let h = await launch()
    try {
      const t0 = Date.now()
      await h.app.evaluate(({ BrowserWindow }) => setTimeout(() => BrowserWindow.getAllWindows()[0].close(), 50)).catch(() => undefined)
      const r = await ended(h, 10_000)
      record('c', 'Windows: closing the window with nothing running quits Tinihero', !!r && r.code === 0, r ? `exit ${r.code ?? r.signal} after ${r.at - t0} ms` : 'still running after 10 s')
    } finally {
      await forceEnd(h)
    }
    h = await launch()
    try {
      await h.page.getByLabel('Message').fill('hello there, please write a long answer')
      await h.page.getByLabel('Message').press('Enter')
      await sleep(300)
      await h.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
      await sleep(1500)
      const st = await h.app.evaluate(({ BrowserWindow }) => {
        const w = BrowserWindow.getAllWindows()[0]
        return w ? { destroyed: w.isDestroyed(), minimized: w.isMinimized() } : null
      })
      record('c', 'Windows: closing while a turn runs only minimises (Tinihero keeps running)', alive(h.pid) && !!st && !st.destroyed && st.minimized, JSON.stringify(st))
    } finally {
      await forceEnd(h)
    }
  }

  // ---- (c) close = hide, then (a) the Apple event quits it
  if (isMac && (want('c') || want('a'))) {
    const h = await launch()
    try {
      if (want('c')) {
        await h.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
        await sleep(1500)
        const st = await mainWindowState(h.app)
        record('c', 'closing the window keeps Tinihero running with its window (hidden)', alive(h.pid) && !!st && !st.destroyed && !st.visible, JSON.stringify(st))
      }
      if (want('a')) {
        if (!isMac) record('a', 'quit Apple event (Mac only)', true, 'skipped: not a Mac')
        else {
          const t0 = Date.now()
          const sent = appleEventQuit(h.pid)
          const r = await ended(h, 10_000)
          record('a', 'a quit Apple event (AppleScript `quit`) quits Tinihero, even with its window closed', !!r && r.code === 0, `${sent}; ${r ? `exit ${r.code ?? r.signal} after ${r.at - t0} ms` : 'still running after 10 s'}`)
        }
      }
    } finally {
      await forceEnd(h)
    }
  }

  // ---- (m) the app menu's Quit item
  if (want('m')) {
    const h = await launch()
    try {
      const item = await h.app.evaluate(({ Menu }) => {
        const find = (items) => {
          for (const i of items ?? []) {
            if (i.role?.toLowerCase() === 'quit') return i
            const s = i.submenu && find(i.submenu.items)
            if (s) return s
          }
          return null
        }
        const q = find(Menu.getApplicationMenu()?.items)
        return q ? { label: q.label, accelerator: q.accelerator ?? null } : null
      })
      // Mac: Electron's own app menu, whose Quit carries the system's ⌘Q key equivalent. Windows: Helm's menu sets CmdOrCtrl+Q.
      record('m', `the app menu has a Quit item (${isWin ? 'Ctrl+Q' : '⌘Q'})`, !!item && (isMac || /^(CmdOrCtrl|CommandOrControl)\+Q$/.test(item.accelerator ?? '')), JSON.stringify(item))
      const t0 = Date.now()
      await h.app
        .evaluate(({ Menu }) => {
          const find = (items) => {
            for (const i of items ?? []) {
              if (i.role?.toLowerCase() === 'quit') return i
              const s = i.submenu && find(i.submenu.items)
              if (s) return s
            }
            return null
          }
          // Mac: Quit is a native role (its action is terminate:, which a JS click() does not run).
          setTimeout(() => (process.platform === 'darwin' ? Menu.sendActionToFirstResponder('terminate:') : find(Menu.getApplicationMenu()?.items)?.click()), 50)
        })
        .catch(() => undefined)
      const r = await ended(h, 10_000)
      record('m', 'clicking the menu Quit quits Tinihero', !!r && r.code === 0, r ? `exit ${r.code ?? r.signal} after ${r.at - t0} ms` : 'still running after 10 s')
    } finally {
      await forceEnd(h)
    }
  }

  // ---- (k) the shortcut itself
  if (want('k')) {
    const h = await launch()
    try {
      const t0 = Date.now()
      if (isMac) {
        // A real keyboard event (kVK_ANSI_Q = 12 + Command) posted to this pid only.
        const js = `ObjC.import('ApplicationServices')
function run(argv) {
  var pid = parseInt(argv[0])
  ;[true, false].forEach(function (down) {
    var e = $.CGEventCreateKeyboardEvent(null, 12, down)
    $.CGEventSetFlags(e, $.kCGEventFlagMaskCommand)
    $.CGEventPostToPid(pid, e)
  })
  return 'posted'
}`
        execFileSync('osascript', ['-l', 'JavaScript', '-e', js, String(h.pid)], { encoding: 'utf8', timeout: 20_000 })
      } else await ctrlQ(h)
      const r = await ended(h, 10_000)
      record('k', `${isMac ? '⌘Q' : 'Ctrl+Q'} quits Tinihero`, !!r && r.code === 0, r ? `exit ${r.code ?? r.signal} after ${r.at - t0} ms` : 'still running after 10 s')
    } finally {
      await forceEnd(h)
    }
  }

  // ---- (b) a busy Helm quits on the Apple event (Windows: Ctrl+Q) and leaves nothing behind
  if (want('b')) {
    const h = await launch()
    let pids = []
    try {
      await h.page.evaluate((d) => window.helm.sites.list({ dirs: [d] }), work)
      const run = await h.page.evaluate((dir) => window.helm.sites.start({ dir }), work)
      const server = await h.app.evaluate(() => globalThis.__helmTest.sites.manager.pids())
      await h.page.evaluate((cwd) => window.helm.terminal.create({ cwd, cols: 80, rows: 20 }), work)
      const shells = await h.page.evaluate(() => window.helm.terminal.list()).then((l) => l.map((t) => t.pid))
      pids = [...server, ...shells]
      // A chat turn going while it quits.
      await h.page.getByLabel('Message').fill('hello there, please write a long answer')
      await h.page.getByLabel('Message').press('Enter')
      await sleep(150)
      const t0 = Date.now()
      const sent = isMac ? appleEventQuit(h.pid) : await ctrlQ(h)
      const r = await ended(h, 15_000)
      await sleep(1500)
      const left = pids.filter(alive)
      record('b', `a busy Tinihero (dev server, shell, chat turn) quits on ${isMac ? 'the Apple event' : 'Ctrl+Q'}`, run.status === 'running' && !!r && r.code === 0, `${sent}; ${run.status}; ${r ? `exit ${r.code ?? r.signal} after ${r.at - t0} ms` : 'still running after 15 s'}`)
      record('b', 'no dev server or shell outlives it', pids.length >= 2 && left.length === 0, `pids ${pids.join(',')} left ${left.join(',')}`)
    } finally {
      await forceEnd(h)
      for (const p of pids) if (alive(p)) process.kill(p, 'SIGKILL')
    }
  }
} catch (err) {
  record('!', 'unexpected error', false, err instanceof Error ? err.stack : String(err))
} finally {
  // Nothing still running out of the scratch folder.
  const ps = isWin
    ? spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }'], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).stdout
    : spawnSync('/bin/ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8' }).stdout
  const left = ps.split(/\r?\n/).filter((l) => l.includes(scratch))
  record('!', 'no process left from the test folder', left.length === 0, left.join(' | ').slice(0, 240))
  rmSync(scratch, { recursive: true, force: true })
  const passed = results.filter((r) => r.pass).length
  console.log(`\n${passed}/${results.length} passed`)
  process.exitCode = passed === results.length && results.length > 0 ? 0 : 1
}
