/**
 * Pictures and round trips per turn, on scripted turns. The stand-in has the habits of the user's model: it sends a
 * `shot` beside its steps, and aims by the picture when a page is painted. It cannot be steered by hope: where the
 * next decision needs to see, the turn only succeeds if it really got a picture.
 * HELM_LOOKS_TABLE=1 prints the table. HELM_LOOKS_SERVICE=<path> runs the same turns on another checkout's service.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it, vi } from 'vitest'
import type { ComputerAction, ComputerResult } from '@shared/computer'
import { FakeComputer } from '../../../scripts/lib/fake-computer.mjs'
import { InProcessHelper } from './helper'
import { BESIDE_MS, missing, readable } from './looks'
import type { ComputerService as Service } from './service'

const { ComputerService } = await import(process.env.HELM_LOOKS_SERVICE ?? './service') as typeof import('./service')

// The clock jumps, so a turn of many round trips takes no time.
let ahead = 0
const now = Date.now
vi.spyOn(Date, 'now').mockImplementation(() => now() + ahead)

type El = { id: string; role: string; label?: string; value?: string; frame?: number[]; href?: string; page?: string; press?: string; children?: El[]; [k: string]: unknown }
const other = !!process.env.HELM_LOOKS_SERVICE
let n = 5000
const el = (role: string, label?: string, more: Partial<El> = {}): El => ({ id: 'e' + n++, role, label, ...more })
const at = (x: number, y: number, w: number, h: number) => [169 + x * 1.2, 33 + y * 1.2, w * 1.2, h * 1.2]
const texts = (...all: string[]) => all.map(t => el('AXStaticText', t))
const dir = mkdtempSync(join(tmpdir(), 'helm-looks-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

/** One made-up browser page, and what a click or Return on it does. */
function mac(page: El[], opts: { pilot?: boolean; native?: boolean } = {}) {
  const fake = new FakeComputer() as FakeComputer & { find(id: string): { e: El } | null; at(app: object, x?: number, y?: number): { e: El } | null }
  const app = fake.browser() as unknown as { window: string; mode: string; root: { children: El[] } }
  app.mode = 'fine'
  const bar = el('AXToolbar', undefined, { children: [el('AXButton', 'Reload'), el('AXTextField', 'Address and search bar', { value: 'https://shop.example/cart' })] })
  const show = (children: El[], title = app.window) => {
    app.window = title
    app.root.children = opts.native ? [bar, ...children] : [bar, el('AXWebArea', title, { children })]
  }
  show(page, 'Shop')
  // What the page itself does when something is clicked or submitted.
  const does = new Map<string, () => void>()
  const inner = fake.one.bind(fake)
  fake.one = async (a: ComputerAction, ...rest: unknown[]) => {
    const hit = a.id ? fake.find(a.id) : a.x !== undefined ? fake.at(app, a.x, a.y) : null
    const note = await inner(a, ...rest as [never, never, never])
    does.get(hit?.e.id ?? a.keys ?? '')?.()
    return note
  }
  const service: Service = new ComputerService({
    helper: new InProcessHelper(fake), enabled: () => true, accessOf: () => 'full', unavailable: () => null,
    emit: () => {}, shotsDir: join(dir, 'shots'), self: { pid: 999_999, bundleIds: ['com.matixacik.helm'] },
    lingerMs: 5, holdMs: 5, settleMs: 1,
    frontBehindHelm: async () => 'Browser'
  })
  return { fake, app, show, does, service }
}

/** The stand-in: counts model round trips and the pictures it was given. */
function model(service: Service) {
  const seen = { trips: 0, pictures: 0, failed: 0, beside: 0 }
  const go = async (...calls: Record<string, unknown>[]) => {
    if (seen.trips++) ahead += BESIDE_MS + 700 // it reads the answers first
    const answers = await Promise.all(calls.map(c => service.run('c', 'claude', c)))
    seen.pictures += answers.filter(a => a.image).length
    seen.failed += answers.filter(a => a.isError).length
    if (answers.some(a => a.isError)) seen.beside += answers.filter(a => a.image).length
    return answers
  }
  return { seen, go }
}
type Turn = ReturnType<typeof model>['go']
const act = (...actions: object[]) => ({ action: 'act', app: 'Browser', actions })
const shot = { action: 'shot', app: 'Browser' }
const all = (rs: ComputerResult[]) => rs.map(r => r.text).join('\n')
const has = (rs: ComputerResult[], words: string) => all(rs).includes(words)
/** The next decision needs to SEE. A refusal says how to ask, so it asks once more, then gives up. */
async function sees(go: Turn, got: ComputerResult[], see: string) {
  if (got.some(r => r.image)) return true
  return (await go({ ...shot, see })).some(r => r.image)
}
/** The next decision needs these words. With a picture it can read them, as a real model would. */
async function reads(go: Turn, got: ComputerResult[], words: string) {
  return has(got, words) || got.some(r => r.image) || has(await go(shot), words)
}

const rows: { name: string; kind: 'text' | 'cut' | 'painted' | 'mixed'; most: number; trips: number; turn: () => Promise<{ ok: boolean; seen: ReturnType<typeof model>['seen'] }> }[] = []
const turn = (name: string, kind: 'text' | 'cut' | 'painted' | 'mixed', most: number, trips: number, play: () => { m: ReturnType<typeof mac>; run: (go: Turn) => Promise<boolean> }) =>
  rows.push({ name, kind, most, trips, turn: async () => {
    const { m, run } = play()
    const { seen, go } = model(m.service)
    const ok = await run(go)
    m.service.onTurnEnd('c')
    return { ok, seen }
  } })

// ------------------------------------------------------------------ the two real turns

turn('real: a coupon in the cart', 'text', 0, 4, () => {
  const code = el('AXTextField', 'Coupon code', { value: '' }), apply = el('AXButton', 'Apply'), more = el('AXButton', 'Have a coupon?')
  const cart = texts('Your cart', 'Lamp 49.00', 'Delivery 3.90')
  const m = mac([...cart, more])
  m.does.set(more.id, () => m.show([...cart, code, apply]))
  m.does.set(apply.id, () => m.show([...cart, code, apply, ...texts(code.value === 'WINTER10' ? 'Coupon applied. Total 47.61' : 'This coupon has expired')]))
  return { m, run: async go => {
    if (!await reads(go, await go(act({ do: 'click', id: more.id }), shot), 'Coupon code')) return false
    if (!await reads(go, await go(act({ do: 'type', id: code.id, text: 'OLD' }, { do: 'click', id: apply.id }), shot), 'expired')) return false
    await go(act({ do: 'scroll', dy: 5 }), shot)
    code.value = ''
    return reads(go, await go(act({ do: 'type', id: code.id, text: 'WINTER10' }, { do: 'click', id: apply.id }), shot), 'Coupon applied')
  } }
})

turn('real: the closest pickup box (map + list)', 'mixed', 2, 4, () => {
  const pin = el('AXCanvas', undefined, { frame: at(400, 100, 800, 600) })
  const list = ['Mill Road 2', 'Market Square 4', 'Station 1', 'Hill 9', 'Dock 3', 'Park 7'].map(t => el('AXRow', t))
  const pick = el('AXButton', 'Choose this box', { frame: at(20, 700, 200, 30) })
  const m = mac([pin, ...list, pick])
  m.does.set(pin.id, () => m.show([pin, ...list, pick, ...texts('Market Square 4, 180 m')]))
  m.does.set(pick.id, () => m.show(texts('Pickup box: Market Square 4')))
  return { m, run: async go => {
    // A click and a picture sent together with no app named.
    let got = await go({ action: 'shot' })
    if (!await sees(go, got, 'which pin on the map is closest')) return false
    const click = { action: 'act', actions: [{ do: 'click', x: 700, y: 300 }] }
    got = await go(click, { action: 'shot' })
    if (!await reads(go, got, '180 m')) return false
    return reads(go, await go(act({ do: 'click', id: pick.id }), shot), 'Pickup box: Market Square 4')
  } }
})

// ------------------------------------------------------------------ text

for (const [name, label, after] of [
  ['a search that lists results', 'Search', 'Desk lamp, 4 colors'],
  ['an error under a form', 'Save', 'Enter a valid phone number'],
  ['a menu that opens', 'Account', 'Order history'],
  ['a tab that switches the page', 'Reviews', '4.7 of 5 from 212 reviews']
] as const) turn(name, 'text', 0, 1, () => {
  const b = el('AXButton', label), page = texts('Shop', 'Lamps')
  const m = mac([...page, b])
  m.does.set(b.id, () => m.show([...page, b, ...texts(after)]))
  return { m, run: async go => reads(go, await go(act({ do: 'click', id: b.id }), shot), after) }
})

turn('a long page of changes, the answer below the cut', 'text', 0, 1, () => {
  const b = el('AXButton', 'Load more'), m = mac([...texts('Orders'), b])
  m.does.set(b.id, () => m.show([b, ...texts(...Array.from({ length: 40 }, (_, i) => `Order ${i + 1}`), 'Order 41: refunded')]))
  return { m, run: async go => reads(go, await go(act({ do: 'click', id: b.id }), shot), 'Order 41: refunded') }
})

turn('read, then look at the same time', 'text', 0, 1, () => {
  const m = mac(texts('Opening hours', 'Monday 8:00 to 17:00'))
  return { m, run: async go => reads(go, await go({ action: 'tree', app: 'Browser' }, shot), 'Monday 8:00') }
})

turn('a step that fails, then the right one', 'text', 0, 2, () => {
  const b = el('AXButton', 'Continue'), m = mac([...texts('Step 1'), b])
  m.does.set(b.id, () => m.show(texts('Step 2')))
  return { m, run: async go => {
    if (!(await go(act({ do: 'click', id: 'e999999' }), shot))[0]!.isError) return false
    return reads(go, await go(act({ do: 'click', id: b.id }), shot), 'Step 2')
  } }
})

turn('a check after the job is done', 'text', 0, 2, () => {
  const b = el('AXButton', 'Add to cart'), m = mac([...texts('Lamp'), b])
  m.does.set(b.id, () => m.show(texts('Lamp', 'In your cart: 1')))
  return { m, run: async go => {
    await go(act({ do: 'click', id: b.id }))
    return reads(go, await go(shot), 'In your cart: 1')
  } }
})

// ------------------------------------------------------------------ text the helper cuts: only a picture shows the rest

const long = 'The first line says very little about the answer and goes on for a while, so that the helper has to cut it somewhere. '
const logOf = (lines: number) => Array.from({ length: lines }, (_, i) => `[${i + 1}/${lines}] compiled module-${i + 1}`).join('\n') + '\n3 tests failed in cart.test.ts'
const log = logOf(12)
/** Too long to be sent whole with a look (live/whole-text.ts `withWhole`). */
const longLog = logOf(90)

turn('a terminal: run the build, what did it print', 'cut', 1, 1, () => {
  const t = el('AXTextArea', 'shell', { value: '$ ' }), m = mac([t], { native: true })
  m.does.set('return', () => { t.value = '$ npm test\n' + log })
  return { m, run: async go => reads(go, await go(act({ do: 'type', id: t.id, text: 'npm test' }, { do: 'key', keys: 'return' }), shot), '3 tests failed') }
})

turn('a terminal that already holds a long output', 'cut', 1, 1, () => {
  const t = el('AXTextArea', 'shell', { value: log }), m = mac([t], { native: true })
  return { m, run: async go => reads(go, await go(shot), '3 tests failed') }
})

turn('a terminal whose new lines are all past the cut', 'cut', 1, 1, () => {
  const t = el('AXTextArea', undefined, { value: log }), go1 = el('AXButton', 'Run'), m = mac([t, go1], { native: true })
  m.does.set(go1.id, () => { t.value += '\nDeployed to port 4100' })
  return { m, run: async go => reads(go, await go(act({ do: 'click', id: go1.id }), shot), 'port 4100') }
})

for (const [name, role, label, value, answer] of [
  ['a document, the answer at the end', 'AXTextArea', 'Document', long + 'Sales rose by 12 percent.', '12 percent'],
  ['a note in the notes app', 'AXTextArea', undefined, 'Shopping\n' + long + '\nand saffron', 'saffron'],
  ['a code file', 'AXTextArea', 'Editor content', 'use std::io;\n// ' + long + '\nfn main() { serve(4100) }', 'serve(4100)']
] as const) turn(name, 'cut', 1, 1, () => {
  const m = mac([...texts('Today'), el(role, label, { value })], { native: true })
  return { m, run: async go => reads(go, await go(shot), answer) }
})

turn('an article with long paragraphs', 'cut', 1, 1, () => {
  const m = mac([el('AXHeading', 'The bridge'), ...texts(long + 'It opened in 1931.', long + 'It closed in 1984.')])
  return { m, run: async go => reads(go, await go(shot), '1984') }
})

turn('a chat window with long messages', 'cut', 2, 2, () => {
  const box = el('AXTextArea', 'Message', { value: '' }), history = texts('Anna', long + 'Meet me at 18:30.')
  const m = mac([...history, box], { native: true })
  m.does.set('return', () => m.show([...history, ...texts('You: on my way', 'Anna', long + 'Bring the blue folder.'), box]))
  return { m, run: async go => await reads(go, await go(shot), '18:30') &&
    reads(go, await go(act({ do: 'type', id: box.id, text: 'on my way' }, { do: 'key', keys: 'return' }), shot), 'blue folder') }
})

turn('a table whose rows have more than three columns', 'cut', 1, 1, () => {
  // The helper joins three texts of a row and drops the rest without a mark.
  const m = mac(['Invoice 12 · Paid · 3 Dec', 'Invoice 13 · Open · 9 Dec'].map(t => el('AXRow', t)), { native: true })
  return { m, run: async go => reads(go, await go(shot), '1,200') }
})

turn('read first, then ask for the rest', 'cut', 1, 2, () => {
  const t = el('AXTextArea', 'shell', { value: longLog }), m = mac([t], { native: true })
  return { m, run: async go => {
    const got = await go({ action: 'tree', app: 'Browser' })
    // It answers from the text it has, unless it is told that some is missing.
    if (!other && !has(got, 'is cut. Send shot')) return false
    return reads(go, await go(shot), '3 tests failed')
  } }
})

turn('a terminal with a short output', 'text', 0, 1, () => {
  const t = el('AXTextArea', 'shell', { value: '$ npm test\n12 passed' }), m = mac([t], { native: true })
  return { m, run: async go => reads(go, await go(shot), '12 passed') }
})

// ------------------------------------------------------------------ painted: a picture is needed

const board = () => el('AXCanvas', undefined, { frame: at(0, 80, 1280, 700) })

turn('a painted game board: look, then one move', 'painted', 2, 2, () => {
  const b = board(), m = mac([b])
  return { m, run: async go => await sees(go, await go(shot), 'the board') &&
    sees(go, await go(act({ do: 'click', x: 600, y: 400 }), shot), 'the board after the move') }
})

turn('three moves on a painted board', 'painted', 4, 4, () => {
  const m = mac([board()])
  return { m, run: async go => {
    let ok = await sees(go, await go(shot), 'the board')
    for (const x of [300, 500, 700]) ok &&= await sees(go, await go(act({ do: 'click', x, y: 300 }), shot), 'the board')
    return ok
  } }
})

turn('a photo viewer with no text at all', 'painted', 1, 1, () => {
  const m = mac([el('AXGroup'), el('AXGroup')], { native: true })
  return { m, run: async go => sees(go, await go(shot), 'the photo') }
})

// ------------------------------------------------------------------ mixed

turn('a chart beside its text: the question is about the text', 'mixed', 0, 1, () => {
  const b = el('AXButton', 'This year'), side = texts('Sales', 'January', 'February', 'March', 'April')
  const m = mac([board(), ...side, b])
  m.does.set(b.id, () => m.show([board(), ...side, b, ...texts('Total 41,200')]))
  return { m, run: async go => reads(go, await go(act({ do: 'click', id: b.id }), shot), 'Total 41,200') }
})

turn('a chart beside its text: the question is about the chart', 'mixed', 1, 1, () => {
  const m = mac([board(), ...texts('Sales', 'January', 'February', 'March', 'April')])
  return { m, run: async go => sees(go, await go({ ...shot, see: 'which bar is tallest' }), 'which bar is tallest') }
})

turn('a model that never heard of see, on a chart', 'mixed', 1, 2, () => {
  const m = mac([board(), ...texts('Sales', 'January', 'February', 'March', 'April')])
  return { m, run: async go => (await go(shot)).some(r => r.image) || (await go(shot)).some(r => r.image) }
})

const table: string[] = []
for (const r of rows) it(r.name, async () => {
  const { ok, seen } = await r.turn()
  table.push(`| ${r.name} | ${r.kind} | ${seen.pictures} | ${seen.trips} | ${seen.beside} | ${seen.failed} | ${ok ? 'yes' : 'NO'} |`)
  if (other) return
  expect({ ok, pictures: seen.pictures <= r.most, trips: seen.trips <= r.trips, besideFailure: seen.beside }).toEqual({ ok: true, pictures: true, trips: true, besideFailure: 0 })
})
afterAll(() => {
  if (process.env.HELM_LOOKS_TABLE) process.stdout.write(['', '| turn | page | pictures | trips | beside a failure | failed calls | worked |', '| --- | --- | ---: | ---: | ---: | ---: | --- |', ...table, ''].join('\n'))
})

it('knows two calls of one reply from two replies', async () => {
  const b = el('AXButton', 'Apply'), m = mac([...texts('Cart'), b])
  m.does.set(b.id, () => m.show([b, ...texts('Coupon applied')]))
  await m.service.run('c', 'claude', act({ do: 'click', id: b.id }))
  ahead += 800 // the model was still writing the second call
  const beside = await m.service.run('c', 'claude', shot)
  expect([beside.title, beside.image]).toEqual(['Skipped a screenshot', undefined])
  // It asks again in its next reply: now it really wants to see.
  ahead += 1900
  expect((await m.service.run('c', 'claude', shot)).image?.mime).toBe('image/jpeg')
  // Nothing carries over into the next turn.
  m.service.onTurnEnd('c')
  expect((await m.service.run('c', 'claude', shot)).text).toContain('Coupon applied')
})

it('never goes blind on a painted window, also right after a failure', async () => {
  const m = mac([board()])
  expect((await m.service.run('c', 'claude', act({ do: 'click', id: 'e999999' }))).isError).toBe(true)
  expect((await m.service.run('c', 'claude', { ...shot, see: 'the board' })).image).toBeUndefined()
  ahead += 1900
  expect((await m.service.run('c', 'claude', shot)).image?.mime).toBe('image/jpeg')
})

it('takes the picture when the text cannot be read', async () => {
  const m = mac(texts('Cart'))
  const handle = m.fake.handle.bind(m.fake)
  m.fake.handle = async (req: { cmd?: string }, ...rest: never[]) =>
    req.cmd === 'tree' ? { id: null, ok: false, error: 'The app did not answer.' } : handle(req, ...rest)
  expect((await m.service.run('c', 'claude', shot)).image?.mime).toBe('image/jpeg')
})

it('reads the page, never the browser around it', () => {
  const bar = 'Chrome · window "Map"\ne1 toolbar\n  e2 button "Back"\n  e3 textfield "Address" = "https://maps.example"\ne4 web "Map"\n'
  expect(readable(bar)).toBe(false)
  expect(readable(bar + '  e5 canvas 900x600\n  e6 button "Zoom in"\n  e7 link "Terms"')).toBe(false)
  expect(readable(bar + '  e5 text "Total 41"')).toBe(true)
  expect(readable('Calculator · window ""\n' + [1, 2, 3, 4].map(i => `e${i} button "${'abcd'[i - 1]}"`).join('\n'))).toBe(true)
  expect(readable('Viewer · window "p.jpg"\ne1 canvas 900x600\ne2 button "Rotate"')).toBe(false)
})

it('says what is missing from a text, also for a model that cannot see', async () => {
  const t = el('AXTextArea', 'shell', { value: longLog }), m = mac([t], { native: true })
  const read = { action: 'tree', app: 'Browser' }
  expect((await m.service.run('c', 'claude', read)).text).toMatch(/Text ending in "…"( or "\[cut\]")? is cut\. Send shot/)
  expect((await m.service.run('p', 'pi', read)).text).toMatch(/Text ending in "…"( or "\[cut\]")? is cut\. You cannot read the rest here/)
  const blind = await m.service.run('p', 'pi', shot)
  expect([blind.image, blind.text.match(/is cut/g)?.length]).toEqual([undefined, 1])
  // A step that changed a long text says so too. A long address in the browser's own bar does not count.
  const type = await m.service.run('c', 'claude', act({ do: 'type', id: t.id, text: 'npm test\n' + log }))
  expect(type.text).toMatch(/is cut\. Send shot/)
  expect(missing('Changed:\n  e1 textfield "Address and search bar" = "' + 'x'.repeat(119) + '…"', false)).toBe('')
})

it('counts a text as whole only when nothing in view is missing', () => {
  const a79 = 'a'.repeat(79), a119 = 'a'.repeat(119), head = 'App · window "x"\n'
  expect(readable(head + `e1 text "${a79}a"`)).toBe(true)
  expect(readable(head + `e1 text "${a79}…"`)).toBe(false)
  expect(readable(head + `e1 textarea "Note" = "${a119}a"`)).toBe(true)
  expect(readable(head + `e1 textarea "Note" = "${a119}…"`)).toBe(false)
  expect(readable(head + `e1 textarea = "${'\\n\\"'.repeat(60)}…"`)).toBe(false)
  expect(readable(head + 'e1 text "Loading…"\ne2 button "Save As…"')).toBe(true)
  expect(readable(head + `e1 toolbar\n  e2 button "${a79}…"\ne3 text "Ready"`)).toBe(true)
  expect(readable(head + `e1 web "${a79}…"\n  e3 text "Ready"`)).toBe(true)
  expect(readable(head + 'e1 row "report.pdf · 120 KB"')).toBe(true)
  expect(readable(head + 'e1 row "report.pdf · 120 KB · Today"')).toBe(false)
  expect(readable(head + 'e1 text "Order 1"\n… more not shown (list cut at 300 items: ask for one window, or max_nodes up to 1500)')).toBe(false)
  // Some terminals report an empty text area whatever they show.
  expect(readable(head + 'e1 textarea "shell" = ""')).toBe(false)
  expect(readable(head + 'e1 textfield "Name" = ""\ne2 textarea "Message" = ""')).toBe(true)
})
