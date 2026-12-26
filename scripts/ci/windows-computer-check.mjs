#!/usr/bin/env node
/**
 * Computer use on a REAL Windows desktop: the real helper (helm-tools.exe computer) on GitHub's Windows machine, in
 * real apps. No AI, no key. It types, clicks and closes apps, so it runs on GitHub's machine only and refuses anywhere else.
 *
 *   node --experimental-transform-types scripts/ci/windows-computer-check.mjs --tools=<helm-tools.exe> --out=<folder>
 *
 * One line per check: PASS or FAIL, name, seconds. Screenshots, trees and results.json go to --out.
 * The page checks go through Helm's own ComputerService (as a chat does), everything else straight to the helper.
 */
import './ts-hooks.mjs'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { abilities } from './windows-abilities-check.mjs'

if (process.platform !== 'win32' || process.env.GITHUB_ACTIONS !== 'true') {
  console.error("This types and clicks in real apps. It runs on GitHub's Windows machine only (.github/workflows/windows-computer-check.yml).")
  process.exit(2)
}
const here = dirname(fileURLToPath(import.meta.url))
const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const tools = resolve(arg('tools') ?? 'native/helm-tools/target/release/helm-tools.exe')
const out = resolve(arg('out') ?? 'windows-computer-check')
mkdirSync(out, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(look, ms = 8000, every = 200) {
  const end = Date.now() + ms
  for (;;) {
    const v = await look()
    if (v || Date.now() > end) return v
    await sleep(every)
  }
}
const must = (ok, why) => { if (!ok) throw new Error(why) }

const { HelperProcess } = await import('../../src/main/computer/helper.ts')
const { ComputerService } = await import('../../src/main/computer/service.ts')
const { windowsBaseEnv } = await import('../../src/main/platform.ts')

const helper = new HelperProcess(() => ({ command: tools, args: ['computer'], env: { ...windowsBaseEnv(process.env), PATH: process.env.PATH ?? '' } }))
const tree = async (app, more = {}) => (await helper.call('tree', { app, ...more })).text
const act = (app, actions, more = {}) => helper.call('act', { ...(app ? { app } : {}), actions, ...more }, 60_000)
const well = (r) => { must(!r.failed, `step ${r.failed?.index + 1} failed: ${r.failed?.error}`); return r }
const idOf = (text, line) => { const m = text.split('\n').find((l) => line.test(l)); must(m, `no line ${line} in:\n${text.slice(0, 1500)}`); return m.trim().split(' ')[0] }
const picture = async (name, app) => {
  const r = await helper.call('shot', { ...(app ? { app } : { screen: true }), out: join(out, `${name}.jpg`), quality: 0.8 })
  return { ...r, bytes: statSync(r.path).size }
}

// Nothing left open by an earlier run.
for (const exe of ['notepad', 'SystemSettings', 'CalculatorApp', 'SecHealthUI']) try { execFileSync('taskkill.exe', ['/F', '/IM', `${exe}.exe`], { stdio: 'ignore' }) } catch { /* it was not open */ }

const results = []
async function check(name, run) {
  const t = Date.now()
  let error
  let note
  try { note = await run() } catch (e) { error = e instanceof Error ? e.message : String(e) }
  const seconds = ((Date.now() - t) / 1000).toFixed(1)
  results.push({ name, pass: !error, seconds: Number(seconds), ...(error ? { error } : {}), ...(note ? { note } : {}) })
  console.log(`${error ? 'FAIL' : 'PASS'}  ${name}  ${seconds} s${error ? `\n      ${error.slice(0, 1800)}` : note ? `  (${note})` : ''}`)
  if (error) await picture(`failed-${results.length}`).catch(() => undefined)
  return !error
}

// ------------------------------------------------------------------ the window that takes the keyboard
let thief
async function startThief() {
  const p = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(here, 'windows-keyboard-thief.ps1')], { stdio: ['pipe', 'pipe', 'inherit'] })
  const waiting = []
  createInterface({ input: p.stdout }).on('line', (l) => (l.startsWith('{') ? waiting.shift()?.(JSON.parse(l)) : console.log(`      test window: ${l}`)))
  p.stdin.on('error', () => undefined)
  const ask = (what) => new Promise((done, fail) => {
    const late = setTimeout(() => fail(new Error(`the test window did not answer "${what}"`)), 20_000)
    waiting.push((v) => { clearTimeout(late); done(v) })
    p.stdin.write(`${what}\n`)
  })
  thief = { ask, quit: () => p.stdin.end('quit\n') }
  await ask('state')
  return thief
}

// ------------------------------------------------------------------ two made-up pages
const page = (title, rows, field = '') => `<!doctype html><html lang="en"><title>${title}</title><h1>${title}</h1>${field}<ul>${rows.map((r) => `<li>${r}</li>`).join('')}</ul></html>`
const server = createServer((q, a) => {
  a.setHeader('content-type', 'text/html; charset=utf-8')
  a.end(q.url.startsWith('/tools') ? page('Tool shed', ['The spade hangs on the left wall', 'The rake stands behind the door', 'The watering can is on the shelf'])
    : page('Garden plan', ['Water the beans on Monday morning', 'Plant the tulips along the path', 'Cut the hedge before the summer'], '<label>Plant name <input value="red tulips and roses"></label>'))
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const site = `http://127.0.0.1:${server.address().port}`

const NOTE = 'red tulips by the gate'
const noteText = () => tree('notepad')
const noteId = async () => idOf(await noteText(), /^\s*e\d+ text(?:area|field) "Text/)
/** What Notepad holds, as the helper reads it (up to 200 letters; line ends differ between Notepads). */
const note = async () => ((await helper.call('resolve', { targets: [{ id: await noteId() }] })).targets[0].value ?? '').replace(/\s+/g, ' ').trim()
const packaged = (name) => execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-AppxPackage -AllUsers '${name}').Name`], { encoding: 'utf8' }).trim()

try {
  // The first check decides about the machine: without a desktop nothing below can mean anything.
  const desktop = await check('This machine has a desktop the helper can see', async () => {
    await helper.call('ping')
    const { apps } = await helper.call('apps')
    const shot = await picture('desktop')
    writeFileSync(join(out, 'apps.json'), JSON.stringify(apps, null, 2))
    must(shot.width > 600 && shot.bytes > 5000, `an empty picture: ${JSON.stringify(shot)}`)
    return `${shot.width}x${shot.height}, open: ${apps.map((a) => a.name).join(', ') || 'nothing'}`
  })
  if (!desktop) throw new Error('No desktop: the other checks were not run.')
  await check('A second window that takes the keyboard is ready', async () => { await startThief() })

  // ---------------------------------------------------------------- Notepad
  await check('Opens Notepad by name', async () => {
    const r = well(await act(undefined, [{ do: 'open_app', app: 'Notepad' }]))
    must(/notepad/i.test(r.app?.bundleId), JSON.stringify(r.app))
    return r.app.name
  })
  await check('Types three lines and reads them back as text', async () => {
    well(await act('notepad', [{ do: 'type', text: `${NOTE}\nred tulips by the pond\nbeans in the tray` }]))
    const text = await noteText()
    writeFileSync(join(out, 'notepad-tree.txt'), text)
    must(await note() === `${NOTE} red tulips by the pond beans in the tray`, text)
  })
  await check('Takes a picture of Notepad', async () => {
    const r = await picture('notepad', 'notepad')
    must(r.bytes > 4000 && r.window && r.frame?.[2] > 100, JSON.stringify(r))
    return `${r.width}x${r.height}`
  })
  await check('Replaces exactly the named words', async () => {
    well(await act('notepad', [{ do: 'type', replaces: 'beans', text: 'yellow daffodils' }]))
    must((await note()) === `${NOTE} red tulips by the pond yellow daffodils in the tray`, await noteText())
    await picture('notepad-replaced', 'notepad')
  })
  await check('Words that stand there twice: the ones on the line with the caret', async () => {
    well(await act('notepad', [{ do: 'key', keys: 'ctrl+home' }, { do: 'type', replaces: 'red tulips', text: 'white roses' }]))
    must((await note()) === 'white roses by the gate red tulips by the pond yellow daffodils in the tray', await noteText())
  })
  await check('Types behind the named words', async () => {
    well(await act('notepad', [{ do: 'type', after: 'by the pond', text: ' and the bench' }]))
    must((await note()).includes('red tulips by the pond and the bench yellow'), await noteText())
  })
  await check('Named words that are not there: an error, and the text stays as it was', async () => {
    const before = await note()
    const r = await act('notepad', [{ do: 'type', replaces: 'purple cactus', text: 'WRONG' }])
    must(r.failed?.error === 'NOT_THERE', JSON.stringify(r.failed ?? 'no error'))
    must((await note()) === before, await noteText())
  })
  await check('Chooses from a menu (Edit > Time/Date)', async () => {
    const before = await note()
    well(await act('notepad', [{ do: 'key', keys: 'ctrl+end' }, { do: 'menu', path: ['Edit', 'Time/Date'] }]))
    const now = await until(async () => { const t = await note(); return t !== before && t }, 3000)
    must(now && /\d{1,2}:\d{2}/.test(now), `still: ${await noteText()}`)
  })

  // ---------------------------------------------------------------- never into the wrong window
  await check('Another window keeps the keyboard: Tinihero says so and types nothing', async () => {
    const before = await note()
    const had = await thief.ask('hold')
    must(had.front, 'the other window never had the keyboard, so this proves nothing')
    const typed = await act('notepad', [{ do: 'type', text: 'SECRET LETTERS' }])
    const pressed = await act('notepad', [{ do: 'key', keys: 'a' }])
    await picture('keyboard-held')
    const after = await thief.ask('release')
    writeFileSync(join(out, 'wrong-window.json'), JSON.stringify({ had, typed: typed.failed ?? null, pressed: pressed.failed ?? null, after }, null, 2))
    must(after.letters === had.letters, `${after.letters - had.letters} letters landed in the other window`)
    must(typed.failed?.focusRefused && pressed.failed?.focusRefused, `no clear error: ${JSON.stringify([typed.failed, pressed.failed])}`)
    must((await note()) === before, await noteText())
    return `"${typed.failed.error}"; it took the keyboard back ${after.retaken - had.retaken} times`
  })
  await check('Another window takes the keyboard in the middle of a text: Tinihero stops', async () => {
    const had = await thief.ask('state')
    const long = 'the quick brown fox jumps over the lazy dog '.repeat(150)
    const typing = act('notepad', [{ do: 'key', keys: 'ctrl+end' }, { do: 'type', text: long }])
    await sleep(700)
    await thief.ask('hold')
    const r = await typing
    const after = await thief.ask('release')
    // One letter can be on its way at the very moment the keyboard changes hands.
    must(after.letters - had.letters <= 1, `${after.letters - had.letters} letters landed in the other window`)
    must(r.failed?.focusRefused, `no error: ${JSON.stringify(r.failed ?? r.done)}`)
    must(/after \d+ of \d+ characters/.test(r.failed.error), r.failed.error)
    return `${r.failed.error.split(',')[0]}; ${after.letters - had.letters} landed in the other window`
  })
  await check('Another window lies over the spot: no click and no scroll lands in it', async () => {
    const id = await noteId()
    well(await act('notepad', [{ do: 'focus_app', app: 'notepad' }]))
    const { windows } = await helper.call('windows', { app: 'notepad' })
    const w = windows[0]
    const had = await thief.ask(`cover ${[w.x, w.y, w.w, w.h].map(Math.round).join(' ')}`)
    const click = await act('notepad', [{ do: 'right_click', id }])
    const scroll = await act('notepad', [{ do: 'scroll', id, dy: 3 }])
    await sleep(200)
    const after = await thief.ask('state')
    await picture('spot-covered')
    must(after.clicks === had.clicks, `${after.clicks - had.clicks} landed in the other window`)
    must(/Nothing was clicked/.test(click.failed?.error) && /Nothing was scrolled/.test(scroll.failed?.error), JSON.stringify([click.failed, scroll.failed]))
  })
  await check("A see-through window like Tinihero's own cursor lies on top: clicks and scrolls still reach the app", async () => {
    const had = await thief.ask('glass')
    const id = await noteId()
    well(await act('notepad', [{ do: 'click', id, real_mouse: true }, { do: 'scroll', id, dy: 3 }, { do: 'right_click', id }]))
    await picture('see-through-window')
    well(await act('notepad', [{ do: 'key', keys: 'escape' }]))
    must((await thief.ask('state')).clicks === had.clicks, 'a click landed in the see-through window')
  })
  thief.quit()

  // ---------------------------------------------------------------- Store apps in one Windows process
  const calculator = packaged('Microsoft.WindowsCalculator')
  const second = calculator ? { ask: 'Calculator', name: /calculator/i } : { ask: 'windowsdefender:', name: /windows security/i }
  let settings, other
  await check(`Opens two Store apps: Settings and ${calculator ? 'Calculator' : 'Windows Security (this machine has no Store Calculator)'}`, async () => {
    settings = well(await act(undefined, [{ do: 'open_app', app: 'Settings' }])).app
    other = well(await act(undefined, [{ do: 'open_app', app: second.ask }])).app
    await sleep(2500)
    const { apps } = await helper.call('apps')
    writeFileSync(join(out, 'store-apps.json'), JSON.stringify({ settings, other, apps }, null, 2))
    await picture('store-apps')
    must(/^settings$/i.test(settings.name) && second.name.test(other.name), JSON.stringify({ settings, other }))
  })
  await check('Tells them apart: each has its own program and process, and its own text', async () => {
    must(settings.pid !== other.pid && settings.bundleId !== other.bundleId, JSON.stringify({ settings, other }))
    // What Helm sends is the program's name, so that has to find the right one whichever is in front.
    for (const front of [settings, other]) {
      well(await act(front.bundleId, [{ do: 'focus_app', app: front.bundleId }]))
      for (const a of [settings, other]) {
        const { app } = await helper.call('app', { app: a.bundleId })
        must(app === undefined || app.pid === a.pid, `${a.bundleId} gave ${JSON.stringify(app)}`)
        const text = await tree(a.bundleId)
        writeFileSync(join(out, `store-${a.bundleId}.txt`), text)
        must(text.startsWith(`${a.name} · window`), `${a.bundleId} read as ${text.split('\n')[0]}`)
      }
    }
    return `${settings.bundleId} and ${other.bundleId}`
  })
  await check('Acts on the right one: Settings changes while the other is in front, the other stays', async () => {
    well(await act(other.bundleId, [{ do: 'focus_app', app: other.bundleId }]))
    const still = (t) => t.replace(/ focused\b| · focused e\d+/g, '')
    const before = still(await tree(other.bundleId))
    const text = await tree(settings.bundleId)
    const id = idOf(text, /^\s*e\d+ (?:row|button|link|tab|radio)\b.*"(?:Personalization|Accessibility|Privacy & security|Time & language)/)
    const r = well(await act(settings.bundleId, [{ do: 'click', id }]))
    must(r.app.pid === settings.pid, JSON.stringify(r.app))
    const changed = await until(async () => (await tree(settings.bundleId)) !== text, 4000)
    await picture('store-settings', settings.bundleId)
    must(changed, `Settings did not change:\n${text.slice(0, 800)}`)
    must(still(await tree(other.bundleId)) === before, 'the other app changed too')
  })
  await check('Typing goes to Settings, not to the Store app in front of it', async () => {
    well(await act(other.bundleId, [{ do: 'focus_app', app: other.bundleId }]))
    const id = idOf(await tree(settings.bundleId), /^\s*e\d+ (?:textfield|combobox|searchfield)\b/)
    const r = well(await act(settings.bundleId, [{ do: 'type', id, text: 'mouse' }]))
    must(r.app.pid === settings.pid, JSON.stringify(r.app))
    must(await until(async () => /= "mouse"/.test(await tree(settings.bundleId)), 3000), await tree(settings.bundleId))
    await picture('store-typed', settings.bundleId)
  })
  await check('A minimised Store app is still the same app', async () => {
    execFileSync('powershell.exe', ['-NoProfile', '-Command', `Add-Type -Name W -Namespace U -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n); [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string t);'; [U.W]::ShowWindow([U.W]::FindWindow('ApplicationFrameWindow', '${settings.name}'), 6)`])
    await sleep(800)
    const now = await helper.call('app', { app: settings.bundleId })
    must(now.pid === settings.pid, JSON.stringify(now))
    well(await act(undefined, [{ do: 'focus_app', app: settings.bundleId }]))
    must((await helper.call('app', { app: settings.bundleId })).active, 'it did not come back to the front')
  })

  // ---------------------------------------------------------------- a web page
  const shots = mkdtempSync(join(tmpdir(), 'helm-shots-'))
  const service = new ComputerService({ helper, enabled: () => true, accessOf: () => 'full', unavailable: () => null, emit: () => undefined, shotsDir: shots, self: { pid: process.pid, bundleIds: ['com.matixacik.helm'] } })
  const browsers = [
    ['Edge', 'msedge', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'],
    ['Chrome', 'chrome', 'C:/Program Files/Google/Chrome/Application/chrome.exe']
  ].filter(([, , exe]) => existsSync(exe))
  await check('This machine has a browser', async () => { must(browsers.length, 'neither Edge nor Chrome'); return browsers.map((b) => b[0]).join(' and ') })
  for (const [name, program, exe] of browsers) {
    // A fresh profile: no welcome pages, no sign-in. The first start on a fresh machine can take most of a minute.
    await check(`${name} opens its window`, async () => {
      let ended = 'still running'
      const start = Date.now()
      const p = spawn(exe, [`--user-data-dir=${mkdtempSync(join(tmpdir(), 'helm-browser-'))}`, '--no-first-run', '--no-default-browser-check', '--do-not-de-elevate', '--window-size=900,700', `${site}/plants`], { detached: true, stdio: 'ignore' })
      p.on('error', (e) => { ended = e.message })
      p.on('exit', (code) => { ended = `ended with code ${code} after ${Date.now() - start} ms` })
      p.unref()
      const open = await until(async () => (await helper.call('apps')).apps.some((a) => a.bundleId === program), 60_000, 400)
      must(open, `no window after 60 s; the browser: ${ended}`)
    })
    await check(`${name}: a web page is read as a page, with its address`, async () => {
      const found = await until(async () => { const t = await tree(program).catch(() => ''); return /^\s*e\d+ web "Garden plan" url "http:\/\/127\.0\.0\.1:\d+\/plants"/m.test(t) && /Water the beans/.test(t) && t }, 20_000, 400)
      const text = found || await tree(program).catch((e) => String(e))
      writeFileSync(join(out, `page-${program}.txt`), text)
      must(found, `not read as a page:\n${text.slice(0, 1500)}`)
      await picture(`page-${program}`, program)
    })
    await check(`${name}: opens a page and reads it in one step`, async () => {
      const r = await service.run(`chat-${program}`, 'claude', { action: 'act', app: program, actions: [{ do: 'key', keys: 'ctrl+l' }, { do: 'type', text: `${site}/tools?key=private` }, { do: 'key', keys: 'enter' }] })
      writeFileSync(join(out, `one-step-${program}.txt`), r.text)
      must(!r.isError && /The page has loaded\. Its text:/.test(r.text) && /The rake stands behind the door/.test(r.text), r.text.slice(0, 1500))
      must(!/web .*private/.test(r.text), 'the query is in the page line')
    })
    await check(`${name}: replaces words in a field on a page`, async () => {
      await service.run(`chat-${program}`, 'claude', { action: 'act', app: program, actions: [{ do: 'key', keys: 'ctrl+l' }, { do: 'type', text: `${site}/plants` }, { do: 'key', keys: 'enter' }] })
      const id = idOf(await tree(program), /textfield "Plant name"/)
      well(await act(program, [{ do: 'type', id, replaces: 'tulips', text: 'poppies' }]))
      must(await until(async () => /textfield "Plant name" = "red poppies and roses"/.test(await tree(program)), 3000), await tree(program))
    })
    execFileSync('taskkill.exe', ['/F', '/T', '/IM', `${program}.exe`], { stdio: 'ignore' })
  }
  if (browsers.length) await abilities({ check, must, until, helper, tree, act, well, idOf, picture, service, out, sleep, here, startThief, browser: browsers[0] })
} catch (e) {
  results.push({ name: 'The run finished', pass: false, seconds: 0, error: e instanceof Error ? e.message : String(e) })
  console.log(`FAIL  The run finished\n      ${e instanceof Error ? e.stack : e}`)
}
writeFileSync(join(out, 'results.json'), JSON.stringify(results, null, 2))
const failed = results.filter((r) => !r.pass).length
console.log(`\n${results.length - failed}/${results.length} passed`)
await helper.stop()
process.exit(failed ? 1 : 0)
