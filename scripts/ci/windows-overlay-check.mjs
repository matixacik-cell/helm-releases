#!/usr/bin/env node
/**
 * What Helm draws on a REAL Windows desktop, on GitHub's machine: its cursor and glow, notes on another app's window, the
 * floating dock, and clicks judged by the picture. No AI, no key. It shows windows and moves the mouse, so it refuses to run
 * anywhere else. `--rehearse` tries only the building and starting, hidden, on any computer.
 *
 *   node --experimental-transform-types scripts/ci/windows-overlay-check.mjs --tools=<helm-tools.exe> --out=<folder>
 *
 * Needs `npm ci` and `npm run build`. Pictures: `*-person` = what a person sees (the protection is switched off for that one
 * picture), `*-ai` = the same moment as the AI gets it.
 */
import './ts-hooks.mjs'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { _electron } from '../lib/hidden-app.mjs'
import { build } from 'vite'

const rehearse = process.argv.includes('--rehearse')
if (!rehearse && (process.platform !== 'win32' || process.env.GITHUB_ACTIONS !== 'true')) {
  console.error("This draws on the screen and moves the mouse. It runs on GitHub's Windows machine only (.github/workflows/windows-computer-check.yml).")
  process.exit(2)
}
const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..', '..')
const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const tools = resolve(arg('tools') ?? join(root, 'native/helm-tools/target/release/helm-tools.exe'))
const scratch = mkdtempSync(join(tmpdir(), 'helm-overlay-'))
const out = resolve(arg('out') ?? scratch)
mkdirSync(out, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const must = (ok, why) => { if (!ok) throw new Error(typeof why === 'string' ? why : JSON.stringify(why)) }
async function until(look, ms = 5000, every = 100) {
  const end = Date.now() + ms
  for (;;) {
    const v = await look()
    if (v || Date.now() > end) return v
    await sleep(every)
  }
}
const near = (a, b, by) => Math.abs(a - b) <= by

const results = []
async function check(name, run) {
  const t = Date.now()
  let error, note
  try { note = await run() } catch (e) { error = e instanceof Error ? e.message : String(e) }
  const seconds = Number(((Date.now() - t) / 1000).toFixed(1))
  results.push({ name, pass: !error, seconds, ...(error ? { error } : {}), ...(note ? { note } : {}) })
  console.log(`${error ? 'FAIL' : 'PASS'}  ${name}  ${seconds} s${error ? `\n      ${error.slice(0, 1800)}` : note ? `  (${note})` : ''}`)
  if (error && helper) await shot(`failed-overlay-${results.length}`).catch(() => undefined)
  return !error
}

// ------------------------------------------------------------------ the app around Helm's computer use
const bundle = join(root, 'out', 'ci-overlay')
await build({
  configFile: false, logLevel: 'warn', root, resolve: { alias: { '@shared': join(root, 'src/shared') } },
  build: { ssr: join(here, 'overlay-app.ts'), outDir: bundle, emptyOutDir: true, rollupOptions: { external: ['electron'], output: { format: 'es', entryFileNames: 'app.mjs' } } }
})
async function open(name, extra = [], env = {}) {
  const data = join(scratch, name)
  mkdirSync(data, { recursive: true })
  const clean = { ...process.env }
  for (const k of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY']) delete clean[k]
  const app = await _electron.launch({ args: [...extra, join(bundle, 'app.mjs')], cwd: root, timeout: 60_000, env: { ...clean, HELM_TOOLS_BIN: tools, HELM_CHECK_DATA: data, ...env } })
  must(await until(() => app.evaluate(() => !!globalThis.check), 30_000), 'the app around computer use did not start')
  const call = (what, ...args) => app.evaluate(async (_e, [w, a]) => globalThis.check[w](...a), [what, args])
  return { app, run: (i) => call('run', i), page: (js) => call('page', js), probe: () => call('probe'), protect: (on) => call('protect', on), changed: (a, b, box) => call('changed', a, b, box), state: () => call('state'),
    cursor: (what, ...args) => app.evaluate((_e, [w, a]) => globalThis.check.computer.cursor[w](...a), [what, args]),
    service: (what, ...args) => app.evaluate(async (_e, [w, a]) => globalThis.check.computer.service[w](...a), [what, args]) }
}

let helper
if (rehearse) {
  await check('The app around computer use starts, hidden, on a pretend computer', async () => {
    const h = await open('rehearsal', [], { HELM_CHECK_HIDDEN: '1', HELM_COMPUTER_HELPER: join(root, 'scripts/lib/fake-computer.mjs') })
    const r = await h.run({ action: 'apps' })
    const s = await h.state()
    await h.app.close()
    must(!r.isError && s.windows.every((w) => !w.visible), { r, s })
    return r.text.split('\n')[0]
  })
  process.exit(results.every((r) => r.pass) ? 0 : 1)
}

const { HelperProcess } = await import('../../src/main/computer/helper.ts')
const { windowsBaseEnv } = await import('../../src/main/platform.ts')
helper = new HelperProcess(() => ({ command: tools, args: ['computer'], env: { ...windowsBaseEnv(process.env), PATH: process.env.PATH ?? '' } }))
const shot = async (name) => (await helper.call('shot', { screen: true, max: 2560, quality: 0.92, out: join(out, `${name}.jpg`) })).path
const tree = async (app) => (await helper.call('tree', { app })).text
const act = async (app, actions, more = {}) => helper.call('act', { app, actions, ...more }, 60_000)

function lines(script) {
  const p = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(here, script)], { stdio: ['pipe', 'pipe', 'inherit'] })
  p.stdin.on('error', () => undefined)
  const waiting = []
  createInterface({ input: p.stdout }).on('line', (l) => l.startsWith('{') && waiting.shift()?.(JSON.parse(l)))
  return (what) => new Promise((done, fail) => {
    const late = setTimeout(() => fail(new Error(`${script} did not answer "${what}"`)), 20_000)
    waiting.push((v) => { clearTimeout(late); done(v) })
    p.stdin.write(`${what}\n`)
  })
}
const person = lines('windows-person.ps1')
const powershell = (code) => execFileSync('powershell.exe', ['-NoProfile', '-Command', code], { encoding: 'utf8', timeout: 30_000 })
const notepad = (code) => powershell(`Add-Type -Name W -Namespace U -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n); [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h, int x, int y, int w, int t, bool p); [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l); [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string c, IntPtr t); [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr c);'; [void][U.W]::SetProcessDpiAwarenessContext([IntPtr](-4)); $h = [U.W]::FindWindow('Notepad', [IntPtr]::Zero); ${code}`)
const place = (x, y) => notepad(`[void][U.W]::MoveWindow($h, ${x}, ${y}, 900, 600, $true)`)
const scaleTo = (percent) => execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(here, 'windows-scale.ps1'), String(percent)], { encoding: 'utf8', timeout: 30_000 }).trim()
const openNotepad = async () => {
  const file = join(scratch, 'garden.txt')
  writeFileSync(file, 'Water the beans\r\nPlant the tulips\r\n')
  spawn('notepad.exe', [file], { detached: true, stdio: 'ignore' }).unref()
  must(await until(async () => /tulips/.test(await tree('notepad').catch(() => '')), 20_000), 'Notepad did not open')
  place(500, 150)
  await act('notepad', [{ do: 'focus_app', app: 'notepad' }])
}
/** A thing in Notepad by its line in the tree: id and frame in the helper's points (here: real pixels). */
const thing = async (line) => {
  const row = (await tree('notepad')).split('\n').find((l) => line.test(l))
  must(row, `no ${line} in ${await tree('notepad')}`)
  const id = row.trim().split(' ')[0]
  return { id, frame: (await helper.call('resolve', { targets: [{ id }] })).targets[0].frame }
}
const [W, H] = [1920, 1080]
const EDGES = [[0, 300, 14, 400], [W - 14, 300, 14, 400], [600, 0, 500, 14]]
/** The same moment twice: as the AI gets it, and as a person sees it. */
async function both(h, name) {
  const ai = await shot(`${name}-ai`)
  await h.protect(false)
  await sleep(250)
  const seen = await shot(`${name}-person`)
  await h.protect(true)
  await sleep(250)
  return { ai, seen, again: await shot(`${name}-ai-again`) }
}
const around = ([x, y, w, h], by) => [x - by, y - by, w + 2 * by, h + 2 * by]

/** The cursor on a thing: where it is drawn, what a person sees, what the AI gets. */
async function cursorOn(h, name) {
  const before = await shot(`${name}-before`)
  const r = await h.run({ action: 'act', app: 'Notepad', actions: [{ do: 'click', id: (await h.run({ action: 'tree', app: 'Notepad' })).text.match(/(e\d+) textarea/)[1] }] })
  must(!r.isError, r.text)
  await sleep(700)
  const s = await h.state()
  const { frame } = await thing(/textarea/)
  const middle = [frame[0] + frame[2] / 2, frame[1] + frame[3] / 2]
  const drawn = await h.page('[drawn.x, drawn.y]')
  const at = drawn.map((v) => v * s.display.scale)
  must(near(at[0], middle[0], 3) && near(at[1], middle[1], 3), `drawn at ${at}, the text is at ${middle}`)
  const p = await both(h, name)
  const spot = around([...middle, 0, 0], 26)
  const share = { cursorPerson: await h.changed(p.ai, p.seen, spot), cursorAi: await h.changed(before, p.ai, spot), cursorAiAgain: await h.changed(before, p.again, spot) }
  for (const [i, e] of EDGES.entries()) Object.assign(share, { [`edge${i}Person`]: await h.changed(p.ai, p.seen, e), [`edge${i}Ai`]: await h.changed(before, p.ai, e) })
  must(share.cursorPerson > 0.15 && [0, 1, 2].every((i) => share[`edge${i}Person`] > 0.1), `not drawn: ${JSON.stringify(share)}`)
  must(share.cursorAi < 0.02 && share.cursorAiAgain < 0.02 && [0, 1, 2].every((i) => share[`edge${i}Ai`] < 0.02), `the AI's picture has it: ${JSON.stringify(share)}`)
  return { s, middle, note: `drawn at ${at.map(Math.round)}, asked for ${middle.map(Math.round)}; changed parts ${JSON.stringify(share)}` }
}
/** A caption with an arrow to one thing in the status bar, a box on that thing, and a line under another one, found by its words. */
const STATUS = /text " *100%"/
const showNote = async (h) => {
  await act('notepad', [{ do: 'focus_app', app: 'notepad' }])
  const look = await h.run({ action: 'overlay', overlay: { op: 'look' } })
  must(!look.isError, look.text)
  const id = /(e\d+) text \\" *100%/.exec(look.text)?.[1]
  must(id, `no 100% in the look:\n${look.text.slice(-1500)}`)
  const r = await h.run({ action: 'overlay', overlay: { op: 'show', id: 'guide', items: [
    { key: 'a', type: 'caption', target: { region: 'center' }, text: 'The size of the letters' }, { key: 'b', type: 'arrow', from: 'a', target: { id } }, { key: 'c', type: 'mark', shape: 'box', target: { id } },
    { key: 'd', type: 'mark', shape: 'underline', target: { text: 'UTF-8' } }] } })
  // "Attached": the follower has not answered yet, as on the Mac.
  must(!r.isError && /(Placed|Attached.*) caption a, arrow b, mark c, mark d\./.test(r.text), r.text)
  must(await until(async () => (await h.state()).notes === 4), `on screen: ${(await h.state()).notes}`)
  return r.text
}
const captionAt = (h) => h.page('(() => { const e = document.querySelector(".helm-note"); if (!e) return null; const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height] })()')

try {
  let h
  if (await check('Notepad and the app around computer use are ready', async () => {
    await person('where')
    // Left open by the check before this one.
    for (const exe of ['SystemSettings.exe', 'SecHealthUI.exe', 'notepad.exe', 'msedge.exe', 'chrome.exe']) try { execFileSync('taskkill.exe', ['/F', '/IM', exe], { stdio: 'ignore' }) } catch { /* not open */ }
    // GitHub's own window would lie over what the pictures should show.
    notepad("[void][U.W]::ShowWindow([U.W]::FindWindow('CASCADIA_HOSTING_WINDOW_CLASS', [IntPtr]::Zero), 6)")
    await openNotepad()
    h = await open('normal')
    const { display } = await h.state()
    must(display.width === W && display.height === H, display)
  })) {
    // -------------------------------------------------------------- the cursor and the glow
    await check("Tinihero's cursor and glow are on screen, in the right place, and not in the AI's picture", async () => {
      const { s, note } = await cursorOn(h, 'cursor')
      must(s.active && s.windows.length === 1 && s.windows.every((w) => w.visible && w.onTop && !w.focusable && !w.focused && w.protected), s)
      return note
    })
    await check('They take no keyboard and are no window of their own for the helper', async () => {
      const r = await h.run({ action: 'act', app: 'Notepad', actions: [{ do: 'key', keys: 'ctrl+end' }, { do: 'type', text: 'Feed the birds' }] })
      must(!r.isError, r.text)
      const { frame } = await thing(/textarea/)
      must(/Feed the birds/.test((await helper.call('tree', { app: 'notepad', whole: true })).text), 'the words did not arrive')
      must((await h.state()).windows.some((w) => w.visible), 'the cursor was not on screen, so this proves nothing')
      must((await helper.call('app', { app: 'notepad' })).active, 'Notepad lost the keyboard')
      const { apps } = await helper.call('apps')
      must(!apps.some((a) => /electron|helm/i.test(a.bundleId)), apps)
      const under = (await helper.call('resolve', { targets: [{ x: frame[0] + frame[2] / 2, y: frame[1] + frame[3] / 2 }] })).targets[0]
      must(/notepad/i.test(under.app?.bundleId), under)
    })
    await check("A person's click, wheel and key go through them to the window below", async () => {
      const window = lines('windows-keyboard-thief.ps1')
      await window('state')
      await window('hold')
      const had = await window('release')
      await h.cursor('setActive', true)
      await h.cursor('to', { x: 770, y: 140 })
      await sleep(400)
      must((await h.state()).windows.some((w) => w.visible), 'the cursor was not on screen')
      await person('click 770 140')
      await person('wheel 770 140')
      await person('key 65')
      await sleep(300)
      const now = await window('state')
      void window('quit').catch(() => undefined)
      must(now.clicks === had.clicks + 2 && now.letters === had.letters + 1, { had, now })
    })
    await check('The cursor moves with the same timing as on the Mac', async () => {
      await h.cursor('setActive', true)
      await h.cursor('to', { x: 400, y: 300 })
      await sleep(900)
      const still = await h.page('still()')
      const seen = h.page('new Promise((done) => { const t0 = performance.now(), o = []; (function f() { o.push([performance.now() - t0, drawn.x, drawn.y]); if (performance.now() - t0 < 900) requestAnimationFrame(f); else done(o) })() })')
      const ms = await h.cursor('to', { x: 1400, y: 800 })
      const path = await seen
      const moving = path.filter(([, x]) => x > 401)
      const from = moving[0][0]
      const there = path.find(([, x, y]) => Math.hypot(x - 1400, y - 800) < 15)[0] - from
      const steps = path.filter(([t, x]) => t >= from && x < 1385).length
      must(ms === 200, `planned ${ms} ms`)
      must(still || there > 90 && there < 260, `it took ${Math.round(there)} ms`)
      return still ? 'this machine has animations switched off, so it jumps, as on a Mac with Reduce motion' : `planned ${ms} ms, near its goal after ${Math.round(there)} ms in ${steps} steps`
    })
    await check('Esc on the keyboard stops Tinihero, and then everything it drew is gone', async () => {
      await act('notepad', [{ do: 'focus_app', app: 'notepad' }])
      const long = h.run({ action: 'act', app: 'Notepad', actions: [{ do: 'wait', ms: 6000 }, { do: 'type', text: 'NEVER' }] })
      await until(async () => (await h.state()).esc, 3000)
      await sleep(400)
      const t = Date.now()
      await person('key 27')
      const r = await long
      const took = Date.now() - t
      must(r.isError && took < 2500, `${took} ms: ${r.text}`)
      must(!/NEVER/.test(await tree('notepad')), 'it typed after Esc')
      must(await until(async () => { const s = await h.state(); return !s.active && !s.esc && s.windows.every((w) => !w.visible) }, 4000), await h.state())
      await shot('after-stop')
      // Esc ends the turn. The next message starts a new one.
      await h.service('onTurnStart', 'chat-overlay')
      return `stopped after ${took} ms`
    })

    // -------------------------------------------------------------- notes on another app's window
    await check('Notes: a caption, an arrow, a box and a line under words in Notepad, and not in the AI\'s picture', async () => {
      const before = await shot('notes-before')
      const said = await showNote(h)
      await sleep(900)
      const spots = { box: around((await thing(STATUS)).frame, 14), line: around((await thing(/text " *UTF-8"/)).frame, 8), caption: await captionAt(h) }
      const p = await both(h, 'notes')
      const [seen, ai] = [{}, {}]
      for (const [name, spot] of Object.entries(spots)) [seen[name], ai[name]] = [await h.changed(p.ai, p.seen, spot), await h.changed(before, p.ai, spot)]
      must(Object.values(seen).every((v) => v > 0.02), `not drawn: ${JSON.stringify({ seen, spots })}`)
      must(Object.values(ai).every((v) => v < 0.005), `the AI's picture has them: ${JSON.stringify(ai)}`)
      must((await helper.call('app', { app: 'notepad' })).active, 'Notepad lost the keyboard')
      return `${said.split('\n')[0]} Changed parts: ${JSON.stringify(seen)}; in the AI's picture ${JSON.stringify(ai)}`
    })
    await check('Notes follow the window when it moves', async () => {
      const [x, y] = await captionAt(h)
      place(660, 230)
      const there = await until(async () => { const c = await captionAt(h); return c && near(c[0], x + 160, 4) && near(c[1], y + 80, 4) && c }, 4000, 30)
      must(there, `from ${[x, y]} to ${await captionAt(h)}`)
      await sleep(600)
      await both(h, 'notes-moved')
    })
    await check('Notes hide when another window covers it, and when it is minimised, and come back', async () => {
      const window = lines('windows-keyboard-thief.ps1')
      await window('state')
      place(500, 60)
      await window('hold')
      await window('release')
      must(await until(async () => (await h.state()).notes === 0, 3000), 'still there under another window')
      void window('quit').catch(() => undefined)
      must(await until(async () => (await h.state()).notes === 4, 5000), 'they did not come back')
      notepad('[void][U.W]::ShowWindow($h, 6)')
      must(await until(async () => (await h.state()).notes === 0, 3000), 'still there on a minimised window')
      notepad('[void][U.W]::ShowWindow($h, 9)')
      must(await until(async () => (await h.state()).notes === 4, 5000), 'they did not come back after minimising')
    })
    await check('Notes go: when cleared, with Esc twice, and with their window', async () => {
      const r = await h.run({ action: 'overlay', overlay: { op: 'clear' } })
      must(!r.isError && (await h.state()).notes === 0, r.text)
      await showNote(h)
      await person('key 27')
      await sleep(150)
      await person('key 27')
      must(await until(async () => (await h.state()).notes === 0, 2000), 'still there after Esc twice')
      await h.service('onChatTurnEnd', 'chat-overlay')
      // Esc stops the chat's work too: the next message starts afresh.
      await h.app.close()
      h = await open('notes')
      await showNote(h)
      notepad('[void][U.W]::PostMessage($h, 0x10, [IntPtr]::Zero, [IntPtr]::Zero)')
      await sleep(500)
      if (/notepad/.test(JSON.stringify((await helper.call('apps')).apps))) execFileSync('taskkill.exe', ['/F', '/IM', 'notepad.exe'], { stdio: 'ignore' })
      must(await until(async () => { const s = await h.state(); return s.notes === 0 }, 4000), await h.state())
      const followers = () => powershell("(Get-CimInstance Win32_Process -Filter \"Name='helm-tools.exe'\").CommandLine -match 'computer-watch' | Measure-Object | % Count").trim()
      must(await until(() => followers() === '0', 5000, 500), 'a follower is still running')
    })
    await h.app.close()

    // -------------------------------------------------------------- a screen with bigger text
    await check('On a screen set to 150 %: the cursor, the glow and the notes are still in the right place', async () => {
      must(scaleTo(150) === '150', `the scale is ${scaleTo(0)}`)
      await openNotepad()
      h = await open('big')
      must((await h.state()).display.scale === 1.5, (await h.state()).display)
      let note
      try { ({ note } = await cursorOn(h, 'cursor-150')) } catch (e) {
        throw new Error(`${e.message}\n      ${JSON.stringify(await h.state())}\n      ${JSON.stringify(await h.probe())}`)
      }
      await h.service('onChatTurnEnd', 'chat-overlay')
      await showNote(h)
      await sleep(900)
      const { frame } = await thing(STATUS)
      const p = await both(h, 'notes-150')
      const seen = await h.changed(p.ai, p.seen, around(frame, 14))
      must(seen > 0.05, `the box is not there: ${seen}`)
      return `${note}; box ${seen}`
    })
    await h?.app.close().catch(() => undefined)
    scaleTo(100)
  }
  try { execFileSync('taskkill.exe', ['/F', '/IM', 'notepad.exe'], { stdio: 'ignore' }) } catch { /* it was not open */ }

  // ---------------------------------------------------------------- clicks judged by the picture
  const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
  const server = createServer((_q, a) => {
    a.setHeader('content-type', 'text/html; charset=utf-8')
    a.end(`<!doctype html><title>Painted</title><body style="margin:0"><canvas id="c" width="800" height="500"></canvas><script>
const x=c.getContext('2d');let on=0;const paint=()=>{x.fillStyle='#eee';x.fillRect(0,0,800,500);x.fillStyle=on?'#27a':'#aaa';x.fillRect(100,100,200,60)};paint()
c.onclick=e=>{if(e.offsetX>100&&e.offsetX<300&&e.offsetY>100&&e.offsetY<160){on=!on;paint()}}</script>`)
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  await check('A click in a painted page: Tinihero can tell whether it did anything, and refuses an old picture', async () => {
    must(existsSync(edge), 'no Edge here')
    spawn(edge, [`--user-data-dir=${mkdtempSync(join(tmpdir(), 'helm-browser-'))}`, '--no-first-run', '--no-default-browser-check', '--do-not-de-elevate', '--window-position=300,80', '--window-size=1000,800', `http://127.0.0.1:${server.address().port}/`], { detached: true, stdio: 'ignore' }).unref()
    must(await until(async () => /Painted/.test(await tree('msedge').catch(() => '')), 60_000, 400), 'Edge did not open the page')
    await act('msedge', [{ do: 'focus_app', app: 'msedge' }])
    await sleep(1500)
    const row = (await tree('msedge')).split('\n').find((l) => /web "Painted"/.test(l))
    const [x, y] = (await helper.call('resolve', { targets: [{ id: row.trim().split(' ')[0] }] })).targets[0].frame
    const look = async () => (await helper.call('shot', { app: 'msedge', out: join(out, 'painted.jpg') })).picture
    const click = async (dx, dy, seen) => act('msedge', [{ do: 'click', x: x + dx, y: y + dy, pixels: true, seen }])
    const button = await click(200, 130, await look())
    await sleep(300)
    const nothing = await click(600, 400, await look())
    const old = await look()
    await act('msedge', [{ do: 'click', x: x + 200, y: y + 130 }])
    await sleep(400)
    const stale = await click(200, 130, old)
    const said = [button.clicks?.at(-1)?.pixels, nothing.clicks?.at(-1)?.pixels, stale.failed?.error]
    must(said[0]?.answer === 'changed' && said[1]?.answer === 'nothing' && said[2] === 'PICTURE_CHANGED', said)
    return JSON.stringify(said)
  })
  server.close()
  try { execFileSync('taskkill.exe', ['/F', '/T', '/IM', 'msedge.exe'], { stdio: 'ignore' }) } catch { /* it was not open */ }

  // ---------------------------------------------------------------- the floating dock, on Helm itself (in Helm's own
  // default look the dock stays inside the window, on the Mac too)
  const dir = join(scratch, 'helm')
  mkdirSync(join(dir, 'profile'), { recursive: true })
  writeFileSync(join(dir, 'profile', 'settings.json'), JSON.stringify({ profile: { name: 'Alex', onboarded: true, avatarPrompted: true }, appearance: { theme: 'light', layout: 'codex', look: 'helm-outline' } }))
  writeFileSync(join(dir, 'empty.env'), '')
  const env = { ...process.env }
  for (const k of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'HELM_HIDDEN']) delete env[k]
  Object.assign(env, { HELM_FAKE_ENGINE: '1', HELM_USER_DATA: join(dir, 'profile'), HELM_ENV_FILE: join(dir, 'empty.env'), HELM_CHATS_DIR: join(dir, 'Chats'), HELM_HOME: join(dir, 'Helm'), HELM_SKILLS_DIR: join(dir, 'skills'),
    HELM_CLAUDE_DIR: join(dir, 'claude'), HELM_WORKTREES_DIR: join(dir, 'worktrees'), HELM_AUTOMATIONS_OS: 'off', HELM_UPDATE_URL: 'http://127.0.0.1:9', HELM_UPDATE_DELAY_MS: '600000000', HELM_TOOLS_BIN: tools })
  let helm, page
  const dock = () => helm.evaluate(({ BrowserWindow }) => {
    const all = BrowserWindow.getAllWindows()
    const d = all.find((w) => w.webContents.getURL().endsWith('/dock.html'))
    const a = all.find((w) => w.webContents.getURL().endsWith('/index.html'))
    return { app: { ...a.getBounds(), focused: a.isFocused() }, dock: d && { ...d.getBounds(), visible: d.isVisible(), focused: d.isFocused() } }
  })
  const win = (what, ...args) => helm.evaluate(({ BrowserWindow }, [w, a]) => { BrowserWindow.getAllWindows().find((b) => b.webContents.getURL().endsWith('/index.html'))[w](...a) }, [what, args])
  const beside = ({ app, dock: d }) => !!d?.visible && d.x + d.width + 6 === app.x && near(d.y + d.height / 2, app.y + app.height / 2, 1)
  if (await check("The dock floats outside Tinihero's window, beside its left edge", async () => {
    helm = await _electron.launch({ args: [root], env, cwd: dir, timeout: 90_000 })
    page = await until(async () => { for (const w of helm.windows()) if (w.url().endsWith('/index.html')) return w }, 30_000)
    must(page, 'no window')
    await page.getByLabel('Message').first().waitFor({ timeout: 30_000 })
    await win('setBounds', { x: 500, y: 140, width: 1100, height: 760 })
    must(await until(async () => beside(await dock()), 5000), await dock())
    await sleep(1200)
    await shot('dock')
    const d = await dock()
    // What a person sees between the two: Windows may count an invisible border as part of a window.
    const w = (await helper.call('windows', { app: String(await helm.evaluate(() => process.pid)) })).windows[0]
    must(near(w.x - (d.dock.x + d.dock.width), 6, 2), `the gap a person sees is ${w.x - (d.dock.x + d.dock.width)}; ${JSON.stringify({ d, w })}`)
    return `gap ${w.x - (d.dock.x + d.dock.width)}`
  })) {
    await check('It moves with the window while a person drags it', async () => {
      await win('focus')
      const { app } = await dock()
      // A free spot of the title bar, as the page marks it.
      const grip = await page.evaluate(() => {
        const all = [...document.querySelectorAll('*')].map((e) => [getComputedStyle(e).getPropertyValue('-webkit-app-region') || getComputedStyle(e).getPropertyValue('app-region'), e.getBoundingClientRect()]).filter(([v, r]) => /drag/.test(v) && r.width && r.height)
        for (let y = 8; y < 40; y += 4) for (let x = 400; x < innerWidth - 200; x += 10) {
          const on = all.filter(([, r]) => x > r.left + 4 && x < r.right - 4 && y > r.top + 2 && y < r.bottom - 2).map(([v]) => v)
          if (on.includes('drag') && !on.includes('no-drag')) return { x, y }
        }
        return null
      })
      must(grip, 'no spot to drag the window by')
      const [x, y] = [app.x + grip.x, app.y + grip.y]
      await person(`down ${x} ${y}`)
      const off = []
      const seen = new Set()
      for (let i = 1; i <= 12; i++) {
        await person(`move ${x + i * 12} ${y + i * 6}`)
        await sleep(30)
        const d = await dock()
        off.push(d.dock.x + d.dock.width + 6 - d.app.x)
        seen.add(d.app.x)
        if (i === 7) await shot('dock-dragging')
      }
      await person('up')
      await sleep(400)
      const now = await dock()
      must(near(now.app.x, app.x + 144, 14), `the window did not move: ${app.x} to ${now.app.x}`)
      must(beside(now), now)
      return `held at ${JSON.stringify(grip)}, behind by at most ${Math.max(...off.map(Math.abs))} points${seen.size < 3 ? ' (this machine moves only an outline until the button is up)' : ' while dragging'}`
    })
    await check('It hides when Tinihero is maximised, full screen or minimised, and comes back', async () => {
      for (const [away, back] of [[['maximize'], ['unmaximize']], [['setFullScreen', true], ['setFullScreen', false]], [['minimize'], ['restore']]]) {
        await win(...away)
        must(await until(async () => !(await dock()).dock.visible, 4000), `${away}: still there`)
        if (away[0] === 'maximize') {
          must(await page.locator('.helm-dock').first().isVisible(), 'no dock inside the maximised window')
          await sleep(500)
          await shot('dock-maximised')
        }
        await win(...back)
        must(await until(async () => beside(await dock()), 5000), `${back}: ${JSON.stringify(await dock())}`)
      }
    })
    await check('A click on it works and takes no keyboard from Tinihero', async () => {
      await win('focus')
      const floating = helm.windows().find((w) => w.url().endsWith('/dock.html'))
      const { dock: d } = await dock()
      const b = await floating.locator('[data-dock-item="settings"]').boundingBox()
      await person(`click ${Math.round(d.x + b.x + b.width / 2)} ${Math.round(d.y + b.y + b.height / 2)}`)
      const opened = await until(async () => /Appearance/.test(await page.locator('body').innerText()) && /Computer use/.test(await page.locator('body').innerText()), 5000)
      must(opened, 'Settings did not open')
      const now = await dock()
      must(!now.dock.focused && now.app.focused, now)
      await shot('dock-settings')
    })
    await check("Tinihero's helper reads a program built like Tinihero without any switch", async () => {
      const text = await until(async () => { const t = await tree(String(await helm.evaluate(() => process.pid))).catch(() => ''); return /Appearance/.test(t) && t }, 8000, 300)
      must(text, 'only an empty window')
      return `${text.split('\n').length} lines`
    })
    await check('The dock stays beside the window when the screen goes to 150 %', async () => {
      try {
        must(scaleTo(150) === '150', 'the scale did not change')
        await sleep(1500)
        await win('setBounds', { x: 200, y: 60, width: 900, height: 560 })
        must(await until(async () => beside(await dock()), 5000), await dock())
        await sleep(800)
        await shot('dock-150')
      } finally { scaleTo(100) }
    })
    await check('Closing Tinihero closes the dock too, and nothing stays behind', async () => {
      const child = helm.process()
      const ended = new Promise((r) => child.once('exit', () => r(true)))
      await win('close')
      must(await Promise.race([ended, sleep(15_000)]), 'Tinihero is still running 15 s after its window was closed')
    })
  }
  await helm?.close().catch(() => undefined)
} catch (e) {
  results.push({ name: 'The overlay run finished', pass: false, seconds: 0, error: e instanceof Error ? e.message : String(e) })
  console.log(`FAIL  The overlay run finished\n      ${e instanceof Error ? e.stack : e}`)
}
writeFileSync(join(out, 'results-overlay.json'), JSON.stringify(results, null, 2))
const failed = results.filter((r) => !r.pass).length
console.log(`\n${results.length - failed}/${results.length} passed`)
await helper.stop()
process.exit(failed ? 1 : 0)
