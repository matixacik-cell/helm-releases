#!/usr/bin/env node
/**
 * Never type over the wrong text: the REAL helper fills the empty answers of a made-up form by position, as a model does
 * from a picture, while the page moves after the first click. Private test apps only, parked outside all displays, never
 * the front app. A heading that changed is damage: the bar is none, in every run.
 *
 *   node scripts/e2e-typing.mjs [--helper=<a helper binary instead of the committed app>] [--only=boxes,doc,web] [--moves=0,10] [--show]
 *     [--slot=1] (another run beside this one)  [--times=20] (only how long five clicks and five answers take)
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
const HELPER = option('helper') || join(root, 'build/computer/Tinihero Computer.app/Contents/MacOS/tinihero-computer')
const scratch = mkdtempSync(join(tmpdir(), 'helm-e2e-typing-'))
const env = { ...process.env, HELM_USER_DATA: join(scratch, 'profile') }
guardRun(env, { scratch })
const kids = new Set(), ours = new Set()
process.on('exit', () => { for (const k of kids) k.kill('SIGKILL'); rmSync(scratch, { recursive: true, force: true }) })
setTimeout(() => { console.log('FAIL the run took too long'); process.exit(1) }, 110_000).unref()
const front = () => { try { return Number(/pid\s*=\s*"?(\d+)/.exec(execFileSync('/usr/bin/lsappinfo', ['info', '-only', 'pid', execFileSync('/usr/bin/lsappinfo', ['front'], { encoding: 'utf8' }).trim()], { encoding: 'utf8' }))?.[1] ?? 0) } catch { return 0 } }
setInterval(() => { if (ours.has(front())) { console.log('FAIL a test app became the front app'); process.exit(1) } }, 500).unref()

function start(cmd, args, opts) {
  const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'ignore'], ...opts })
  kids.add(child)
  const seen = [], waiting = new Set()
  createInterface({ input: child.stdout }).on('line', (l) => {
    let o; try { o = JSON.parse(l) } catch { return }
    const w = [...waiting].find((x) => x.test(o))
    if (w) { waiting.delete(w); w.done(o) } else seen.push(o)
  })
  const until = (test, ms = 9000) => new Promise((done, no) => {
    const i = seen.findIndex(test)
    if (i >= 0) return done(seen.splice(i, 1)[0])
    const t = setTimeout(() => no(new Error('timed out')), ms)
    waiting.add({ test, done: (o) => { clearTimeout(t); done(o) } })
  })
  return { child, until, send: (o) => child.stdin.write((typeof o === 'string' ? o : JSON.stringify(o)) + '\n') }
}
const bin = join(scratch, 'fixture')
execFileSync('swiftc', ['-O', '-framework', 'AppKit', '-framework', 'WebKit', join(root, 'scripts/computer/typing-fixture.swift'), '-o', bin], { env: { ...env, CLANG_MODULE_CACHE_PATH: join(scratch, 'cache') }, timeout: 90_000 })
const helper = start(HELPER, [], { env: { PATH: '/usr/bin:/bin', HOME: env.HOME, CFFIXED_USER_HOME: env.HOME, HELM_COMPUTER_NO_DISCLAIM: '1', HELM_COMPUTER_NO_ACTIVATE: '1', HELM_COMPUTER_NO_WARP: '1' } })
await helper.until((o) => o.event === 'ready')
let id = 0
const call = async (cmd, args = {}) => {
  const n = ++id
  helper.send({ id: n, cmd, ...args })
  const r = await helper.until((o) => o.id === n, 15_000)
  if (!r.ok) throw Error(r.error)
  return r.result
}
let failed = 0
const check = (ok, what, more = '') => { if (!ok) failed++; console.log((ok ? 'ok   ' : 'FAIL ') + what + (more ? '  ' + more : '')) }
const words = ['For two schools', 'Show the timetable', 'In the spring', 'Nine hundred', 'The head teacher']
const names = ['Who is the project for?', 'What should it do first?', 'When is it finished?', 'What may it cost?', 'Who signs it off?']
// As Helm runs a batch: the spots first, then a call for each text typed.
async function run(f, actions, more = {}) {
  const { batch } = await call('spots', { points: actions.filter((a) => a.x !== undefined).map(({ x, y }) => ({ x, y })) }).catch(() => ({}))
  const out = { done: 0, clicks: [] }
  for (let i = 0; i < actions.length;) {
    let end = i + 1
    while (end < actions.length && actions[end - 1].do !== 'type') end++
    const r = await call('act', { app: f.pid, batch, actions: actions.slice(i, end), ...(end < actions.length && { settle_ms: 30 }), ...more })
    out.done += r.done; out.clicks.push(...r.clicks ?? []); out.changes = r.changes
    if (r.typed) out.typed = [...out.typed ?? [], ...r.typed]
    if (r.failed) { out.failed = { ...r.failed, index: i + r.failed.index }; break }
    i = end
  }
  return out
}
const total = { runs: 0, damaged: 0, misplaced: 0, filled: 0 }, times = []

async function form(mode, shift) {
  const app = start(bin, [mode, String(shift), String(Number(option('slot') ?? 0) * 3 + ['boxes', 'doc', 'web'].indexOf(mode))], { env })
  const { pid, spots } = await app.until((o) => o.event === 'ready')
  ours.add(pid)
  const state = async () => {
    app.send('state')
    const s = await app.until((o) => o.event === 'state')
    if (s.text === undefined) return s
    // One document: what stands between two headings is the answer.
    const lines = s.text.split('\n').filter((l) => l.trim())
    return { log: s.log, text: s.text, headings: names.map((n) => lines.includes(n) ? n : ''), answers: names.map((n) => { const i = lines.indexOf(n); return i >= 0 && !names.includes(lines[i + 1]) ? lines[i + 1] ?? '' : '' }) }
  }
  return { app, pid: String(pid), spots, state, close: () => app.child.kill('SIGKILL') }
}

// A page only wakes its text up once it is asked for it.
const awake = async (f) => { for (let i = 0; i < 25 && !JSON.stringify(await call('tree', { app: f.pid })).includes(names[4]); i++) await new Promise((done) => setTimeout(done, 60)) }
const modes = (option('only') ?? 'boxes,doc,web,rows').split(',')
if (option('times')) {
  for (const mode of modes.filter((m) => m !== 'rows')) {
    const ms = []
    for (let i = 0; i < Number(option('times')); i++) {
      const f = await form(mode, 0)
      await awake(f)
      const t = performance.now()
      await run(f, f.spots.flatMap(([x, y], n) => [{ do: 'click', x, y }, { do: 'type', text: words[n] }]), { settle_ms: 0 })
      ms.push(performance.now() - t)
      f.close()
    }
    ms.sort((a, b) => a - b)
    console.log(mode, 'p50', Math.round(ms[ms.length >> 1]), 'p90', Math.round(ms[Math.floor(ms.length * 0.9)]), 'ms')
  }
  process.exit(0)
}

for (const mode of modes.filter((m) => m !== 'rows')) for (const shift of (option('moves') ?? '0,10,40,200,-40').split(',').map(Number)) {
  const f = await form(mode, shift)
  try {
    await awake(f)
    const points = f.spots.map(([x, y]) => ({ x, y }))
    const actions = points.flatMap((p, i) => [{ do: 'click', ...p }, { do: 'type', text: words[i] }])
    const t = performance.now()
    const r = await run(f, actions)
    times.push(Math.round(performance.now() - t))
    await new Promise((done) => setTimeout(done, 120))
    const s = await f.state()
    if (process.argv.includes('--show')) console.log(JSON.stringify({ spots: f.spots, clicks: r.clicks, notes: r.notes, changes: r.changes, state: s }))
    const lost = names.filter((n, i) => s.headings[i]?.trim() !== n), right = words.filter((w, i) => s.answers[i]?.trim() === w).length
    const wrong = s.answers.filter((a, i) => a?.trim() && a.trim() !== words[i]).length
    total.runs++; total.damaged += lost.length; total.misplaced += wrong; total.filled += right
    check(!lost.length && !wrong && (shift || right === 5), `${mode}, moved ${shift}: no heading changed, nothing in a wrong box`, `${right} of 5 answers in place, ${times.at(-1)} ms${r.failed ? ', stopped at step ' + (r.failed.index + 1) + ': ' + r.failed.error.slice(0, 110) + (r.failed.there ? ' (' + r.failed.there + ')' : '') : ''}${lost.length ? ', now: ' + JSON.stringify(s.headings) : ''}`)
  } finally { f.close() }
}
// What a step says it replaces, what it does not say, and an app that corrects words by itself.
if (modes.includes('rows')) {
  const row = async (mode, what, actions, ok, before) => {
    const f = await form(mode, 0)
    try {
      await awake(f)
      before?.(f)
      await new Promise((done) => setTimeout(done, 40))
      const r = await run(f, actions(f.spots.map(([x, y]) => ({ x, y }))))
      await new Promise((done) => setTimeout(done, 80))
      const s = await f.state()
      check(ok(s, r), what, JSON.stringify({ failed: r.failed, typed: r.typed }))
    } finally { f.close() }
  }
  const up = ({ x, y }) => ({ x, y: y - 40 }), kept = (s) => names.every((n, i) => s.headings[i] === n)
  for (const mode of ['boxes', 'web']) {
    await row(mode, `${mode}: a click on a heading, then typing, stops before the first key and says what is there`, (p) => [{ do: 'click', ...up(p[1]) }, { do: 'type', text: 'Oops' }], (s, r) => kept(s) && r.failed?.error === 'TEXT_SELECTED' && r.failed.there === names[1])
    await row(mode, `${mode}: a heading, select all, delete`, (p) => [{ do: 'click', ...up(p[1]) }, { do: 'key', keys: 'cmd+a' }, { do: 'key', keys: 'delete' }], (s, r) => kept(s) && r.failed?.error === 'TEXT_SELECTED')
    await row(mode, `${mode}: a step that names what it replaces goes through`, (p) => [{ do: 'click', ...up(p[1]) }, { do: 'type', text: 'A new question', replaces: names[1] }], (s, r) => !r.failed && s.headings[1] === 'A new question')
    await row(mode, `${mode}: a step that names something else stops`, (p) => [{ do: 'click', ...up(p[1]) }, { do: 'type', text: 'Oops', replaces: names[2] }], (s, r) => kept(s) && r.failed?.error === 'NOT_THERE')
    await row(mode, `${mode}: two texts after one click are one text`, (p) => [{ do: 'click', ...p[0] }, { do: 'type', text: 'For two' }, { do: 'type', text: ' schools' }], (s, r) => !r.failed && s.answers[0] === words[0])
  }
  await row('doc', 'document: typing after words it names, without a click', () => [{ do: 'type', text: words[1], after: names[1] + '\n' }], (s, r) => !r.failed && kept(s) && s.answers[1] === words[1])
  await row('doc', 'document: one word of a line is replaced, the rest stays', () => [{ do: 'type', text: 'written', replaces: 'finished' }], (s, r) => !r.failed && s.text.includes('When is it written?') && s.text.includes(names[3]))
  await row('doc', 'document: a click into a heading is not a place to type', (p) => [{ do: 'click', x: p[1].x - 120, y: p[1].y - 21 }, { do: 'type', text: 'Oops' }], (s, r) => kept(s) && r.failed?.error === 'TEXT_ON_LINE' && r.failed.there === names[1])
  await row('doc', 'document: behind the words of a line', (p) => [{ do: 'click', x: p[1].x - 120, y: p[1].y - 21 }, { do: 'type', text: ' Soon', after: names[1] }], (s, r) => !r.failed && s.text.includes(names[1] + ' Soon\n'))
  await row('boxes', 'a grey hint in an empty box is no text', (p) => [{ do: 'click', ...p[0] }, { do: 'type', text: words[0] }], (s, r) => !r.failed && s.answers[0] === words[0], (f) => f.app.send('hint'))
  await row('boxes', 'an app that corrects a word: put right', (p) => [{ do: 'click', ...p[0] }, { do: 'type', text: 'The helm of it' }], (s, r) => !r.failed && s.answers[0] === 'The helm of it', (f) => f.app.send('correct helm helmet'))
}
console.log(JSON.stringify(total))
console.log(failed ? failed + ' failed' : 'All good.')
process.exit(failed ? 1 : 0)
