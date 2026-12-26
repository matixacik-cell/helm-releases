import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { EngineEvent } from '@shared/engine'
import { piModelSeesImages } from '@shared/providers'
import { InProcessHelper } from '../helper'
import { ComputerService, parseInput } from '../service'
import { SetupFlow } from '../setup'
import { ReplayMac, type Scene } from './replay-mac'
import { desktopRequests } from './recorded'
import { Conversation } from './conversation'
import { USER_INPUT } from './session'

const cleanup: (() => void)[] = []
afterEach(() => cleanup.splice(0).forEach(f => f()))

function replay(scene: Scene) {
  const mac = new ReplayMac(scene)
  const dir = mkdtempSync(join(tmpdir(), 'helm-desktop-'))
  const events: EngineEvent[] = []
  const emit = (event: EngineEvent) => { events.push(event) }
  const service = new ComputerService({
    helper: new InProcessHelper(mac), reader: mac.reader, enabled: () => true, unavailable: () => null,
    shotsDir: dir, self: { pid: 9999, bundleIds: [] }, emit
  })
  const actions = () => mac.log.filter(a => a.do)
  cleanup.push(() => {
    service.stopAll()
    mac.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { mac, service, actions, events, emit }
}

it.each(['refusing', 'painted'] as const)('returns positioned text to direct reads on %s', async scene => {
  const { service, mac, events } = replay(scene)
  mac.front = mac.get('Google Chrome')
  for (const [brain, images] of [['pi', false], ['pi', true], ['claude', true]] as const) {
    const result = await service.run('test', brain, { action: 'tree', app: 'Google Chrome' }, { images })
    expect(result.image).toBeUndefined()
    expect(result.text).toContain('p1 text "Address and search bar" at 95,40')
    expect(result.text).toContain('640x400')
  }
  expect(events.filter(e => e.type === 'computer-shot')).toHaveLength(0)
  await service.run('test', 'pi', { action: 'shot', app: 'Google Chrome' })
  expect(events.filter(e => e.type === 'computer-shot')).toHaveLength(1)
})

it.each(Object.entries({
  comma: ',', period: '.', dot: '.', slash: '/', backslash: '\\', semicolon: ';', quote: "'", minus: '-',
  plus: 'shift+=', equals: '=', leftbracket: '[', rightbracket: ']', openbracket: '[', closebracket: ']',
  bracketleft: '[', bracketright: ']', leftsquarebracket: '[', rightsquarebracket: ']', ',': ',', '⌘,': ',', '⌘Comma': ','
}))('normalises %s before dispatch', (name, literal) => {
  const keys = name.startsWith('⌘') ? name : 'cmd+' + name
  expect(parseInput({ action: 'act', actions: [{ do: 'key', keys }] })?.actions?.[0]?.keys).toBe('cmd+' + literal)
})

it('does not wait for a second settle on a Dock click', async () => {
  const { mac, service } = replay('normal')
  const calls = vi.spyOn(mac, 'handle')
  const id = mac.get('Dock').root.children![0]!.children![0]!.id
  // Direct tool calls have the same bounded snapshot on the Dock.
  const result = await service.run('dock', 'pi', { action: 'act', app: 'Dock', actions: [{ do: 'click', id }] })
  expect(result.text).toContain('Nothing changed on screen.')
  expect(calls.mock.calls.map(([call]) => call).filter(call => call.cmd === 'act')).toMatchObject([
    { settle_ms: 0, snapshot: 'small' }
  ])
  service.stopAll()
})

const openDrawing = 'Okay. Uh, could you open in, uh, Safari, uh, some drawing software?'
const axe = '... and just a random one and draw maybe, like, uh, an ax somehow.'
const axePaths = ['M180 930L570 130L620 155L230 950Z', 'M540 90L950 230Q930 440 810 510L465 285Z']
const brickPaths = ['M120 340H880V700H120Z','M180 340V260H380V340M620 340V260H820V340']

for (const model of ['helm-custom/bleeding_edge', 'claude-opus-5-5', 'openai/gpt-6.2-astra']) {
  it('handles the two spoken requests and a selected model drawing with ' + model, async () => {
    const { service, mac, emit, events, actions } = replay('normal')
    const script = ['url https://jspaint.app/|Safari\nsay Opening a canvas.', 'read Safari\nmore']
    const voice = new Conversation(service, 'test', 'full', { emit, say() { return 0 }, quiet() {}, activity() {} },
      { names: mac.apps.map(a => a.name), browser: 'Safari' }, { working: () => false, cancel() {},
        models: () => [{ id: 'flash', async *stream(input) {
          const area = /([ea]\d+) canvas /.exec(JSON.parse(input).window)?.[1]
          yield script.shift() ?? 'b ' + area + ' ' + JSON.stringify(axePaths) + '\nsay I drew the axe.'
        } }] })
    cleanup.push(() => voice.dispose())
    const brain = model.startsWith('claude') ? 'claude' : 'deepseek'
    voice.context({ brain, model, access: 'full', chatId: 'test' })
    const say = (text: string) => voice.receive({ type:'words', role:'user', final:true, text })
    say(openDrawing)
    await vi.waitFor(() => expect(mac.front.window).toBe('Untitled - Paint'), { timeout: 3500 })
    await vi.waitFor(() => expect(voice.busy).toBe(false))
    expect(events.some(e => e.type === 'live-speech' && e.turn)).toBe(false)
    say(axe)
    await vi.waitFor(() => expect(voice.busy).toBe(false))
    expect(events.some(e => e.type === 'live-speech' && e.turn)).toBe(false)
    expect(mac.strokes).toHaveLength(2)
    const area = mac.front.root.children!.flatMap(e => [e, ...e.children ?? []]).find(e => e.role === 'AXCanvas')!.id
    const second = await service.run('test', brain === 'claude' ? 'claude' : 'pi',
      { action: 'act', app: 'Safari', actions: [{ do: 'draw', area, strokes: brickPaths }] })
    expect(second.isError, second.text).toBe(false)
    expect(mac.strokes).toHaveLength(5)
    expect(actions().map(a => a.do).every(op => ['open_app','key','type','click','drag'].includes(String(op)))).toBe(true)
    expect(actions().filter(a => a.do === 'drag')).toHaveLength(2)
    expect(events.some(e => e.type === 'computer-shot')).toBe(false)
  }, 8000)
}

it('retries a direct draw once even when Pencil is already on', async () => {
  const { mac, service, actions } = replay('normal')
  mac.front = mac.get('Sketchpad')
  const canvas = mac.front.root.children!.find(e => e.role === 'AXCanvas')!
  canvas.requiresHeldButton = true
  const result = await service.run('test', 'pi', { action: 'act', app: 'Sketchpad',
    actions: [{ do: 'draw', area: canvas.id, strokes: axePaths }] })
  expect(result.isError, result.text).toBe(false)
  expect(result.text).toContain('Drew with the real pointer.')
  expect(actions().map(a => a.do)).toEqual(['drag', 'click', 'drag'])
  expect(mac.dragResults).toMatchObject([{ delivery: 'pid', changed: false }, { delivery: 'warp', changed: true }])
  expect(mac.strokes).toHaveLength(2)
})

it('ignores a model request for pointer delivery on a direct draw or drag', async () => {
  const { mac, service } = replay('normal')
  mac.front = mac.get('Sketchpad')
  const area = mac.front.root.children!.find(e => e.role === 'AXCanvas')!.id
  const flags = { retry: true, real_mouse: true, verify: [0, 0, 100, 100] }
  const r = await service.run('test', 'pi', { action: 'act', app: 'Sketchpad', actions: [
    { do: 'draw', area, strokes: axePaths, ...flags },
    { do: 'drag', from: [400, 190], to: [450, 190], ...flags }
  ] })
  expect(r.isError, r.text).toBe(false)
  expect(r.text).toContain('Drew without moving the pointer.')
  expect(mac.dragResults).toMatchObject([{ delivery: 'pid', changed: true }, { delivery: 'pid', changed: true }])
})

// The paint site of 19.12.2026: it wants the button held while the pen moves, and drags were called done with nothing drawn.
it.each([false, true])('drags on a held-button canvas leave a line or are called failed, noWarp=%s', async noWarp => {
  const { mac, service } = replay('normal')
  mac.front = mac.get('Sketchpad')
  mac.front.root.children!.find(e => e.role === 'AXCanvas')!.requiresHeldButton = true
  mac.noWarp = noWarp
  const drag = (y: number) => service.run('test', 'pi', { action: 'act', app: 'Sketchpad', actions: [{ do: 'drag', from: [450, y], to: [600, y] }] })
  const first = await drag(300)
  expect(mac.dragResults).toMatchObject([{ delivery: 'pid', changed: false }, { delivery: noWarp ? 'pid' : 'warp', changed: !noWarp }])
  expect(first.isError, first.text).toBe(noWarp)
  if (noWarp) return expect(first.text).toContain('nothing changed on the screen')
  // It worked with the real pointer, so the next line starts with it.
  expect((await drag(340)).isError).toBe(false)
  expect(mac.dragResults.slice(2)).toMatchObject([{ delivery: 'warp', changed: true }])
  expect(mac.strokes).toHaveLength(2)
})

it('stops after the first stroke when it leaves nothing, and says so', async () => {
  const { mac, service } = replay('normal')
  mac.front = mac.get('Sketchpad')
  const canvas = mac.front.root.children!.find(e => e.role === 'AXCanvas')!
  canvas.requiresHeldButton = true
  mac.noWarp = true
  const r = await service.run('test', 'pi', { action: 'act', app: 'Sketchpad', actions: [{ do: 'draw', area: canvas.id, strokes: axePaths }] })
  expect(r.isError).toBe(true)
  expect(r.text).toContain('couldn’t see a mark on the canvas')
  expect(mac.dragResults).toMatchObject([{ done: 1, changed: false }, { done: 1, changed: false }])
})

it('draws on the paper when the named canvas is a colour field', async () => {
  const { mac, service, actions } = replay('normal')
  mac.front = mac.get('Sketchpad')
  const canvas = mac.front.root.children!.find(e => e.role === 'AXCanvas')!
  const [x, y, w, h] = canvas.frame as [number, number, number, number]
  // The right half of it stands for the paper.
  mac.paper = [x + w / 2, y, w / 2, h]
  await service.run('test', 'pi', { action: 'act', app: 'Sketchpad', actions: [{ do: 'draw', area: canvas.id, strokes: axePaths }] })
  const sent = actions().find(a => a.do === 'drag') as unknown as { verify: number[]; strokes: { x: number }[][] }
  expect(sent.verify).toEqual(mac.paper)
  expect(sent.strokes.flat().every(p => p.x >= x + w / 2)).toBe(true)
})

it('runs 30 timed strokes in one action in under three seconds', async () => {
  const { mac, service, actions } = replay('normal')
  const app = mac.get('Sketchpad')
  mac.front = app
  const area = app.root.children!.find(e => e.role === 'AXCanvas')!.id
  const strokes = Array.from({ length: 30 }, (_, i) => 'M100 ' + (100 + i * 25) + 'H900')
  const start = performance.now()
  const result = await service.run('test', 'pi', { action: 'act', app: app.name, actions: [{ do: 'draw', area, strokes }] })
  expect(result.isError, result.text).toBe(false)
  expect(mac.strokes).toHaveLength(30)
  expect(actions().filter(a => a.do === 'drag')).toHaveLength(1)
  expect(performance.now() - start).toBeLessThan(3000)
})
