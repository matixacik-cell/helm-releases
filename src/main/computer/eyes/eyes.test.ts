import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FakeComputer } from '../../../../scripts/lib/fake-computer.mjs'
import { InProcessHelper } from '../helper'
import { Conversation } from '../live/conversation'
import { OverlayLayer, type Drawing } from '../overlay/layer'
import { WindowView } from '../overlay/view'
import { ComputerService } from '../service'
import { Eyes, privateText, saysText, theOne, unsureClick, type Box } from './eyes'
import type { Finder } from './finder'
import { PcEyes, pcName, type EyesServer } from './pc'

const cleanup: (() => void)[] = []
afterEach(() => {
  cleanup.splice(0).forEach(f => f())
  vi.useRealTimers()
})

const reply = (content: string) => Response.json({ choices: [{ message: { content } }] })
const answer = (...boxes: number[][]) => async () => reply(JSON.stringify(boxes))
const server = (up = true) => ({ up, url: 'http://127.0.0.1:9', key: 'k', start: vi.fn(), stop: vi.fn() }) satisfies EyesServer

describe('where', () => {
  const at = (x: number, y: number): Box => ({ x, y, w: .1, h: .1 })

  it('is one place or none', async () => {
    const eyes = (...boxes: number[][]) => new Eyes(server(), answer(...boxes) as typeof fetch)
    expect(await eyes([100, 200, 300, 400]).where('the cat', 'x')).toEqual({ x: .1, y: .2, w: expect.closeTo(.2), h: expect.closeTo(.2) })
    expect(await eyes().where('the cat', 'x')).toBeUndefined()
    expect(await eyes([0, 0, 100, 100], [500, 500, 600, 600]).where('the cat', 'x')).toBeUndefined()
    // The same thing boxed twice is one thing. A box without a size is nothing.
    expect(await eyes([0, 0, 100, 100], [2, 2, 101, 101]).where('the cat', 'x')).toBeDefined()
    expect(await eyes([300, 300, 300, 400]).where('the cat', 'x')).toBeUndefined()
    // A box around everything says nothing about where.
    expect(await eyes([0, 0, 1000, 1000]).where('dark mode', 'x')).toBeUndefined()
  })

  it('takes the one next to the text, never just the first', () => {
    const text = at(.1, .5)
    expect(theOne([at(.1, .1), at(.1, .62)], text)).toEqual(at(.1, .62))
    expect(theOne([at(.1, .38), at(.1, .62)], text)).toBeUndefined()
    expect(theOne([at(.8, .9)], text)).toBeUndefined()
  })

  it('answers the same question about the same picture from memory while the call lasts', async () => {
    const request = vi.fn(answer([100, 200, 300, 400])), eyes = new Eyes(server(), request as unknown as typeof fetch)
    const asks = async (words: string, jpeg: string) => { const n = request.mock.calls.length; await eyes.where(words, jpeg); return request.mock.calls.length - n }
    eyes.open()
    expect(await asks('the dog', 'x')).toBe(2)
    expect(await asks('the dog', 'x')).toBe(0)
    expect(await asks('the cat', 'x')).toBe(1)
    expect(await asks('the dog', 'y')).toBe(2)
    eyes.close()
    eyes.open()
    expect(await asks('the dog', 'y')).toBe(2)
    eyes.stop()
  })

  it('begins before the question is asked, and asks once', async () => {
    const request = vi.fn(answer([100, 200, 300, 400])), eyes = new Eyes(server(), request as unknown as typeof fetch)
    eyes.open()
    eyes.guess('the dog')
    expect(request).not.toHaveBeenCalled()
    await eyes.prime('x')
    eyes.guess('the dog')
    eyes.guess('the dog')
    expect(await eyes.find('the dog', 'x')).toHaveLength(1)
    expect(request).toHaveBeenCalledTimes(2)
    eyes.stop()
  })

  it('drops a guess when the user goes on with other words', async () => {
    const signals: AbortSignal[] = []
    const eyes = new Eyes(server(), (async (_: string, init: RequestInit) => {
      const { max_tokens, messages } = JSON.parse(init.body as string)
      if (max_tokens === 1) return reply('')
      if (!/the dog/.test(messages[0].content[1].text)) return reply('[[100,200,300,400]]')
      signals.push(init.signal!)
      return new Promise((_, no) => init.signal!.addEventListener('abort', () => no(Error('gone'))))
    }) as unknown as typeof fetch)
    eyes.open()
    await eyes.prime('x')
    eyes.guess('the dog')
    await vi.waitFor(() => expect(signals).toHaveLength(1))
    expect(await eyes.find('the cat', 'x')).toHaveLength(1)
    expect(signals[0]!.aborted).toBe(true)
    eyes.stop()
  })

  it('gives up after 0.8 s, on an error and on nonsense', async () => {
    const slow = new Eyes(server(), ((_: string, init: RequestInit) => new Promise((_, no) => init.signal!.addEventListener('abort', () => no(init.signal!.reason)))) as typeof fetch)
    const start = performance.now()
    expect(await slow.where('the cat', 'x')).toBeUndefined()
    expect(performance.now() - start).toBeLessThan(1000)
    expect(await new Eyes(server(), async () => new Response('no', { status: 500 })).where('the cat', 'x')).toBeUndefined()
    expect(await new Eyes(server(), async () => reply('There it is!')).where('the cat', 'x')).toBeUndefined()
  })

  it('asks nobody while the PC is away', async () => {
    const request = vi.fn()
    expect(await new Eyes(server(false), request).where('the cat', 'x')).toBeUndefined()
    expect(request).not.toHaveBeenCalled()
  })
})

it('starts with a call and stops ten quiet minutes after the last one', () => {
  vi.useFakeTimers()
  const pc = server()
  const eyes = new Eyes(pc)
  eyes.open()
  expect(pc.start).toHaveBeenCalledOnce()
  eyes.close()
  vi.advanceTimersByTime(9 * 60_000)
  eyes.open()
  eyes.open()
  eyes.close()
  vi.advanceTimersByTime(20 * 60_000)
  expect(pc.stop).not.toHaveBeenCalled()
  eyes.close()
  vi.advanceTimersByTime(10 * 60_000)
  expect(pc.stop).toHaveBeenCalledOnce()
})

it('knows what is private from the text alone', () => {
  expect(privateText('e1 textfield "Name"\n  e2 password "Password" (password field)')).toBe(true)
  expect(privateText('Google Chrome · window "News - Google Chrome (Incognito)"\ne1 image')).toBe(true)
  expect(privateText('e1 text "4111 1111 1111 1111"')).toBe(true)
  expect(privateText('e1 text "See you at 18:30"\ne2 image')).toBe(false)
})

it('asks about small things and controls without a name', () => {
  const big = { what: 'the cat', width: 300, height: 200 }
  const target = (role: string, label?: string) => ({ id: 'e1', role, label }) as Parameters<typeof unsureClick>[1]
  expect(unsureClick(big, target('AXImage'))).toBe(false)
  expect(unsureClick(big, undefined)).toBe(false)
  expect(unsureClick({ ...big, width: 30, height: 30 }, target('AXImage'))).toBe(true)
  expect(unsureClick(big, target('AXButton'))).toBe(true)
  // Its own name is checked as always.
  expect(unsureClick(big, target('AXButton', 'Open photo'))).toBe(false)
})

describe('on the PC', () => {
  function pc(health = () => true) {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill: vi.fn() })
    const spawn = vi.fn(() => child)
    let typed = ''
    child.stdin.on('data', d => { typed += d })
    const request = vi.fn(async (url: string) => new Response('{}', { status: url.endsWith('/health') && !health() ? 503 : 200 }))
    const notes: string[] = []
    const eyes = new PcEyes('someone@pc', n => notes.push(n), spawn as never, request as never)
    cleanup.push(() => eyes.stop())
    return { eyes, child, spawn, request, notes, typed: () => typed }
  }
  const started = async (f: ReturnType<typeof pc>) => {
    f.eyes.start()
    await vi.waitFor(() => expect(f.spawn).toHaveBeenCalled())
    f.child.stdout.write('READY\n')
    await vi.waitFor(() => expect(f.eyes.up).toBe(true))
  }

  it('listens on this computer and on the PC only, and no program list shows the key', async () => {
    const f = pc()
    await started(f)
    const args = (f.spawn.mock.calls[0] as unknown as [string, string[]])[1]
    expect(args.find(a => a.startsWith('127.0.0.1:'))).toMatch(/^127\.0\.0\.1:(\d+):127\.0\.0\.1:\1$/)
    expect(f.eyes.key).toMatch(/^[0-9a-f]{48}$/)
    expect(args.join(' ')).not.toContain(f.eyes.key)
    const script = Buffer.from(args.at(-1)!, 'base64').toString('utf16le')
    expect(script).not.toContain(f.eyes.key)
    expect(script).toContain("'--host','127.0.0.1'")
    expect(f.typed().startsWith(f.eyes.key + ' ')).toBe(true)
    const key = f.eyes.key
    f.eyes.stop()
    expect(f.typed().endsWith('stop\n')).toBe(true)
    expect(f.eyes.up).toBe(false)
    f.spawn.mockClear()
    f.eyes.start()
    await vi.waitFor(() => expect(f.spawn).toHaveBeenCalled())
    expect(f.eyes.key).not.toBe(key)
  })

  it('is down the moment the card is wanted or the line is cut, and tries again after a minute', async () => {
    const f = pc()
    await started(f)
    f.child.stdout.write('BUSY taken\n')
    await vi.waitFor(() => expect(f.eyes.up).toBe(false))
    f.child.emit('exit', 0)
    f.eyes.start()
    await new Promise(r => setImmediate(r))
    expect(f.spawn).toHaveBeenCalledOnce()
    expect(f.notes).toEqual(['eyes up', 'eyes BUSY taken', 'eyes down'])
  })

  it('notices a PC that fell asleep', async () => {
    let awake = true
    const f = pc(() => awake)
    await started(f)
    awake = false
    await vi.advanceTimersByTimeAsync(2100)
    expect(f.eyes.up).toBe(false)
    awake = true
    await vi.advanceTimersByTimeAsync(1100)
    expect(f.eyes.up).toBe(true)
  })

  it('takes no option for a name', () => {
    expect(pcName(' someone@my-pc ')).toBe('someone@my-pc')
    for (const bad of ['', undefined, '-oProxyCommand=x', 'a b', 'a@-b']) expect(pcName(bad)).toBeUndefined()
  })
})

/** A made-up chat window. The pictures in it have no name. */
let access: 'ask' | 'full' = 'full'
afterEach(() => { access = 'full' })

function chat(lines: string[], look: typeof fetch, up = true, finder?: Finder) {
  const dir = mkdtempSync(join(tmpdir(), 'helm-eyes-'))
  const mac = new FakeComputer({ live: true })
  const app = mac.front = mac.apps[0]!
  app.name = 'Parlour'
  app.window = 'pets'
  const el = (id: string, role: string, frame: number[], label?: string, more = {}) => ({ id, role, label, frame, ...more })
  app.root.children = [
    el('e1', 'AXStaticText', [100, 100, 300, 20], 'nela.b: look at him'),
    el('e2', 'AXImage', [100, 130, 300, 200]),
    el('e3', 'AXStaticText', [100, 400, 300, 20], 'sam_k: this one lives next door'),
    el('e4', 'AXImage', [100, 430, 300, 200]),
    el('e5', 'AXButton', [900, 700, 30, 30])
  ] as never
  const window = app.pid * 10
  mac.windowFrames.set(window, [0, 0, 1000, 800])
  const order: string[] = []
  const handle = mac.handle.bind(mac)
  mac.handle = async (req, gen) => {
    order.push(req.cmd === 'watch' && req.frames ? 'picture' : String(req.cmd))
    if (req.cmd === 'watch' && req.frames) mac.onEvent({ event: 'frame', app, watch: req.watch, window, captured_ms: order.length, time_ms: order.length,
      width: 1000, height: 800, frame: [0, 0, 1000, 800], jpeg: 'picture' })
    const r = await handle(req, gen)
    if (req.cmd === 'perms') Object.assign((r.result as { capabilities: object }).capabilities, { frames: true })
    return r
  }
  let scene: Drawing[] = []
  const helper = new InProcessHelper(mac)
  const overlays = new OverlayLayer({ dataDir: dir, enabled: () => true, paint: v => { scene = v }, observe: (_id, _pid, fn) => { fn({ frame: { x: 0, y: 0, w: 1000, h: 800 } }); return () => {} }, source: new WindowView(helper, dir) })
  const asked: string[] = []
  const request = vi.fn(look), primed = vi.fn()
  const pc = server(up)
  let marked: Drawing[] = []
  const service: ComputerService = new ComputerService({
    helper, overlays, eyes: finder ?? new Eyes(pc, (url, init) => JSON.parse(init!.body as string).max_tokens === 1 ? (primed(), Promise.resolve(new Response('{}'))) : request(url, init)), buttonSheet: (_jpeg, parts) => ({ jpeg: 'sheet', tiles: parts.map((_, i) => ({ x: i / parts.length, y: 0, w: 1 / parts.length, h: 1 })) }),
    shotsDir: dir, enabled: () => true, unavailable: () => null, self: { pid: 9999, bundleIds: [] },
    emit: e => {
      if (e.type !== 'approval-request') return
      asked.push(e.title)
      marked = scene
      setTimeout(() => service.respond(e.requestId, false))
    }
  })
  let over = false
  const prompts: string[] = [], said: string[] = [], picks: string[] = []
  const voice = new Conversation(service, 'pets', access, { emit(e) { if (e.type === 'live-speech' && e.turn) over = true }, say: t => said.push(t), quiet() {}, activity() {} }, { names: ['Parlour'] }, { working: () => false, cancel() {}, models: () => [{
    id: 'flash', images: false, async *stream(prompt) { prompts.push(prompt); yield lines.shift() ?? 'say Okay.' }, async pick(system) { picks.push(system); return '0' }
  }] })
  voice.context({ brain: 'claude', access, chatId: 'pets' })
  cleanup.push(() => { voice.dispose(); service.stopAll(); overlays.clearAll(); rmSync(dir, { recursive: true, force: true }) })
  return { mac, app, pc, request, primed, picks, voice, order, asked, prompts, said, scene: () => scene, marked: () => marked.length, marks: () => JSON.stringify(marked),
    clicks: () => mac.log.filter((e: Record<string, unknown>) => /click/.test(JSON.stringify(e))),
    async say(words: string) {
      voice.receive({ type: 'words', text: words, role: 'user', final: true })
      await vi.waitFor(() => expect(voice.busy && !over).toBe(false), { interval: 5, timeout: 4000 })
    } }
}
const second = [100, 538, 400, 787], first = [100, 163, 400, 412], button = [900, 875, 930, 912]

it('knows a long message by its start', () => {
  const row = 'e3 text "sam_k: this one lives next door and comes over every morning before the sun…"'
  expect(saysText(row, 'sam_k: this one lives next door and comes over every morning before the sun is up')).toBe(true)
  expect(saysText(row, 'lives next door')).toBe(true)
  expect(saysText(row, 'sam_k: this one lives next door and leaves')).toBe(false)
  expect(saysText('e1 text "hi…"', 'hi there')).toBe(false)
})

describe('in a window', () => {
  it.each(['e3', '"sam_k: this one lives next door"'])('reads who sent it, sees where it is, and opens that one: %s', async beside => {
    const f = chat([`pick open ${beside}|the picture\nmore`], answer(first, second) as typeof fetch)
    await f.say('Open the last picture I sent')
    expect(f.request).toHaveBeenCalledOnce()
    const body = JSON.parse(f.request.mock.calls[0]![1]!.body as string)
    expect(body.messages[0].content[1].text).toContain('this one lives next door')
    expect(f.order.indexOf('tree')).toBeLessThan(f.order.indexOf('picture'))
    expect(f.clicks()).toHaveLength(1)
    expect(f.clicks()[0]).toMatchObject({ do: 'click', x: 250, y: 530 })
    expect(f.asked).toEqual([])
  })

  it('takes the window in while the user is still talking, once, and shows no picture of it to anybody else', async () => {
    const f = chat(['wait', 'pick open e3|the picture\nmore'], answer(first, second) as typeof fetch)
    f.voice.receive({ type: 'words', text: 'Open the', role: 'user', final: false })
    await vi.waitFor(() => expect(f.primed).toHaveBeenCalledOnce())
    f.voice.receive({ type: 'words', text: 'Open the last picture', role: 'user', final: false })
    expect(f.order.filter(c => c === 'picture')).toHaveLength(1)
    await f.say('Open the last picture I sent')
    expect(f.primed).toHaveBeenCalledOnce()
    expect(f.prompts.join()).not.toContain('jpeg')
    expect(f.clicks()).toHaveLength(1)
  })

  it('looks while the user is talking, and clicks at the user\'s last word without asking any model again', async () => {
    const f = chat(['pick open|the dog\nmore'], answer(second) as typeof fetch)
    f.voice.receive({ type: 'words', text: 'Open the picture of the dog', role: 'user', final: false })
    await vi.waitFor(() => expect(f.request).toHaveBeenCalledOnce())
    await new Promise(r => setTimeout(r, 50))
    expect(f.clicks()).toEqual([])
    expect(f.scene()).toEqual([])
    f.voice.receive({ type: 'words', text: 'Open the picture of the dog', role: 'user', final: true })
    await vi.waitFor(() => expect(f.clicks()).toHaveLength(1))
    expect(f.prompts.filter(p => JSON.parse(p).final && !JSON.parse(p).dispatched?.length)).toEqual([])
    expect(f.request).toHaveBeenCalledOnce()
  })

  it.each([true, false])('keeps the staged decision to finish or continue after a verified mark (last=%s)', async last => {
    const words = last ? 'Show me the dog' : 'Show me the dog and tell me how many pictures there are'
    const f = chat([`pick show|the dog\n${last ? 'done' : 'more'}`, 'say There are two pictures.\ndone'], answer(second) as typeof fetch)
    f.voice.receive({ type: 'words', text: words, role: 'user', final: false })
    await vi.waitFor(() => expect(f.request).toHaveBeenCalledOnce(), { interval: 5 })
    expect(f.scene()).toEqual([])

    await f.say(words)

    expect(f.scene()).toHaveLength(1)
    expect(f.prompts.filter(prompt => JSON.parse(prompt).final)).toHaveLength(last ? 0 : 1)
    expect(f.said).toEqual(last ? [] : ['There are two pictures.'])
  })

  it('never uses a look from before the user went on', async () => {
    const f = chat(['pick open|the dog\nmore', 'pick show|the cat\nmore'], answer(second) as typeof fetch)
    f.voice.receive({ type: 'words', text: 'Open the dog', role: 'user', final: false })
    await vi.waitFor(() => expect(f.request).toHaveBeenCalledOnce())
    await f.say('Open the dog, no, show me the cat')
    expect(f.clicks()).toEqual([])
    expect(f.scene()).toHaveLength(1)
    expect(f.request.mock.calls.at(-1)![1]!.body).toContain('the cat')
  })

  it('finds by the look what has no name in the window', async () => {
    const f = chat(['find the dog\nmore'], answer(second) as typeof fetch)
    await f.say('Where is the dog?')
    expect(f.picks).toHaveLength(1)
    expect(f.scene()).toHaveLength(1)
    expect(f.clicks()).toEqual([])
    expect(f.request).toHaveBeenCalledOnce()
  })

  it('uses the visual click checks when a search asks to open its result', async () => {
    const f = chat(['findToOpen the dog\ndone'], answer(second) as typeof fetch)
    await f.say('Open the picture with the dog')
    expect(f.clicks()).toHaveLength(1)
    expect(f.scene()).toEqual([])
    expect(f.asked).toEqual([])
  })

  it('reads on when the look finds nothing either, and reads only without eyes', async () => {
    const f = chat(['find the dog\nmore'], answer() as typeof fetch)
    await f.say('Where is the dog?')
    expect(f.scene()).toEqual([])
    expect(f.prompts.length).toBeGreaterThan(1)
    const g = chat(['find the dog\nmore'], answer(second) as typeof fetch, false)
    await g.say('Where is the dog?')
    expect(g.request).not.toHaveBeenCalled()
  })

  it('only marks it when that was the wish', async () => {
    const f = chat(['pick show|the dog\nmore'], answer(second) as typeof fetch)
    await f.say('Which one is the dog?')
    expect(f.scene()).toHaveLength(1)
    expect(f.clicks()).toEqual([])
  })

  it('never picks one of two', async () => {
    const f = chat(['pick open|the picture\nmore'], answer(first, second) as typeof fetch)
    await f.say('Open the picture')
    expect(f.clicks()).toEqual([])
    const told = JSON.parse(f.prompts.at(-1)!) as { result: string }
    expect(told.result).toContain('More than one thing fits: one next to e1 "nela.b: look at him", one next to e3 "sam_k: this one lives next door".')
  })

  it.each(['pick open|the picture\nmore', 'c e4\ndone'])('asks the user when two fit and the next step lacks a clue (%s)', async next => {
    const f = chat(['pick open|the picture\nmore', next], answer(first, second) as typeof fetch)
    await f.say('Open the picture')
    expect(f.clicks()).toEqual([])
    expect(f.said).toEqual(['Which of the matching items on screen should I use?'])
  })

  it('shows the model where each picture stands among the messages, only while something can see', async () => {
    const lines = async (up: boolean, attachments: boolean) => {
      const f = chat(['wait', 'wait'], answer(second) as typeof fetch, up)
      f.app.root.children![1]!.role = 'AXCanvas'
      if (attachments) f.app.root.children![3]!.role = 'AXCanvas'
      f.voice.receive({ type: 'words', text: 'Open the', role: 'user', final: false })
      await vi.waitFor(() => expect(f.prompts.length).toBeGreaterThan(0))
      await f.say('Open the last picture I sent')
      return (JSON.parse(f.prompts.at(-1)!) as { onScreen: { text: string } }).onScreen.text
    }
    expect(await lines(true, true)).toBe('e1 text: nela.b: look at him\ne2 picture\ne3 text: sam_k: this one lives next door\ne4 picture')
    expect(await lines(false, true)).toBe('e1 text: nela.b: look at him\ne3 text: sam_k: this one lives next door')
    expect(await lines(true, false)).not.toContain('e2 picture')
  })

  it('goes on with what the user had begun when more words came', async () => {
    const f = chat(['pick open|the photo of the\nmore', 'wait'], answer(second) as typeof fetch)
    f.voice.receive({ type: 'words', text: 'Open the photo of the', role: 'user', final: false })
    await vi.waitFor(() => expect(f.request).toHaveBeenCalledOnce())
    await f.say('Open the photo of the dog')
    expect(JSON.parse(f.prompts.at(-1)!).begun).toContain('you chose pick for "the photo of the"')
  })

  it('marks a small control without a name and asks first', async () => {
    access = 'ask'
    const f = chat(['pick open|the round arrow\nmore'], answer(button) as typeof fetch)
    await f.say('Press the round arrow')
    expect(f.asked).toEqual(['Click the round arrow?'])
    expect(f.marked()).toBe(1)
    expect(f.clicks()).toEqual([])
  })

  it('looks closer at the buttons without a name when the window alone does not show it', async () => {
    access = 'ask'
    const f = chat(['pick open|the arrow\nmore'], (async (_: string, init: RequestInit) =>
      (/These are icons/.test(init.body as string) ? answer([600, 200, 900, 800]) : answer())()) as unknown as typeof fetch)
    f.app.root.children!.push(
      { id: 'e6', role: 'AXButton', frame: [940, 700, 30, 30] }, { id: 'e7', role: 'AXButton', label: 'Send', frame: [980, 700, 30, 30] },
      { id: 'e8', role: 'AXButton', frame: [100, 700, 300, 60] }, { id: 'e9', role: 'AXButton', frame: [990, 780, 30, 30] })
    await f.say('Press the arrow')
    expect(f.request).toHaveBeenCalledTimes(2)
    expect(f.asked).toEqual(['Click the arrow?'])
    expect(f.marks()).toMatch(/9[34]\d/)
    expect(f.clicks()).toEqual([])
  })

  it('asks when the words themselves say it sends or deletes', async () => {
    access = 'ask'
    const f = chat(['pick open|the delete picture\nmore'], answer(second) as typeof fetch)
    await f.say('Press the delete picture')
    expect(f.asked).toHaveLength(1)
    expect(f.clicks()).toEqual([])
  })

  it('takes no picture of a window with a password field', async () => {
    const f = chat(['pick open|the picture\nmore'], answer(second) as typeof fetch)
    f.app.root.children!.push({ id: 'e9', role: 'AXTextField', label: 'Password', secure: true } as never)
    await f.say('Open the picture')
    expect(f.order).not.toContain('picture')
    expect(f.request).not.toHaveBeenCalled()
  })

  it('keeps password pages from a warm finder at the same capture boundary', async () => {
    const warm = {
      up: true, open() {}, close() {}, stop() {},
      prime: vi.fn(async () => false), find: vi.fn(async () => [])
    } satisfies Finder
    const f = chat(['pick open|the picture\nmore'], answer(second) as typeof fetch, true, warm)
    f.app.root.children!.push({ id: 'e9', role: 'AXTextField', label: 'Password', secure: true } as never)
    await f.say('Open the picture')
    expect(f.order).toContain('tree')
    expect(f.order).not.toContain('picture')
    expect(warm.prime).not.toHaveBeenCalled()
    expect(warm.find).not.toHaveBeenCalled()
  })

  it('looks for a password field beyond the short view too', async () => {
    const f = chat(['pick open|the picture\nmore'], answer(second) as typeof fetch)
    const handle = f.mac.handle.bind(f.mac)
    f.mac.handle = async (req, gen) => {
      const r = await handle(req, gen) as { result?: { text: string } }
      if (req.cmd === 'tree') r.result!.text += req.forms ? '\ne400 password "Password" (password field)' : '\n… more not shown (list cut at 220 items)'
      return r
    }
    await f.say('Open the picture')
    expect(f.order).not.toContain('picture')
    expect(f.request).not.toHaveBeenCalled()
  })

  it('drops the answer when the window changed meanwhile', async () => {
    let change = () => {}
    const f = chat(['pick open|the picture\nmore'], (async () => { change(); return answer(second)() }) as typeof fetch)
    change = () => { f.app.root.children![0]!.label = 'nela.b: one more' }
    await f.say('Open the picture')
    expect(f.request).toHaveBeenCalled()
    expect(f.clicks()).toEqual([])
  })

  it('goes on as today while the PC is away', async () => {
    const f = chat(['pick open|the picture\nmore'], answer(second) as typeof fetch, false)
    await f.say('Open the picture')
    expect(f.order).not.toContain('picture')
    expect(JSON.parse(f.prompts[0]!).eyes).toBeUndefined()
    expect(f.clicks()).toEqual([])
  })
})
