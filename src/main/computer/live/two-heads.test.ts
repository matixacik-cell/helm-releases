import { gateReply } from './model-fixture'
import { afterEach, expect, it, vi } from 'vitest'
import type { EngineEvent } from '@shared/engine'
import { GATE_MODEL_ID } from '@shared/providers'
import { FakeComputer } from '../../../../scripts/lib/fake-computer.mjs'
import { InProcessHelper } from '../helper'
import { ComputerService } from '../service'
import { Conversation } from './conversation'
import { gateModels } from './model'
import type { Thinker } from './second-head'

const cleanups: (() => void)[] = []
afterEach(() => { for (const close of cleanups.splice(0)) close() })
const wait = (ready: () => boolean) => vi.waitFor(() => expect(ready()).toBe(true), { interval: 5, timeout: 3000 })

type Args = Record<string, unknown>
type Reply = [name: string, args?: Args] | ((state: any) => [name: string, args?: Args])
// fast: one reply per request. second: one text per round, or nothing for a switch that is off.
function call(fast: Reply[], second?: (string | ((prompt: string) => string | Promise<string>))[], access: 'ask' | 'full' = 'full') {
  const mac = new FakeComputer({ live: true, closed: ['Notes'] })
  const events: EngineEvent[] = []
  const speech: string[] = []
  const traces: string[] = []
  const rounds: { prompt: string; signal: AbortSignal }[] = []
  let closed = 0
  let opened = 0
  const service = new ComputerService({
    helper: new InProcessHelper(mac), enabled: () => true, unavailable: () => null, shotsDir: '',
    self: { pid: 9999, bundleIds: ['com.helm'] }, emit: e => events.push(e), logPhase: line => traces.push(line), reflex: vi.fn()
  })
  const thinker: Thinker = {
    async *say(prompt, signal) {
      rounds.push({ prompt, signal })
      const next = second!.shift()
      if (next === undefined) throw Error('Unscripted round')
      yield typeof next === 'string' ? next : await next(prompt)
    }, close() { closed++ }
  }
  const names = mac.apps.map((a: { name: string }) => a.name)
  const voice = new Conversation(service, 'live', access, {
    say: s => speech.push(s), quiet() {}, emit: e => events.push(e), activity() {}
  }, { names, browser: 'Google Chrome' }, {
    working: () => false, cancel() {}, connected: () => true, ...second && { thinker: () => { opened++; return thinker } },
    models: () => gateModels({ model: GATE_MODEL_ID, baseUrl: 'https://gate.invalid', key: 'k' }, async (_, init) => {
      let input: { words?: string } = {}
      try { input = JSON.parse(JSON.parse(String(init?.body)).messages.at(-1).content) } catch { /* a warm-up */ }
      if (!input.words) return gateReply('wait')
      const next = fast.shift()
      if (!next) throw Error('Unscripted request')
      const [name, args] = typeof next === 'function' ? next(input) : next
      return gateReply(name, args)
    }, names)
  })
  voice.context({ chatId: 'live', access, brain: 'claude', model: 'opus' })
  cleanups.push(() => { voice.dispose(); service.stopAll() })
  return {
    mac, events, speech, rounds, voice, service, closed: () => closed, opened: () => opened,
    words: (text: string, final = true) => voice.receive({ type: 'words', role: 'user', text, final }),
    passed: () => events.flatMap(e => e.type === 'live-speech' && e.turn ? [e.turn] : []),
    acts: () => mac.log.flatMap(a => a.do ? [a.do] : []),
    mail: () => mac.apps.find(a => a.name === 'Mail')!.root.children!,
    marks: (name: string) => traces.filter(t => t.split(' ')[3] === name).length
  }
}
const state = (prompt: string) => JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1))

it('takes the next steps from the second head when the fast one passes, without a hand-over', async () => {
  const f = call([['open', { target: 'Mail', last: false }], ['handoff']],
    ['open Mail\nt@"Subject" Boat trip\nsay The subject was empty, so I filled it in.'])
  f.words('Open Mail and sort out the subject for the boat trip')
  await wait(() => f.speech.length === 1)
  await wait(() => !f.voice.busy)
  // One pair of hands: Mail was opened once, though both heads wanted it.
  expect(f.acts()).toEqual(['open_app', 'type'])
  expect(f.mail().find(c => c.label === 'Subject')!.value).toBe('Boat trip')
  expect(f.speech).toEqual(['The subject was empty, so I filled it in.'])
  expect(f.passed()).toEqual([])
  expect(f.rounds).toHaveLength(1)
  expect(state(f.rounds[0]!.prompt)).toMatchObject({ request: 'Open Mail and sort out the subject for the boat trip' })
  expect([f.marks('second_start'), f.marks('handover')]).toEqual([1, 0])
})

it.each([
  ['Open Mail', [['open', { target: 'Mail', left: '', last: true }]]],
  // Several steps are no reason, and neither is a reply that leaves a field out.
  ['Open Mail and call the subject Boat trip', [['open', { target: 'Mail', last: false }], s => ['enterText', { field: /(e\d+) textfield "Subject"/.exec(s.window)![1], text: 'Boat trip' }], ['done']]],
  ['Open Notes', [['open', { target: 'Notes' }], ['done']]],
  ['Search for wool socks', [['searchWeb', { query: 'wool socks', browser: '', newTab: true }], ['done']]],
  ['What is two plus two?', [['answer', { say: 'Four.' }]]]
] as [string, Reply[]][])('never wakes the second head for "%s"', async (words, fast) => {
  const f = call(fast, [])
  f.words(words)
  await wait(() => !f.voice.busy)
  expect(f.rounds).toHaveLength(0)
  expect(f.passed()).toEqual([])
})

it('changes nothing while the switch is off', async () => {
  const f = call([['open', { target: 'Mail', last: false }], ['handoff']])
  f.words('Open Mail and sort it out')
  await wait(() => f.passed().length === 1)
  expect([f.marks('second_start'), f.marks('handover')]).toEqual([0, 1])
})

it('starts the second head when the fast one passes halfway, with the window and the steps so far', async () => {
  let before = -1
  const f = call([['open', { target: 'Mail', last: false }], () => { before = f.rounds.length; return ['handoff'] }], [prompt => {
    expect(state(prompt).window).toContain('textfield "Subject"')
    expect(state(prompt).completed).toEqual(['Opened Mail'])
    return 't@"Subject" Boat trip\ndone'
  }])
  f.words('Open Mail and give it a fitting subject')
  await wait(() => !f.voice.busy)
  expect([before, f.rounds.length]).toEqual([0, 1])
  expect(f.acts()).toEqual(['open_app', 'type'])
  expect(f.passed()).toEqual([])
})

it('looks again when a step no longer fits, instead of guessing', async () => {
  const f = call([['handoff']], ['open Mail\nc "Archive"\nsay All archived.', prompt => {
    expect(state(prompt).window).toContain('button "Send"')
    expect(state(prompt).window).not.toMatch(/^e\d+ /m)
    expect(state(prompt).result).toBeTruthy()
    return 'ask There is no archive button here. Delete it instead?'
  }])
  f.words('Archive the mail that is open')
  await wait(() => f.speech.length === 1)
  await wait(() => !f.voice.busy)
  expect(f.acts()).toEqual(['open_app'])
  expect(f.speech).toEqual(['There is no archive button here. Delete it instead?'])
  expect(f.passed()).toEqual([])
})

it('gives every request a session of its own, opened before it is needed', async () => {
  const f = call([['handoff'], ['handoff']], ['say One.', 'say Two.'])
  expect([f.opened(), f.closed()]).toEqual([1, 0])
  f.words('Sort out the first thing')
  await wait(() => f.speech.length === 1 && !f.voice.busy)
  expect([f.opened(), f.closed()]).toEqual([2, 1])
  f.words('Sort out the second thing')
  await wait(() => f.speech.length === 2 && !f.voice.busy)
  expect([f.opened(), f.closed()]).toEqual([3, 2])
})

it('gives work that needs files or long research to the chat', async () => {
  const f = call([['handoff']], ['chat'])
  f.words('Compare these three tents from their reviews')
  await wait(() => f.passed().length === 1)
  expect(f.speech).toEqual(['I’ll look into that and tell you.'])
  expect(f.acts()).toEqual([])
})

it('gives the work to the chat when the second head fails', async () => {
  const f = call([['handoff']], [() => { throw Error('gone') }])
  f.words('Sort out my mail')
  await wait(() => f.passed().length === 1)
  expect(f.speech).toEqual(['I’ll look into that and tell you.'])
})

it.each([true, false])('asks before the second head sends or deletes anything, allowed=%s', async allow => {
  const f = call([['handoff'], ['report', { stuck: true, wants: 'shown', say: 'I left it unsent.' }]], ['open Mail\nc "Send"\ndone', 'done'], 'ask')
  f.words('Sort out that mail and send it')
  const card = () => f.events.find(e => e.type === 'approval-request') as { requestId: string } | undefined
  await wait(() => !!card())
  expect(f.acts()).toEqual(['open_app'])
  await f.service.respond(card()!.requestId, allow)
  await wait(() => !f.voice.busy)
  expect(f.acts().includes('click')).toBe(allow)
  expect(f.passed()).toEqual([])
})

it('keeps secrets in the window from the second head', async () => {
  const f = call([['open', { target: 'Mail', last: false }], ['handoff']], ['more', 'done'])
  f.mail().push({ id: 'e990', role: 'AXStaticText', label: 'Card 4111 1111 1111 1111' })
  f.words('Open Mail and sort it out')
  await wait(() => f.rounds.length === 2)
  expect(f.rounds.map(r => r.prompt).join()).not.toContain('4111 1111')
  expect(state(f.rounds[1]!.prompt).window).toContain('Subject')
})

it('never hears a password, and does not see it in a later request', async () => {
  const f = call([['handoff']], ['say Nothing is waiting.'])
  f.words('I will give you my password now.')
  await wait(() => !f.voice.busy)
  f.words('marigold')
  await wait(() => !f.voice.busy)
  expect(f.rounds).toHaveLength(0)
  f.words('Sort out my mail')
  await wait(() => f.rounds.length === 1 && !f.voice.busy)
  expect(JSON.stringify([f.rounds, f.events, f.speech])).not.toMatch(/marigold/)
})

it('types nothing into a password field, says so once and passes nothing on', async () => {
  const f = call([['handoff']], ['read Safari\nt@"Password" something\ndone', 'done'])
  const safari = f.mac.apps.find(a => a.name === 'Safari')!
  const field = { id: 'e990', role: 'AXTextField', label: 'Password', value: '', secure: true }
  safari.root.children!.push(field, { id: 'e991', role: 'AXButton', label: 'Private account shortcut' })
  f.mac.front = safari
  f.words('Sign me in on the page in Safari')
  await wait(() => f.speech.length > 0)
  await wait(() => !f.voice.busy)
  expect(f.acts()).not.toContain('type')
  expect(f.speech).toHaveLength(1)
  expect(f.speech[0]).toMatch(/saved login/i)
  expect(f.rounds.length).toBeGreaterThan(0)
  expect(f.rounds.map(round => round.prompt).join()).not.toContain('Private account shortcut')
  expect(f.passed()).toEqual([])
})

it('stops the second head when the caller stops or hangs up', async () => {
  const f = call([['handoff']], [() => new Promise<string>(() => {})])
  f.words('Sort out my mail')
  await wait(() => f.rounds.length === 1)
  f.voice.dispose()
  expect(f.rounds[0]!.signal.aborted).toBe(true)
  expect(f.closed()).toBe(f.opened())
  expect(f.passed()).toEqual([])
})
