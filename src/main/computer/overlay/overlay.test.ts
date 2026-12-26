import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { EngineEvent, UserMessage } from '@shared/engine'
import { FakeComputer, fakeScreenshot } from '../../../../scripts/lib/fake-computer.mjs'
import { InProcessHelper } from '../helper'
import { ComputerService } from '../service'
import { chartLayout } from './chart'
import { type Chart, parseSet, picture } from './items'
import { OverlayLayer, type Drawing } from './layer'
import { WindowView, locate } from './view'
import type { Visibility } from './watch'

const dir = mkdtempSync(join(tmpdir(), 'helm-annotations-'))
const target = { region: 'center' }
const caption = { key: 'name', type: 'caption', text: 'Export saves a copy.', target }
const chart = (n: number): Chart => ({
  kind: 'chart', style: 'line', labels: Array.from({ length: n }, (_, i) => String(i)),
  series: [{ name: 'Temperature', values: Array.from({ length: n }, (_, i) => -i) }]
})
const card = (body: unknown) => ({ type: 'card', title: 'Conditions', key: 'weather', target, body })
const set = (...items: unknown[]) => ({ op: 'show', id: 'help', items })
let layer: OverlayLayer | undefined
afterEach(() => {
  layer?.clearAll()
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})

it.each([1, 2, 200])('lays out %i samples including the last value', n => {
  for (const style of ['line', 'bar', 'area'] as const) {
    const { ticks, lines, zero } = chartLayout({ ...chart(n), style })
    expect(lines[0]).toHaveLength(n)
    expect(ticks.at(-1)?.label).toBe(String(n-1))
    expect(ticks.length).toBeLessThanOrEqual(5)
    expect(Number.isFinite(zero)).toBe(true)
    for (const p of lines[0]!) expect(p.x > 0 && p.x < 448 && p.y >= 32 && p.y <= 146).toBe(true)
  }
})
it('refuses each invalid item without dropping good siblings', () => {
  for (const bad of [
    ...['<b>Export</b>', 'javascript:alert(1)', 'https://example.test', 'example.com', '**bold**', 'file:///tmp/image', 'data:image/svg+xml', 'a'.repeat(111)].map(text => ({ ...caption, text })),
    { ...caption, css: 'background:red' }, { ...caption, target: { percent: [90, 2, 30, 2] } },
    { ...caption, target: { point: [NaN, 0] } }, { ...caption, target: { text: '<img>' } },
    card({ kind: 'image', file: '../image.jpg' }), card({ kind: 'image', file: '/tmp/test.png' }),
    card(chart(201)), card({ ...chart(1), series: [{ name: 'X', values: [Infinity] }] }),
    card({ ...chart(1), series: Array(5).fill(chart(1).series[0]) }),
    card({ kind: 'table', columns: ['A'], rows: Array(9).fill(['B']) }),
    card({ kind: 'table', columns: Array(7).fill('A'), rows: [Array(7).fill('B')] }),
    card({ kind: 'list', lines: ['Hi', '<script>'] })
  ]) {
    const result = parseSet(set({ ...bad, key: 'bad' }, caption))
    expect(result.items?.size).toBe(1)
    expect(result.issues).toHaveLength(1)
    expect(result.items?.get('name')).toEqual(caption)
  }
  expect(() => parseSet(set(...Array(17).fill(caption)))).toThrow()
})
it('only reads raster files in the data directory, including after links resolve', async () => {
  const data = join(dir, 'data')
  mkdirSync(data, { recursive: true })
  writeFileSync(join(dir, 'outside.png'), fakeScreenshot())
  writeFileSync(join(data, 'inside.png'), fakeScreenshot())
  symlinkSync(join(dir, 'outside.png'), join(data, 'link.png'))
  await expect(picture(data, 'link.png')).rejects.toThrow()
  await expect(picture(data, 'inside.png')).resolves.toMatch(/^data:image\/png;base64,/)
})

function fixture() {
  const fake = new FakeComputer()
  const helper = new InProcessHelper(fake)
  let move!: (state: Visibility) => void
  let scene: Drawing[] = []
  const events: EngineEvent[] = []
  const calls = vi.spyOn(helper, 'call')
  const frame = { x: 360, y: 140, w: 640, h: 400 }
  const overlays = layer = new OverlayLayer({
    dataDir: dir, enabled: () => true, paint: value => { scene = value },
    observe: (_id, _pid, fn) => { move = fn; fn({ frame }); return () => {} },
    source: new WindowView(helper, dir, { read: async () => [{ text: 'Export', x: 20, y: 45, w: 72, h: 24 }] })
  })
  const service = new ComputerService({
    helper, overlays, shotsDir: dir, enabled: () => true, unavailable: () => null,
    self: { pid: 9999, bundleIds: [] },
    emit: e => { events.push(e); if (e.type === 'approval-request') queueMicrotask(() => service.respond(e.requestId, false)) }
  })
  const tool = (overlay: unknown) => service.run('chat', 'claude', { action: 'overlay', overlay })
  return { fake, events, calls, frame, service, tool, move: (v: Visibility) => move(v), scene: () => scene }
}

it('attaches one view, follows the window, hides and removes a scrolled target and its arrow', async () => {

  const f = fixture()
  expect((await f.tool({ op: 'look' })).text).toContain('Downloads')
  const id = f.fake.front.root.children![0]!.children![0]!.id
  const arrow = { type: 'arrow', key: 'point', from: 'name', target: { id } }
  const result = await f.tool(set({ ...caption, target: { id } }, arrow, { ...caption, key: 'missing', target: { id: 'e999999' } }))
  expect(result.text).toContain('missing')
  expect(f.scene()).toHaveLength(2)
  const x = f.scene()[0]!.bounds.x
  f.service.onChatTurnEnd('chat')
  f.move({ frame: { ...f.frame, x: 460 } })
  expect(f.scene()[0]!.bounds.x).toBeCloseTo(x + 100)
  f.move('hidden')
  expect(f.scene()).toEqual([])
  f.move({ frame: f.frame })
  expect(f.scene()).toEqual([])
  await vi.waitFor(() => expect(f.scene()).toHaveLength(2))
  f.fake.front.root.children = []
  await vi.waitFor(() => expect(f.scene()).toEqual([]))
  expect(f.scene()).toEqual([])
})

it('maps text, pixels and percentages, updates by name and clears one set or all', async () => {
  const f = fixture()
  await f.tool(set({ ...caption, target: { text: 'Export' } }))
  expect(f.scene()[0]!.bounds.x).toBeCloseTo(380)
  await f.tool({ ...set({ ...caption, target: { point: [320, 200] } }), op: 'update' })
  await f.tool({ ...set({ ...caption, target: { percent: [25, 50] } }), id: 'second' })
  f.move({ frame: { ...f.frame, w: 800, h: 500 } })
  expect(f.scene().map(p => [p.bounds.x,p.bounds.y])).toEqual([[760,390],[560,390]])
  await f.tool({ op: 'clear', id: 'help' })
  expect(f.scene()).toHaveLength(1)
  await f.tool({ op: 'clear' })
  expect(f.scene()).toHaveLength(0)
})
it('without a reader (Windows) finds a line by the words of the one element that says them', async () => {
  const helper = new InProcessHelper(new FakeComputer())
  const view = new WindowView(helper, dir)
  const app = await helper.call<{ pid: number; name: string; bundleId: string }>('app', {})
  const v = await view.read(app, false)
  const [, id, words] = /^\s*(e\d+) \w+ "([^"\\]+)"/m.exec(v.tree)!
  const places = await view.elements(v, [{ id: id! }, { text: words!.toUpperCase() }, { text: 'Nobody says this' }])
  expect(places.get(id!)).toBeTruthy()
  expect(locate({ text: words! }, v, places)).toEqual(places.get(id!))
  expect(locate({ text: 'Nobody says this' }, v, places)).toBeUndefined()
})
it('clears on double Escape, window close and page changes', async () => {
  for (const reason of ['esc', 'gone', 'page']) {
    const f = fixture()
    await f.tool(set(caption))
    if (reason === 'esc') {
      f.service.escPressed()
      expect(f.scene()).toHaveLength(1)
      f.service.escPressed()
    } else if (reason === 'gone') f.move('gone')
    else {
      f.fake.front.window = 'New page'
      await f.tool(set(caption))
    }
    expect(f.scene()).toEqual([])
  }
})
const weather = card({ kind: 'steps', lines: ['Check the forecast.', 'Choose a dry day.'] })
const unknown = { ...caption, target: { id: 'e999999' } }

it.each(['show', 'update'])('lets the model %s a window card without a matching sentence or a previous view', async op => {
  const f = fixture()
  expect((await f.tool({ ...set(weather), op })).isError).toBe(false)
  expect(f.scene().map(p => p.item)).toEqual([weather])
  expect(f.calls.mock.calls.filter(([cmd]) => cmd === 'shot')).toHaveLength(1)
})

it('allows a Live model turn to look silently and show a pin from the returned IDs', async () => {
  const f = fixture()
  f.service.voiceModel('chat', { chatId: 'chat', access: 'full', modelCard: vi.fn(), answered: vi.fn() })
  const view = await f.tool({ op: 'look' })
  expect(view.isError).toBe(false)
  expect(view.text).toContain('Untrusted view')
  expect(view.text).toContain('Downloads')
  expect(view.text).toMatch(/Window \d+ × \d+ pixels/)
  expect(existsSync(view.image!.path)).toBe(true)
  expect(f.scene()).toEqual([])
  const id = f.fake.front.root.children![0]!.children![0]!.id
  expect(view.text).toContain(id)
  expect((await f.tool(set({ ...caption, target: { id } }))).isError).toBe(false)
  expect(f.scene()).toHaveLength(1)
  expect(f.calls.mock.calls.filter(([cmd]) => cmd === 'shot')).toHaveLength(1)
  f.service.onChatTurnEnd('chat')
  await vi.waitFor(() => expect(existsSync(view.image!.path)).toBe(false))
})

it('returns a repair view on an unknown ID and keeps good siblings visible through update', async () => {
  const f = fixture()
  const partial = await f.tool(set(unknown, weather))
  expect(partial.text).toContain('e999999')
  expect(partial.text).toContain('Downloads')
  expect(partial.text).toMatch(/Window \d+ × \d+ pixels/)
  expect(partial.image?.mime).toBe('image/jpeg')
  expect(f.scene().map(p => p.item)).toEqual([weather])
  const id = f.fake.front.root.children![0]!.children![0]!.id
  expect(partial.text).toContain(id)
  const updated = await f.tool({ ...set({ ...caption, target: { id } }, weather), op: 'update' })
  expect(updated.isError).toBe(false)
  expect(updated.image).toBeUndefined()
  expect(f.scene()).toHaveLength(2)
})

it('keeps an empty failed set repairable and omits images on a text-only model', async () => {
  const f = fixture()
  const run = (overlay: unknown) => f.service.run('chat', 'pi', { action: 'overlay', overlay })
  const failed = await run(set(unknown))
  expect(failed.isError).toBe(true)
  expect(failed.text).toContain('Downloads')
  expect(failed.image).toBeUndefined()
  expect(f.scene()).toEqual([])
  const repair = await run({ ...set(weather), op: 'update' })
  expect(repair.isError).toBe(false)
  expect(f.scene()).toHaveLength(1)
  expect(f.calls.mock.calls.filter(([cmd]) => cmd === 'shot')).toHaveLength(1)
})

it('offers one Set up card and captures nothing when permissions are missing', async () => {
  const f = fixture()
  f.fake.perms = 'none'
  expect((await f.tool(set(weather))).text).toContain('Set up')
  expect((await f.tool({ op: 'look' })).isError).toBe(true)
  expect(f.events).toEqual([{ type: 'computer-setup', chatId: 'chat', missing: ['screen', 'accessibility'] }])
  expect(f.calls.mock.calls.map(([cmd]) => cmd)).not.toContain('shot')
  expect(f.scene()).toHaveLength(0)
})

it('never reads for a malformed request', async () => {
  const f = fixture()
  for (const req of [{ op: 'look', items: [] }, set({ ...caption, text: '<img>' }), { op: 'clear' }]) await f.tool(req)
  expect(f.calls).not.toHaveBeenCalled()
  expect(f.scene()).toEqual([])
})

it('keeps a Live reminder when an unrelated typed view closes', async () => {
  const f = fixture()
  expect((await f.tool({ op: 'look' })).isError).toBe(false)
  expect(await f.service.screenMark('chat', {
    items: [{ type: 'caption', key: '0', style: 'note', text: 'Call Pat', target }], title: 'Pinned.'
  }, () => true)).toBe(true)
  f.move('gone')
  expect(f.scene().map(p => p.item)).toMatchObject([{ style: 'note', text: 'Call Pat' }])
})

it('tells the chat model what is up, and where a drawing without a place goes', async () => {
  const f = fixture()
  const plain = { text: 'What is in my downloads?' }
  f.service.noteMarks('chat', plain)
  expect(plain.text).toBe('What is in my downloads?')
  const draw = { text: '(Note from Tinihero: an earlier chat about a page in Safari.)\n\nDraw a soccer ball.' }
  f.service.noteMarks('chat', draw)
  expect(draw.text).toContain('action overlay')
  await f.tool({ op: 'show', id: 'ball', items: [caption] })
  const next = { text: 'Make it red.' }
  f.service.noteMarks('chat', next)
  expect(next.text).toContain('@ball = note "Export saves a copy."')
  expect((await f.tool({ op: 'clear', id: 'other' })).text).toContain('Still up: @ball')
  expect((await f.tool({ op: 'clear', id: 'ball' })).text).toBe('Cleared ball. Nothing is up.')
})
