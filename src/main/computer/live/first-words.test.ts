// What the user hears when the user's words and her voice cross: the real call, its
// conversation and a voice that needs 400 ms to start, on a fake clock.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { EngineEvent } from '@shared/engine'
import type { VoiceEvent } from '@shared/live-voice'
import { FakeComputer } from '../../../../scripts/lib/fake-computer.mjs'
import { ComputerService } from '../service'
import { InProcessHelper } from '../helper'
import { VoiceCall } from './call'
import { Conversation } from './conversation'
import { showLine } from './overlay'

const chatId = 'live'
const cleanups: (() => Promise<void>)[] = []
beforeEach(() => { vi.useFakeTimers() })
afterEach(async () => {
  for (const clean of cleanups.splice(0)) await clean()
  vi.useRealTimers()
})

async function setup() {
  const events: EngineEvent[] = []
  const scripts: string[] = []
  const inputs: Record<string, unknown>[] = []
  const heard: { at: number; text: string; cut?: boolean }[] = []
  const mac = new FakeComputer({ live: true, closed: ['Notes'] })
  let receive!: (e: VoiceEvent) => void
  let voice: { id: number; text: string; held: boolean; ready: boolean; row?: typeof heard[number] } | undefined
  const begin = () => {
    if (!voice || voice.held || !voice.ready || voice.row) return
    heard.push(voice.row = { at: Date.now() - zero, text: voice.text })
    receive({ type: 'playing', id: voice.id })
  }
  const service = new ComputerService({
    helper: new InProcessHelper(mac), enabled: () => true, unavailable: () => null,
    shotsDir: '', self: { pid: 9999, bundleIds: ['com.helm'] }, emit: e => events.push(e), logPhase: () => {}
  })
  const shown = vi.spyOn(service, 'screenMark').mockResolvedValue(true)
  const call = new VoiceCall({
    available: () => true, permission: async () => true, idleSeconds: () => 180, maxSeconds: 1800, attempts: 0,
    status: () => {}, level: () => {}, usage: () => 0,
    connect: cb => {
      receive = cb
      return {
        close: async () => {}, mute() {}, voicing() {}, heard: () => voice?.text.split(' ')[0] ?? '',
        quiet(id) {
          if (!voice || id !== undefined && voice.id !== id) return
          if (voice.row) voice.row.cut = true
          voice = undefined
        },
        say(id, text, _language, tail, held) {
          const own: NonNullable<typeof voice> = voice = { id, text, held: !!held, ready: false }
          void tail?.then(rest => { if (rest) own.text += ' ' + rest })
          setTimeout(() => { own.ready = true; if (voice === own) begin() }, 400)
        },
        hold(id) { if (voice?.id === id) voice.held = true },
        release(id) { if (voice?.id === id) { voice.held = false; begin() } }
      }
    },
    conversation: (id, access, out, jobs) => new Conversation(service, id, access, { ...out, emit: e => events.push(e) },
      { names: mac.apps.map(a => a.name), browser: 'Google Chrome' }, {
        working: () => false, cancel() {}, connected: () => true,
        models: () => [{ id: 'flash', async *stream(text) {
          inputs.push(JSON.parse(text))
          const next = scripts.shift()
          if (next === undefined) throw Error('Unscripted request')
          await new Promise(r => setTimeout(r, 200))
          yield next
        } }]
      }, jobs)
  })
  await call.start({ chatId, access: 'full' })
  receive({ type: 'connected' })
  const zero = Date.now()
  cleanups.push(async () => { await call.off(); service.stopAll() })
  const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms)
  return {
    call, scripts, inputs, heard, tick, events, shown,
    hear: (pause?: number) => receive({ type: 'hearing', pause }),
    words: (text: string, final = true) => receive({ type: 'words', role: 'user', text, final }),
    async played() { const id = voice!.id; voice = undefined; receive({ type: 'played', id }); await tick(0) },
    opened: () => mac.log.flatMap((e: { do?: string; app?: string }) => e.do === 'open_app' ? [e.app] : []),
    // The chat as the user reads it.
    chat() {
      const rows = new Map<string, string>()
      for (const e of events) {
        if (e.type === 'live-speech') rows.set(e.id, 'he: ' + e.text)
        if (e.type === 'message-done') rows.set(e.messageId, 'she: ' + e.text)
        if (e.type === 'live-discard') for (const id of e.ids) rows.delete(id)
      }
      return [...rows.values()]
    }
  }
}

it('says the reply the user was about to miss when a lone "So" arrives before its first sound', async () => {
  const f = await setup()
  f.scripts.push('say Hi there! What can I do for you?')
  f.words('Hi Tinihero.')
  await f.tick(400)
  f.hear(1400)
  f.words('So', false)
  await f.tick(500)
  expect(f.heard).toEqual([])
  f.words('So.')
  await f.tick(50)
  expect(f.heard.map(h => h.text)).toEqual(['Hi there! What can I do for you?'])
  await f.played()
  await f.tick(3000)
  expect(f.heard).toHaveLength(1)
  expect(f.inputs).toHaveLength(1)
  expect(f.chat()).toEqual(['he: Hi Tinihero.', 'she: Hi there! What can I do for you?'])
})

it('lets the kept reply go when Scribe never finishes that word', async () => {
  const f = await setup()
  f.scripts.push('say Hi there!')
  f.words('Hi Tinihero.')
  await f.tick(400)
  f.words('Um', false)
  await f.tick(1100)
  expect(f.heard.map(h => h.text)).toEqual(['Hi there!'])
  f.words('Um.')
  await f.tick(100)
  expect(f.heard[0]!.cut).toBeUndefined()
})

it('answers everything since her last heard words when the user goes on before the first sound', async () => {
  const f = await setup()
  f.scripts.push('say Hi there! What can I do for you?', 'wait', 'say It’s four.')
  f.words('Hi Tinihero.')
  await f.tick(400)
  f.words('So', false)
  await f.tick(200)
  f.words('So what is two plus two', false)
  await f.tick(300)
  f.words('So what is two plus two?')
  await f.tick(800)
  expect(f.heard.map(h => h.text)).toEqual(['It’s four.'])
  expect(f.inputs.at(-1)).toMatchObject({ words: 'Hi Tinihero. So what is two plus two?', final: true })
  expect(f.chat()).toEqual(['he: Hi Tinihero. So what is two plus two?', 'she: It’s four.'])
})

it('does both halves of a request split by a short pause', async () => {
  const f = await setup()
  f.scripts.push('open Notes\nsay Opening Notes.', 'wait', 'open Safari\nsay Notes and Safari are open.')
  f.words('Open Notes.')
  await f.tick(250)
  f.hear(900)
  f.words('and Safari too', false)
  await f.tick(300)
  f.words('and Safari too.')
  await f.tick(1500)
  expect(f.opened()).toEqual(['Notes', 'Safari'])
  expect(f.heard).toEqual([])
  expect(f.inputs.at(-1)).toMatchObject({ words: 'Open Notes. and Safari too.' })
  expect(f.chat().filter(l => l.startsWith('he:'))).toEqual(['he: Open Notes. and Safari too.'])
})

it('is cut at once by a word while she is audible, and stays quiet for what comes next', async () => {
  const f = await setup()
  f.scripts.push('say The first planet is Mercury.', 'wait', 'say Sure.')
  f.words('Name the planets.')
  await f.tick(800)
  expect(f.heard).toHaveLength(1)
  f.words('So', false)
  expect(f.heard[0]!.cut).toBe(true)
  f.words('So.')
  await f.tick(4000)
  expect(f.heard).toHaveLength(1)
  expect(f.inputs).toHaveLength(1)
  f.hear(4000)
  f.words('only the big ones', false)
  await f.tick(300)
  f.words('only the big ones.')
  await f.tick(900)
  expect(f.inputs.at(-1)).toMatchObject({ words: 'So only the big ones.' })
  expect(f.heard.map(h => h.text)).toEqual(['The first planet is Mercury.', 'Sure.'])
})

it('keeps a start long after the last exchange to itself', async () => {
  const f = await setup()
  f.scripts.push('say Hi!')
  f.words('Hi Tinihero.')
  await f.tick(800)
  await f.played()
  await f.tick(20_000)
  f.hear(20_000)
  f.words('Okay so', false)
  f.words('Okay, so.')
  await f.tick(5000)
  expect(f.heard).toHaveLength(1)
  expect(f.inputs).toHaveLength(1)
  expect(f.chat()).toEqual(['he: Hi Tinihero.', 'she: Hi!'])
})

it('never greets over a sentence that only starts with a greeting', async () => {
  const f = await setup()
  f.scripts.push('respond\nsay Hey there!', 'wait', 'say That is 360 thousand.')
  f.words('Yo', false)
  await f.tick(700)
  expect(f.heard).toEqual([])
  f.words('Yo, uh, what is 15 percent of 2.4 million', false)
  await f.tick(700)
  f.words('Yo, uh, what is 15 percent of 2.4 million?')
  await f.tick(900)
  expect(f.heard.map(h => h.text)).toEqual(['That is 360 thousand.'])
  expect(f.chat()).toEqual(['he: Yo, uh, what is 15 percent of 2.4 million?', 'she: That is 360 thousand.'])
})

it('answers a plain greeting the moment it is finished', async () => {
  const f = await setup()
  f.scripts.push('respond\nsay Hey there!')
  f.words('Hello', false)
  await f.tick(900)
  f.words('Hello.')
  await f.tick(0)
  expect(f.heard).toMatchObject([{ at: 900, text: 'Hey there!' }])
  expect(f.inputs).toHaveLength(1)
  expect(f.chat()).toEqual(['he: Hello.', 'she: Hey there!'])
})

it('joins the missing half to a request she already asked about', async () => {
  const f = await setup()
  f.scripts.push('say What calculation would you like?', 'wait', 'say Done.')
  f.words('Show me on screen the calculation for, uh,')
  await f.tick(800)
  f.hear(2500)
  f.words('15% of 2.4 million dollars', false)
  await f.tick(300)
  f.words('15% of 2.4 million dollars.')
  await f.tick(800)
  expect(f.inputs.at(-1)).toMatchObject({ words: 'Show me on screen the calculation for, uh, 15% of 2.4 million dollars.' })
  expect(f.chat()).toContain('he: 15% of 2.4 million dollars.')
})

it('keeps two separate requests apart, and never reopens one that was sent', async () => {
  const f = await setup()
  f.scripts.push('say Four.', 'say Nine.')
  f.words('What is two plus two?')
  await f.tick(800)
  await f.played()
  f.hear(700)
  f.words('What is three times three?')
  await f.tick(800)
  expect(f.heard.map(h => h.text)).toEqual(['Four.', 'Nine.'])
  expect(f.chat()).toHaveLength(4)
})

it('does not bring a stopped request back with the user\'s next words', async () => {
  const f = await setup()
  f.scripts.push('say Four.')
  f.words('What is two plus two?')
  await f.tick(50)
  f.call.stopJob()
  f.hear(300)
  f.words('What is three times three?')
  await f.tick(800)
  expect(f.inputs.at(-1)).toMatchObject({ words: 'What is three times three?' })
})

it.each([2500, 6000])('takes the user\'s next words as what the request was still missing, %i ms after it', async pause => {
  const f = await setup()
  f.scripts.push('asks\nsay What should I write?', 'wait', 'say Done.')
  f.words('Write on my screen.')
  await f.tick(pause)
  f.hear(pause)
  f.words('back in ten', false)
  await f.tick(300)
  f.words('back in ten minutes.')
  await f.tick(800)
  expect(f.inputs.at(-1)).toMatchObject({ words: 'back in ten minutes.', openRequest: 'Write on my screen.' })
})

it('keeps a request open that she met with silence', async () => {
  const f = await setup()
  f.scripts.push('wait', 'wait', 'say Done.')
  f.words('Write on my screen.')
  await f.tick(2500)
  f.hear(2500)
  f.words('back in ten minutes.')
  await f.tick(800)
  expect(f.inputs.at(-1)).toMatchObject({ words: 'back in ten minutes.', openRequest: 'Write on my screen.' })
})

it('looks again at words it met with silence while a request waited for them', async () => {
  const f = await setup()
  f.scripts.push('asks\nsay What should I write?', 'aside', 'say Done.')
  f.words('Write on my screen.')
  await f.tick(2500)
  f.hear(2500)
  f.words('back in ten minutes', false)
  await f.tick(600)
  f.words('back in ten minutes.')
  await f.tick(800)
  expect(f.inputs.at(-1)).toMatchObject({ words: 'back in ten minutes.', openRequest: 'Write on my screen.', final: true })
  expect(f.heard.at(-1)).toMatchObject({ text: 'Done.' })
})

it('joins the object to its verb inside one breath', async () => {
  const f = await setup()
  f.scripts.push('asks\nsay What should I write?', 'wait', 'say Done.')
  f.words('Write on my screen.')
  await f.tick(500)
  f.hear(1300)
  f.words('back in ten minutes', false)
  await f.tick(300)
  f.words('back in ten minutes.')
  await f.tick(800)
  expect(f.inputs.at(-1)).toMatchObject({ words: 'Write on my screen. back in ten minutes.' })
  expect(f.heard.map(h => h.text)).toEqual(['Done.'])
})

it('uses a typed answer as context without reviving an earlier spoken question', async () => {
  const f = await setup()
  f.scripts.push('asks\nsay Which files?', 'asks\nsay Which draft?', 'say Done.')
  const first = 'Open the files I meant earlier.'
  f.words(first)
  await f.tick(2000)
  const spoken = (f.events.find(e => e.type === 'live-speech') as { id: string }).id
  const history = [
    { id: spoken, words: first, spoken: true as const, reply: 'Which files?' },
    { id: 'typed', words: 'Which folder has the invoices?', reply: 'The March invoices are in Studio.' }
  ]
  f.call.context({ chatId, access: 'full', history })
  f.hear(2000)
  f.words('Open that one.')
  await f.tick(2000)
  const input = f.inputs.at(-1)!
  expect(input).toMatchObject({ words: 'Open that one.', history: [{ words: first, spoken: true, reply: 'Which files?' },
    { words: 'Which folder has the invoices?', reply: 'The March invoices are in Studio.' }] })
  expect(input.openRequest).toBeUndefined()
  expect(input.openQuestion).toBeUndefined()

  const latest = (f.events.filter(e => e.type === 'live-speech').at(-1) as { id: string }).id
  f.call.context({ chatId, access: 'full', history: [...history, { id: latest, words: 'Open that one.', spoken: true, reply: 'Which draft?' }] })
  f.hear(2000)
  f.words('The second one.')
  await f.tick(800)
  expect(f.inputs.at(-1)!.words).toBe('Open that one. The answer to your question is: The second one.')
})

it('leaves a request that was done alone when the next one is different', async () => {
  const f = await setup()
  f.scripts.push('open Notes\nsay Notes is open.', 'say Half past one.')
  f.words('Open Notes.')
  await f.tick(2000)
  f.hear(2000)
  f.words('What time is it?')
  await f.tick(800)
  expect(f.inputs.at(-1)).not.toHaveProperty('openRequest')
  expect(f.inputs.at(-1)).toMatchObject({ words: 'What time is it?' })
})

it('starts no note on words that do not say where yet, and puts the card up in silence', async () => {
  const f = await setup()
  const card = showLine({ style: 'note', title: 'Gone to lunch', lines: ['Back at two'] })
  f.scripts.push('blank Notes\nsay Opening a new note.', card + '\nsay It is on your screen.')
  f.words('Write that', false)
  await f.tick(700)
  expect(f.opened()).toEqual([])
  expect(f.heard).toEqual([])
  f.words('Write that I am gone to lunch on my screen.')
  await f.tick(1500)
  expect(f.opened()).toEqual([])
  expect(f.shown).toHaveBeenCalledTimes(1)
  expect(f.heard).toEqual([])
})

it.each([
  ['Write this down', 'Write this down in a new note.', 'blank Notes', 0],
  ['Write this in a new note', 'Write this in a new note.', 'blank Notes', 1],
  ['Open Notes and write', 'Open Notes and write hello.', 'open Notes', 1]
])('waits for the place, and only for that: %s', async (half, whole, line, early) => {
  const f = await setup()
  f.scripts.push(line + '\nmore', line + '\nsay There you go.', 'say There you go.', 'say There you go.')
  f.words(half, false)
  await f.tick(900)
  expect(f.opened()).toHaveLength(early)
  f.words(whole)
  await f.tick(2500)
  expect(f.opened()).toHaveLength(1)
})

it('puts the card up after a step on half the user\'s words, with no words for either', async () => {
  const f = await setup()
  const card = showLine({ style: 'note', title: 'Hello', lines: ['Hello'] })
  f.scripts.push('open Safari\nsay Opening Safari for you now.', card + '\nsay It is on your screen.')
  f.words('Open', false)
  f.words('Open Safari', false)
  await f.tick(700)
  expect(f.opened()).toEqual(['Safari'])
  f.words('Open Safari no write hello on my screen.')
  await f.tick(1500)
  expect(f.shown).toHaveBeenCalledTimes(1)
  expect(f.heard).toEqual([])
})
