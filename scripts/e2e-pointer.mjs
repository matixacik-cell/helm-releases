#!/usr/bin/env node
/**
 * Proof that Helm's clicks never move the system mouse pointer: the REAL helper,
 * REAL input events, but only ever aimed at two private test apps of this script, whose windows are parked outside every
 * display (scripts/computer/pointer-fixture.swift: AppKit text, canvas, controls, WebKit, a Chrome-tab-like view;
 * pointer-fixture-electron.cjs: Chromium). No app of the user's is touched, no window shows, no real file is read, no model runs.
 * The last-resort path that does touch the pointer is switched off here (HELM_COMPUTER_NO_WARP) and that is checked too.
 *
 *   node scripts/e2e-pointer.mjs [--keep] [--late-only] [--private-only] [--paste-only] [--helper=<a helper binary instead of the committed app>]
 *
 * The fixture samples the pointer about 1,000 times a second during each step, so a jump and back would be caught.
 * If the user happens to move the user's own mouse during a step, that step is run again (up to 3 times) and says so.
 *
 * The front app is asked from the system itself (`lsappinfo`, a fresh answer each time) about 12 times a second for the
 * whole run: a test app that ever became the front app is killed at once and the run fails.
 */
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { guardRun } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
if (process.platform !== 'darwin') {
  console.log('Mac only: nothing to prove here.')
  process.exit(0)
}
const keep = process.argv.includes('--keep')
const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-pointer-'))
const env = { ...process.env, HELM_USER_DATA: join(scratch, 'profile') }
guardRun(env, { scratch })
// Pictures are pasted from a clipboard of this run's own, never the user's.
env.HELM_COMPUTER_PASTEBOARD = `helm-e2e-${process.pid}`
env.CFFIXED_USER_HOME = env.HOME
const HELPER = process.argv.find((a) => a.startsWith('--helper='))?.slice(9) || join(root, 'build/computer/Tinihero Computer.app/Contents/MacOS/tinihero-computer')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** The front app's pid, from the system (never from the helper under test). 0 = it would not say. */
function frontPid() {
  try {
    const asn = execFileSync('/usr/bin/lsappinfo', ['front'], { encoding: 'utf8' }).trim()
    return Number(/pid\s*=\s*"?(\d+)/.exec(execFileSync('/usr/bin/lsappinfo', ['info', '-only', 'pid', asn], { encoding: 'utf8' }))?.[1] ?? 0)
  } catch {
    return 0
  }
}
/** Our own test apps. One that becomes the front app is killed on the spot (it would take the user's keyboard). */
const ours = new Set()
let tookFront = null
const frontWatch = setInterval(() => {
  const pid = frontPid()
  for (const c of ours) {
    if (c.pid !== pid) continue
    tookFront = tookFront ?? c.spawnfile
    c.kill('SIGKILL')
  }
}, 80)

let pass = 0
const failures = []
function check(name, ok, detail) {
  if (ok) pass++
  else failures.push(name)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : `  -- ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`)
}

/** A child speaking one JSON object per line; `until` waits for a line that matches. */
function lines(child, name) {
  const seen = []
  const waiters = new Set()
  createInterface({ input: child.stdout }).on('line', (l) => {
    let o
    try {
      o = JSON.parse(l)
    } catch {
      return
    }
    seen.push(o)
    for (const w of [...waiters]) if (w.test(o)) (waiters.delete(w), w.done(o))
  })
  return {
    seen,
    clear: () => seen.splice(0, seen.length),
    until: (test, ms = 8000) =>
      new Promise((done, fail) => {
        const hit = seen.find(test)
        if (hit) return done(hit)
        const w = { test, done: (o) => (clearTimeout(t), done(o)) }
        const t = setTimeout(() => (waiters.delete(w), fail(new Error(`${name}: timed out`))), ms)
        waiters.add(w)
      })
  }
}

const cache = join(scratch, 'module-cache')
const fixtureBin = join(scratch, 'fixture')
execFileSync('swiftc', ['-O', '-framework', 'AppKit', '-framework', 'WebKit', join(root, 'scripts/computer/pointer-fixture.swift'), '-o', fixtureBin], { env: { ...env, CLANG_MODULE_CACHE_PATH: cache }, stdio: ['ignore', 'ignore', 'inherit'] })

const helperEnv = { PATH: '/usr/bin:/bin', HOME: env.HOME, CFFIXED_USER_HOME: env.HOME, HELM_COMPUTER_NO_DISCLAIM: '1', HELM_COMPUTER_NO_ACTIVATE: '1', HELM_COMPUTER_NO_WARP: '1', HELM_COMPUTER_PASTEBOARD: env.HELM_COMPUTER_PASTEBOARD }
const helper = spawn(HELPER, [], { env: helperEnv, stdio: ['pipe', 'pipe', 'ignore'] })
const help = lines(helper, 'helper')
await help.until((o) => o.event === 'ready')
let nextId = 1
async function call(cmd, args = {}) {
  const id = nextId++
  helper.stdin.write(`${JSON.stringify({ ...args, id, cmd })}\n`)
  const r = await help.until((o) => o.id === id, 15_000)
  if (!r.ok) throw new Error(`${cmd}: ${JSON.stringify(r).slice(0, 200)}`)
  return r.result
}
// What the user has in front, before any test app exists. The helper is asked now too, so every test app is one it
// only hears about later (it used to keep its first list for good).
const front = frontPid()
const ping = await call('ping')
const v5 = ping.capabilities?.user_input === true
const paintPage = join(root, 'scripts/computer/paint.html')
const fixture = spawn(fixtureBin, [paintPage], { env, stdio: ['pipe', 'pipe', 'ignore'] })
ours.add(fixture)
const fix = lines(fixture, 'fixture')
const send = (t) => fixture.stdin.write(`${t}\n`)
let electron
function cleanup() {
  clearInterval(frontWatch)
  for (const c of [fixture, helper, electron]) {
    try {
      c?.kill('SIGKILL')
    } catch {
      /* gone */
    }
  }
  if (!keep) rmSync(scratch, { recursive: true, force: true })
}
process.on('exit', cleanup)

/** One step with the pointer watched. Runs again if the user moved the user's own mouse meanwhile. */
async function watched(name, run) {
  for (let attempt = 1; ; attempt++) {
    const start = help.seen.length
    fix.clear()
    const marked = fix.until((o) => o.event === 'marked')
    send('mark')
    await marked
    const out = await run()
    await sleep(40)
    send('pointer')
    const p = await fix.until((o) => o.event === 'pointer')
    if (p.moved === 0 || attempt === 3) {
      check(`${name}: pointer never moved`, p.moved === 0 && p.samples > 20, `${p.samples} samples${attempt > 1 ? `, attempt ${attempt}` : ''}`)
      if (v5) check(name + ': no false user input', !help.seen.slice(start).some(o => o.event === 'user_input'))
      return out
    }
    console.log(`      (the pointer moved during "${name}", probably his own hand: running it again)`)
  }
}
async function startElectron(...extra) {
  electron = spawn(join(root, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'), [join(root, 'scripts/computer/pointer-fixture-electron.cjs'), `--user-data-dir=${join(scratch, 'electron' + extra.length)}`, '--no-sandbox', ...extra], { env, stdio: ['ignore', 'pipe', 'ignore'] })
  ours.add(electron)
  electron.on('exit', (code, signal) => process.env.HELM_DEBUG && console.log('      electron ended', code, signal, tookFront))
  const el = lines(electron, 'electron')
  return { ...(await el.until((o) => o.event === 'ready', 20000)), el }
}

/** A paint website that only takes pointer events (job 1708): which box is its paper, and does a stroke leave ink? */
async function drawing(name, app, frame, page) {
  const { paper } = await page.until((o) => o.event === 'paint-ready', 15000)
  if (!(await call('app', { app }).catch(() => null))) throw new Error('the helper does not know the paint app')
  const on = ([x, y]) => [frame[0] + paper[0] + x, frame[1] + paper[1] + y]
  const strokes = { short: [[100, 100], [130, 100]], long: [[50, 50], [550, 60], [540, 450], [60, 440]] }
  for (const [kind, path] of Object.entries(strokes)) {
    const r = await watched(`${name} ${kind} stroke`, async () => {
     for (let n = 1; ; n++) {
      page.clear()
      const out = await call('act', { app, settle_ms: 40, actions: [{ do: 'drag', strokes: [path.map(on)], pen: true }] })
      const hit = await page.until((o) => o.event === 'stroke', 2500).catch(() => null)
      // The user's own hand or keys let go of the stroke. That is right, and not what is tested here.
      if (!out.drag?.interrupted || n === 6) return { out, hit }
      console.log(`      (stopped for his own input during "${name} ${kind}": once more)`)
      await sleep(400)
     }
    })
    const h = r.hit
const near = ([x, y]) => h?.pts.some(([a, b]) => Math.hypot(a - x, b - y) <= 2)
    check(`${name} ${kind} stroke: press, moves spread over time, release, every corner reached`, h?.on === 'paper' && h.end === 'pointerup' && h.moves >= (kind === 'long' ? 30 : 5) && path.slice(1).every(near), h ? { ...h, pts: h.pts.length } : r.out)
    check(`${name} ${kind} stroke: a site that starts on the press gets its line`, h?.easyInk > 50, h?.easyInk)
    // Both browsers ask the whole Mac which button is down, and an event sent to one app does not change that.
    // So a site that wants the button held stays blank here: Helm must see that and use the real pointer (never in a test).
    check(`${name} ${kind} stroke: a site that wants the button held stays blank without the real pointer`, h?.held === 0 && h.ink === 0, h && { held: h.held, ink: h.ink })
  }
  // A whole picture is one action: a toy brick with four studs.
  const rect = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]
  const stud = (x) => Array.from({ length: 13 }, (_, n) => [x + 35 * Math.cos(Math.PI + n * Math.PI / 6), 200 + 12 * Math.sin(Math.PI + n * Math.PI / 6)])
  const brick = [rect(80, 230, 440, 180), ...[0, 1, 2, 3].flatMap((n) => [stud(135 + n * 110), [[100 + n * 110, 200], [100 + n * 110, 230]], [[170 + n * 110, 200], [170 + n * 110, 230]]])]
  const r = await watched(`${name} brick`, async () => {
    for (let n = 1; ; n++) {
      page.clear()
      const out = await call('act', { app, settle_ms: 40, actions: [{ do: 'drag', strokes: brick.map((p) => p.map(on)), pen: true }] })
      await sleep(60)
      if (!out.drag?.interrupted || n === 6) return { out, got: page.seen.filter((o) => o.event === 'stroke') }
      console.log(`      (stopped for his own input during "${name} brick": once more)`)
      await sleep(400)
    }
  })
  check(`${name} brick: ${brick.length} strokes in one action, each pressed and released, under 10 s`, r.got.length === brick.length && r.out.drag.ms < 10000, { strokes: r.got.length, ms: r.out.drag.ms, ink: r.got.at(-1)?.easyInk })
}
const method = (r) => r.clicks?.map((c) => c.method).join(',')
const failed = (r) => r.failed?.error

try {
  const ready = await fix.until((o) => o.event === 'ready')
  const { pid, frames } = ready
  await fix.until((o) => o.event === 'web-ready', 15000)
  const app = String(pid)
  check('the test app never became active', ready.active === false)
  // Never act on an app the helper cannot find: it would report on whatever the user has in front instead.
  const known = await call('app', { app }).catch(() => null)
  check('the helper knows an app that started after it did', known?.pid === pid, known)
  if (known?.pid !== pid) throw new Error('the helper does not know the test app')
  if (v5) check('Accessibility tap for fixture', (await call('control', {app, on:true})).on)
  const at = (f, dx, dy) => ({ x: f[0] + dx, y: f[1] + dy })
  const act = (a) => call('act', { app, settle_ms: 40, actions: [a] })
  const got = async (test, ms = 2000) => fix.until(test, ms).catch(() => null)

  // Its own run: hidden WebKit pages go to sleep when one run gets long.
  if (process.argv.includes('--draw-only')) {
    await drawing('WebKit', app, frames.paint, fix)
    const chromium = await startElectron(`--paint=${paintPage}`)
    await drawing('Chromium', String(chromium.pid), chromium.frame, chromium.el)
    check('no test app was ever the front app', tookFront === null)
    console.log(`${pass}/${pass + failures.length} passed`)
    process.exit(failures.length ? 1 : 0)
  }

  // Their own run too (`--private-only` without the pasting), for the same reason.
  const pictures = v5 && ping.capabilities?.grab && process.argv.some((a) => a === '--paste-only' || a === '--private-only')
  // Before a picture of a window: is there a password field in it? (grab.swift). No picture is taken here.
  if (pictures) for (const [kind, want] of [['none', 'none'], ['field', 'shown'], ['away', 'none'], ['web', 'shown'], ['blank', 'none'], ['page', 'none'], ['crowd', 'shown'], ['mute', 'unknown'], ['frozen', 'unknown'], ['card', 'shown'], ['order', 'none'], ['masked', 'none'], ['field', 'shown'], ['none', 'none']]) {
    fix.clear()
    const there = fix.until((o) => o.event === 'password')
    send('password ' + kind)
    await there
    const r = await call('held', { op: 'private', app, window: 'Controls' })
    check(`password ${kind}: ${want}`, r.secrets === want && r.ms < (kind === 'frozen' ? 2600 : 1700), r)
    if (kind === 'page') console.log('      a page of 800 stories, second look', (await call('held', { op: 'private', app, window: 'Controls' })).ms, 'ms')
    if (kind === 'blank') {
      const again = await call('held', { op: 'private', app, window: 'Controls' })
      check('an empty page is waited for once, not every time', again.secrets === 'none' && again.ms < 150, again)
    }
  }
  if (process.argv.includes('--private-only')) {
    check('no test app was ever the front app', tookFront === null)
    console.log(`${pass}/${pass + failures.length} passed`)
    process.exit(failures.length ? 1 : 0)
  }

  // Pasting a held picture: real AppKit and WebKit editors, a made-up picture, this run's own clipboard. No capture.
  if (pictures) {
    await call('held', { op: 'sample', name: 'weather' })
    const letter = async (kind) => {
      fix.clear()
      const there = fix.until((o) => o.event === 'letter')
      send(`letter ${kind}`)
      await there
      // A web page nobody read yet answers empty first.
      for (let n = 1; ; n++) {
        const { text } = await call('tree', { app, window: 'Letter' })
        if (kind !== 'web' || n === 4) return text
        await sleep(150)
      }
    }
    const idOf = (text, label) => text.split('\n').find((l) => l.includes(label))?.match(/e\d+/)?.[0]
    const clip = async () => {
      fix.clear()
      const said = fix.until((o) => o.event === 'clipboard')
      send('clipboard')
      return said
    }
    const pasteInto = async (kind, label) => {
      const text = await letter(kind)
      const id = label && idOf(text, label)
      if (label && !id) return { error: `no ${label} in ${text.slice(0, 400)}` }
      const r = await call('held', { op: 'paste', name: 'weather', app, ...(id ? { field: id } : {}) }).catch((e) => ({ error: e.message }))
      const keys = fix.seen.filter((o) => o.event === 'key').length
      return { ...r, keys, late: fix.seen.find((o) => o.event === 'pasted'), clip: await clip() }
    }
    const back = (r) => r.clip?.words === 'his own words'
    for (const [kind, label, want, what] of [
      ['body', 'Letter body', true, 'a document takes it between its words'],
      ['tray', 'Chat field', true, 'a chat keeps it above the words'],
      ['web', undefined, true, 'a web editor adds a picture to the page'],
      ['slow', 'Letter body', true, 'an editor that reads the real format a second later still gets the picture'],
      ['manager', 'Letter body', false, 'only a clipboard manager read it: not called done'],
    ]) {
      const r = await pasteInto(kind, label)
      check(`paste ${kind}: ${what}, the user's clipboard is back`, r.pasted === true && r.seen === want && back(r) && (kind !== 'slow' || (r.late?.late === true && r.clip.pictures === 1)), r)
    }
    // "The weather": from a word out to its window, asked the way Helm asks.
    const line = idOf(await letter('tray'), 'Chat field')
    const { chain } = await call('around', { element: line })
    check('around: from the field through its box to the window', chain[0].role === 'AXTextArea' && chain.at(-1).role === 'AXWindow' && chain.length >= 3, chain)
    let p = await pasteInto('deaf', 'Letter body')
    check('paste deaf: an app that takes nothing is told apart, the user\'s clipboard is back', p.pasted === false && p.seen === false && back(p), p)
    p = await pasteInto('subject', 'Letter body')
    check('paste subject: the cursor is in another field than asked, so no key is pressed', /OTHER_FIELD/.test(p.error) && p.keys === 0 && back(p), p)
    p = await pasteInto('search')
    check('paste search: never into a search field', /SECURE_FIELD/.test(p.error) && p.keys === 0 && back(p), p)
  }
  if (process.argv.includes('--paste-only')) {
    const chromium = await startElectron('--letter')
    const there = await call('app', { app: String(chromium.pid) })
    check('the helper knows the Electron app too', there.pid === chromium.pid, there)
    const count = () => call('held', { op: 'count', app: String(chromium.pid) })
    for (let n = 0; n < 3; n++) await call('tree', { app: String(chromium.pid) })
    const before = await count()
    await chromium.el.until((o) => o.event === 'letter-picture', 6000)
    await sleep(300)
    const now = await count()
    check('Chromium: a picture that lands in an editor is seen', now.pictures === before.pictures + 1, { before, now })
    check('no test app was ever the front app', tookFront === null)
    console.log(`${pass}/${pass + failures.length} passed`)
    process.exit(failures.length ? 1 : 0)
  }

  // Compare identical warm clicks with and without settling. Use helper time to exclude the
  // harness, pointer sampling and process scheduling on this side of the pipe.
  async function benchmark(name, target, point, events, event) {
    await watched(name + ' settle', async () => {
      const pairs = []
      for (let i = 0; i < 10; i++) {
        const times = {}
        for (const budget of i % 2 ? [0, 150] : [150, 0]) {
          events.clear()
          const id = nextId
          const out = await call('act', { app: target, recheck_click: true, settle_ms: budget, actions: [{do: 'click', ...point}] })
          if (failed(out) || out.app.pid !== Number(target)) throw new Error(name + ' benchmark missed the app')
          await events.until((o) => o.event === event)
          times[budget] = help.seen.find((o) => o.id === id).ms
        }
        if (i) pairs.push(times[150] - times[0])
      }
      console.log(name, 'median extra settle (ms)', pairs.sort((a,b) => a-b)[4].toFixed(1), pairs.map(n => n.toFixed(1)).join(', '))
    })
  }

  // A stock v4 helper would send a key to the system. Only run keys with
  // v5's NO_ACTIVATE routing or the v4 test build with PID-only key delivery.
  for (const kind of ['key', 'scroll']) {
    if (kind === 'key' && !v5 && !ping.fixture_keys) continue
    for (const notification of ['notify', 'silent']) {
      for (const delay of [60, 100, 140]) {
        const name = `late ${kind} ${notification} ${delay} ms`
        const result = await watched(name, async () => {
          const title = 'Result' + nextId
          await call('tree', { app })
          send(`effect ${kind} ${delay} ${notification} ${title}`)
          await fix.until(o => o.event === 'armed' && o.title === title)
          const action = kind === 'key' ? { do: 'key', keys: 'left' }
            : { do: 'scroll', dy: 3, ...at(frames.canvas, 140, 70) }
          const id = nextId
          const out = await call('act', { app, actions: [action] })
          const effect = await fix.until(o => o.event === 'effect' && o.title === title)
          const after = await call('tree', { app })
          return { title, actualMs: effect.elapsed, helperMs: help.seen.find(o => o.id === id).ms,
            visible: after.text.includes(title), changes: out.changes, failed: failed(out) }
        })
        check(name, !result.failed && result.visible && result.changes.includes(result.title), result)
      }
    }
  }
  send('restore')
  await fix.until(o => o.event === 'restored')

  if (process.argv.includes('--late-only')) {
    check('no test app was ever the front app', tookFront === null)
    console.log(`${pass}/${pass + failures.length} passed`)
    process.exit(failures.length ? 1 : 0)
  }

  // AppKit text: TextEdit's view (NSTextView).
  let r = await watched('text view click', async () => {
    const out = await act({ do: 'click', ...at(frames.text, 200, 60) })
    return { out, hit: await got((o) => o.event === 'text') }
  })
  check('text view: the click landed, by pid', !!r.hit && method(r.out) === 'pid' && !failed(r.out), { caret: r.hit?.caret, method: method(r.out), failed: failed(r.out) })
  check('text view: the caret went to the clicked place', r.hit?.caret > 0, r.hit?.caret)
  r = await watched('text view double click', async () => {
    const out = await act({ do: 'double_click', ...at(frames.text, 120, 30) })
    return { out, hit: await got((o) => o.event === 'text' && o.clicks === 2) }
  })
  check('text view: a double click is a double click', !!r.hit, r.hit)
  r = await watched('text view right click', async () => {
    const out = await act({ do: 'right_click', ...at(frames.text, 120, 30) })
    return { out, hit: await got((o) => o.event === 'text-right') }
  })
  check('text view: a right click arrives', !!r.hit && method(r.out) === 'pid', method(r.out))

  // A plain view that needs a real mouse (a canvas).
  r = await watched('canvas click', async () => {
    const out = await act({ do: 'click', ...at(frames.canvas, 150, 70) })
    return { out, hit: await got((o) => o.event === 'canvas') }
  })
  check('canvas: the click landed at exactly that point', r.hit?.x === 150 && r.hit?.y === 70, r.hit)
  r = await watched('canvas scroll', async () => {
    const out = await act({ do: 'scroll', dy: 4, ...at(frames.canvas, 150, 70) })
    return { out, hit: await got((o) => o.event === 'canvas-scroll') }
  })
  check('canvas: a scroll arrives', !!r.hit && method(r.out) === 'pid', r.hit)

  // WebKit: Safari's engine.
  r = await watched('WebKit click', async () => {
    const out = await act({ do: 'click', ...at(frames.web, 90, 50) })
    return { out, hit: await got((o) => o.event === 'web', 3000) }
  })
  check('WebKit: mousedown at the right place in the page', r.hit?.x === 90 && r.hit?.y === 50 && r.hit?.detail === 1, r.hit)
  r = await watched('WebKit double click', async () => {
    const out = await act({ do: 'double_click', ...at(frames.web, 90, 50) })
    return { out, hit: await got((o) => o.event === 'web' && o.detail === 2, 3000) }
  })
  check('WebKit: a double click arrives as one', !!r.hit, r.hit)

  await benchmark('AppKit', app, at(frames.canvas, 140, 70), fix, 'canvas')
  await benchmark('WebKit', app, at(frames.web, 90, 50), fix, 'web')

  // Controls that accessibility can do alone.
  const tree = await call('tree', { app, window: 'Controls' })
  const text = tree.text ?? ''
  const id = (re) => re.exec(text)?.[1]
  const button = id(/\[?(e\d+)\]?[^\n]*Press me/)
  const slider = id(/\[?(e\d+)\]?[^\n]*(?:slider|Slider)/)
  const field = id(/\[?(e\d+)\]?[^\n]*(?:text field|TextField|A field)/)
  const row = id(/\[?(e\d+)\]?[^\n]*Row 1/)
  check('the tree finds the controls', !!(button && slider && field && row), { button, slider, field, row, sample: button ? undefined : text.slice(0, 300) })
  if (button) {
    r = await watched('button', async () => {
      const out = await act({ do: 'click', id: button })
      return { out, hit: await got((o) => o.event === 'button') }
    })
    check('button: pressed through accessibility', !!r.hit && method(r.out) === 'ax', method(r.out))
  }
  if (slider) {
    r = await watched('slider', async () => {
      const out = await act({ do: 'scroll', dy: -2, id: slider })
      return { out, hit: await got((o) => o.event === 'slider' && o.value > 50) }
    })
    check('slider: moved through accessibility', !!r.hit && method(r.out) === 'ax', { method: method(r.out), hit: r.hit })
  }
  if (field) {
    r = await watched('text field', async () => act({ do: 'click', id: field }))
    check('text field: a click focuses it through accessibility and submits nothing', method(r) === 'ax', method(r))
  }
  if (row) {
    r = await watched('table row', async () => {
      const out = await act({ do: 'click', id: row })
      return { out, hit: await got((o) => o.event === 'row', 1500) }
    })
    check('table row: a click selects it', !!r.hit && !failed(r.out), { method: method(r.out), hit: r.hit, failed: failed(r.out) })
  }

  // A Chrome tab in small: its window can have the keyboard but does not, and its view takes no "first clicks".
  r = await watched('first-click refuser', async () => {
    const out = await act({ do: 'click', ...at(frames.refuser, 120, 60) })
    return { out, hit: await got((o) => o.event === 'refuser', 600) }
  })
  check('a view that takes no first clicks, in a window without the keyboard: the app drops the click', !r.hit && method(r.out) === 'pid', { hit: r.hit, method: method(r.out) })
  check('...and the helper says that window did not have the keyboard (Tinihero reads this before it trusts the click)', r.out.clicks?.[0]?.key === false, r.out.clicks)

  // The last resort cannot run here.
  r = await watched('real_mouse refused', async () => act({ do: 'click', real_mouse: true, ...at(frames.canvas, 10, 10) }))
  check('real_mouse is refused under test, so a test can never move the user\'s pointer', /switched off/.test(failed(r) ?? ''), failed(r))

  if (v5) {
    await watched('directed typing and key', async () => {
      const typed = await call('act', {app, actions: [{do:'type', text:'ab'}, {do:'key', keys:'left'}]})
      await got(o => o.event === 'key')
      check('three keys reached only the private process', typed.done === 2 && fix.seen.filter(o => o.event === 'key').length === 3)
    })
    const watch = await call('watch', {app, on:true})
    check('AX observer installed', watch.observer)
    const waiting = call('act', {app, actions: [{do:'wait_for', label:'Never occurs', timeout_ms:1000}]})
    send('busy')
    await sleep(700)
    send('still')
    const ticks = (await fix.until(o => o.event === 'ticks')).count
    await waiting
    await call('watch', {app, on:false})
    const deltas = help.seen.filter(o => o.event === 'changes')
    check('live changes during wait_for, bounded under load', ticks > 40 && deltas.length >= 2 && deltas.length < 20 &&
      deltas.every((o,i) => o.app.pid === pid && o.changes.includes('Counter') && Buffer.byteLength(o.changes) <= 2048 &&
      (!i || o.time_ms - deltas[i-1].time_ms >= 49.9)), {ticks, events:deltas.length})
    send('input')
    const sent = await fix.until(o => o.event === 'input')
    const input = await help.until(o => o.event === 'user_input', 1000).catch(() => null)
    check('other process key received within 50 ms', input?.kind === 'key' && input.app.pid === pid && input.time_ms - sent.time_ms < 50, input && {ms:input.time_ms-sent.time_ms, kind:input.kind})
    check('control off', !(await call('control', {on:false})).on)
    send('busy')
    send('input')
    await sleep(300)
    send('still')
    check('off means no more input or changes', help.seen.filter(o => o.event === 'user_input').length === 1 && help.seen.filter(o => o.event === 'changes').length === deltas.length)
  }
  // Chromium: Chrome, Discord, every Electron app.
  const er = await startElectron()
  const el = er.el
  const knownEl = await call('app', { app: String(er.pid) }).catch(() => null)
  check('the helper knows the Electron app too', knownEl?.pid === er.pid, knownEl)
  if (knownEl?.pid !== er.pid) throw new Error('the helper does not know the Electron test app')
  if (v5) check('Accessibility tap for Electron', (await call('control', {app:String(er.pid), on:true})).on)
  r = await watched('Electron click', async () => {
    el.clear()
    const out = await call('act', { app: String(er.pid), settle_ms: 40, actions: [{ do: 'click', x: er.frame[0] + 120, y: er.frame[1] + 60 }] })
    const hit = await el.until((o) => o.event === 'electron', 3000).catch(() => null)
    return { out, hit, click: await el.until((o) => o.event === 'electron-click', 1500).catch(() => null) }
  })
  check('Electron: mousedown at the right place in the page', r.hit?.x === 120 && r.hit?.y === 60, { hit: r.hit, method: method(r.out), failed: failed(r.out) })
  check('Electron: and it is a whole click (down, up, click), not just a press', r.click?.x === 120 && r.click?.y === 60, r.click)
  r = await watched('Electron scroll', async () => {
    el.clear()
    const out = await call('act', { app: String(er.pid), settle_ms: 40, actions: [{ do: 'scroll', dy: 3, x: er.frame[0] + 120, y: er.frame[1] + 60 }] })
    return { out, hit: await el.until((o) => o.event === 'electron-wheel', 2000).catch(() => null) }
  })
  check('Electron: a scroll reaches the page', !!r.hit, { hit: r.hit, method: method(r.out) })

  await benchmark('Electron', String(er.pid), at(er.frame, 120, 60), el, 'electron-click')
  const after = frontPid()
  check('no test app was ever the front app (asked from the system, 12 times a second)', tookFront === null, tookFront ?? undefined)
  // The user may switch apps themselves while this runs: that is the user's, not a failure.
  if (after !== front) console.log('      (the front app changed during the run, and not to a test app: his own doing)')
  const says = (await call('resolve', { targets: [] })).frontmost
  check('the helper agrees with the system about the front app', says.pid === after, { helper: says.pid, system: after })
} catch (err) {
  check('the run finished', false, String(err?.message ?? err))
}
console.log(`${pass}/${pass + failures.length} passed`)
process.exitCode = failures.length ? 1 : 0
setTimeout(() => process.exit(), 50)
