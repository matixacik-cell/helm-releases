/**
 * Round trips and seconds per turn, on scripted turns with the habits of the user's model: a fixed wait after Return,
 * then a tree to read the page. A model round trip counts as 4.5 s (the user's turns: 4 to 5 s), the steps are timed
 * for real on the simulated Mac. HELM_TRIPS_TABLE=1 prints the table. HELM_LOOKS_SERVICE=<path> runs the same turns
 * on another checkout's service.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterAll, describe, expect, it } from 'vitest'
import type { ComputerAction } from '@shared/computer'
import { FakeComputer } from '../../../scripts/lib/fake-computer.mjs'
import { InProcessHelper } from './helper'
import { opensPage, pageOf, pageReady } from './page-ready'
import type { ComputerService as Service } from './service'

const { ComputerService } = await import(process.env.HELM_LOOKS_SERVICE ?? './service') as typeof import('./service')
const TRIP_S = 4.5
const dir = mkdtempSync(join(tmpdir(), 'helm-trips-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

type El = { id: string; role: string; label?: string; value?: string; children?: El[]; [k: string]: unknown }
let n = 7000
const el = (role: string, label?: string, more: Partial<El> = {}): El => ({ id: 'e' + n++, role, label, ...more })
const texts = (...all: string[]) => all.map(t => el('AXStaticText', t))
type Stage = { ms: number; title?: string; page: El[] }

/** Chrome on a simulated Mac. A site is what it shows, and when, after Return. */
function chrome(sites: Record<string, Stage[]>) {
  const fake = new FakeComputer({ live: true })
  const app = fake.apps.find(a => a.name === 'Google Chrome') as unknown as { window: string; address: El; root: { children: El[] } }
  const show = (children: El[], title = app.window) => {
    app.window = title
    app.root.children = [app.root.children[0]!, el('AXWebArea', title, { children })]
  }
  show(texts('Start page'), 'New Tab')
  let loaded: Promise<unknown> = Promise.resolve()
  const inner = fake.one.bind(fake)
  fake.one = async (a: ComputerAction, ...rest: unknown[]) => {
    if (a.do !== 'key' || a.keys !== 'return') return inner(a, ...rest as [never, never, never])
    const stages = sites[app.address.value ?? ''] ?? []
    loaded = Promise.all(stages.map(async s => { await sleep(s.ms); show(s.page, s.title) }))
    return null
  }
  const service: Service = new ComputerService({
    helper: new InProcessHelper(fake), enabled: () => true, accessOf: () => 'full', unavailable: () => null,
    emit: () => {}, shotsDir: dir, self: { pid: 999_999, bundleIds: ['com.matixacik.helm'] }, lingerMs: 5, holdMs: 5
  })
  return { fake, app, show, service, loaded: () => loaded }
}

const visit = (address: string, ...more: object[]) => ({ action: 'act', app: 'Google Chrome', actions: [{ do: 'key', keys: 'cmd+l' }, { do: 'type', text: address }, { do: 'key', keys: 'return' }, ...more] })
const wait = (ms: number) => ({ do: 'wait', ms })
const tree = { action: 'tree', app: 'Google Chrome' }

type Mac = ReturnType<typeof chrome>
function model(mac: Mac) {
  const seen = { trips: 0, steps: 0, failed: 0 }
  const go = async (call: object) => {
    // While the model thinks, the page goes on loading.
    if (seen.trips++) await mac.loaded()
    const from = performance.now()
    const r = await mac.service.run('c', 'claude', call)
    seen.steps += (performance.now() - from) / 1000
    if (r.isError) seen.failed++
    return r.text
  }
  /** It needs these words: from the answer it has, else it reads the window. */
  const reads = async (got: string, words: string) => got.includes(words) || (await go(tree)).includes(words)
  return { seen, go, reads }
}
type M = ReturnType<typeof model>

const rows: [string, { trips: number; steps: number }, () => Mac, (m: M, mac: Mac) => Promise<boolean>][] = [
  ['open a page, wait 5 s, read it', { trips: 1, steps: 2.6 }, () => chrome({ 'a.example': [{ ms: 900, title: 'A', page: texts('Lamps from 49') }] }),
    async m => m.reads(await m.go(visit('a.example', wait(5000))), 'Lamps from 49')],
  ['open a page without a wait, read it', { trips: 1, steps: 2.6 }, () => chrome({ 'a.example': [{ ms: 900, title: 'A', page: texts('Lamps from 49') }] }),
    async m => m.reads(await m.go(visit('a.example')), 'Lamps from 49')],
  ['compare three shops (waits 4, 5 and 9 s)', { trips: 3, steps: 7 }, () => chrome(Object.fromEntries(['a', 'b', 'c'].map((s, i) => [s + '.example', [{ ms: 400 + i * 300, title: 'Shop ' + s, page: texts('Price ' + i) }]]))),
    async m => {
      for (const [i, s] of ['a', 'b', 'c'].entries()) if (!await m.reads(await m.go(visit(s + '.example', wait([4000, 5000, 9000][i]!))), 'Price ' + i)) return false
      return true
    }],
  ['a page that shows Loading… first', { trips: 1, steps: 3.2 }, () => chrome({ 'a.example': [{ ms: 200, title: 'A', page: texts('Loading…') }, { ms: 1600, title: 'A', page: texts('In stock: 3') }] }),
    async m => m.reads(await m.go(visit('a.example', wait(3000))), 'In stock: 3')],
  ['a page slower than the wait it asked for', { trips: 1, steps: 4 }, () => chrome({ 'a.example': [{ ms: 2200, title: 'A', page: texts('Opening hours 9 to 5') }] }),
    async m => m.reads(await m.go(visit('a.example', wait(1000))), 'Opening hours')],
  ['a page so slow that it has to read again', { trips: 2, steps: 4.8 }, () => chrome({ 'a.example': [{ ms: 300, title: 'A', page: [] }, { ms: 5500, title: 'A', page: texts('At last') }] }),
    async m => m.reads(await m.go(visit('a.example', wait(1000))), 'At last')],
  ['a click on something that is gone', { trips: 2, steps: 1 }, () => chrome({}), async (m, mac) => {
    const b = el('AXButton', 'Buy')
    mac.show([...texts('Lamp'), b])
    // It remembers an id from before the page was drawn again.
    let got = await m.go({ action: 'act', app: 'Google Chrome', actions: [{ do: 'click', id: 'e1841999' }] })
    const id = () => /(e\d+) button "Buy"/.exec(got)?.[1]
    if (!id()) got = await m.go(tree)
    return !(await m.go({ action: 'act', app: 'Google Chrome', actions: [{ do: 'click', id: id() }] })).includes('failed')
  }]
]
const other = !!process.env.HELM_LOOKS_SERVICE
const table: string[] = []
describe.concurrent('round trips and seconds', () => {
  for (const [name, most, make, play] of rows) it(name, async () => {
    const mac = make(), m = model(mac)
    const ok = await play(m, mac)
    mac.service.onTurnEnd('c')
    table.push(`| ${name} | ${m.seen.trips} | ${m.seen.steps.toFixed(1)} | ${(m.seen.trips * TRIP_S + m.seen.steps).toFixed(1)} | ${m.seen.failed} | ${ok ? 'yes' : 'NO'} |`)
    if (other) return
    expect({ ok, trips: m.seen.trips <= most.trips, steps: m.seen.steps < most.steps || m.seen.steps }).toEqual({ ok: true, trips: true, steps: true })
  }, 40_000)
})
afterAll(() => {
  if (process.env.HELM_TRIPS_TABLE) process.stdout.write(['', '| turn | trips | seconds in steps | seconds in all | failed calls | worked |', '| --- | ---: | ---: | ---: | ---: | --- |', ...table.sort(), ''].join('\n'))
})

const bar = [{ do: 'key', keys: 'cmd+l' }, { do: 'type', text: 'a.example' }] as ComputerAction[]
const ret = { do: 'key', keys: 'Return' } as ComputerAction
it('knows a batch that opens a page', () => {
  expect(opensPage([...bar, ret])).toEqual({ steps: 3, asked: 0 })
  expect(opensPage([...bar, ret, { do: 'wait', ms: 5000 }, { do: 'wait' }])).toEqual({ steps: 3, asked: 5300 })
  expect(opensPage([{ do: 'key', keys: 'cmd+t' }, { do: 'type', text: 'a.example\n' }])).toEqual({ steps: 2, asked: 0 })
  // DeepSeek, 22.12.2026: a click into the address bar instead of ⌘L, or a tab opened one call earlier. Helm answered
  // before the page was there, and the model read the window and pressed Return again.
  expect(opensPage([{ do: 'click', id: 'e156' }, { do: 'key', keys: 'cmd+a' }, { do: 'type', text: 'http://localhost:5500/' }, ret])).toEqual({ steps: 4, asked: 0 })
  expect(opensPage([{ do: 'type', id: 'e156', text: 'youtube.com' }, ret, { do: 'wait', ms: 800 }])).toEqual({ steps: 2, asked: 800 })
  expect(opensPage([{ do: 'key', keys: 'cmd+t' }, { do: 'wait', ms: 800 }, { do: 'type', text: 'free paint page' }, { do: 'wait' }, ret])).toEqual({ steps: 5, asked: 0 })
  for (const text of ['lamps from 49.90', 'Hello. How are you?', 'matt@example.com', 'v1.2']) expect(opensPage([{ do: 'click', id: 'e3' }, { do: 'type', text }, ret])).toBeNull()
  expect(opensPage(bar)).toBeNull()
  expect(opensPage([...bar, ret, { do: 'click', id: 'e3' }])).toBeNull()
  expect(opensPage([...bar, ret, { do: 'wait_for', label: 'Cart' }])).toBeNull()
  expect(opensPage([{ do: 'click', id: 'e3' }, { do: 'type', text: 'hi' }, ret])).toBeNull()
})

const page = (title: string, ...lines: string[]) => [`Chrome · window "${title}" · focused e1`, 'e1 toolbar', `e2 web "${title}"`, ...lines.map((l, i) => `  e${i + 3} text "${l}"`), 'e90 button "Side panel"'].join('\n')
/** Run the watch on a list of [from this ms on, tree] with a clock of its own. */
async function watched(before: string | undefined, asked: number, steps: [number, string][]) {
  let t = 0
  const got = await pageReady(before, asked, async () => { t += 50; return steps.filter(([at]) => at <= t).at(-1)![1] }, async ms => { t += ms }, () => t)
  return [got, t]
}
it('ends when the new page is there and quiet, not before', async () => {
  const old = page('Old', 'Hello')
  expect(pageOf(old)!.lines).toBe('  text "Hello"')
  // The old page stands still while the new one is on its way.
  const [state, ms] = await watched(old, 9000, [[0, old], [1500, page('New')], [1900, page('New', 'Price 3')]])
  expect(state).toBe('ready')
  expect(ms).toBeGreaterThan(2400)
  expect(ms).toBeLessThan(3000)
  // A clock on the page does not keep it busy.
  expect((await watched(old, 0, Array.from({ length: 40 }, (_, i) => [300 + i * 100, page('New', 'Now 10:' + (10 + i))] as [number, string]).concat([[0, old]]).sort((a, b) => a[0] - b[0])))[0]).toBe('ready')
})
it('never calls the old page new', async () => {
  const old = page('Old', 'Hello')
  // An ad changes on the old page. Then the real one arrives.
  const [state, ms] = await watched(old, 0, [[0, old], [300, page('Old', 'Hello', 'Buy now')], [1800, page('New', 'Price 3')]])
  expect([state, Number(ms) > 2300]).toEqual(['ready', true])
  expect((await watched(old, 0, [[0, old]]))[0]).toBe('same')
  expect((await watched(old, 0, [[0, old], [200, page('New')]]))[0]).toBe('loading')
  // The same address again, with new text under the same title.
  expect((await watched(old, 0, [[0, old], [500, page('Old', 'Hello again')]]))[0]).toBe('ready')
})
it('gives up early on a browser without page text', async () => {
  const [state, ms] = await watched(undefined, 0, [[0, 'Chrome · window "x"\ne1 button "Back"']])
  expect([state, Number(ms) < 1800]).toEqual(['no-text', true])
})
it('keeps a wait in other apps: a build in a terminal needs its time', async () => {
  const mac = chrome({})
  const from = performance.now()
  await mac.service.run('c', 'claude', { action: 'act', app: 'TextEdit', actions: [...bar, ret, wait(700)] })
  expect(performance.now() - from).toBeGreaterThan(690)
})

it('works in the app behind Tinihero when no app is named, never in Tinihero itself', async () => {
  const fake = new FakeComputer()
  const helm = { name: 'Helm', bundleId: 'com.matixacik.helm', pid: 999, window: 'Helm', menus: {}, root: el('AXWindow', 'Helm', { children: texts('My chat') }) }
  fake.apps.push(helm as never)
  fake.front = helm as never
  let asked = 0
  const service: Service = new ComputerService({
    helper: new InProcessHelper(fake), enabled: () => true, accessOf: () => 'full', unavailable: () => null, emit: () => {}, shotsDir: dir,
    self: { pid: 999, bundleIds: ['com.matixacik.helm'] }, lingerMs: 5, holdMs: 5, frontBehindHelm: async () => { asked++; return 'TextEdit' }
  })
  const read = await service.run('c', 'claude', { action: 'tree' })
  expect([read.isError, read.title]).toEqual([false, 'Looked at TextEdit'])
  const typed = await service.run('c', 'claude', { action: 'act', actions: [{ do: 'key', keys: 'cmd+a' }] })
  expect([typed.isError, typed.title]).toEqual([false, 'Pressed ⌘A in TextEdit'])
  // Named on purpose: still refused. Another app in front: nobody is asked.
  expect((await service.run('c', 'claude', { action: 'tree', app: 'Helm' })).isError).toBe(true)
  fake.front = fake.apps.find(a => a.name === 'Notes')!
  asked = 0
  expect((await service.run('c', 'claude', { action: 'tree' })).title).toBe('Looked at Notes')
  expect(asked).toBe(0)
})
