import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { FakeComputer } from '../../../../scripts/lib/fake-computer.mjs'
import { InProcessHelper } from '../helper'
import { OverlayLayer, type Drawing } from '../overlay/layer'
import { overlayCommand, overlayPage } from '../overlay/page'
import { changeLine, staysPut } from '../overlay/handles'
import { WindowView } from '../overlay/view'
import type { Visibility } from '../overlay/watch'
import { ComputerService } from '../service'
import { Conversation } from './conversation'
import { parseLine } from './grammar'
import { drawsHere, missingCardContent, parseOverlay, screenRequest, shownText, showLine } from './overlay'

it.each([
  ['Show my workshop schedule', ['The dates are still unknown.', 'Waiting for the venue.']],
  ['Compare the options on screen', ['Option | Price', 'Coach | Unknown', 'Train | Not provided']],
  ['Compare the train fare to the other fare', ['Fare | Amount', 'Train | 18 euros', 'Other fare | Not visible yet']],
  ['Compare the two fares on screen', ['Feature | Train | Coach', 'Price | 18 euros | Unknown', 'Duration | 2 hours | Not provided']],
  ['Put my shopping list up', ['Nothing to list yet.']]
])('rejects a card that only reports missing content for %j', (request, lines) => {
  const style = lines[0]?.includes('|') ? 'table' : 'list'
  expect(missingCardContent({ style, lines }, request)).toBe(true)
})

it.each([
  ['Put the total up on the screen.', ['Total: 37 euros']],
  ['Put the total up on the screen.', ['Total: 0 euros']],
  ['Show the sum of five minus five on the screen.', ['0']],
  ['Show my train and coach comparison', ['Option | Price | Duration', 'Train | 12 euros | 2 hours', 'Coach | 18 euros | Not provided']],
  ['Show the two fares side by side', ['Feature | Train | Coach', 'Price | 18 euros | 12 euros']],
  ['Put my shopping list up.', ['Oats', 'Lemons']],
  ['Show a blank workshop schedule.', ['Date: TBD', 'Venue: TBD']],
  ['Put three rainy-afternoon ideas up on the screen.', ['Read a book', 'Set up a board game', 'Bake biscuits']],
  ['Write “The total is unknown” on my screen.', ['The total is unknown']]
])('keeps content explicitly requested for %j', (request, lines) => {
  const style = lines[0]?.includes('|') ? 'table' : 'list'
  expect(missingCardContent({ style, lines }, request)).toBe(false)
})

it('distinguishes an empty card heading from requested caption text', () => {
  expect(missingCardContent({ style: 'note', title: 'The total', lines: [] }, 'Put the total up on the screen.')).toBe(true)
  expect(missingCardContent({ style: 'note', title: 'Out for lunch', lines: [] }, 'Write “Out for lunch” on the screen.')).toBe(false)
  expect(missingCardContent({ style: 'note', title: 'Lunch with Nora at 12:30', lines: [] }, 'Put my lunch plan on the screen.')).toBe(false)
})

const frame = { x: -1240, y: 80, w: 1000, h: 700 }
const metrics = [
  ['Temperature 42 degrees', 422, 182, 156, 100],
  ['High 44 degrees, low 35 degrees', 124, 456, 178, 48],
  ['Precipitation 60 percent', 448, 456, 104, 48],
  ['Wind speed 12 miles per hour', 713, 456, 148, 48]
] as const
const goal = 'Go into the Weather app and highlight the most important metrics for tomorrow in New York.'
const commands = 'circle e901 Temperature | highlight e902 High / low | highlight e903 Precipitation | highlight e904 Wind'
const cleanup: (() => void)[] = []
afterEach(() => {
  cleanup.splice(0).forEach(f => f())
  vi.useRealTimers()
})

function weather(text: string[], vision: string[] = [], visual = true, picked = '0') {
  const dir = mkdtempSync(join(tmpdir(), 'helm-weather-'))
  const mac = new FakeComputer({ live: true })
  const app = mac.front = mac.apps[0]!
  app.name = 'Weather'
  app.window = 'New York'
  app.root.children = metrics.map(([label, x, y, w, h], i) => ({
    id: 'e' + (i+901), role: 'AXStaticText', label: 'Tomorrow ' + label, frame: [x+frame.x,y+frame.y,w,h]
  }))
  const window = app.pid * 10
  mac.windowFrames.set(window, [frame.x, frame.y, frame.w, frame.h])
  const calls: unknown[] = []
  const handle = mac.handle.bind(mac)
  mac.handle = async (req, gen) => {
    calls.push(req.cmd)
    if (req.cmd === 'watch' && req.frames) {
      for (const time of [1,2]) mac.onEvent({ event: 'frame', app, watch: req.watch, window, captured_ms: time, time_ms: time,
        width: 800, height: 560, frame: mac.windowFrames.get(window), jpeg: 'fixture' + time })
    }
    const result = await handle(req, gen)
    if (req.cmd === 'perms') Object.assign((result.result as { capabilities: object }).capabilities, { frames: true })
    return result
  }
  const helper = new InProcessHelper(mac)
  let scene: Drawing[] = []
  let move!: (v: Visibility) => void
  let visible: Visibility = { frame }
  const overlays = new OverlayLayer({
    dataDir: dir, enabled: () => true, paint: value => { scene = value },
    observe: (_id, _pid, fn) => { move = fn; fn(visible); return () => {} },
    source: new WindowView(helper, dir)
  })
  const images: string[] = []
  const prompts: string[] = []
  const spoken: string[] = []
  const classify = vi.fn(async () => 'en WAIT')
  const service = new ComputerService({
    helper, overlays, shotsDir: dir, enabled: () => true, unavailable: () => null,
    self: { pid: 9999, bundleIds: [] }, emit() {}, classify,
  })
  const handover = vi.fn()
  const voice = new Conversation(service, 'weather', 'full', {
    emit(e) { if (e.type === 'live-speech' && e.turn) handover() }, say: line => spoken.push(line), quiet() {}, activity() {}
  }, { names: ['Weather'] }, { working: () => false, cancel() {}, models: () => [{
    id: 'flash', images: visual, pick: async () => picked, async *stream(prompt, _signal, sample) {
      if (sample) {
        images.push(sample.jpeg)
        yield vision.shift() ?? 'say The window is covered.'
      } else {
        prompts.push(prompt)
        yield text.shift() ?? 'say I could not place the overlay.'
      }
    }
  }] })
  voice.context({ brain: 'claude', access: 'full', chatId: 'weather' })
  cleanup.push(() => { voice.dispose(); service.stopAll(); overlays.clearAll(); rmSync(dir, { recursive: true, force: true }) })
  async function say(words: string) {
    voice.receive({ type: 'words', text: words, role: 'user', final: true })
    await vi.waitFor(() => expect(voice.busy && !handover.mock.calls.length).toBe(false), { interval: 5 })
  }
  return { voice, handover, mac, app, calls, prompts, spoken, images, classify, say, overlays, scene: () => scene,
    cover: () => { visible = 'hidden' }, move: (v: Visibility) => move(v) }
}

it('uses the four accessible Weather values and labels, follows a move and clears locally', async () => {
  const f = weather(['read Weather\nmore', commands + '\nsay I marked the forecast.', 'clear\nsay Cleared it.'])
  await f.say(goal)
  expect(f.prompts).toHaveLength(2)
  expect(f.handover).not.toHaveBeenCalled()
  expect(f.spoken).toEqual([])
  expect(f.images).toEqual([])
  const marks = f.scene().filter(p => p.item.type === 'mark')
  expect(marks).toHaveLength(4)
  for (const [i, [,x,y,w,h]] of metrics.entries()) {
    const bounds = marks[i]!.bounds
    expect(bounds.x).toBeCloseTo(frame.x+x)
    expect(bounds.y).toBeCloseTo(frame.y+y)
    expect(bounds.w).toBeCloseTo(w)
    expect(bounds.h).toBeCloseTo(h)
  }
  expect(f.scene().filter(p => p.item.type === 'caption')).toHaveLength(4)
  expect(f.calls).not.toContain('shot')
  f.move({ frame: { ...frame, x: -800 } })
  expect(f.scene()[0]?.bounds.x).toBeCloseTo(-378)
  await f.say('Clear.')
  expect(f.scene()).toEqual([])
})

it('handles the spoken follow-up without the fragment classifier and accepts plain screen text', async () => {
  const f = weather(['circle e901\nsay Here it is.', 'note Bring an umbrella tomorrow.\nsay Added it.'])
  await f.say('Yeah. Could you, like, uh, draw some- something important? Uh, like some, like, uh, yeah, like circle the temperature or highlight it?')
  expect(f.classify).not.toHaveBeenCalled()
  expect(f.scene()[0]?.item).toMatchObject({ shape: 'circle', target: { id: 'e901' } })
  await f.say('Write text on my screen.')
  expect(f.scene()).toHaveLength(2)
  expect(f.scene()[1]?.item).toMatchObject({ style: 'note', text: 'Bring an umbrella tomorrow.' })
  expect(f.calls).not.toContain('act')
})

it('recovers missing element bounds from only the latest approved frame and stays until the window closes', async () => {
  const f = weather(['circle e901', 'see Weather\nmore'], ['circle 422,260,156,143 | label 422,260,156,143 Temperature | arrow 200,330 422,260,156,143\nsay There it is.'])
  Object.assign(f.app.root.children![0]!, { frame: [0,0,0,0] })
  vi.useFakeTimers()
  await f.say('Circle the temperature.')
  expect(f.images).toEqual(['fixture2'])
  expect(f.scene()[0]?.bounds).toMatchObject({ x: -818, y: 262, w: 156 })
  expect(f.scene().map(p => p.item.type)).toEqual(['mark','caption','anchor','arrow'])
  expect(f.calls).not.toContain('shot')
  expect(f.calls).not.toContain('act')
  vi.advanceTimersByTime(19_000)
  expect(f.overlays.active).toBe(true)
  vi.advanceTimersByTime(1100)
  expect(f.overlays.active).toBe(true)
  f.move('gone')
  expect(f.overlays.active).toBe(false)
  expect(f.scene()).toEqual([])
})

it('uses frame boxes directly when Weather paints the forecast without readable elements', async () => {
  const f = weather(['see Weather\nmore'], ['highlight 124,651,178,69 High / low | highlight 448,651,104,69 Precipitation\nsay Marked both values.'])
  f.app.root.children = []
  await f.say(goal)
  expect(f.prompts).toHaveLength(1)
  expect(f.images).toEqual(['fixture2'])
  expect(f.scene()).toHaveLength(4)
  expect(f.scene()[0]?.bounds.x).toBeCloseTo(-1116)
  expect(f.scene()[2]?.bounds.y).toBeCloseTo(535.7)
  expect(f.calls).not.toContain('shot')
})

it('does not accept invented boxes from text or capture after recording permission is denied', async () => {
  const f = weather(['circle 422,260,156,143', 'circle e901', 'circle e901'])
  f.mac.perms = 'ax'
  await f.say('Circle the temperature.')
  // A model that can ask for the picture takes over.
  expect(f.handover).toHaveBeenCalledOnce()
  expect(f.calls).not.toContain('shot')
  expect(f.images).toEqual([])
  expect(f.scene()).toEqual([])
})

it('does not turn a screen note into typing in the focused app', async () => {
  const f = weather(['note Hello\nsay I added it.'])
  await f.say('Write Hello on my screen.')
  expect(f.calls).not.toContain('act')
  expect(f.scene()[0]?.item).toMatchObject({ style: 'note', text: 'Hello' })
})

it('never claims success for a covered app', async () => {
  const f = weather(['circle e901'], ['circle e901', 'circle e901'])
  f.cover()
  await f.say('Circle the temperature.')
  expect(f.handover).not.toHaveBeenCalled()
  expect(f.spoken).not.toContain('Circled it.')
  expect(f.overlays.active).toBe(false)
})

it('keeps canvas drawing separate and rejects malformed batches, markup and off-window coordinates', () => {
  expect(screenRequest('Draw a circle on the canvas')).toBe(false)
  expect(screenRequest('Type highlight the price')).toBe(false)
  expect(screenRequest('Click the red circle in Weather')).toBe(false)
  expect(screenRequest('Show a chart on my screen')).toBe(false)
  expect(screenRequest('Okay. Can you highlight something or what are you doing?')).toBe(true)
  for (const line of ['note <img>', 'note https://example.test', 'circle e1 | t hello', 'highlight 990,2,20,2',
    'circle 1,2', 'arrow e1', 'arrow e1 e1', 'clear e3', 'label e9', 'highlight e1 |', 'circle -1,0,4,4'])
    expect(parseLine(line)).toBeNull()
  expect(parseLine('clear')).toHaveProperty('overlay')
})

it('turns words into a card that fits them', () => {
  const card = (style: string, title: string, lines: string[]) => parseOverlay(showLine({ style, title, lines }) ?? '')?.items
  expect(card('steps', 'Pour over', ['Boil water', 'Rinse the filter'])).toMatchObject([
    { type: 'card', title: 'Pour over', body: { kind: 'steps', lines: ['Boil water', 'Rinse the filter'] } }])
  expect(card('table', 'Train or bus', ['| Way | Time |', '|---|---|', '| Train | 2 h |', '| Bus | 4 h |'])).toMatchObject([
    { title: 'Train or bus', body: { kind: 'table', columns: ['Way', 'Time'], rows: [['Train', '2 h'], ['Bus', '4 h']] } }])
  // The corner above the row names is often left empty.
  expect(card('table', 'Train or bus', ['|Time|Price', 'Train|2 h|€29', 'Bus|4 h|€15'])).toMatchObject([
    { body: { kind: 'table', columns: ['–', 'Time', 'Price'], rows: [['Train', '2 h', '€29'], ['Bus', '4 h', '€15']] } }])
  // A ragged table and a note of several lines still go up, as a list.
  expect(card('table', '', ['Way | Time', 'Train'])).toMatchObject([{ title: 'List', body: { lines: ['Way, Time', 'Train'] } }])
  expect(card('note', 'Trip', ['Passport', 'Charger'])).toMatchObject([{ title: 'Trip', body: { kind: 'list' } }])
  expect(card('note', '', ['Back at noon'])).toMatchObject([{ type: 'caption', style: 'note', text: 'Back at noon' }])
  expect(card('banner', 'Sign', ['Back at noon'])).toMatchObject([{ style: 'banner', text: 'Back at noon' }])
  expect(card('list', 'Odd [title]', ['a | b; c', 'x -> y', '3 < 5'])).toMatchObject([
    { title: 'Odd title', body: { lines: ['a, b, c', 'x → y', '3 less than 5'] } }])
  expect(showLine({ style: 'list', title: 'Empty', lines: [1] })).toBeUndefined()
  expect(parseOverlay(showLine({ style: 'list', title: '', lines: ['see https://example.test'] })!)).toBeNull()
  expect(shownText(card('steps', 'Tea', ['Boil', 'Pour'])!)).toBe('**Tea**\n\n1. Boil\n2. Pour')
})

it('replaces the card of the same subject and keeps the others', async () => {
  const line = (title: string, lines: string[]) => showLine({ style: 'list', title, lines }) + '\nsay It is up.'
  const f = weather([line('Shopping', ['Milk']), line('Packing', ['Socks']), line('Shopping', ['Milk', 'Lemons'])])
  await f.say('Put my shopping list on screen.')
  await f.say('And a packing list.')
  await f.say('Add lemons to the shopping.')
  expect(f.scene().map(p => p.item)).toMatchObject([
    { title: 'Shopping', body: { lines: ['Milk', 'Lemons'] } }, { title: 'Packing', body: { lines: ['Socks'] } }])
  expect(f.calls).not.toContain('act')
})

// Feed the real drawing page and placement command to an offscreen Electron
// fixture without sharing a profile or reading any desktop window.
it.skipIf(!process.env.HELM_OVERLAY_PROOF)('exports the Weather overlay for visual checks', async () => {
  const f = weather([commands + '\nsay Marked them.', 'see Weather\nmore'], ['clear | note Bring an umbrella tomorrow. | arrow 690,420 500,634\nsay I added it.'])
  const bounds = { ...frame, width: frame.w, height: frame.h }
  const render = () => overlayCommand(f.scene(), bounds, '#2f6fe4', false, false)
  await f.say(goal)
  expect(f.scene()).toHaveLength(8)
  const command = render()
  await f.say('Write a note on my screen and point to the rain chance.')
  expect(f.scene()).toHaveLength(3)
  // Vitest stubs CSS imports (even ?raw).
  const css = readFileSync(new URL('../overlay/page.css', import.meta.url), 'utf8')
  const page = overlayPage.replace('<style></style>', '<style>' + css + '</style>')
  const electron = createRequire(import.meta.url)('electron')
  execFileSync(electron, ['--js-flags=--max-old-space-size=2048', '--mute-audio', 'scripts/computer/weather-overlay.cjs'], {
    input: JSON.stringify({ metrics, page, command, pointer: render() }), timeout: 15_000
  })
}, 20_000)

it('stacks independent calls, replaces by name and clears one or all without touching the app', async () => {
  const long = 'Remember to bring the paper map, check the trail and pack water. '.repeat(4).trim()
  const f = weather(['@rain box e903', '@wind underline e904', '@packing note ' + long,
    '@rain spotlight e902', 'clear @wind', 'clear'].map(line => line + '\nsay All set.'))
  await f.say('Show the chance of rain.')
  await f.say('Add wind.')
  await f.say('Add this note ' + long)
  expect(long.length).toBeGreaterThan(240)
  expect(f.scene().map(p => p.item)).toMatchObject([{ shape: 'box' }, { shape: 'underline' }, { text: long }])
  await f.say('Change the rain mark.')
  expect(f.scene().map(p => p.item)).toMatchObject([{ shape: 'spotlight' }, { shape: 'underline' }, { text: long }])
  await f.say('Remove wind.')
  expect(f.scene().map(p => p.item)).toMatchObject([{ shape: 'spotlight' }, { text: long }])
  f.move('gone')
  expect(f.scene().map(p => p.item)).toMatchObject([{ text: long }])
  await f.say('Clear everything.')
  expect(f.scene()).toEqual([])
  expect(f.overlays.active).toBe(false)
  expect(f.calls).not.toContain('act')
})

it('removes only the badge whose control leaves the screen', async () => {
  const f = weather(['badges e901 e902 e903\nsay Here is the order.'])
  await f.say('Number those three.')
  expect(f.scene().map(p => p.item)).toMatchObject([{ text: '1' }, { text: '2' }, { text: '3' }])
  f.app.root.children!.splice(1, 1)
  await vi.waitFor(() => expect(f.scene().map(p => p.item)).toMatchObject([{ text: '1' }, { text: '3' }]))
  expect(f.calls).not.toContain('act')
})

it('shows a timer during a stalled launch and needs no app window for a note', async () => {
  const f = weather(['open Weather\nsay Opening Weather.', 'timer 90\nsay Started.', 'note Pack lightly.\nsay Done.'])
  const handle = f.mac.handle.bind(f.mac)
  let resume!: () => void
  f.mac.handle = async (req, gen) => {
    if (req.cmd === 'act' && !resume) await new Promise<void>(r => { resume = r })
    return handle(req, gen)
  }
  const send = (text: string) => f.voice.receive({ type: 'words', text, role: 'user', final: true })
  send('Bring up Weather.')
  await vi.waitFor(() => expect(resume).toBeDefined())
  try {
    send('Start a minute and a half timer.')
    await vi.waitFor(() => expect(f.scene()[0]?.item).toMatchObject({ style: 'timer', text: '90' }))
    send('Pin this reminder.')
    await vi.waitFor(() => expect(f.scene()[1]?.item).toMatchObject({ style: 'note', text: 'Pack lightly.' }))
    for (const x of [-1920, 0]) {
      const command = overlayCommand(f.scene(), { x, y: 0, width: 1920, height: 1080 }, '#2f6fe4', true, true)
      expect(command).toContain('"timer"')
      expect(command).toContain('Pack lightly.')
    }
    expect(f.calls).not.toContain('shot')
  } finally { resume() }
  await vi.waitFor(() => expect(f.voice.busy).toBe(false))
  expect(f.calls.filter(c => c === 'act')).toHaveLength(1)
})

it('checks bounds twice and speaks the actual missing target instead of taking other actions', async () => {
  const f = weather(['read Weather\nmore', 'circle e903', 'c e903'], [], false)
  Object.assign(f.app.root.children![2]!, { frame: [0,0,0,0] })
  await f.say('Mark the chance of rain.')
  expect(f.calls.filter(c => c === 'resolve')).toHaveLength(2)
  expect(f.spoken.at(-1)).toContain('Precipitation')
  expect(f.calls).not.toContain('act')
  expect(f.scene()).toEqual([])
})

it('re-reads once after a miss and uses the fresh bounds', async () => {
  const f = weather(['read Weather\nmore', 'circle e902\nsay Here it is.'], [], false)
  const handle = f.mac.handle.bind(f.mac)
  let attempts = 0
  f.mac.handle = async (req, gen) => {
    if (req.cmd === 'resolve' && ++attempts === 1) return { ok: true, result: { targets: [] } }
    return handle(req, gen)
  }
  await f.say('Circle the daily range.')
  expect(attempts).toBe(2)
  expect(f.scene()[0]?.item).toMatchObject({ shape: 'circle', target: { id: 'e902' } })
  expect(f.calls).not.toContain('act')
})

it('replaces all marks only once the entire new batch resolves', async () => {
  const f = weather(['note Keep this.\nsay Pinned.', 'clear | circle e901 | box e902',
    'clear | underline e903 | note Check today.\nsay Updated.'], [], false)
  await f.say('Add a reminder.')
  Object.assign(f.app.root.children![1]!, { frame: [0,0,0,0] })
  await f.say('Replace it with a circle and box.')
  expect(f.scene().map(p => p.item)).toMatchObject([{ text: 'Keep this.' }])
  await f.say('Instead underline the rain chance with this note.')
  expect(f.scene().map(p => p.item)).toMatchObject([{ shape: 'underline' }, { text: 'Check today.' }])
  expect(f.calls).not.toContain('act')
})

it('lets the model repair an invalid mark without falling back to an app action', async () => {
  const f = weather(['readForOverlay\nmore', 'retryOverlay\nmore', 'clear|highlight e902\nsay I marked the range.'], [], false)
  await f.say('Show me the range.')
  expect(f.scene().map(p => p.item)).toMatchObject([{ shape: 'highlight' }])
  expect(f.calls).not.toContain('act')
  expect(f.spoken).toEqual([])
})

it('adds new targets and labels without repainting strokes across overlapping batches in one request', async () => {
  const f = weather(['highlight e901 | highlight e902\nmore',
    'highlight e902 | highlight e903 | label e902 Range\nsay I marked those three.'])
  await f.say('Show three values and label the range.')
  expect(f.scene().map(p => p.item)).toMatchObject([
    { target: { id: 'e901' } }, { target: { id: 'e902' } }, { target: { id: 'e903' } }, { text: 'Range' }
  ])
  expect(f.calls).not.toContain('act')
})

it('boxes what it jumped to although the normal, shorter view does not list it', async () => {
  const f = weather(['find wind speed', 'done'], [], false)
  const handle = f.mac.handle.bind(f.mac)
  let watching: unknown
  let at = 10
  f.mac.handle = async (req, gen) => {
    if (req.cmd === 'outline') return { ok: true, result: { stamp: 1, window: 'New York', cut: false, elements: 900, rows: [['text', 'Wind speed 12 miles per hour', -1, 0]] } }
    if (req.cmd === 'reveal') return { ok: true, result: { shown: true, how: 'action', id: 'e904' } }
    if (req.cmd === 'watch' && req.frames) watching = req.watch
    const r = await handle(req, gen)
    if (req.cmd === 'perms') Object.assign((r.result as { capabilities: object }).capabilities, { find: true })
    if (req.cmd === 'tree') {
      const result = r.result as { text: string }
      result.text = result.text.split('\n').filter(l => !l.includes('e904')).join('\n')
      // The scrolled window is drawn only now.
      const window = f.app.pid * 10
      f.mac.onEvent({ event: 'frame', app: f.app, watch: watching, window, captured_ms: ++at, time_ms: at, width: 800, height: 560, frame: f.mac.windowFrames.get(window), jpeg: 'later' })
    }
    return r
  }
  await f.say('Where is the wind speed?')
  // The caller sees the box, so there is nothing to say.
  expect(f.spoken).toEqual([])
  expect(f.scene()).toHaveLength(1)
  expect(f.scene()[0]).toMatchObject({ item: { shape: 'box', target: { id: 'e904' } } })
  expect(f.calls).not.toContain('act')
})

it('never ends a search that found nothing in silence', async () => {
  const f = weather(['find snow depth', 'done', 'say Snow depth is not on this page.'], [], false)
  const handle = f.mac.handle.bind(f.mac)
  f.mac.handle = async (req, gen) => {
    if (req.cmd === 'outline') return { ok: true, result: { stamp: 1, window: 'New York', cut: false, elements: 900, rows: [] } }
    const r = await handle(req, gen)
    if (req.cmd === 'perms') Object.assign((r.result as { capabilities: object }).capabilities, { find: true })
    return r
  }
  await f.say('Where is the snow depth?')
  expect(f.spoken).toHaveLength(1)
  expect(f.scene()).toEqual([])
})

/** One thing in the window, found under its own number. */
function finding(replies: string[], kind: string, role: string, label: string, picked = '0') {
  const f = weather(replies, [], false, picked)
  const handle = f.mac.handle.bind(f.mac)
  Object.assign(f.app.root.children![3]!, { role, label })
  f.mac.handle = async (req, gen) => {
    if (req.cmd === 'outline') return { ok: true, result: { stamp: 1, window: 'New York', cut: false, elements: 900, rows: [[kind, label, -1, 0]] } }
    if (req.cmd === 'reveal') return { ok: true, result: { shown: true, how: 'action', id: 'e904' } }
    const r = await handle(req, gen)
    if (req.cmd === 'perms') Object.assign((r.result as { capabilities: object }).capabilities, { find: true })
    return r
  }
  return f
}

it.each([
  // A link or a tab is opened at once. The user sees it, so there is nothing to say and nothing to box.
  ['link', 'AXLink', 'Ten day forecast', ['findToOpen forecast', 'done'], 1, 0],
  // A button can do anything: that press is the model's own step, with the checks of every step.
  ['button', 'AXButton', 'Ten day forecast', ['findToOpen forecast\nmore', 'c e904', 'done'], 1, 0],
  ['button', 'AXButton', 'Ten day forecast', ['findToOpen forecast\nmore', 'done', 'done'], 0, 0],
  // What does something is never pressed on the way, and a switch is only shown.
  ['link', 'AXLink', 'Delete forecast', ['findToOpen forecast\nmore', 'done', 'done'], 0, 0],
  ['switch', 'AXCheckBox', 'Forecast alerts', ['findToOpen forecast', 'done'], 0, 1],
  ['link', 'AXLink', 'Ten day forecast', ['find forecast', 'done'], 0, 1]
])('a found %s (%s, %s) after %j', async (kind, role, label, replies, presses, boxes) => {
  const f = finding(replies, kind, role, label)
  await f.say('Go to the forecast.')
  expect(f.calls.filter(c => c === 'act')).toHaveLength(presses)
  expect(f.scene()).toHaveLength(boxes)
  // Nothing opened and nothing shown is never the end of it: it is handed on, out loud.
  expect(f.spoken).toHaveLength(presses || boxes ? 0 : 1)
})

it('says what it is when it has another name than the user used', async () => {
  const f = finding(['find how strong the breeze is', 'done'], 'text', 'AXStaticText', 'Wind speed 12 miles per hour', '1')
  await f.say('Where does it say how strong the breeze is?')
  expect(f.scene()).toHaveLength(1)
  expect(f.spoken).toEqual(['Here it is: Wind speed 12 miles per hour.'])
})

it('marks a location-only result and continues from an action result', async () => {
  for (const [line, pressed] of [['find wind speed', 0], ['findToChange wind speed', 1]] as const) {
    const f = weather([line + '\nmore', 'c e904\nmore', 'done', 'done'], [], false)
    const handle = f.mac.handle.bind(f.mac)
    f.app.root.children![3]!.role = 'AXCheckBox'
    f.mac.handle = async (req, gen) => {
      if (req.cmd === 'outline') return { ok: true, result: { stamp: 1, window: 'New York', cut: false, elements: 900, rows: [['switch', 'Wind speed 12 miles per hour', -1, 0]] } }
      if (req.cmd === 'reveal') return { ok: true, result: { shown: true, how: 'action', id: 'e904' } }
      const r = await handle(req, gen)
      if (req.cmd === 'perms') Object.assign((r.result as { capabilities: object }).capabilities, { find: true })
      return r
    }
    await f.say(pressed ? 'Find the wind speed setting and turn it on.' : 'Where is the wind speed?')
    expect(f.calls.filter(c => c === 'act')).toHaveLength(pressed)
  }
})

it.each(['0', '1'])('reuses a staged Find and stops when the star is on (initially %s)', async initial => {
  const words = 'Find the forecast and star it.'
  const f = finding(['find forecast\ndone', 'c e904\nmore', 'say I’ll look into that and tell you.'], 'switch', 'AXCheckBox', 'Star forecast')
  const control = f.app.root.children![3]!
  Object.assign(control, { value: initial, press: 'toggle' })

  f.voice.receive({ type: 'words', text: words, role: 'user', final: false })
  await vi.waitFor(() => expect(f.prompts).toHaveLength(1), { interval: 5 })
  await f.say(words)

  expect(f.calls.filter(c => c === 'act')).toHaveLength(initial === '0' ? 1 : 0)
  expect(control.value).toBe('1')
  expect(f.prompts[1]).toContain('Finding it made no change.')
  expect(f.prompts).toHaveLength(2)
  expect(f.spoken).toEqual([])
  expect(f.handover).not.toHaveBeenCalled()
})

// 19.12.2026, a real call: a ball drawn by the chat's model top right, "make it big and in the middle" put up a second
// one, and "remove the top right one, keep the middle one" took both while she said the big one stays.
const ball = (id: string, x = 70, y = 4, d = 24) => ({ op: 'show', id, items: [
  { key: 'o', type: 'mark', shape: 'circle', target: { percent: [x, y, d, d] } },
  { key: 'p', type: 'mark', shape: 'circle', target: { percent: [x + d / 3, y + d / 3, d / 3, d / 3] } },
  { key: 'q', type: 'mark', shape: 'underline', target: { percent: [x + d / 4, y + d / 2, d / 2, 1] } }
] })
const drawn = (f: ReturnType<typeof weather>, overlay: unknown) => f.overlays.tool('weather', overlay, false, async () => f.app as never)

it('tells the call what is up by name and place, and nothing when nothing is', async () => {
  const f = weather(['say Hello.', 'say Hello again.'])
  await f.say('Hi Tinihero.')
  expect(JSON.parse(f.prompts[0]!)).not.toHaveProperty('marksUp')
  await drawn(f, ball('soccer-ball'))
  await f.say('Hi again Tinihero.')
  expect(JSON.parse(f.prompts[1]!).marksUp).toContain('@soccer-ball = drawing "soccer ball", top right')
})

it('moves and resizes the one that is up instead of adding a second', async () => {
  const f = weather(['place @soccer-ball center big\nsay Added a big ball.'])
  await drawn(f, ball('soccer-ball'))
  await f.say('Make it big and in the middle.')
  expect(f.scene()).toHaveLength(3)
  const { x, y, w, h } = f.scene()[0]!.bounds
  expect([(x + w / 2 - frame.x) / frame.w, (y + h / 2 - frame.y) / frame.h]).toEqual([expect.closeTo(.5), expect.closeTo(.5)])
  expect(w / frame.w).toBeCloseTo(.72)
  // Its parts keep their place inside it.
  expect(f.scene()[1]!.bounds.w / w).toBeCloseTo(1 / 3)
  expect(f.spoken).toEqual(['The drawing "soccer ball" is now in the middle, big.'])
})

it('grows a drawing close to the edge without relocating it to the middle', async () => {
  const f = weather(['place @soccer-ball big'])
  await drawn(f, ball('soccer-ball'))
  await f.say('Make it bigger.')
  const { x, y, w, h } = f.scene()[0]!.bounds
  expect(w / frame.w).toBeCloseTo(.48)
  expect((x + w / 2 - frame.x) / frame.w).toBeCloseTo(.76)
  expect((y + h / 2 - frame.y) / frame.h).toBeCloseTo(.24)
  expect(f.spoken).toEqual(['The drawing "soccer ball" is now top right, big.'])
})

it('removes the one the user names, keeps the other, and says what is really still up', async () => {
  const f = weather(['clear @small-ball\nsay Both are gone.', 'clear @small-ball', 'say That one is already gone.'])
  await drawn(f, ball('small-ball'))
  const second = await drawn(f, ball('big-ball', 14, 14, 72))
  expect(second.text).toContain('Also still up: @small-ball = drawing "small ball", top right')
  await f.say('Remove the top right one, keep the middle one.')
  expect(new Set(f.scene().map(p => p.group))).toEqual(new Set(['weather/big-ball']))
  expect(f.spoken).toEqual(['Removed the drawing "small ball" (top right). The drawing "big ball" (middle, big) stays up.'])
  // A name that is gone changes nothing.
  await f.say('Remove the small one.')
  expect(f.scene()).toHaveLength(3)
  expect(f.prompts.at(-1)).toContain('Nothing is up with that name')
})

it('lets the chat model clear a note of the fast model by name, and tells it when a name is wrong', async () => {
  const f = weather(['note Buy milk.\nsay Up.', '@show-packing list [Packing] Socks; Map\nsay Up.'])
  await f.say('Put buy milk on my screen.')
  await f.say('Put my packing list on my screen.')
  const up = f.overlays.list('weather')
  expect(up).toEqual([{ name: expect.stringMatching(/^mark\d+$/), what: 'note "Buy milk."', where: 'top right' },
    { name: 'show-packing', what: 'list "Packing"', where: 'right, below the note "Buy milk."' }])
  const wrong = await drawn(f, { op: 'clear', id: 'milk' })
  expect(wrong.isError).toBe(true)
  expect(wrong.text).toContain('@show-packing')
  expect(f.scene()).toHaveLength(2)
  expect((await drawn(f, { op: 'clear', id: up[0]!.name })).text).toContain('Still up: @show-packing')
  expect(f.scene()).toHaveLength(1)
})

it('places a card where the user wants it and leaves a mark on a control where it is', async () => {
  const f = weather(['@show-packing list [Packing] Socks; Map\nsay Up.', 'place @show-packing center big', 'read Weather\nmore', '@temp circle e901\nsay Circled.', 'place @temp center', 'say It marks the temperature.'])
  await f.say('Put my packing list on my screen.')
  await f.say('Bigger, and in the middle.')
  expect(f.scene()[0]?.item).toMatchObject({ target: { region: 'center' }, scale: 1.6 })
  expect(f.spoken.at(-1)).toBe('The list "Packing" is now in the middle, big.')
  await f.say('Circle the temperature.')
  await f.say('Move the circle to the middle.')
  expect(f.scene().find(p => p.item.type === 'mark')?.item.target).toEqual({ id: 'e901' })
  expect(f.prompts.at(-1)).toContain('can’t be moved')
})

it('reads only whole commands for one mark', () => {
  expect(parseOverlay('clear @a @b')).toMatchObject({ drop: ['a', 'b'], items: [] })
  expect(parseOverlay('clear')).toMatchObject({ drop: [] })
  expect(parseOverlay('place @a bottom-left small')).toMatchObject({ name: 'a', place: { region: 'bottom-left', size: 'small' } })
  for (const bad of ['place @a', 'place @a huge', 'place @a center middle', 'place a center', 'clear @a b']) expect(parseOverlay(bad)).toBeNull()
})

it('knows when a drawing has no place but the user\'s own screen', () => {
  for (const words of ['Could you draw on my, uh, screen a calculation? Uh-', 'Draw a soccer ball.', 'Draw a house with a window and a door', 'draw me a map of the bus stops',
    'Give me a visual of a soccer ball, draw it yourself', 'Can you draw a cat please', 'Write the total on my screen', 'Draw the sun over the sea'])
    expect(drawsHere(words), words).toBe(true)
  for (const words of ['Draw a studded toy brick in that', 'Draw a cat on kleki.com', 'Draw a brick on that paint website', 'Draw a cat in Freeform', 'Open a paint site and draw a brick',
    'Draw a circle around the price', 'Draw an arrow to the menu', 'Draw the login screen', 'Draw an svg icon of a cat', 'Draw a chart component', 'Look up the score and write it on my screen',
    'Draw a cat in this app', 'Draw a diagram in the readme file', 'What did I draw yesterday?', 'Draw a brick there'])
    expect(drawsHere(words), words).toBe(false)
})

it.each([['Shrink it a bit.', undefined], ['Blow that up.', undefined], ['Make it small, top left.', 'top-left'], ['Bigger, in the middle.', 'top-left']])('moves a resized drawing only to a spot the user named: %s', (words, region) =>
  expect(staysPut({ size: 'small', region: 'top-left' }, words).region).toBe(region))
it('says the new size when the place did not change', () => {
  const sun = [{ name: 'sun', what: 'drawing "sun"', where: 'top right' }]
  expect(changeLine(sun, sun, 'sun', 'small')).toBe('The drawing "sun" is now smaller, top right.')
})
