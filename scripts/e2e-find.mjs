#!/usr/bin/env node
/**
 * Finding things in a whole window with the REAL helper (`outline`, `reveal`), against private test apps only: a native
 * settings page, a long list, an editor, a WebKit page, a Chromium page and a page of 20,000 elements. Every window is
 * parked outside all displays and never becomes the front app (one that does is killed and the run fails). No app of the
 * owner's is read. Checks that the thing is listed although it is scrolled away, that it ends up in view, that nothing was
 * pressed, and how long the app itself was held up. Then its other sections, menus, settings and search: opened, and back.
 *
 *   node scripts/e2e-find.mjs [--helper=<a helper binary instead of the committed app>] [--only=table,big,sidebar]
 */
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { guardRun } from './lib/safe-run.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
if (process.platform !== 'darwin') process.exit(0)
const option = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-find-'))
const env = { ...process.env, HELM_USER_DATA: join(scratch, 'profile') }
guardRun(env, { scratch })
env.CFFIXED_USER_HOME = env.HOME
const HELPER = option('helper') || join(root, 'build/computer/Tinihero Computer.app/Contents/MacOS/tinihero-computer')
const children = new Set()
let failed = 0
const check = (name, ok, detail) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail === undefined ? '' : `  ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`); if (!ok) failed++ }
process.on('exit', () => { for (const c of children) c.kill('SIGKILL'); rmSync(scratch, { recursive: true, force: true }) })
setTimeout(() => { console.log('FAIL took too long'); process.exit(1) }, 110_000).unref()

function start(cmd, args, options) {
  const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'ignore'], ...options })
  children.add(child)
  const seen = [], waiting = new Set()
  createInterface({ input: child.stdout }).on('line', (l) => {
    let o
    try { o = JSON.parse(l) } catch { return }
    seen.push(o)
    for (const w of waiting) if (w.test(o)) { waiting.delete(w); w.done(o) }
  })
  return { child, seen, until: (test, ms = 15_000) => new Promise((done, no) => {
    const hit = seen.find(test)
    if (hit) return done(hit)
    const w = { test, done }
    waiting.add(w)
    setTimeout(() => { if (waiting.delete(w)) no(new Error('timed out')) }, ms).unref()
  }) }
}
const ours = new Set()
setInterval(() => {
  try {
    const asn = execFileSync('/usr/bin/lsappinfo', ['front'], { encoding: 'utf8' }).trim()
    const pid = Number(/pid\s*=\s*"?(\d+)/.exec(execFileSync('/usr/bin/lsappinfo', ['info', '-only', 'pid', asn], { encoding: 'utf8' }))?.[1])
    if (ours.has(pid)) { check('no test app ever becomes the front app', false); process.exit(1) }
  } catch { /* no answer this time */ }
}, 150).unref()

const fixture = join(scratch, 'fixture')
execFileSync('xcrun', ['swiftc', '-O', join(root, 'scripts/computer/find-fixture.swift'), '-o', fixture], { env: { ...env, CLANG_MODULE_CACHE_PATH: join(scratch, 'cache') }, stdio: 'inherit' })
const helper = start(HELPER, [], { env: { PATH: '/usr/bin:/bin', HOME: env.HOME, CFFIXED_USER_HOME: env.HOME, HELM_COMPUTER_NO_DISCLAIM: '1', HELM_COMPUTER_NO_ACTIVATE: '1', HELM_COMPUTER_NO_WARP: '1' } })
const hello = await helper.until((o) => o.event === 'ready')
check('the helper offers find', hello.capabilities?.find === true, hello.version)
let id = 0
async function call(cmd, args) {
  const n = ++id, t = performance.now()
  helper.child.stdin.write(`${JSON.stringify({ id: n, cmd, ...args })}\n`)
  const r = await helper.until((o) => o.id === n)
  if (!r.ok) throw Error(`${cmd}: ${r.error}`)
  return { ...r.result, took: Math.round(performance.now() - t) }
}
const electron = join(root, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
const web = (n) => [electron, [join(root, 'scripts/computer/find-fixture-electron.cjs'), `--rows=${n}`, `--user-data-dir=${join(scratch, 'e' + n)}`, '--no-sandbox']]
const cases = {
  settings: [[fixture, ['settings']], 'Dictate anywhere'],
  table: [[fixture, ['table']], 'Budget_2026.xlsx'],
  text: [[fixture, ['text']], 'The night the lamp room burned'],
  webkit: [[fixture, ['web']], 'Withdrawal from the contract'],
  signin: [[fixture, ['signin']], 'Withdrawal from the contract'],
  chromium: [web(600), 'Dictate anywhere'],
  big: [web(10_000), 'Dictate anywhere'],
  biglist: [[fixture, ['table', '6000']], 'Budget_2026.xlsx']
}
for (const [name, [[cmd, args], want]] of Object.entries(cases)) {
  if (option('only') && !option('only').split(',').includes(name)) continue
  const t = start(cmd, args, { env })
  ours.add(t.child.pid)
  try {
    const { pid } = await t.until((o) => o.event === 'ready', 25_000)
    if (name === 'big') check('big: first read, right after its page text was switched on', true, (({ took, rows, elements }) => ({ ms: took, rows: rows.length, elements }))(await call('outline', { app: String(pid) })))
    if (name.startsWith('big') || name === 'chromium') { t.child.stdin.write('stall\n'); await t.until((o) => o.event === 'stall'); t.seen.length = 0 }
    let all = await call('outline', { app: String(pid) })
    // A page this long is still being handed over by Chromium for the first reads. Later ones get all of it.
    for (let i = 0; name === 'big' && all.cut && i < 3; i++) all = await call('outline', { app: String(pid), ms: 5000 })
    const n = all.rows.findIndex((r) => r[1].includes(want))
    check(`${name}: ${name === 'biglist' ? 'too long to read whole, and it says so' : 'listed'}`, name === 'biglist' ? all.cut : n >= 0, { ms: all.took, rows: all.rows.length, elements: all.elements, cut: all.cut, shown: all.rows.filter((r) => r[3]).length })
    check(`${name}: ${name === 'signin' ? 'tells of the password field far out of view' : 'no password field'}`, !!all.secret === (name === 'signin'))
    t.child.stdin.write('stall\n')
    const stall = await t.until((o) => o.event === 'stall')
    check(`${name}: the app was never held up for 100 ms`, stall.ms < 100, Math.round(stall.ms) + ' ms')
    if (name === 'biglist') { t.child.kill('SIGKILL'); continue }
    if (n >= 0) check(`${name}: it was scrolled away`, all.rows[n][3] === 0)
    if (n < 0) { console.log(JSON.stringify(all.rows.slice(0, 12))); continue }
    const r = await call('reveal', { app: String(pid), stamp: all.stamp, n })
    check(`${name}: brought into view`, r.shown, { how: r.how, ms: r.took, frame: r.frame })
    const again = await call('outline', { app: String(pid), ms: 5000 })
    check(`${name}: a new read finds it in view`, again.rows.some((row) => row[1].includes(want) && row[3] === 1))
    if (name !== 'text' && name !== 'big') {
      const after = await call('tree', { app: String(pid), max_nodes: 1500 })
      check(`${name}: a normal read has it under the same id`, after.text.split('\n').some((l) => l.includes(want) && l.trim().startsWith(`${r.id} `)), r.id)
    }
    await new Promise((done) => setTimeout(done, 60))
    check(`${name}: nothing was pressed or selected`, !t.seen.some((o) => o.event === 'pressed'))
  } catch (e) { check(`${name}: ran`, false, e.message) }
  t.child.kill('SIGKILL')
}
// The other sections of a window: what leads there is recognised, opening one is all that happens, and it is waited for.
const four = ['General', 'Sounds', 'Hands-free', 'Data']
const parts = {
  sidebar: { kind: 'sidebar', places: four, at: 'General', to: 'Hands-free', want: 'Dictate anywhere' },
  tabs: { kind: 'tab', places: four, at: 'General', to: 'Hands-free', want: 'Dictate anywhere' },
  toolbar: { kind: 'tab', places: four, at: 'General', to: 'Hands-free', want: 'Dictate anywhere' },
  site: { kind: 'link', places: ['Overview', 'Payments', 'Safety'], at: 'Overview', to: 'Safety', want: 'Two-factor authentication' },
  app: { places: [] }
}
for (const [name, part] of Object.entries(parts)) {
  if (option('only') && !option('only').split(',').includes(name)) continue
  const t = start(fixture, [name], { env })
  ours.add(t.child.pid)
  try {
    const { pid } = await t.until((o) => o.event === 'ready')
    const on = { app: String(pid) }
    const first = await call('outline', { ...on, menus: name === 'app' })
    check(`${name}: its sections, and nothing that does something`, JSON.stringify(first.places.map((p) => p.label)) === JSON.stringify(part.places) && first.places.every((p) => p.kind === part.kind), first.places.map((p) => `${p.label}${p.selected ? '*' : ''}`).join(', '))
    if (part.to) {
      check(`${name}: knows which one is open`, first.places.filter((p) => p.selected).map((p) => p.label).join() === part.at)
      const go = await call('go', { ...on, stamp: first.stamp, place: part.places.indexOf(part.to) })
      const there = await call('outline', on)
      const n = there.rows.findIndex((r) => r[1] === part.want)
      check(`${name}: opens ${part.to} and waits for it`, go.moved && !go.asks && n >= 0, { ms: go.took, read: there.took })
      check(`${name}: the open one changed`, there.places.filter((p) => p.selected).map((p) => p.label).join() === part.to)
      if (n >= 0) check(`${name}: shows ${part.want}`, (await call('reveal', { ...on, stamp: there.stamp, n })).shown)
      const old = await call('go', { ...on, stamp: first.stamp, place: 0 }).then(() => 'opened', (e) => e.message)
      check(`${name}: an old list opens nothing`, /read again/.test(old))
      const back = await call('go', { ...on, stamp: there.stamp, place: part.places.indexOf(part.at) })
      check(`${name}: and back`, back.moved, { ms: back.took })
    } else {
      const menus = first.rows.filter((r) => r[0] === 'menu').map((r) => r[1])
      check('app: its menu commands without opening a menu, never its windows', menus.includes('Insert > Table of Contents') && !menus.some((m) => m.includes('letter')), menus.join(', '))
      check('app: has a search field of its own', first.search === true)
      const look = await call('appSearch', { ...on, text: 'loan' })
      const hit = await call('outline', on)
      check('app: its search finds', look.changed && hit.rows.some((r) => r[1] === 'Bank, your loan') && !hit.search, { ms: look.took })
      await call('appSearch', { ...on, text: '' })
      check('app: the search is empty again', (await call('outline', on)).rows.some((r) => r[1] === 'Everything'))
      const open = await call('appSettings', on)
      const prefs = await call('outline', on)
      check('app: opens its settings', open.opened && prefs.window === 'Settings' && prefs.places.length === 4, { ms: open.took })
      check('app: and closes them', (await call('appSettings', { ...on, close: true })).closed && !!await t.until((o) => o.event === 'closed', 3000))
    }
    await new Promise((done) => setTimeout(done, 60))
    check(`${name}: nothing else was pressed`, !t.seen.some((o) => o.event === 'pressed'), t.seen.filter((o) => o.event === 'pressed').map((o) => o.what).join())
  } catch (e) { check(`${name}: ran`, false, e.message) }
  t.child.kill('SIGKILL')
}
if (!option('only') || option('only').split(',').includes('system')) {
  const { panels, took } = await call('panels', {})
  check('system: the parts of System Settings with the names macOS searches by, nothing opened', panels.length > 30 && panels.some((p) => p.rows.some((r) => r[0].startsWith('Night Shift'))), { ms: took, parts: panels.length, names: panels.reduce((n, p) => n + p.rows.length, 0) })
}
console.log(failed ? `${failed} failed` : 'All good.')
process.exit(failed ? 1 : 0)
