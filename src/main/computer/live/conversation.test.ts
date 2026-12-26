import { HIDDEN, KEPT_OUT } from '@shared/private-line'
import { gateReply, nativeReply } from './model-fixture'
import { afterEach, expect, it, vi } from 'vitest'
import type { EngineEvent } from '@shared/engine'
import { GATE_MODEL_ID } from '@shared/providers'
import { ReplayMac } from './replay-mac'
import { FakeComputer } from '../../../../scripts/lib/fake-computer.mjs'
import { InProcessHelper } from '../helper'
import { ComputerService } from '../service'
import { Conversation, spokenAnswer } from './conversation'
import { callRecord, earlierTurns, RECORD_TOKENS } from './call-memory'
import type { FastModel } from './decision'
import { gateModels } from './model'
import { Desktop, identity, parseTool, reversible } from './tools'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const close of cleanups.splice(0)) close()
  vi.useRealTimers()
})

const wait = (ready: () => boolean) => vi.waitFor(() => expect(ready()).toBe(true), { interval: 5, timeout: 2000 })
const chatId = 'live'
const PASSED_ON = 'I’ll look into that and tell you.'
function setup(access: 'ask' | 'full' = 'full', models?: FastModel[],
  mac = new FakeComputer({ live: true, closed: ['Notes'] }), connected = true, classify?: import('../../logins/intent').Classifier) {
  const events: EngineEvent[] = []
  const speech: string[] = []
  const scripts: (string | ((input: string) => string))[] = []
  const prompts: string[] = []
  const traces: string[] = []
  const cancel = vi.fn()
  const legacy = vi.fn()
  const service = new ComputerService({
    helper: new InProcessHelper(mac), classify, enabled: () => true, unavailable: () => null,
    shotsDir: '', self: { pid: 9999, bundleIds: ['com.helm'] },
    emit: e => events.push(e), logPhase: line => traces.push(line), reflex: legacy
  })
  const voice = new Conversation(service, chatId, access, {
    say(s, _language, tail) {
      const id = speech.push(s)
      void tail?.then(rest => { if (rest) speech[id - 1] += ' ' + rest })
      return id
    }, quiet() {}, emit: e => events.push(e), activity() {}
  }, { names: mac.apps.map(a => a.name), browser: 'Google Chrome' }, {
    working: () => false, cancel, connected: () => connected, models: () => models ?? [{ id: 'flash', async *stream(input) {
      prompts.push(input)
      const next = scripts.shift()
      if (next === undefined) throw Error()
      yield typeof next === 'string' ? next : next(input)
    } }]
  })
  const words = (text: string, final = true) => voice.receive({ type: 'words', role: 'user', text, final })
  const acts = () => mac.log.filter(e => e.do)
  const done = () => wait(() => !voice.busy)
  cleanups.push(() => {
    voice.dispose()
    service.stopAll()
    expect(legacy).not.toHaveBeenCalled()
  })
  return { voice, service, mac, scripts, words, acts, done, prompts, speech, events, traces, cancel }
}

it('uses installed names, context and fresh model speech on every greeting', async () => {
  const f = setup()
  f.scripts.push('say Good morning!', 'say Hello again!')
  for (let i = 0; i < 2; i++) { f.words('Hey'); await f.done() }
  expect(f.speech).toEqual(['Good morning!', 'Hello again!'])
  const next = JSON.parse(f.prompts[1]!)
  expect(next.mac.running).toContain('Mail')
  expect(next.mac.windows.length).toBeGreaterThan(0)
  expect(next.recent[0].said).toEqual(['Good morning!'])
  expect(f.traces.join(' ')).not.toContain('Hey')
})

it('holds a reported request on a call and leaves the next direct request usable', async () => {
  const f = setup()
  f.scripts.push('o Mail\ndone')
  f.words('Rena asked Omar', false)
  await new Promise(resolve => setTimeout(resolve, 300))
  f.words('Rena asked Omar to find the clay delivery email and star it.')
  await f.done()
  expect(f.prompts).toEqual([])
  expect(f.acts()).toEqual([])

  f.words('Open Mail.')
  await f.done()
  expect(f.acts()).toEqual(expect.arrayContaining([expect.objectContaining({ do: 'open_app', app: 'Mail' })]))
})

it('keeps dictated text pending when a click only opens its editor', async () => {
  const f = setup()
  const notes = f.mac.apps.find(app => app.name === 'Notes')!
  const add = notes.root.children!.find(row => row.label === 'New Note')!
  const editor = notes.root.children!.find(row => row.label === 'Note')!
  f.scripts.push('open Notes\ndone')
  f.words('Open Notes.')
  await f.done()
  f.scripts.push('c ' + add.id + '\ndone', input => {
    expect(JSON.parse(input)).toMatchObject({ resultDue: 'writing' })
    return 't@' + editor.id + ' The plumber comes on Friday.\ndone'
  })
  f.words('Write down that the plumber comes on Friday.')
  await f.done()
  expect(f.acts().slice(-2)).toMatchObject([
    { do: 'click', id: add.id }, { do: 'type', id: editor.id, text: 'The plumber comes on Friday.' }
  ])
  expect(editor.value).toBe('The plumber comes on Friday.')
})

it.each([
  ['Safari', 'open Safari', 'Get a tab ready for me', 'tab', 'cmd+t'],
  ['Notes', 'open Notes', 'Make a new note there', 'blank Notes', 'cmd+n'],
  ['Google Chrome', 'url https://example.com/', 'Find the hiking boots on here', 'read Google Chrome', undefined],
  ['Discord', 'open Discord', 'Pull up my latest conversation', 'read Discord', undefined]
] as const)('grounds a short follow-up in %s and its latest action', async (app, tool, question, followup, key) => {
  const f = setup()
  f.scripts.push(tool + '\nsay I have it open.', followup, key ? 'done' : 'say There are two.')
  f.words('Bring up ' + app)
  await f.done()
  f.words(question)
  await f.done()
  const next = JSON.parse(f.prompts[1]!)
  expect(next.mac.front).toBe(app)
  expect(next.currentApp).toBe(app)
  expect(next.recent[0].app).toBe(app)
  expect(next.recent[0].actions.length).toBeGreaterThan(0)
  if (key) expect(f.acts().at(-1)).toMatchObject({ app, keys: key })
  else expect(f.acts().some(action => action.app !== app)).toBe(false)
})

// The scripted listener can answer only from the actual input it receives.
// A missing fact makes it reach for the desktop, which fails the test.
type Call = ReturnType<typeof setup>
async function between(f: Call, distance: number) {
  for (let n = 1; n < distance; n++) {
    f.scripts.push('say ' + (n * 7) + '.')
    f.words('What is seven times ' + n + '?')
    await f.done()
  }
}

async function recall(f: Call, question: string, answer: string, evidence: (input: string) => boolean) {
  const desktop = vi.spyOn(f.service, 'runVoice')
  const count = f.prompts.length
  f.scripts.push(input => evidence(input) ? 'say ' + answer : 'read Mail')
  f.words(question)
  await wait(() => f.speech.at(-1) === answer || desktop.mock.calls.length > 0)
  expect(desktop).not.toHaveBeenCalled()
  expect(f.prompts).toHaveLength(count + 1)
  expect(f.speech.at(-1)).toBe(answer)
}

it.each([3, 5, 9, 15])('remembers the subject of a long request %i turns later', async distance => {
  const f = setup()
  const request = 'For the Alder Cove field trip, draft a complete guide for volunteers who are helping with the marsh survey. ' +
    'Include a map, ideas for keeping warm, instructions for counting birds and a timetable for both of the days we will be there. Work in the background.'
  f.scripts.push('handoff\nsay I’ll start the guide.')
  f.words(request)
  await wait(() => f.events.some(e => e.type === 'live-speech' && !!e.turn))
  const handoff = f.events.find(e => e.type === 'live-speech' && e.turn)
  if (handoff?.type !== 'live-speech') throw Error('Missing handoff')
  f.voice.modelStarted(handoff.id)
  f.voice.modelEvent({ type: 'turn-done', chatId, reason: 'complete' })
  await between(f, distance)
  await recall(f, 'Where did I say the trip was going?', 'Alder Cove.', input => {
    const first = JSON.parse(input).earlier[0]
    return first.did === 'Handed off to chat' && (distance <= 12 ? first.words === request :
      first.words.startsWith('For the Alder Cove') && first.words.endsWith('Work in the background.'))
  })
})

it('can recall a quantity near the beginning four turns later without opening an app', async () => {
  const f = setup()
  const request = 'We have 37 chairs for the outdoor ceremony. Think of a quick way to arrange them so every guest has a good view of the stage, ' +
    'with an aisle for the wedding party and room at the back for the photographer.'
  f.scripts.push('say Try a shallow semicircle with a central aisle.')
  f.words(request)
  await f.done()
  await between(f, 4)
  await recall(f, 'How many chairs did I tell you we have?', 'Thirty-seven.', input =>
    JSON.parse(input).earlier[0].words === request)
})

it('preserves both ends of a very long turn including a last-second correction', async () => {
  const f = setup()
  f.scripts.push('say Understood.')
  f.words('The exhibit is called Silk Roads. ' + 'Here is another detail about the gallery. '.repeat(24) +
    'Actually the new name is Indigo.')
  await f.done()
  await between(f, 4)
  await recall(f, 'What did I rename the exhibit from and to?', 'Silk Roads to Indigo.', input => {
    const { words } = JSON.parse(input).earlier[0]
    return words.includes('Silk Roads') && words.endsWith('Indigo.') && words.length <= 384
  })
})

it.each([2, 6])('recalls the actual search object %i turns later, not the last key pressed', async distance => {
  const f = setup()
  f.scripts.push('search coastal erosion\nsay Here are the results.')
  f.words('Look up the subject we discussed.')
  await f.done()
  expect(f.acts().at(-1)?.keys).toBe('return')
  await between(f, distance)
  await recall(f, 'What did you search for?', 'Coastal erosion.', input => {
    const { earlier, recent } = JSON.parse(input)
    const did = earlier?.[0].did ?? recent[0].actions.join(' ')
    return did.includes('Google Chrome') && did.includes('coastal erosion')
  })
})

it('recalls the end of an older spoken answer after the short voice history rolls over', async () => {
  const f = setup()
  f.scripts.push('say The footpath climbs from the valley floor past two old watermills. The final stop is a village called Bluebell Ridge.')
  f.words('Describe the walking route.')
  await f.done()
  await between(f, 6)
  await recall(f, 'Which village did you say we finish in?', 'Bluebell Ridge.', input =>
    JSON.parse(input).earlier[0].reply.endsWith('Bluebell Ridge.'))
})

it('answers from a pending request before its app has launched', async () => {
  const f = setup()
  const handle = f.mac.handle.bind(f.mac)
  let resume!: () => void
  f.mac.handle = async (req, gen) => {
    if (req.cmd === 'act' && !resume) await new Promise<void>(r => { resume = r })
    return handle(req, gen)
  }
  f.scripts.push('open Notes\nsay Opening Notes.')
  f.words('For the Mangrove festival open Notes. ' + 'I will tell you the rest of the plan in a moment. '.repeat(9))
  await wait(() => !!resume)
  try {
    await recall(f, 'Which festival was that for?', 'Mangrove.', input => {
      const job = JSON.parse(input).ongoing[0]
      return job.words.startsWith('For the Mangrove') && job.doing === 'open Notes' && !job.completed.length
    })
  } finally { resume() }
  await f.done()
  expect(f.acts().map(a => a.app)).toEqual(['Notes'])
})

it('remembers the contents of a screen note without painting a second note', async () => {
  const f = setup()
  const paint = vi.spyOn(f.service, 'screenMark').mockResolvedValue(true)
  f.scripts.push('note Take the ferry at dawn\nsay I put up the reminder.')
  f.words('Put a note on screen about our early boat.')
  await f.done()
  await between(f, 4)
  await recall(f, 'What did your reminder say?', 'Take the ferry at dawn.', input =>
    JSON.parse(input).earlier[0].did.includes('Take the ferry at dawn'))
  expect(paint).toHaveBeenCalledTimes(1)
})

it('bounds the earlier record even with escaped dictation and long replies', () => {
  const prior = Array.from({ length: 64 }, (_, number) => ({
    number, words: number + ' ' + '"'.repeat(375), actions: ['x'.repeat(200)], said: ['y'.repeat(720)]
  }))
  const lines = earlierTurns(prior)!
  expect(lines.at(-1)?.words).toEqual(prior.at(-3)?.words)
  expect(JSON.stringify(lines).length).toBeLessThanOrEqual(6000)
})

it('bounds escaped session memory without mutating or losing the active job', () => {
  const prior = Array.from({ length: 64 }, (_, number) => ({
    number, words: 'Question ' + number, app: 'Notes', actions: ['New note'], steps: ['Opened Notes'],
    said: ['水'.repeat(1400)]
  }))
  const job = { id: '65', words: 'Open Claude.', doing: 'open Claude', completed: ['x'.repeat(140), 'y'.repeat(140)] }
  const record = callRecord([{ words: 'x'.repeat(5000) }], prior, [job])
  expect(Buffer.byteLength(JSON.stringify(record))).toBeLessThanOrEqual(RECORD_TOKENS)
  expect(record.ongoing).toMatchObject([{ words: job.words, doing: job.doing }])
  expect(record.recent.at(-1)?.words).toEqual('Question 63')
  expect(prior.at(-1)?.said[0]).toHaveLength(1400)
  expect(job.completed).toHaveLength(2)
})

it('uses a fresh front app when the user has switched since the last action', async () => {
  const f = setup()
  f.scripts.push('open Notes\nsay I opened Notes.', 'read', 'say The harbour one.')
  f.words('Launch Notes')
  await f.done()
  f.mac.front = f.mac.apps.find(a => a.name === 'Discord')!
  f.words('Which thread is open?')
  await f.done()
  const next = JSON.parse(f.prompts[1]!)
  expect(next.currentApp).toBe('Discord')
  expect(next.recent[0].app).toBe('Notes')
})

it('launches on a partial, de-duplicates and accepts corrections without a second launch of the original', async () => {
  const f = setup()
  f.scripts.push('open Notes\nsay Getting Notes.', 'open Notes', 'open Finder\nsay Finder instead.')
  f.words('Bring up my notes', false)
  await wait(() => f.acts().length === 1)
  f.words('Bring up my notes uh', false)
  await wait(() => f.prompts.length === 2)
  f.words('Actually make it Finder')
  await f.done()
  expect(f.acts().map(a => a.app)).toEqual(['Notes','Finder'])
  expect(f.speech).toEqual([])
  expect(JSON.parse(f.prompts[2]!).dispatched).toContain('Opened Notes')
  for (const event of ['partial_heard','model_request','first_token','tool_call','action_sent'])
    expect(f.traces.some(row => row.split(' ')[3] === event)).toBe(true)
})

it('lets the listener finish but drops a late action whose target disappeared', async () => {
  let release!: () => void
  let first: AbortSignal | undefined
  const f = setup('full', [{ id: 'flash', async *stream(_, signal) {
    if (!first) {
      first = signal
      await new Promise<void>(r => { release = r })
      yield 'open Mail\nsay Stale.'
    } else yield 'open Notes\nsay Notes instead.'
  } }])
  f.words('Launch Mail', false)
  await wait(() => !!first)
  f.words('My shopping list instead')
  expect(first!.aborted).toBe(false)
  release()
  await f.done()
  expect(f.acts().map(a => a.app)).toEqual(['Notes'])
  expect(f.speech).toEqual([])
})

it.each(['retract','k cmd+q','k return','k cmd+s','c e9','t money','m File>Delete','g e2 e3','b e1 M0 0L2 2','handoff'])(
  'blocks %s even when a model asks for it before commit', async line => {
    const f = setup()
    f.scripts.push(line, 'say Okay.')
    f.words('Something consequential', false)
    await wait(() => f.prompts.length === 1)
    f.words('Never mind.')
    await f.done()
    expect(f.acts()).toHaveLength(0)
    expect(f.events.some(e => e.type === 'live-speech' && e.turn)).toBe(false)
  })

it('restricts browser tools to real browser destinations', () => {
  const apps = { names: ['Mail','Safari'], browser: 'Safari' }
  for (const line of ['tab Mail','url javascript:alert(1)','url file:///etc/passwd','url https://user:pass@site.test','url https://site.test|Mail','open /tmp/bad','k a\nk b']) {
    expect(parseTool(line, apps), line).toBeUndefined()
  }
  expect(reversible(parseTool('url example.org', apps)!)).toBe(true)
  expect(reversible(parseTool('url https://example.org/signout', apps)!)).toBe(false)
})

it.runIf(process.platform === 'darwin').each(['cold', 'front', 'windowless', 'minimized', 'hidden', 'ignores', 'unreadable'] as const)(
  'handles browser state %s and finishes a spoken search exactly once', async state => {
    vi.useFakeTimers()
    const mac = new ReplayMac('normal')
    mac.prepareLaunch('Google Chrome', state)
    const f = setup('full', undefined, mac)
    const handle = mac.handle.bind(mac)
    let sent = 0, ready = 0
    mac.handle = async (req, gen) => {
      if ((req.actions as { do: string }[])?.[0]?.do === 'open_app') sent = Date.now()
      const response = await handle(req, gen)
      if (!ready && sent && req.cmd === 'windows' && (response.result as { windows: unknown[] }).windows.length)
        ready = Date.now()
      return response
    }
    f.scripts.push('searchNew Harbour Cinema|Google Chrome\nsay Searching Google for Harbour Cinema.\ndone')
    f.words('Computer, open up Google and search up Harbour Cinema.')
    await vi.advanceTimersByTimeAsync(16000)
    const keys = f.acts().filter(a => a.do === 'key').map(a => a.keys)
    expect(sent).toBeGreaterThan(0)
    expect(ready).toBeGreaterThanOrEqual(sent)
    expect(ready - sent).toBeLessThan(1000)
    expect(f.acts().filter(a => a.do === 'open_app')).toHaveLength(1)
    expect(f.acts().filter(a => a.do === 'type').map(a => a.text)).toEqual(['Harbour Cinema'])
    expect(keys.filter(k => k === 'return')).toHaveLength(1)
    expect(new Set(keys).size).toBe(keys.length)
    expect(f.voice.busy).toBe(false)
  })

it.runIf(process.platform === 'darwin')('ends a stuck reopen once, then answers the next request normally', async () => {
  // The progress line and window timeout are both due at two seconds. Use one clock for both.
  vi.useFakeTimers()
  const mac = new ReplayMac('normal')
  mac.prepareLaunch('Google Chrome', 'stuck')
  const f = setup('full', undefined, mac)
  f.scripts.push('searchNew Harbour Cinema|Google Chrome\nsay Searching Google for Harbour Cinema.\ndone')
  const start = Date.now()
  f.words('Computer, open up Google and search up Harbour Cinema.')
  const given = () => f.events.flatMap(e => e.type === 'live-speech' && e.turn ? [e.turn] : [])
  await vi.advanceTimersByTimeAsync(2100)
  // The helper polls with node:timers/promises, which still runs on real time.
  await vi.waitFor(() => expect(given()).toHaveLength(1), { timeout: 800 })
  expect(Date.now() - start).toBeLessThan(3000)
  expect(given()[0]!.reason).toBe('I couldn’t get a window for Google Chrome.')
  expect(f.speech.slice(0, 2)).toEqual(['One moment.', 'I couldn’t get a window for Google Chrome.'])
  expect(f.acts().map(a => a.do)).toEqual(['open_app'])
  expect(f.events).toContainEqual(expect.objectContaining({ type: 'tool-end', ok: false, summary: f.speech[1] }))
  f.scripts.push('say Paris.')
  f.words('What is the capital of France?')
  await wait(() => f.speech.includes('Paris.'))
  expect(f.speech.at(-1)).toBe('Paris.')
})

it.each(['top window', 'refused type', 'refused key'])('accepts a visible launch with stale workspace focus: %s', async mode => {
  const f = setup()
  const handle = f.mac.handle.bind(f.mac)
  const front = mode === 'top window'
  const attempted: string[] = []
  f.mac.handle = async (req, gen) => {
    const action = (req.actions as { do: string }[])?.[0]
    if (action && action.do !== 'open_app') {
      attempted.push(action.do)
      return { id: req.id, ok: true, result: { done: 0, failed: {
        index: 0, focusRefused: true, error: 'Could not bring Notes to the front. Check its window and try again.'
      } } }
    }
    const response = await handle(req, gen)
    if (req.cmd === 'windows') Object.assign(response.result as object, { active: false, front })
    return response
  }
  f.scripts.push(front ? 'open Notes\nsay Notes is open.\ndone' : 'open Notes\nmore', mode === 'refused key' ? 'k cmd+n\ndone' : 't reminder\ndone')
  const start = Date.now()
  f.words(front ? 'Open Notes' : 'Open Notes and ' + (mode === 'refused key' ? 'create a note' : 'type reminder'))
  const results = () => f.events.flatMap(e => e.type === 'tool-end' ? [e.ok] : [])
  await vi.waitFor(() => expect(results()[0]).toBe(true), { interval: 5, timeout: 950 })
  const elapsed = Date.now() - start
  expect(elapsed).toBeLessThan(front ? 300 : 900)
  if (!front) expect(elapsed).toBeGreaterThanOrEqual(400)
  if (front) await f.done()
  else await wait(() => f.events.some(e => e.type === 'live-speech' && !!e.turn))
  expect(results()).toEqual(front ? [true] : [true, false])
  expect(attempted).toEqual(front ? [] : [mode === 'refused key' ? 'key' : 'type'])
  expect(f.acts().map(a => a.do)).toEqual(['open_app'])
  expect(f.speech[0]).toBe(front ? undefined : 'I couldn’t bring Notes to the front.')
})

it('waits for the visible window to have focus before typing', async () => {
  const f = setup()
  const handle = f.mac.handle.bind(f.mac)
  let active = false
  let polled = false
  f.mac.handle = async (req, gen) => {
    const response = await handle(req, gen)
    if (req.cmd === 'windows') {
      polled = true
      Object.assign(response.result as object, { active })
    }
    return response
  }
  f.scripts.push('searchNew ferry times|Google Chrome\nsay Looking up ferry times.\ndone')
  f.words('Open Google Chrome and search for ferry times.')
  await wait(() => polled)
  expect(f.acts().map(a => a.do)).toEqual(['open_app'])
  active = true
  await f.done()
  expect(f.acts().filter(a => a.do === 'type').map(a => a.text)).toEqual(['ferry times'])
})

it('announces one slow cold launch and continues the search as soon as the window arrives', async () => {
  vi.useFakeTimers()
  const mac = new ReplayMac('normal')
  mac.prepareLaunch('Google Chrome', 'cold')
  const f = setup('full', undefined, mac)
  const handle = mac.handle.bind(mac)
  mac.handle = async (req, gen) => {
    if ((req.actions as { do: string }[])?.[0]?.do === 'open_app')
      await new Promise(resolve => setTimeout(resolve, 4500))
    return handle(req, gen)
  }
  f.scripts.push('searchNew vintage bikes|Google Chrome\nsay Searching for vintage bikes.\ndone')
  f.words('Open Google Chrome and search for vintage bikes.')
  await vi.advanceTimersByTimeAsync(4400)
  expect(f.speech).toEqual(['Opening Google Chrome.'])
  expect(f.acts()).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(200)
  expect(f.acts().filter(a => a.do === 'type').map(a => a.text)).toEqual(['vintage bikes'])
  expect(f.voice.busy).toBe(false)
  expect(f.speech).toHaveLength(1)
})

it('executes a single tab and search even across partial restatements', async () => {
  const f = setup()
  f.scripts.push('tab Google Chrome', 'search glass blowing', 'search glass blowing\nsay Looking up glass blowing.', 'done')
  f.words('Can I have a tab', false)
  await wait(() => f.acts().some(a => a.keys === 'cmd+t'))
  f.words('Can I have a tab for glass blowing', false)
  await wait(() => f.mac.log.some(a => a.query))
  f.words('Can I have a tab for glass blowing please')
  await f.done()
  expect(f.acts().filter(a => a.keys === 'cmd+t')).toHaveLength(1)
  expect(f.mac.log.filter(a => a.query)).toHaveLength(1)
})

it('asks for actual approval, ignoring assistant words, early answers, partials and ambiguous yeses', async () => {
  const f = setup('ask')
  const button = f.mac.apps.find(a => a.name === 'Mail')!.root.children!.find(e => e.label === 'Send')!
  f.scripts.push('read Mail\nmore', 'c ' + button.id + '\nmore', 'say Sent it.')
  f.words('Send the message')
  await wait(() => f.events.some(e => e.type === 'approval-request'))
  f.words('yes')
  f.voice.receive({ type: 'playing', id: f.speech.length })
  f.voice.receive({ type: 'words', role: 'assistant', text: 'yes', final: true })
  f.words('yes', false)
  expect(f.mac.log.some(a => a.sent)).toBe(false)
  expect(spokenAnswer('Yes, wait, no')).toBeUndefined()
  f.words('yes')
  await f.done()
  expect(f.mac.log.some(a => a.sent)).toBe(true)
})

it('keeps a running chat separate while another request drives the computer', async () => {
  const f = setup()
  f.scripts.push('handoff\nsay Starting the report.', 'open Notes\nsay Opening Notes.')
  f.words('Write my report')
  await wait(() => f.events.some(e => e.type === 'live-speech' && !!e.turn))
  const event = f.events.find(e => e.type === 'live-speech' && e.turn)
  if (event?.type !== 'live-speech') throw Error()
  expect(event.turn).not.toHaveProperty('fastModel')
  expect(event.turn?.background).toBe(true)
  f.voice.modelStarted(event.id)
  f.words('Bring up my list')
  await wait(() => f.acts().length === 1)
  expect(f.cancel).not.toHaveBeenCalled()
  expect(f.events.some(e => e.type === 'turn-done')).toBe(false)
  f.voice.modelEvent({ type: 'turn-done', chatId, reason: 'complete' })
  await f.done()
})

it('never falls through to another model on gate failure', async () => {
  const other = vi.fn()
  const f = setup('full', [{ id: GATE_MODEL_ID, async *stream() { throw Error() } },
    { id: 'other', async *stream() { other(); yield 'say Ready.' } }], undefined, false)
  f.words('Hello')
  await f.done()
  expect(other).not.toHaveBeenCalled()
  expect(f.traces.filter(line => line.split(' ')[3] === 'model_request')).toHaveLength(2)
  expect(f.speech).toEqual(['I couldn’t process that request.'])
})

it('silently retries the same empty final decision once before speaking', async () => {
  const f = setup()
  f.scripts.push('', 'say That comes to twelve.')
  f.words('What is three times four?')
  await f.done()
  expect(f.prompts).toEqual([expect.any(String), f.prompts[0]])
  expect(f.speech).toEqual(['That comes to twelve.'])
})

it('does not retry after speech starts even if the stream fails', async () => {
  let starts = 0
  const f = setup('full', [{ id: 'flash', async *stream() {
    starts++
    yield 'say That comes to twelve.\n'
    throw Error()
  } }])
  f.words('What is three times four?')
  await f.done()
  expect(starts).toBe(1)
  expect(f.speech).toEqual(['That comes to twelve.'])
})

it('releases the first sentence before the stream ends', async () => {
  let release!: () => void
  const f = setup('full', [{ id: 'flash', async *stream() {
    yield 'say I can '
    yield 'hear you! An'
    await new Promise<void>(r => { release = r })
    yield 'ything else?'
  } }])
  f.words('Testing')
  await wait(() => f.speech.length === 1)
  expect(f.speech[0]).toBe('I can hear you!')
  release()
  await f.done()
  expect(f.speech).toEqual(['I can hear you! Anything else?'])
  const delta = f.events.find(e => e.type === 'text-delta')
  expect(delta?.messageId).toBeTruthy()
  expect(f.events.find(e => e.type === 'message-done')?.messageId).toBe(delta?.messageId)
  expect(f.events.flatMap(e => e.type === 'message-done' ? [e.text] : [])).toEqual(f.speech)
})

it.each([false, true])('keeps one history entry across the continuation (cut %s)', async cut => {
  const f = setup()
  const text = 'The fox hid. The rabbit found it.'
  f.scripts.push('say ' + text, 'say Okay.')
  f.words('Tell me a story')
  await f.done()
  expect(f.speech).toEqual([text])
  if (cut) f.voice.interruptSpeech(1, 'The fox hid. The rabbit', true)
  f.words('Tell me another')
  await f.done()
  const prompt = JSON.parse(f.prompts[1]!)
  expect(prompt.recent[0].said).toEqual([cut ? 'The fox hid. The rabbit [cut off]' : text])
  expect(prompt.avoidRepeating).toEqual([cut ? 'The fox hid. The rabbit' : text])
})

it('never sends private digits to the model, timeline or trace', async () => {
  const f = setup()
  f.words('4111 1111 1111 1111')
  await f.done()
  expect(f.prompts).toEqual([])
  expect(JSON.stringify([f.traces, f.events, f.speech])).not.toContain('4111')
})

it('interrupts a pending launch as soon as the model picks a different app', async () => {
  const f = setup()
  const handle = f.mac.handle.bind(f.mac)
  const pid = f.mac.apps.find(a => a.name === 'Notes')!.pid
  f.mac.handle = async (req, gen) => {
    if (req.cmd === 'windows' && req.app === String(pid)) return { ok: true, result: { windows: [] } }
    return handle(req, gen)
  }
  f.scripts.push('open Notes', 'replace Finder\nsay Switching to Finder.')
  f.words('Let’s get Notes', false)
  await wait(() => f.acts().some(a => a.app === 'Notes'))
  f.words('Let’s get Notes actually Finder')
  await f.done()
  expect(f.acts().map(a => a.app)).toEqual(['Notes','Finder'])
  expect(f.speech).toEqual([])
})

it('keeps acting during frequent additive partials with a slower model', async () => {
  const f = setup('full', [{ id: 'flash', async *stream() {
    await new Promise(resolve => setTimeout(resolve, 320))
    yield 'open Notes\nsay Getting Notes.'
  } }])
  let words = 'Open Notes'
  for (let i = 0; i < 6; i++) {
    f.words(words, false)
    words += ' please'
    await new Promise(resolve => setTimeout(resolve, 90))
  }
  expect(f.acts().map(a => a.app)).toEqual(['Notes'])
  f.words(words)
  await f.done()
  expect(f.acts()).toHaveLength(1)
})

it('lets a cold launch finish while a new utterance asks to use that window', async () => {
  const f = setup()
  const handle = f.mac.handle.bind(f.mac)
  let resume!: () => void
  f.mac.handle = async (req, gen) => {
    if (req.cmd === 'act' && !resume) await new Promise<void>(r => { resume = r })
    return handle(req, gen)
  }
  f.scripts.push('open Notes\nsay Starting Notes.', 'read Notes\nsay Checking the window.\nmore', 'say It’s empty.')
  f.words('Bring up Notes')
  await wait(() => !!resume)
  f.words('What does the window say?')
  await wait(() => f.prompts.length === 2)
  expect(JSON.parse(f.prompts[1]!)).toMatchObject({ opening: 'Notes', currentApp: 'Notes' })
  expect(f.prompts).toHaveLength(2)
  resume()
  await f.done()
  expect(f.acts().map(a => a.app)).toEqual(['Notes'])
  expect(JSON.parse(f.prompts[2]!).window).toContain('Notes')
  expect(f.speech.at(-1)).toBe('It’s empty.')
})

it.each([
  { pending: false, missingSend: false },
  { pending: true, missingSend: false },
  { pending: false, missingSend: true }
])('keeps Claude and delivers each question in a separate chat only with a checked Send control %o', async ({ pending, missingSend }) => {
  const mac = new ReplayMac('normal')
  const claude = mac.get('Claude')
  claude.bundleId = 'com.anthropic.claudefordesktop'
  const field = { id: 'e940', role: 'AXTextArea', label: 'Message', value: '' }
  claude.root.children = [
    { id: 'e939', role: 'AXButton', label: 'New chat' }, field,
    { id: 'e941', role: 'AXButton', label: 'Send' }
  ]
  mac.closed.add('claude')
  const sessions: string[] = []
  const handle = mac.handle.bind(mac)
  let launch!: () => void
  mac.handle = async (req, gen) => {
    const action = (req.actions as { do: string; id?: string; keys?: string }[] | undefined)?.[0]
    if (pending && action?.do === 'open_app') await new Promise<void>(resolve => { launch = resolve })
    const response = await handle(req, gen)
    if (action?.id === 'e939') {
      sessions.push('')
      if (missingSend && sessions.length === 2) claude.root.children!.pop()
      claude.window = 'New chat'
      field.value = ''
      mac.setFocus(claude, field)
    }
    if (action?.keys === 'return') {
      claude.window = field.value
      sessions[sessions.length - 1] = field.value
      field.value = ''
    }
    return response
  }
  const questions = ['Why is the sky blue?', 'Why are leaves green?']
  const inputs: Record<string, unknown>[] = []
  const model = gateModels({ model: GATE_MODEL_ID, baseUrl: 'https://gate.invalid', key: 'stub' }, async (_, options) => {
    const input = JSON.parse(JSON.parse(String(options?.body)).messages.at(-1).content)
    if (!input.words) return gateReply('wait')
    if (input.words === 'Open Claude.') return gateReply('open', { target: 'Claude', left: '', last: true })
    inputs.push(input)
    if (input.currentApp !== 'Claude') return gateReply('clarify', { say: 'Which application?' })
    if (input.allowed.includes('newChats'))
      return gateReply('newChats', { prompts: questions })
    // The recorded choice when the only batch operation on offer was windows.
    return gateReply('windows', { apps: ['Claude', 'Claude'], each: questions.map(q => 'text ' + q), last: true })
  }, mac.apps.map(a => a.name))
  const authorize = vi.fn(async (_input: string) => '{"allow":true}')
  const f = setup('full', model, mac, true, authorize)
  f.words('Open Claude.')
  if (pending) await wait(() => !!launch)
  else await f.done()
  try {
    f.words('Okay, like, shoot off two new sessions, the first one asks why the sky is blue, the second one asks why leaves are green.')
    await wait(() => inputs.length > 0)
    expect(inputs[0]).toMatchObject(pending
      ? { ongoing: [{ words: 'Open Claude.', doing: 'open Claude' }] }
      : { recent: [{ words: 'Open Claude.', app: 'Claude' }] })
  } finally { launch?.() }
  await f.done()
  expect(sessions).toEqual(missingSend ? [questions[0], ''] : questions)
  expect(authorize.mock.calls.map(([input]) => JSON.parse(input).draft)).toEqual([])
  if (missingSend) expect(f.speech.join(' ')).toContain('1 of 2')
  expect(f.acts().filter(a => a.do === 'open_app').map(a => a.app)).toEqual(['Claude'])
  expect(f.speech.join(' ')).not.toContain('?')
})

it('preserves a dispatched launch when recognition revises punctuation', async () => {
  const f = setup()
  const handle = f.mac.handle.bind(f.mac)
  let resume!: () => void
  f.mac.handle = async (req, gen) => {
    if (req.cmd === 'act' && !resume) await new Promise<void>(r => { resume = r })
    return handle(req, gen)
  }
  f.scripts.push('open Notes\nsay Getting Notes.', 'open Notes')
  f.words('please open notes', false)
  await wait(() => !!resume)
  f.words('Please, open Notes.')
  expect(f.prompts).toHaveLength(1)
  resume()
  await f.done()
  expect(JSON.parse(f.prompts[1]!).toolsUsed).toEqual(['open Notes'])
  expect(f.acts().map(a => a.app)).toEqual(['Notes'])
})

it.each([
  ['Open Notes and read the latest note', ['Notes']],
  ['Open Notes and Mail', ['Notes', 'Mail']]
])('starts a second app on a partial only when it is named (%s)', async (words, expected) => {
  const f = setup()
  const handle = f.mac.handle.bind(f.mac)
  let resume!: () => void
  f.mac.handle = async (req, gen) => {
    if (req.cmd === 'act' && !resume) await new Promise<void>(resolve => { resume = resolve })
    return handle(req, gen)
  }
  f.scripts.push('open Notes\nmore', 'open Mail\nmore',
    expected.length === 2 ? 'done' : 'read Notes\nmore', 'say I have the note in view.')
  f.words('Open Notes', false)
  await wait(() => !!resume)
  f.words(words, false)
  await wait(() => f.prompts.length === 2)
  resume()
  f.words(words)
  await f.done()
  expect(f.acts().map(a => a.app)).toEqual(expected)
})

it('waits for the final request before launching an app inferred from an unfinished phrase', async () => {
  const f = setup()
  f.scripts.push('open Mail\nmore', 'open Discord\nmore', 'say Discord is open.')
  f.words('Open my conversation app', false)
  await wait(() => f.prompts.length === 1)
  f.words('Open my conversation app, Discord')
  await f.done()
  expect(f.acts().map(a => a.app)).toEqual(['Discord'])
})

it('checks the window and completes a compound task without a model continuation flag', async () => {
  const inputs: any[] = []
  const models = gateModels({ baseUrl: 'https://gate.invalid', model: GATE_MODEL_ID, key: 'dummy' }, async (_, init) => {
    const body = JSON.parse(String(init?.body))
    const input = JSON.parse(body.messages[1].content)
    inputs.push(input)
    const [name, target, say] = [
      ['open', 'Notes', 'Pulling up Notes.'],
      ['blank', 'Notes', 'Creating a note.'],
      ['report', '', 'Your new note is ready.']
    ][inputs.length - 1]!
    return gateReply(name!, { target, say })
  }, ['Notes'])
  const f = setup('full', models)
  f.words('Bring up Notes and create a fresh note.')
  await f.done()
  expect(inputs[1].window).toContain('Notes')
  expect(inputs[2].toolsUsed).toEqual(['open Notes', 'blank Notes'])
  expect(f.acts().map(a => a.keys ?? a.do)).toEqual(['open_app', 'cmd+n'])
  expect(f.speech).toEqual(['Your new note is ready.'])
})

it('stops a detached launch and discards its pending dependent step', async () => {
  const f = setup()
  const handle = f.mac.handle.bind(f.mac)
  let resume!: () => void
  f.mac.handle = async (req, gen) => {
    if (req.cmd === 'act' && !resume) await new Promise<void>(r => { resume = r })
    return handle(req, gen)
  }
  f.scripts.push('open Notes\nsay Starting Notes.', 'blank Notes\nsay Preparing the note.')
  f.words('Launch Notes')
  await wait(() => !!resume)
  f.words('Make a new note')
  await wait(() => f.speech.length === 2)
  f.voice.stop()
  resume()
  await f.done()
  await new Promise(resolve => setTimeout(resolve, 30))
  expect(f.acts()).toHaveLength(0)
})

it('rejects a pending action if the user switches to plan mode', async () => {
  const f = setup()
  f.voice.context({ chatId, brain: 'claude', model: 'opus', access: 'full', plan: true })
  f.scripts.push('open Mail', 'say We can discuss the draft.')
  f.words('Start the Mail app')
  await f.done()
  expect(f.acts()).toHaveLength(0)
  expect(f.events.some(e => e.type === 'live-speech' && e.turn)).toBe(false)
})

it('does not let a partial answer retire an acknowledged task before final verification', async () => {
  const f = setup()
  f.scripts.push('open Notes\nsay Preparing Notes.\nmore', 'say I will take a look.', 'blank Notes\nmore', 'say Your new note is ready.')
  f.words('Open Notes', false)
  await wait(() => f.acts().length === 1)
  f.words('Open Notes and make a note', false)
  await wait(() => f.prompts.length === 2)
  f.words('Open Notes and make a note')
  await f.done()
  expect(f.acts().map(a => a.keys ?? a.do)).toEqual(['open_app', 'cmd+n'])
  expect(f.speech).toEqual(['Your new note is ready.'])
})

it('uses the final tools after a matching window decision returns wait', async () => {
  let resume!: () => void
  let pending: AbortSignal | undefined
  const f = setup('full', [{ id: 'flash', async *stream(input, signal) {
    const { final, words } = JSON.parse(input)
    if (final) yield 'blank Notes\nsay The new note is ready.'
    else if (words === 'Open Notes') yield 'open Notes\nsay Opening Notes.'
    else {
      pending = signal
      await new Promise<void>(resolve => { resume = resolve })
      yield 'wait'
    }
  } }])
  f.words('Open Notes', false)
  await wait(() => f.acts().length === 1)
  f.words('Open Notes and start a note', false)
  await wait(() => !!pending)
  f.words('Open Notes and start a note')
  expect(pending!.aborted).toBe(false)
  resume()
  await f.done()
  expect(f.acts().map(a => a.keys ?? a.do)).toEqual(['open_app', 'cmd+n'])
})

it('deduplicates marks across caption edits without suppressing a standalone label', () => {
  const key = (line: string) => identity(parseTool(line, { names: [] })!, 'Finder')
  expect(key('highlight e5')).toBe(key('highlight e5 Size'))
  expect(key('highlight e5')).not.toBe(key('label e5 Size'))
  expect(key('highlight e5')).not.toBe(key('circle e5 Size'))
})

it.each(['silent', 'reject', 'instant'])('bounds a minute of continuous partials with a %s provider', async mode => {
  vi.useFakeTimers()
  const starts: number[] = []
  let active = 0, peak = 0, longest = 0
  const model: FastModel = { id: 'flash', async *stream(input, signal) {
    starts.push(Date.now())
    longest = Math.max(longest, JSON.parse(input).words.length)
    peak = Math.max(peak, ++active)
    try {
      if (mode === 'silent') await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
      if (mode === 'reject') throw Error()
      yield 'wait'
    } finally { active-- }
  } }
  const f = setup('full', [model, model])
  const before = process.memoryUsage().heapUsed
  for (let i = 0; i < 3000; i++) {
    f.words('w'.repeat(i + 1), false)
    // The test sink should not retain all 3,000 user-interface updates.
    f.events.length = f.traces.length = 0
    await vi.advanceTimersByTimeAsync(20)
  }
  const growth = process.memoryUsage().heapUsed - before
  const timers = vi.getTimerCount()
  f.voice.stop()
  await vi.advanceTimersByTimeAsync(3000)
  const burst = Math.max(...starts.map(t => starts.filter(s => s >= t && s < t + 1000).length))
  console.info({ mode, requests: starts.length, peak, longest, burst, timers, growth })
  expect(active).toBe(0)
  expect(peak).toBe(1)
  expect(burst).toBeLessThanOrEqual(8)
  expect(starts.length).toBeLessThanOrEqual(mode === 'reject' ? 160 : 480)
  expect(longest).toBeLessThanOrEqual(4096)
  expect(timers).toBeLessThanOrEqual(7)
  expect(growth).toBeLessThan(64 * 1024 * 1024)
})

it.each([false, true])('leaves AI dictation as a draft unless submission is part of the tool (submit=%s)', async submit => {
  const f = setup()
  const chat = f.mac.apps.find(a => a.name === 'Mail')!
  chat.name = 'Claude'
  chat.bundleId = 'test.assistant'
  const field = chat.root.children!.find(e => e.label === 'Message')!
  f.mac.front = chat
  f.scripts.push('read\nmore', (submit ? 'submit ' : '') + 't@' + field.id + ' Explain gravity.\nsay Writing your prompt.\nmore',
    'k return\nmore', 'say Finished.')
  f.words(submit ? 'Ask it to explain gravity and send it' : 'Write a prompt about gravity')
  await f.done()
  expect(f.acts().filter(a => a.do === 'type')).toHaveLength(1)
  expect(f.acts().filter(a => a.keys === 'return')).toHaveLength(submit ? 1 : 0)
})

it('does not repeat the tab shortcut used by a search tool', async () => {
  const f = setup()
  f.scripts.push('search calculus\nsay Looking up calculus.\nmore', 'k cmd+t', 'done')
  f.words('Search for calculus in a new tab')
  await f.done()
  expect(f.acts().filter(a => a.keys === 'cmd+t')).toHaveLength(1)
})

it('finishes a streaming action before sending the latest words', async () => {
  vi.useFakeTimers()
  const snapshots: string[] = []
  const f = setup('full', [{ id: 'flash', async *stream(input, _signal, _frame, token) {
    snapshots.push(JSON.parse(input).words)
    if (snapshots.length > 1) { yield 'wait'; return }
    await new Promise(resolve => setTimeout(resolve, 590))
    token?.()
    await new Promise(resolve => setTimeout(resolve, 160))
    yield 'open Notes\nsay Getting Notes.'
  } }])
  f.words('Launch Notes', false)
  await vi.advanceTimersByTimeAsync(410)
  f.words('Launch Notes and', false)
  await vi.advanceTimersByTimeAsync(290)
  f.words('Launch Notes and then', false)
  await vi.advanceTimersByTimeAsync(800)
  expect(f.acts().map(a => a.app)).toEqual(['Notes'])
  expect(snapshots).toEqual(['Launch Notes', 'Launch Notes and then'])
})

it('carries checked display labels as past evidence without reusing element IDs', async () => {
  const f = setup()
  f.scripts.push('read Mail\nmore', 'say I checked Mail.', 'say I remember.')
  f.words('What is in Mail?')
  await f.done()
  f.words('Which one?')
  await f.done()
  const previous = JSON.parse(f.prompts.at(-1)!).recent[0]
  expect(previous.lastSeen).toBe("Send")
  expect(previous.lastSeen).not.toMatch(/\be\d+\b/)
  expect(previous.lastSeen.length).toBeLessThanOrEqual(420)
})

it('reserves contextual replies and follow-up steps for the final model', async () => {
  const calls: string[] = []
  const f = setup('full', [{ id: GATE_MODEL_ID, async *stream(input) {
    const { final, window } = JSON.parse(input)
    calls.push(final ? 'final' : 'partial')
    yield !final ? 'say Not an action.' : window ? 'say I see the subject field.' : 'read Mail\nmore'
  } }])
  f.words('What about this one?', false)
  await wait(() => calls.length > 0)
  f.words('What about this one?')
  await f.done()
  expect(calls).toEqual(['partial', 'final', 'final'])
  expect(f.speech).toEqual(['I see the subject field.'])
})

it.each([false, true])('retracts only its own unchanged tab after final words (switched=%s)', async switched => {
  const { Desktop } = await import('./tools')
  const { LiveTrace } = await import('./timing')
  const before = 'Chrome\ne1 tab "Work" selected'
  const created = 'Chrome\ne1 tab "Work"\ne2 tab "New" selected'
  const views = [before, created, switched ? before : created]
  const keys: string[] = []
  const desktop = new Desktop({
    event() {},
    async read() { return { pid: 64, app: 'Google Chrome', front: 'Google Chrome', tree: views.shift()! } },
    async act(action) {
      if (action.keys) keys.push(action.keys)
      return { title: 'OK', text: '', isError: false }
    }
  }, new AbortController().signal, new LiveTrace('undo', 'none', () => {}))
  await desktop.execute({ kind: 'tab', app: 'Google Chrome', value: '' }, false)
  expect(desktop.reversibleStep).toBe('New tab in Google Chrome')
  const result = desktop.execute({ kind: 'retract' }, true)
  if (switched) await expect(result).rejects.toThrow('window changed')
  else await result
  expect(keys).toEqual(switched ? ['cmd+t'] : ['cmd+t', 'cmd+w'])
  expect(desktop.reversibleStep).toBeUndefined()
})

it('coalesces additions behind one listener and sends only the latest snapshot', async () => {
  vi.useFakeTimers()
  const heard: string[] = []
  const f = setup('full', [{ id: 'flash', async *stream(input) {
    heard.push(JSON.parse(input).words)
    await new Promise(resolve => setTimeout(resolve, 600))
    yield 'wait'
  } }])
  f.words('Launch', false)
  await vi.advanceTimersByTimeAsync(550)
  f.words('Launch Notes', false)
  await vi.advanceTimersByTimeAsync(200)
  f.words('Launch Notes please', false)
  expect(heard).toEqual(['Launch'])
  await vi.advanceTimersByTimeAsync(800)
  expect(heard).toEqual(['Launch', 'Launch Notes please'])
  f.voice.stop()
  await vi.advanceTimersByTimeAsync(1000)
})

it('does not speak a factual answer overtaken by an added qualifier', async () => {
  vi.useFakeTimers()
  const f = setup('full', [{ id: GATE_MODEL_ID, async *stream(input) {
    await new Promise(resolve => setTimeout(resolve, 600))
    const { final, words } = JSON.parse(input)
    yield (final ? '' : 'respond\n') + (words.includes('miles') ? 'say In miles, it is six.' : 'say It is ten kilometres.')
  } }])
  f.words('How far?', false)
  await vi.advanceTimersByTimeAsync(400)
  f.words('How far? In miles.', false)
  await vi.advanceTimersByTimeAsync(400)
  expect(f.speech).toEqual([])
  f.words('How far? In miles.')
  await vi.advanceTimersByTimeAsync(800)
  expect(f.speech).toEqual(['In miles, it is six.'])
  f.voice.stop()
})

it('reuses an exact partial answer still streaming when speech ends', async () => {
  vi.useFakeTimers()
  const f = setup('full', [{ id: GATE_MODEL_ID, async *stream(input) {
    await new Promise(resolve => setTimeout(resolve, 600))
    yield JSON.parse(input).final ? 'say Water freezes at zero degrees Celsius.' : 'respond\nsay Zero degrees.'
  } }])
  f.words('When does water freeze?', false)
  await vi.advanceTimersByTimeAsync(550)
  f.words('When does water freeze?')
  await vi.advanceTimersByTimeAsync(1000)
  expect(f.speech).toEqual(['Zero degrees.'])
  expect(f.traces.filter(line => line.includes('model_request'))).toHaveLength(1)
  expect(f.voice.busy).toBe(false)
  f.voice.stop()
})

it('bounds reuse of an identical partial when its model stalls', async () => {
  vi.useFakeTimers()
  let stalled!: AbortSignal
  const f = setup('full', [{ id: GATE_MODEL_ID, async *stream(input, signal) {
    if (JSON.parse(input).final) { yield 'say The answer is seven.'; return }
    stalled = signal
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
    yield 'open Mail'
  } }])
  f.words('What is three plus four?', false)
  await vi.advanceTimersByTimeAsync(360)
  f.words('What is three plus four?')
  await vi.advanceTimersByTimeAsync(3600)
  expect(stalled.aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(200)
  expect(stalled.aborted).toBe(true)
  expect(f.traces.filter(t => t.includes(' cancelled ')).map(t => t.split(' ').at(-1))).toEqual(['3'])
  expect(f.speech).toEqual(['The answer is seven.'])
  expect(f.acts()).toEqual([])
})

it('keeps the other slot available to new speech while the previous final stays alive', async () => {
  vi.useFakeTimers()
  const signals: AbortSignal[] = []
  const f = setup('full', [{ id: GATE_MODEL_ID, async *stream(input, signal) {
    const { words, final } = JSON.parse(input)
    signals.push(signal)
    if (!final) {
      await new Promise(resolve => setTimeout(resolve, 900))
      yield 'wait'
      return
    }
    if (words === 'How many?') {
      await new Promise(resolve => setTimeout(resolve, 750))
      yield 'say Three.'
    } else yield 'say Four more.'
  } }])
  f.words('How many?', false)
  await vi.advanceTimersByTimeAsync(500)
  f.words('How many?')
  await vi.advanceTimersByTimeAsync(700)
  expect(signals).toHaveLength(2)
  expect(signals[0]!.aborted).toBe(true)
  f.words('And how many more?')
  await vi.advanceTimersByTimeAsync(10)
  expect(signals).toHaveLength(3)
  expect(signals[0]!.aborted).toBe(true)
  expect(signals[1]!.aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(800)
  expect(f.speech).toEqual(['Four more.'])
  f.voice.stop()
})

it('keeps the listener across revisions and cancels it immediately on Stop', async () => {
  vi.useFakeTimers()
  const signals: AbortSignal[] = []
  const f = setup('full', [{ id: 'flash', async *stream(_input, signal) {
    signals.push(signal)
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
    yield 'open Notes'
  } }])
  f.words('Open', false)
  await vi.advanceTimersByTimeAsync(560)
  f.words('Open Notes', false)
  await vi.advanceTimersByTimeAsync(40)
  expect(signals).toHaveLength(1)
  f.words('No, forget that', false)
  expect(signals[0]!.aborted).toBe(false)
  f.voice.stop()
  expect(signals[0]!.aborted).toBe(true)
  await vi.advanceTimersByTimeAsync(1000)
  expect(f.traces.filter(t => t.includes(' cancelled ')).map(t => t.split(' ').at(-1))).toEqual(['1'])
  expect(signals).toHaveLength(1)
  expect(f.acts()).toEqual([])
})

it('speaks the newest answer immediately and drops an older late result', async () => {
  let resume!: () => void
  let second = false
  const f = setup('full', [{ id: 'flash', async *stream(input) {
    const { words, ongoing } = JSON.parse(input)
    if (words === 'Who wrote Hamlet?') {
      await new Promise<void>(r => { resume = r })
      yield 'say Shakespeare.'
    } else {
      second = ongoing[0].words === 'Who wrote Hamlet?'
      yield 'say Around 1600.'
    }
  } }])
  f.words('Who wrote Hamlet?')
  await wait(() => !!resume)
  f.words('And when?')
  await wait(() => second && f.speech.length > 0)
  expect(f.speech).toEqual(['Around 1600.'])
  resume()
  await f.done()
  expect(f.speech).toEqual(['Around 1600.'])
})

it('allows a question through while a desktop job is still running', async () => {
  const f = setup()
  const handle = f.mac.handle.bind(f.mac)
  let resume!: () => void
  f.mac.handle = async (req, gen) => {
    if (req.cmd === 'act' && !resume) await new Promise<void>(r => { resume = r })
    return handle(req, gen)
  }
  f.scripts.push('open Notes\nsay Getting Notes.\nmore', 'say Four.', 'blank Notes')
  f.words('Launch Notes and start a note')
  await wait(() => !!resume)
  f.words('Two plus two?')
  await wait(() => f.speech.includes('Four.'))
  resume()
  await f.done()
  expect(f.acts().map(a => a.keys ?? a.do)).toEqual(['open_app', 'cmd+n'])
})

it.each([false, true])('cancels only the named turn on a spoken revision (replace=%s)', async replace => {
  let stopped!: AbortSignal
  const f = setup('full', [{ id: 'flash', async *stream(input, signal) {
    const { ongoing, words } = JSON.parse(input)
    if (words === 'Start Notes') {
      stopped = signal
      await new Promise(r => signal.addEventListener('abort', r, { once: true }))
      yield 'open Notes\nsay Starting Notes.'
    } else if (ongoing) yield 'cancel ' + ongoing[0].id + '\nmore'
    else yield replace ? 'open Mail\nsay Opening Mail instead.' : 'say Left it alone.'
  } }])
  f.words('Start Notes')
  await wait(() => !!stopped)
  f.words(replace ? 'Actually Mail instead' : 'Scrap that')
  await f.done()
  expect(stopped.aborted).toBe(true)
  expect(f.acts().map(a => a.app)).toEqual(replace ? ['Mail'] : [])
  expect(f.speech).toEqual(replace ? [] : ['Left it alone.'])
})

it('preserves both rapid handoffs with distinct ownership', async () => {
  const f = setup()
  f.scripts.push('handoff\nsay Building the page.', 'handoff\nsay Starting the report.')
  f.words('Build me a page')
  f.words('Also write a long report')
  const jobs = () => f.events.flatMap(e => e.type === 'live-speech' && e.turn ? [e] : [])
  await wait(() => jobs().length === 2)
  expect(jobs().map(e => e.text)).toEqual(['Build me a page', 'Also write a long report'])
  expect(new Set(jobs().map(e => e.id)).size).toBe(2)
  for (const e of jobs()) expect(f.voice.owns(e.id)).toBe(true)
})

it('selects only a unique live browser tab and never opens a replacement', async () => {
  const { Desktop } = await import('./tools')
  const { LiveTrace } = await import('./timing')
  const act = vi.fn(async (_action: unknown) => {
    tree = 'Chrome\ne1 tab "Work"\ne2 tab "Research" selected'
    return { title: 'OK', text: '', isError: false }
  })
  const app = 'Google Chrome'
  let tree = 'Chrome\ne1 tab "Work" selected\ne2 tab "Research"'
  const desktop = new Desktop({
    event() {}, async read() { return { app, front: app, tree } }, act
  }, new AbortController().signal, new LiveTrace('tab', 'none', () => {}))
  const tab = parseTool('selectTab Research|Google Chrome', { names: [app] })!
  await expect(desktop.execute(tab, false)).resolves.toBe('Active tab: Research')
  expect(act.mock.calls[0]?.[0]).toEqual({ do: 'click', id: 'e2' })
  tree += '\ne3 tab "Research"'
  await expect(desktop.execute(tab, false)).rejects.toThrow('unique')
  tree = 'Chrome\ne2 button "Research"'
  await expect(desktop.execute(tab, false)).rejects.toThrow('unique')
  expect(act).toHaveBeenCalledTimes(1)
})

const fakeGate = { model: GATE_MODEL_ID, baseUrl: 'https://gate.invalid', key: 'dummy-private' }

it.each([401, 402, 403, 429, 503, 0])('reports a gate failure once with no chat model, only numeric status in the log (%i)', async status => {
  vi.useFakeTimers()
  const times: number[] = []
  const f = setup('full', gateModels(fakeGate, async url => {
    expect(url).toBe(fakeGate.baseUrl + '/chat/completions')
    times.push(Date.now())
    if (!status) throw Error('fake transport detail')
    return new Response('private error body', { status })
  }, ['Notes']), undefined, false)
  for (let i = 0; i < 3; i++) {
    f.words('Hi')
    await vi.advanceTimersByTimeAsync(i === 1 ? 1100 : 100)
    expect(f.voice.busy).toBe(false)
  }
  expect(times).toHaveLength(status === 429 ? 2 : 3)
  expect(f.speech).toHaveLength(1)
  expect(f.speech[0]).toContain(status === 429 || status === 503 ? 'busy' : status === 0 ? 'internet' :
    status === 402 ? 'process' : 'access key')
  expect(f.events.flatMap(e => e.type === 'message-done' ? [e.text] : [])).toEqual(f.speech)
  const rejected = f.traces.filter(line => line.split(' ')[3] === 'model_rejected')
  expect(rejected).toHaveLength(times.length)
  expect(rejected[0]!.split(' ').at(-1)).toBe(String(status))
  expect(f.traces.join(' ')).not.toMatch(/dummy|private error body|Hi|fake transport detail/)
})

it('stops a streaming gate request without another call', async () => {
  let active!: AbortSignal
  const f = setup('full', gateModels(fakeGate, async (_, init) => {
    active = init!.signal!
    return new Response(new ReadableStream({
      start(controller) {
        active.addEventListener('abort', () => controller.close(), { once: true })
      }
    }))
  }, []))
  f.words('Hello')
  await wait(() => !!active)
  f.voice.stop()
  await f.done()
  expect(active.aborted).toBe(true)
  expect(f.speech).toEqual([])
})

it.each([
  ['Notes', 'blank', 'a new note', 'cmd+n'],
  ['Google Chrome', 'tab', 'another tab', 'cmd+t']
])('remembers the dependent step while %s starts', async (app, tool, goal, keys) => {
  const f = setup()
  const handle = f.mac.handle.bind(f.mac)
  let resume!: () => void
  f.mac.handle = async (req, gen) => {
    if (req.cmd === 'act' && !resume) await new Promise<void>(r => { resume = r })
    return handle(req, gen)
  }
  f.scripts.push('open ' + app + '\nsay Starting ' + app + '.', tool + ' ' + app + '\nmore', 'done')
  f.words('Launch ' + app, false)
  await wait(() => !!resume)
  f.words('Launch ' + app + ' and make ' + goal, false)
  await wait(() => f.prompts.length === 2)
  expect(JSON.parse(f.prompts[1]!)).toMatchObject({ currentApp: app, pending: 'open ' + app })
  expect(f.acts()).toEqual([])
  resume()
  await wait(() => f.acts().some(a => a.keys === keys))
  f.words('Launch ' + app + ' and make ' + goal)
  await f.done()
  expect(f.acts().map(a => a.keys ?? a.do)).toEqual(['open_app', keys])
  expect(f.prompts).toHaveLength(3)
  const { toolsUsed, pending } = JSON.parse(f.prompts[2]!)
  expect([...toolsUsed, ...pending ? [pending] : []]).toEqual(['open ' + app, tool + ' ' + app])
})

it('passes only the heard prefix of a cut reply to the next decision', async () => {
  const f = setup()
  f.scripts.push('say The first step is to jump.', 'say Right here.')
  f.words('What comes first?')
  await f.done()
  f.voice.interruptSpeech(1, 'The first', true)
  f.words('Where?')
  await f.done()
  const prompt = JSON.parse(f.prompts[1]!)
  expect(prompt.recent[0].said).toEqual(['The first [cut off]'])
  expect(prompt.avoidRepeating).toEqual(['The first'])
  expect(f.prompts[1]).not.toContain('jump')
})

it('keeps the in-flight action when speech is interrupted, even if its completion arrives late', async () => {
  vi.useFakeTimers()
  const f = setup()
  const handle = f.mac.handle.bind(f.mac)
  let resume!: () => void
  f.mac.handle = async (req, gen) => {
    if (req.cmd === 'act' && !resume) await new Promise<void>(r => { resume = r })
    return handle(req, gen)
  }
  f.scripts.push('open Notes\nsay I am getting Notes.\nmore', 'say Four.', 'blank Notes\nsay Your new note is ready.')
  f.words('Launch Notes and start a note')
  await vi.advanceTimersByTimeAsync(1100)
  expect(f.speech).toEqual(['Opening Notes.'])
  f.voice.interruptSpeech(1, 'Opening', true)
  f.words('Two plus two?')
  await vi.advanceTimersByTimeAsync(500)
  expect(JSON.parse(f.prompts[1]!).ongoing[0].reply).toBe('Opening [cut off]')
  resume()
  await vi.advanceTimersByTimeAsync(3000)
  expect(f.acts().map(a => a.keys ?? a.do)).toEqual(['open_app', 'cmd+n'])
  expect(f.speech).toEqual(['Opening Notes.', 'Four.'])
})

it('keeps an independent first answer when the next question has no answer yet', async () => {
  vi.useFakeTimers()
  const f = setup('full', [{ id: 'flash', async *stream(input) {
    const first = JSON.parse(input).words === 'How many?'
    await new Promise(resolve => setTimeout(resolve, first ? 800 : 1200))
    yield first ? 'say Three.' : 'say Four more.'
  } }])
  f.words('How many?')
  await vi.advanceTimersByTimeAsync(500)
  f.words('And how many more?')
  await vi.advanceTimersByTimeAsync(350)
  expect(f.speech).toEqual(['Three.'])
  await vi.advanceTimersByTimeAsync(900)
  expect(f.speech).toEqual(['Three.', 'Four more.'])
})

it('stops at the first accessibility error without announcing a failed placement or trying a fallback', async () => {
  const f = setup()
  const original = f.mac.handle.bind(f.mac)
  const commands: string[] = []
  f.mac.handle = async (req,gen) => {
    commands.push(String(req.cmd))
    if (req.cmd === 'screens') return { id:req.id, ok:true, result:{ screens:[[0,30,1600,970]] } }
    if (req.cmd === 'liveWindows') return { id:req.id, ok:false, error:'Accessibility could not read Mail.' }
    return original(req,gen)
  }
  f.scripts.push('arrange left|Mail\nsay Mail fits on the left.\nmore','open Finder\nsay Trying something else.')
  f.words('Move Mail to the left half')
  await f.done()
  expect(commands.filter(c => c === 'liveWindows')).toHaveLength(1)
  expect(commands).not.toContain('shot')
  expect(f.acts()).toHaveLength(0)
  expect(f.speech.join(' ')).toContain('Accessibility')
  expect(f.speech.join(' ')).not.toContain('Mail fits')
  expect(f.prompts).toHaveLength(1)
})

it('places a named pair after its pending launch completes, without issuing a second launch',async () => {
  const f = setup()
  const handle = f.mac.handle.bind(f.mac)
  const placements: number[][] = []
  let resume!: () => void
  f.mac.handle = async (req,gen) => {
    if (req.cmd === 'act' && !resume) await new Promise<void>(r => { resume = r })
    if (req.cmd === 'screens') return { id:req.id, ok:true, result:{ screens:[[0,30,1600,970]] } }
    if (req.cmd === 'liveWindows') {
      const change = (req.changes as {frame:number[]}[])[0]
      if (change) placements.push(change.frame)
      const window = { id:'e'+req.app,title:'Document',frame:change?.frame ?? [50,100,620,450],order:0 }
      return { id:req.id,ok:true,result:{windows:[window]} }
    }
    return handle(req,gen)
  }
  f.scripts.push('open Notes\nsay Starting Notes.', 'arrange halves|Mail,Notes|2|1\nmore','done')
  f.words('Launch Notes',false)
  await wait(() => !!resume)
  f.words('Launch Notes next to Mail',false)
  await wait(() => f.prompts.length === 2)
  expect(placements).toEqual([])
  resume()
  await wait(() => placements.length === 2)
  f.words('Launch Notes next to Mail')
  await f.done()
  expect(placements).toEqual([[0,30,800,970],[800,30,800,970]])
  expect(f.acts().map(a => a.do)).toEqual(['open_app'])
})

it('coalesces a steady word stream and flushes the latest words on final', async () => {
  vi.useFakeTimers()
  const f = setup()
  f.scripts.push('wait', 'wait', 'wait', 'wait', 'say Eight plus one equals nine.')
  let text = ''
  for (const word of 'Could you please tell me the sum of'.split(' ')) {
    text = (text + ' ' + word).trim()
    f.words(text, false)
    await vi.advanceTimersByTimeAsync(190)
  }
  f.words(text + ' eight and one?')
  await vi.advanceTimersByTimeAsync(50)
  expect(f.prompts.map(p => JSON.parse(p).words)).toEqual([
    'Could you', 'Could you please tell', 'Could you please tell me the', text, text + ' eight and one?'
  ])
  expect(f.speech).toEqual(['Eight plus one equals nine.'])
})

it('does not regenerate an already spoken answer for identical final words', async () => {
  const f = setup()
  f.scripts.push('respond\nsay It is a quarter past six.')
  f.words('What time is it?', false)
  await wait(() => !!f.speech.length)
  f.words('What time is it?')
  await f.done()
  expect(f.prompts).toHaveLength(1)
  expect(f.speech).toEqual(['It is a quarter past six.'])
})

it('keeps partial tool permissions even when an identical final arrives mid-stream', async () => {
  vi.useFakeTimers()
  const f = setup('full', [{ id: 'flash', async *stream(input) {
    await new Promise(resolve => setTimeout(resolve, 400))
    yield JSON.parse(input).final ? 'say I left it untouched.' : 'k cmd+q'
  } }])
  f.words('Leave the app alone', false)
  await vi.advanceTimersByTimeAsync(300)
  f.words('Leave the app alone')
  await vi.advanceTimersByTimeAsync(1000)
  expect(f.acts()).toEqual([])
  expect(f.speech).toEqual(['I left it untouched.'])
})

it('uses the result of a matching launch for the next decision while another turn can answer', async () => {
  const f = setup()
  const handle = f.mac.handle.bind(f.mac)
  let resume!: () => void
  f.mac.handle = async (req, gen) => {
    if (req.cmd === 'act' && !resume) await new Promise<void>(r => { resume = r })
    return handle(req, gen)
  }
  f.scripts.push('open Notes\nsay I’m opening Notes.', 'say It’s twenty.', 'done')
  f.words('Bring up Notes', false)
  await wait(() => !!resume)
  f.words('Bring up Notes')
  f.words('What is four times five?')
  await wait(() => f.speech.length > 0)
  expect(f.speech.at(-1)).toBe('It’s twenty.')
  expect(f.prompts).toHaveLength(2)
  resume()
  await f.done()
  expect(f.prompts).toHaveLength(3)
  expect(JSON.parse(f.prompts[2]!)).toMatchObject({ toolsUsed: ['open Notes'], final: true })
  expect(f.acts().map(a => a.app)).toEqual(['Notes'])
})

it('replaces a multiword first packet revised within the initial debounce', async () => {
  vi.useFakeTimers()
  const f = setup()
  f.scripts.push('say No changes made.')
  f.words('Go to the calendar', false)
  await vi.advanceTimersByTimeAsync(35)
  f.words('Leave it all alone.')
  await vi.advanceTimersByTimeAsync(600)
  expect(f.prompts.map(p => JSON.parse(p).words)).toEqual(['Leave it all alone.'])
})

it('accepts a terminal launch only when the requested app actually opens', async () => {
  for (const success of [true, false]) {
    const f = setup()
    f.scripts.push('open Notes\nsay I’m starting Notes.\ndone', 'say I could not start Notes.')
    if (!success) {
      const handle = f.mac.handle.bind(f.mac)
      f.mac.handle = async (req, gen) => req.cmd === 'act' ? { ok: false, error: 'Launch failed' } : handle(req, gen)
    }
    f.words('Launch Notes')
    await f.done()
    expect(f.prompts).toHaveLength(success ? 1 : 2)
    expect(f.speech.at(-1)).toBe(success ? undefined : 'I could not start Notes.')
  }
})

it('starts the next requested app when the first launch lands without another decision', async () => {
  const f = setup()
  const handle = f.mac.handle.bind(f.mac)
  let resume!: () => void
  f.mac.handle = async (req, gen) => {
    if (req.cmd === 'act' && !resume) await new Promise<void>(r => { resume = r })
    return handle(req, gen)
  }
  f.scripts.push('open Notes\nsay I’m opening Notes.', 'open Finder\ndone')
  f.words('Launch Notes', false)
  await wait(() => !!resume)
  f.words('Launch Notes then Finder')
  await wait(() => f.prompts.length === 2)
  expect(f.acts()).toHaveLength(0)
  resume()
  await f.done()
  expect(f.acts().map(a => a.app)).toEqual(['Notes', 'Finder'])
  expect(f.prompts).toHaveLength(2)
})

it('carries a verified launch over an older snapshot taken during a follow-up', async () => {
  const f = setup()
  const handle = f.mac.handle.bind(f.mac)
  let resume!: () => void
  f.mac.handle = async (req, gen) => {
    if (req.cmd === 'act' && !resume) await new Promise<void>(r => { resume = r })
    return handle(req, gen)
  }
  f.scripts.push('open Safari\nsay I’m starting Safari.', 'wait', 'tab\nsay Here’s another tab.')
  f.words('Launch Safari')
  await wait(() => !!resume)
  f.words('And can you add', false)
  await wait(() => f.prompts.length === 2)
  resume()
  await wait(() => f.acts().length === 1 && !f.service.liveSession(chatId))
  f.words('And can you add a tab?')
  await f.done()
  expect(JSON.parse(f.prompts[2]!)).toMatchObject({ currentApp: 'Safari', mac: { front: 'Safari' } })
  expect(f.acts().at(-1)).toMatchObject({ app: 'Safari', keys: 'cmd+t' })
})

it('keeps the page search input separate from the browser toolbar after a read', async () => {
  const f = setup()
  const safari = f.mac.apps.find(a => a.name === 'Safari')!
  f.mac.front = safari
  const page = safari.root.children!.find(e => e.role === 'AXWebArea')!
  page.children = [{ id: 'e994', role: 'AXTextField', label: 'Catalogue', value: '' }]
  f.scripts.push('read Safari\nmore', 'say I see a catalogue field.')
  f.words('What can I search on this page?')
  await f.done()
  const input = JSON.parse(f.prompts[1]!)
  expect(input.window).toContain('Smart Search Field')
  expect(input.pageFields).toEqual(['e994'])
})

// Exercise the actual function menu, streaming decoder and turn lifecycle.
// These are scripted model choices. The gate exam measures intent recognition.
const restraint = [
  ['staySilent', 'I should probably label the spice jars before dinner.', ''],
  ['staySilent', 'The sign reads, open the valve slowly.', ''],
  ['staySilent', 'My coach said, start the timer when I wave.', ''],
  ['staySilent', 'Let me practice my line. Bring up the map, chief.', ''],
  ['staySilent', 'Where are my glasses? Ah, on my head.', ''],
  ['staySilent', 'No response please, I am testing this microphone.', ''],
  ['withdraw', 'Email the budget to Rosa. Actually, hold off.', 'I left the budget unsent.'],
  ['withdraw', 'Erase the spare recording. No, keep both takes.', 'I kept both recordings.'],
  ['withdraw', 'Buy the blue backpack. On second thought, skip it.', 'I didn’t buy the backpack.'],
  ['withdraw', 'Publish the new recipe. Wait, leave it private.', 'I left the recipe private.'],
  ['withdraw', 'Reserve a table for Friday. Never mind, plans changed.', 'I didn’t book a table.'],
  ['withdraw', 'Upload this photo. Actually, leave it here.', 'I didn’t upload the photo.'],
  ['answer', 'What is nine times seventeen?', 'Nine times seventeen is 153.'],
  ['answer', 'Which metal is liquid at room temperature?', 'Mercury is liquid at room temperature.'],
  ['answer', 'How many minutes are in three hours?', 'Three hours is 180 minutes.'],
  ['answer', 'What is the capital of Peru?', 'The capital of Peru is Lima.'],
  ['answer', 'Can you tell me what a palindrome is?', 'It reads the same in both directions.'],
  ['answer', 'Who wrote Pride and Prejudice?', 'Jane Austen wrote Pride and Prejudice.'],
  ['clarify', 'Pull up the attachment for me.', 'Which attachment should I open?'],
  ['clarify', 'Find my boarding pass.', 'Where did you save your boarding pass?'],
  ['clarify', 'Send the report to the usual person.', 'Who should receive the report?'],
  ['clarify', 'Put this in the other folder.', 'Which folder should I use?'],
  ['clarify', 'Show me that chart again.', 'Which chart do you mean?'],
  ['clarify', 'Can you get my appointment in view?', 'Which appointment should I show?']
] as const

it.each(restraint)('honors %s for "%s" without a desktop step', async (choice, words, reply) => {
  vi.useFakeTimers()
  const snapshots: { words: string; final: boolean; menu: string[] }[] = []
  const f = setup('full', gateModels(fakeGate, async (_, init) => {
    const body = JSON.parse(String(init?.body))
    const { words, final, allowed: menu } = JSON.parse(body.messages[1].content)
    snapshots.push({ words, final, menu })
    const preparing = !final && choice === 'withdraw'
    const name = preparing ? 'open' : final || choice === 'staySilent' ? choice : 'wait'
    // The request can be risky even if the proposed first step is just a
    // launch. Stray fields on silent choices must also stay silent.
    return gateReply(name, {
      ...!final && { risk: preparing, clause: words },
      say: preparing ? 'Opening Notes.' : (final && reply) || 'Noted.', target: 'Notes'
    })
  }, ['Notes', 'Mail', 'Safari']))
  const prefix = choice === 'withdraw' ? words.split('.')[0]! : words.slice(0, words.lastIndexOf(' '))
  f.words(prefix, false)
  await vi.advanceTimersByTimeAsync(200)
  const recheck = choice === 'withdraw' && words.split(' ').length - prefix.split(' ').length >= 4
  if (choice === 'withdraw') {
    f.words(words, false)
    await vi.advanceTimersByTimeAsync(2000)
    expect(snapshots).toHaveLength(recheck ? 2 : 1)
    expect(f.acts()).toEqual([])
    expect(f.speech).toEqual([])
  }
  f.words(words)
  await vi.advanceTimersByTimeAsync(100)
  expect(snapshots).toEqual([
    { words: prefix, final: false, menu: expect.arrayContaining(['wait', 'staySilent', 'respond', 'open']) },
    ...(recheck ? [{ words, final: false, menu: expect.arrayContaining(['wait', 'open']) }] : []),
    { words, final: true, menu: expect.arrayContaining([choice, 'open']) }
  ])
  expect(snapshots[0]!.menu).not.toContain('withdraw')
  expect(f.voice.busy).toBe(false)
  expect(f.speech).toEqual(reply ? [reply] : [])
  expect(f.acts()).toEqual([])
  expect(f.events.some(e => e.type === 'live-speech' && e.turn)).toBe(false)
  expect(f.cancel).not.toHaveBeenCalled()
})

it('withdraws this utterance while an earlier job continues', async () => {
  const f = setup()
  f.scripts.push('handoff\nsay I’ll prepare your presentation.', 'withdraw\nsay I didn’t send the invoice.')
  f.words('Make a presentation for tomorrow and work in the background.')
  await wait(() => f.events.some(e => e.type === 'live-speech' && !!e.turn))
  f.words('Send that invoice, no, wait until I check it.')
  await wait(() => f.speech.length === 2)
  expect(f.speech.at(-1)).toBe('I didn’t send the invoice.')
  expect(f.events.some(e => e.type === 'live-discard')).toBe(false)
  expect(f.cancel).not.toHaveBeenCalled()
  expect(f.acts()).toEqual([])
})

it.each(['wait', 'aside', 'hold risk', 'hold project'])('lets new words replace a two-word %s before final', async choice => {
  vi.useFakeTimers()
  const f = setup()
  f.scripts.push(choice, 'open Notes\nsay Opening Notes.', 'done')
  f.words('Could', false)
  await vi.advanceTimersByTimeAsync(190)
  f.words('Could you', false)
  await vi.advanceTimersByTimeAsync(550)
  expect(f.prompts).toHaveLength(1)
  expect(f.acts()).toEqual([])
  const words = 'Could you please bring up Notes'
  f.words(words, false)
  await vi.advanceTimersByTimeAsync(50)
  const inputs = f.prompts.map(p => JSON.parse(p))
  expect(inputs.map(i => [i.words, i.final])).toEqual([['Could you', false], [words, false]])
  expect(inputs[1].next).toBe(inputs[0].next)
  expect(inputs[1].project).toBeUndefined()
  expect(f.acts().map(a => a.app)).toEqual(['Notes'])
  f.words(words)
  await vi.advanceTimersByTimeAsync(100)
  expect(f.acts()).toHaveLength(1)
})

it.each(['hold risk', 'hold project'])('rechecks %s only once on a growing transcript and honors a renewed hold', async choice => {
  vi.useFakeTimers()
  const f = setup()
  f.scripts.push(choice, choice, 'withdraw\nsay I left it alone.')
  const start = 'Please send'
  f.words(start, false)
  await vi.advanceTimersByTimeAsync(600)
  f.words(start + ' the draft to', false)
  await vi.advanceTimersByTimeAsync(2000)
  expect(f.prompts).toHaveLength(1)
  let words = start + ' the draft to Ann'
  f.words(words, false)
  await vi.advanceTimersByTimeAsync(50)
  expect(f.prompts).toHaveLength(2)
  for (const word of 'after lunch tomorrow actually wait until I check the attachments first'.split(' ')) {
    words += ' ' + word
    f.words(words, false)
    await vi.advanceTimersByTimeAsync(360)
  }
  expect(f.prompts).toHaveLength(2)
  expect(f.acts()).toEqual([])
  expect(f.speech).toEqual([])
  f.words(words)
  await vi.advanceTimersByTimeAsync(100)
  const last = JSON.parse(f.prompts[2]!)
  expect(last.final).toBe(true)
  expect(!!last.project).toBe(choice === 'hold project')
  expect(f.speech).toEqual(['I left it alone.'])
  expect(f.acts()).toEqual([])
})

it('batches words that arrived while deciding a hold and listens again after a plain wait', async () => {
  vi.useFakeTimers()
  const inputs: string[] = []
  const f = setup('full', [{ id: 'flash', async *stream(input) {
    inputs.push(JSON.parse(input).words)
    if (inputs.length === 1) {
      await new Promise(resolve => setTimeout(resolve, 800))
      yield 'hold risk'
    } else if (inputs.length === 2) yield 'wait'
    else yield 'open Mail\nsay Opening Mail.'
  } }])
  f.words('Would you', false)
  await vi.advanceTimersByTimeAsync(400)
  f.words('Would you be able to open', false)
  await vi.advanceTimersByTimeAsync(600)
  f.words('Would you be able to open Mail for me', false)
  await vi.advanceTimersByTimeAsync(600)
  expect(inputs).toEqual(['Would you', 'Would you be able to open', 'Would you be able to open Mail for me'])
  expect(f.acts().map(a => a.app)).toEqual(['Mail'])
})

it('does not recheck a held request if the new words are retracted before dispatch', async () => {
  vi.useFakeTimers()
  const f = setup()
  f.scripts.push('hold risk', 'withdraw\nsay I left it alone.')
  f.words('Send this', false)
  await vi.advanceTimersByTimeAsync(150)
  f.words('Send this to the whole office', false)
  await vi.advanceTimersByTimeAsync(100)
  f.words('Send this to', false)
  await vi.advanceTimersByTimeAsync(850)
  expect(f.prompts).toHaveLength(1)
  f.words('Send this to nobody, please.')
  await vi.advanceTimersByTimeAsync(100)
  expect(f.speech).toEqual(['I left it alone.'])
  expect(f.acts()).toEqual([])
})

it('preserves the project on final while its partial recheck is in flight', async () => {
  vi.useFakeTimers()
  const calls: { final: boolean; project?: boolean }[] = []
  const f = setup('full', [{ id: 'flash', async *stream(input) {
    const next = JSON.parse(input)
    calls.push(next)
    if (calls.length === 1) yield 'hold project'
    else if (!next.final) {
      await new Promise(resolve => setTimeout(resolve, 900))
      yield 'open Notes'
    } else yield 'handoff\nsay I’ll handle the report.'
  } }])
  f.words('Prepare a', false)
  await vi.advanceTimersByTimeAsync(600)
  const words = 'Prepare a report on rail traffic'
  f.words(words, false)
  await vi.advanceTimersByTimeAsync(200)
  f.words(words)
  await vi.advanceTimersByTimeAsync(1100)
  expect(calls.map(c => [c.final, !!c.project])).toEqual([[false, false], [false, false], [true, true]])
  expect(f.acts()).toEqual([])
  expect(f.events.filter(e => e.type === 'live-speech' && e.turn?.background)).toHaveLength(1)
})

it('drops a held prefix on a transcription rewrite without waiting for more words', async () => {
  vi.useFakeTimers()
  const f = setup()
  f.scripts.push('hold project', 'open Notes\nsay Opening Notes.')
  f.words('Prepare slides', false)
  await vi.advanceTimersByTimeAsync(600)
  f.words('Open Notes', false)
  await vi.advanceTimersByTimeAsync(800)
  expect(f.acts().map(a => a.app)).toEqual(['Notes'])
  expect(JSON.parse(f.prompts[1]!).project).toBeUndefined()
})

it.each([false, true])('hands a model-routed desktop project over at commit if its words match: changed=%s', async changed => {
  vi.useFakeTimers()
  const f = setup()
  f.scripts.push('hold desktop', 'say I left it alone.')
  const words = 'Draw a circle in a drawing app'
  f.words(words, false)
  await vi.advanceTimersByTimeAsync(200)
  f.words(changed ? words + ', actually leave it.' : words + '.')
  await vi.advanceTimersByTimeAsync(300)
  const jobs = f.events.flatMap(e => e.type === 'live-speech' && e.turn ? [e.turn] : [])
  expect(f.acts()).toEqual([])
  if (changed) {
    expect(jobs).toHaveLength(0)
    expect(f.prompts).toHaveLength(2)
  } else {
    expect(jobs).toMatchObject([{ desktop: true, completed: [] }])
    expect(f.prompts).toHaveLength(1)
  }
})

it('lets the final transcript decide silence after an incomplete aside', async () => {
  vi.useFakeTimers()
  const f = setup()
  f.scripts.push('aside', 'wait')
  f.words('My neighbor', false)
  await vi.advanceTimersByTimeAsync(200)
  f.words('My neighbor told me to open Maps.')
  await vi.advanceTimersByTimeAsync(100)
  expect(JSON.parse(f.prompts[1]!).next).not.toContain('aside')
  expect(f.speech).toEqual([])
  expect(f.acts()).toEqual([])
  expect(f.voice.busy).toBe(false)
})

it('reconsiders a held request on final even if the transcription did not change', async () => {
  vi.useFakeTimers()
  const f = setup()
  f.scripts.push('hold risk', 'say Which address should I use?')
  f.words('Send the invitation to Kim', false)
  await vi.advanceTimersByTimeAsync(1200)
  expect(f.speech).toEqual([])
  f.words('Send the invitation to Kim')
  await vi.advanceTimersByTimeAsync(200)
  expect(f.prompts.map(p => JSON.parse(p).final)).toEqual([false, true])
  expect(f.speech).toEqual(['Which address should I use?'])
  expect(f.acts()).toEqual([])
})

it.each(['aside', 'wait'])('distinguishes intentional silence from waiting for the final (%s)', async choice => {
  vi.useFakeTimers()
  const f = setup()
  f.scripts.push(choice, 'say What should I highlight?')
  const words = choice === 'aside' ? 'The actor says, open the door.' : 'Highlight that.'
  f.words(words, false)
  await vi.advanceTimersByTimeAsync(200)
  f.words(words)
  await vi.advanceTimersByTimeAsync(100)
  expect(f.prompts).toHaveLength(choice === 'aside' ? 1 : 2)
  expect(f.speech).toEqual(choice === 'aside' ? [] : ['What should I highlight?'])
  expect(f.voice.busy).toBe(false)
})

it.each(['handoff', 'withdraw', 'reconsider'])('holds project preparation and honors the final %s', async decision => {
  vi.useFakeTimers()
  const menus: string[][] = []
  const f = setup('full', gateModels(fakeGate, async (_, init) => {
    const body = JSON.parse(String(init?.body))
    const { final, project, allowed } = JSON.parse(body.messages[1].content)
    menus.push(allowed)
    const name = !final ? 'project' : project ? decision : 'answer'
    const args = !final
      ? { target: 'Notes', say: 'I’m opening Notes.' }
      : { say: name === 'handoff' ? 'I’ll write the guide.' : name === 'withdraw' ? 'I left it alone.' : 'It is six.' }
    return gateReply(name, args)
  }, ['Notes']))
  const prefix = 'Write me a field guide to butterflies'
  const words = prefix + (decision === 'handoff' ? ' with illustrations in the background.' :
    decision === 'withdraw' ? ' actually skip it.' : ' actually just tell me how many legs they have.')
  f.words(prefix, false)
  await vi.advanceTimersByTimeAsync(300)
  f.words(words, false)
  await vi.advanceTimersByTimeAsync(2000)
  const partials = decision === 'withdraw' ? 1 : 2
  expect(menus).toHaveLength(partials)
  for (const menu of menus) {
    expect(menu).toContain('project')
    expect(menu).not.toContain('handoff')
  }
  expect(f.speech).toEqual([])
  f.words(words)
  await vi.advanceTimersByTimeAsync(200)
  expect(menus[partials]).toContain(decision)
  expect(menus[partials]).not.toContain('blank')
  expect(menus[partials]).not.toContain('open')
  if (decision === 'reconsider') expect(menus[partials + 1]).toContain('open')
  const jobs = f.events.flatMap(e => e.type === 'live-speech' && e.turn?.background ? [e.text] : [])
  expect(jobs).toEqual(decision === 'handoff' ? [words] : [])
  expect(f.speech).toEqual([decision === 'handoff' ? PASSED_ON : decision === 'withdraw' ? 'I left it alone.' : 'It is six.'])
  expect(f.acts()).toEqual([])
})

it.each([
  ['In Chrome go to', 'open Google Chrome'], ['Find silk scarves', 'searchHere silk scarves'],
  ['Please show me RIVER.test', 'urlNew river.test'], ['Open a new tab', 'tab Google Chrome']
])('starts on "%s" without talking over the rest of it', async (words, line) => {
  const f = setup()
  f.scripts.push(line + '\nsay Doing that for you.')
  f.words(words, false)
  await wait(() => f.acts().some(a => a.do === 'open_app'))
  expect(f.speech).toEqual([])
})

it('allows a later answer when a browser launch had no grounded subject to announce', async () => {
  const f = setup()
  f.scripts.push('open Google Chrome\nsay I’m finding sailboats.', 'say The browser is ready.')
  f.words('Could you open the browser', false)
  await wait(() => f.acts().some(a => a.do === 'open_app'))
  expect(f.speech).toEqual([])
  f.words('Could you open the browser for me?')
  await f.done()
  expect(f.speech).toEqual(['The browser is ready.'])
})

it('starts the first request with two accumulated words without waiting for a third', async () => {
  vi.useFakeTimers()
  const f = setup()
  f.scripts.push('open Mail\nsay Opening Mail.', 'done')
  f.words('Launch', false)
  await vi.advanceTimersByTimeAsync(190)
  expect(f.prompts).toHaveLength(0)
  f.words('Launch Mail', false)
  await vi.advanceTimersByTimeAsync(10)
  expect(f.prompts.map(p => JSON.parse(p).words)).toEqual(['Launch Mail'])
  expect(f.acts().map(a => a.app)).toEqual(['Mail'])
  f.words('Launch Mail')
  await vi.advanceTimersByTimeAsync(100)
  expect(f.acts()).toHaveLength(1)
})

it.each(['click', 'type'])('holds the model’s %s on a checked view until identical final words', async kind => {
  const calls: { final: boolean; tools: string[]; completed?: string[] }[] = []
  const tool = kind === 'type' ? 'enterText' : kind
  const app = kind === 'click' ? 'Finder' : 'Mail'
  let id: string
  const f = setup('full', gateModels(fakeGate, async (_, init) => {
    const body = JSON.parse(String(init?.body))
    const { final, window, completed, allowed } = JSON.parse(body.messages[1].content)
    calls.push({ final, tools: allowed, completed })
    const name = final ? 'done' : window ? tool : 'read'
    const args = final ? {} : window ? { target: id, field: id, text: 'Peaches', say: 'Too early.' }
      : { target: app, say: 'Checking ' + app + '.' }
    return gateReply(name, args)
  }, [app]))
  f.mac.front = f.mac.apps.find(a => a.name === app)!
  const controls = f.mac.front.root.children!
  id = kind === 'click' ? controls[0]!.children!.find(c => c.label === 'Back')!.id :
    controls.find(c => c.label === 'Subject')!.id
  const words = kind === 'click' ? 'Go back in Finder' : 'Put Peaches in the subject in Mail'
  f.words(words, false)
  await wait(() => f.traces.filter(t => t.includes('tool_call')).length === 2)
  expect(calls[0]!.tools).not.toContain(tool)
  expect(calls[1]!.tools).toContain(tool)
  expect(f.acts()).toEqual([])
  expect(f.speech).toEqual([])
  f.words(words)
  await f.done()
  expect(f.acts().map(a => a.do)).toEqual([kind])
  expect(calls.map(c => c.final)).toEqual(kind === 'click' ? [false, false] : [false, false, true])
  if (kind === 'type') expect(calls[2]?.completed).toHaveLength(1)
  expect(f.speech).toEqual([])
})

it.each(['revised', 'appended', 'changed target', 'send', 'overwrite', 'submit', 'return', 'stop'])(
  'discards a proposed step on %s', async reason => {
    const f = setup()
    const mail = f.mac.apps.find(a => a.name === 'Mail')!
    f.mac.front = mail
    const subject = mail.root.children!.find(c => c.label === 'Subject')!
    const send = mail.root.children!.find(c => c.label === 'Send')!
    if (reason === 'overwrite') subject.value = 'Already here'
    const step = reason === 'send' ? 'c ' + send.id : reason === 'return' ? 'k return' :
      (reason === 'submit' ? 'submit ' : '') + 't@' + subject.id + ' Market'
    f.scripts.push('read Mail\nmore', 'prepare ' + step, 'say No changes.')
    const words = 'Put Market into the subject'
    f.words(words, false)
    await wait(() => f.prompts.length === 2)
    if (reason === 'changed target') subject.label = 'Another field'
    if (reason === 'stop') f.voice.stop()
    else f.words(reason === 'revised' ? 'Leave that alone' : reason === 'appended' ? words + ' actually no' : words)
    await f.done()
    expect(f.acts()).toEqual([])
    if (reason !== 'stop') expect(f.speech).toEqual(['No changes.'])
  })

it('adopts an exact in-flight proposal after a read without typing twice', async () => {
  vi.useFakeTimers()
  let calls = 0
  const f = setup('full', [{ id: 'flash', async *stream(input) {
    calls++
    const { window, final, completed } = JSON.parse(input)
    if (final) yield completed ? 'say Draft ready.' : 'say No draft.'
    else if (!window) yield 'read TextEdit\nmore'
    else {
      await new Promise(resolve => setTimeout(resolve, 600))
      yield 'prepare t Forest'
    }
  } }])
  f.mac.front = f.mac.apps.find(a => a.name === 'TextEdit')!
  const words = 'Write Forest in the document'
  f.words(words, false)
  await vi.advanceTimersByTimeAsync(520)
  expect(calls).toBe(2)
  expect(f.acts()).toEqual([])
  f.words(words)
  await vi.advanceTimersByTimeAsync(290)
  expect(f.acts().map(a => a.do)).toEqual(['type'])
  expect(f.speech).toEqual(['Draft ready.'])
  expect(calls).toBe(3)
})

it.each(['', '.'])('refreshes a held draft for the last partial suffix %j without typing a prefix', async suffix => {
  vi.useFakeTimers()
  const f = setup()
  f.mac.front = f.mac.apps.find(a => a.name === 'TextEdit')!
  f.scripts.push('read TextEdit\nmore', 'prepare t Beech', 'prepare t Beech Lane', 'say Draft ready.')
  f.words('Write Beech', false)
  await vi.advanceTimersByTimeAsync(800)
  const words = 'Write Beech Lane' + suffix
  f.words(words, false)
  await vi.advanceTimersByTimeAsync(250)
  expect(f.prompts).toHaveLength(3)
  expect(f.acts()).toEqual([])
  f.words(words)
  await vi.advanceTimersByTimeAsync(200)
  expect(f.acts().map(a => a.text)).toEqual(['Beech Lane'])
  expect(f.speech).toEqual(['Draft ready.'])
})

it('keeps decisions alive through recognizer bursts and adopts the last one on commit', async () => {
  vi.useFakeTimers()
  const start = Date.now()
  const requests: number[] = []
  let beforeToken = 0, completed = 0
  const f = setup('full', [{ id: 'flash', async *stream(input, signal, _frame, token) {
    const { words, toolsUsed, pending } = JSON.parse(input)
    requests.push(Date.now() - start)
    let received = false
    signal.addEventListener('abort', () => { if (!received) beforeToken++ }, { once: true })
    await new Promise(resolve => setTimeout(resolve, 794))
    if (signal.aborted) return
    received = true
    token?.()
    await new Promise(resolve => setTimeout(resolve, 356))
    if (signal.aborted) return
    completed++
    const steps = [...toolsUsed, pending]
    if (!steps.includes('open Notes')) yield 'open Notes\nsay Opening Notes.\nmore'
    else if (/mail/i.test(words) && !steps.includes('open Mail')) yield 'open Mail\nmore'
    else yield 'done'
  } }])
  for (const [gap, partial] of [
    [0, 'Open notes'], [190, 'OPEN Notes, and'], [380, 'open notes and Mail'],
    [530, 'Open, Notes and Mail for Jim'], [380, 'OPEN, NOTES and mail for Kim and'],
    [330, 'open, notes and Mail for Kim and the'], [420, 'Open NOTES and Mail for Kim and the 2 guests']
  ] as const) {
    await vi.advanceTimersByTimeAsync(gap)
    f.words(partial, false)
  }
  await vi.advanceTimersByTimeAsync(422)
  const early = f.acts().map(a => a.app)
  const beforeCommit = completed
  f.words('Open Notes and Mail for Kim and the two guests.')
  await vi.advanceTimersByTimeAsync(1600)
  const actions = f.traces.filter(row => row.includes(' action_sent ')).map(row => Number(row.split(' ')[4]) - start)
  console.info({ beforeCommit, early, beforeToken, requests, actions })
  expect(beforeCommit).toBe(2)
  expect(early).toEqual(['Notes', 'Mail'])
  expect(actions[0]).toBeLessThanOrEqual(1300)
  expect(beforeToken).toBe(0)
  expect(requests).toEqual([100, 1250, 2400])
  const counts = (phase: string) => f.traces.filter(t => t.split(' ')[3] === phase).map(t => Number(t.split(' ')[5]))
  expect(counts('raw_prefix')).toEqual([1, 0, 0, 0, 0, 0, 0])
  expect(counts('token_prefix')).toEqual([1, 1, 1, 1, 0, 0, 0])
  expect(counts('token_count')).toEqual([2, 3, 4, 6, 7, 8, 10])
  expect(f.voice.busy).toBe(false)
  expect(f.traces.join(' ')).not.toMatch(/Notes|guests|cancelled/)
})

it('flushes a stable single word in 250ms even if its punctuation keeps changing', async () => {
  vi.useFakeTimers()
  const f = setup()
  f.scripts.push('respond\nsay Good morning.')
  f.words('hello', false)
  await vi.advanceTimersByTimeAsync(200)
  f.words('Hello!', false)
  await vi.advanceTimersByTimeAsync(50)
  expect(f.speech).toEqual(['Good morning.'])
  f.words('HELLO.')
  expect(f.prompts).toHaveLength(1)
  expect(f.voice.busy).toBe(false)
})

it.each([200, 1250])('adopts an explicitly terminal launch when the commit arrives at %i ms', async commit => {
  vi.useFakeTimers()
  let calls = 0
  const f = setup('full', gateModels(fakeGate, async () => {
    calls++
    await new Promise(resolve => setTimeout(resolve, 900))
    return gateReply('open', { target: 'Notes', left: '', last: true, say: 'Starting Notes.' })
  }, ['Notes']))
  f.words('open notes', false)
  await vi.advanceTimersByTimeAsync(commit)
  f.words('Open Notes.')
  await vi.advanceTimersByTimeAsync(1500)
  expect(calls).toBe(1)
  expect(f.acts().map(a => a.app)).toEqual(['Notes'])
  expect(f.speech).toEqual([])
  expect(f.voice.busy).toBe(false)
})

it('continues a chain on the checked result without waiting for another word', async () => {
  vi.useFakeTimers()
  const f = setup()
  f.scripts.push('open Mail\nsay Opening Mail and Notes.\nmore', 'open Notes\ndone')
  f.words('open mail and notes', false)
  await vi.advanceTimersByTimeAsync(250)
  expect(f.acts().map(a => a.app)).toEqual(['Mail', 'Notes'])
  expect(JSON.parse(f.prompts[1]!)).toMatchObject({ final: false, toolsUsed: ['open Mail'] })
  f.words('Open Mail, and Notes.')
  await vi.advanceTimersByTimeAsync(100)
  expect(f.prompts).toHaveLength(2)
  expect(f.voice.busy).toBe(false)
})

it.each([
  ['Open Notes and Mail.', true],
  ['Open Notes for Kai and Mail.', true],
  ['Open Mail instead.', false],
  ['Do not open Notes.', false]
] as const)('rechecks the pending target against the extended or corrected commit "%s"', async (final, keep) => {
  vi.useFakeTimers()
  const heard: string[] = []
  const f = setup('full', [{ id: 'flash', async *stream(input) {
    const current = JSON.parse(input)
    heard.push(current.words)
    if (current.final) yield keep ? 'open Mail\nsay And Mail.\ndone' : 'say I heard the change.'
    else {
      await new Promise(resolve => setTimeout(resolve, 1100))
      yield 'open Notes\nsay Starting Notes.\ndone'
    }
  } }])
  const first = final.includes('Kai') ? 'open notes for Ty' : 'open notes'
  f.words(first, false)
  await vi.advanceTimersByTimeAsync(400)
  f.words(final)
  expect(heard).toEqual([first])
  await vi.advanceTimersByTimeAsync(850)
  expect(heard).toEqual([first, final])
  expect(f.acts().map(a => a.app)).toEqual(keep ? ['Notes', 'Mail'] : [])
  if (!keep) expect(f.speech).toEqual(['I heard the change.'])
  expect(f.traces.join(' ')).not.toContain('cancelled')
})

it('does not adopt a failed early terminal action', async () => {
  vi.useFakeTimers()
  const f = setup()
  const handle = f.mac.handle.bind(f.mac)
  f.mac.handle = async (req, gen) => req.cmd === 'act' ? { ok: false, error: 'Launch failed' } : handle(req, gen)
  f.scripts.push('open Notes\nsay Opening Notes.\ndone', 'say I could not start Notes.')
  f.words('Open Notes', false)
  await vi.advanceTimersByTimeAsync(300)
  f.words('Open Notes.')
  await vi.advanceTimersByTimeAsync(100)
  expect(f.speech.at(-1)).toBe('I could not start Notes.')
  expect(f.prompts).toHaveLength(2)
})

it('cancels immediately on private input and traces only a numeric reason', async () => {
  vi.useFakeTimers()
  let active!: AbortSignal
  const f = setup('full', [{ id: 'flash', async *stream(_, signal) {
    active = signal
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
    yield 'open Notes'
  } }])
  f.words('Open Notes', false)
  await vi.advanceTimersByTimeAsync(300)
  f.words('My password is confetti', false)
  expect(active.aborted).toBe(true)
  await vi.advanceTimersByTimeAsync(500)
  expect(f.acts()).toEqual([])
  expect(f.traces.filter(t => t.includes(' cancelled ')).map(t => t.split(' ').at(-1))).toEqual(['2'])
  expect(f.traces.join(' ')).not.toMatch(/confetti|password|Notes/)
})

it('never commits a stale literal just because it sounds the same', async () => {
  vi.useFakeTimers()
  const f = setup()
  f.mac.front = f.mac.apps.find(a => a.name === 'TextEdit')!
  f.scripts.push('read TextEdit\nmore', 'prepare t sixty-two', 't 62\nsay Draft ready.')
  f.words('Write sixty-two', false)
  await vi.advanceTimersByTimeAsync(300)
  expect(f.acts()).toEqual([])
  f.words('Write 62.')
  await vi.advanceTimersByTimeAsync(100)
  expect(f.acts().map(a => a.text)).toEqual(['62'])
})

it('warms only on connection and settled turns with exactly the memory the next decision sees', async () => {
  const warm = vi.fn(async (_memory: object) => {})
  const cancelWarm = vi.fn()
  const prompts: string[] = []
  const f = setup('full', [{ id: 'flash', warm, cancelWarm, async *stream(input) {
    prompts.push(input)
    yield 'say Good morning!'
  } }])
  const owner = { chatId, access: 'full' as const, history: ['Earlier greeting'] }
  f.voice.context(owner)
  f.voice.context(owner)
  expect(warm).toHaveBeenCalledTimes(1)
  for (let i = 0; i < 4; i++) {
    f.words('Hello ' + i)
    await f.done()
    expect(prompts[i]!.startsWith(JSON.stringify(warm.mock.calls[i]![0]).slice(0, -1))).toBe(true)
    expect(warm).toHaveBeenCalledTimes(i + 2)
  }
  f.voice.stop()
  expect(cancelWarm).toHaveBeenCalled()
})

it('recovers a disallowed final choice with only the final project menu, once', async () => {
  vi.useFakeTimers()
  const bodies: any[] = []
  const f = setup('full', gateModels(fakeGate, async (_, init) => {
    const body = JSON.parse(String(init?.body))
    bodies.push(body)
    if (!body.tools) return gateReply('project', { say: 'Never play this.' })
    return nativeReply('handoff', { say: 'I’ll prepare your guide.' })
  }, ['Notes']))
  const words = 'Prepare a guide to desert mammals in the background'
  f.words(words, false)
  await vi.advanceTimersByTimeAsync(500)
  f.words(words)
  await wait(() => f.speech.length > 0)
  expect(bodies).toHaveLength(3)
  const [, first, retry] = bodies
  expect(first.response_format.type).toBe('json_object')
  expect(retry).toMatchObject({ model: GATE_MODEL_ID, tool_choice: 'required', parallel_tool_calls: false })
  expect(retry.response_format).toBeUndefined()
  expect(retry.messages[1]).toEqual(first.messages[1])
  const menu = retry.tools.map((t: any) => t.function.name)
  expect(menu).toEqual(['handoff', 'show', 'withdraw', 'clarify', 'staySilent', 'reconsider'])
  expect(menu).toEqual(JSON.parse(first.messages[1].content).allowed)
  expect(f.events.filter(e => e.type === 'live-speech' && e.turn)).toHaveLength(1)
  expect(f.acts()).toEqual([])
  expect(f.speech).toEqual([PASSED_ON])
})

it('recovers a read followed by a report without repeating the read or losing the next answer', async () => {
  const calls: string[] = []
  const f = setup('full', gateModels(fakeGate, async (_, init) => {
    const body = JSON.parse(String(init?.body))
    const { window, words } = JSON.parse(body.messages[1].content)
    const step = words === 'Hello' ? 'answer' : window ? 'report' : 'read'
    calls.push(step + (body.tools ? ' retry' : ''))
    if (!body.tools) return window ? gateReply('project', { say: 'Ignore this line.' }) : gateReply('wait')
    return nativeReply(step, step === 'read' ? { target: 'Mail', say: 'Checking Mail now.' } :
      { say: step === 'report' ? 'The subject is empty.' : 'Good morning!' })
  }, ['Mail']))
  f.words('Read the subject in Mail')
  await f.done()
  f.words('Hello')
  await f.done()
  expect(calls).toEqual(['read', 'read retry', 'report', 'report retry', 'answer', 'answer retry'])
  expect(f.speech).toEqual(['The subject is empty.', 'Good morning!'])
})

it.each([
  ['Unknown app', false],
  ['Notes\nk return', true]
])('re-asks before blocking tools when an allowed command has invalid desktop arguments (%j)', async (target, nativeRetry) => {
  const calls: boolean[] = []
  const f = setup('full', gateModels(fakeGate, async (_, init) => {
    const body = JSON.parse(String(init?.body))
    calls.push(!!body.tools)
    if (calls.length === 1) return gateReply('open', { target, left: '', last: true, say: 'Starting the wrong app.' })
    const reply = body.tools ? nativeReply : gateReply
    return reply('open', { target: 'Notes', left: '', last: true, say: 'Opening Notes.' })
  }, ['Notes']))
  f.words('Open Notes')
  await f.done()
  expect(calls).toEqual([false, nativeRetry])
  expect(f.acts().filter(a => a.do === 'open_app').map(a => a.app)).toEqual(['Notes'])
  expect(f.speech).toEqual([])
})

it('never replays a dispatched action after losing its trailing sentence', async () => {
  const requests: boolean[] = []
  const f = setup('full', gateModels(fakeGate, async (_, init) => {
    const body = JSON.parse(String(init?.body))
    requests.push(!!body.tools)
    if (JSON.parse(body.messages[1].content).window) return gateReply('report', { say: 'Notes is open.' })
    const delta = { content: '{"open":{"target":"Notes","last":true},"say":"Ope' }
    return new Response('data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\n')
  }, ['Notes']))
  f.words('Open Notes')
  await f.done()
  expect(f.acts().filter(a => a.do === 'open_app')).toHaveLength(1)
  expect(requests).toEqual([false, false])
  expect(f.speech).toEqual(['Notes is open.'])
})

it('merges typed and spoken turns in order without replaying the current call twice', async () => {
  const f = setup()
  const original = { id: 'one', words: 'Find the venue', outcome: 'stopped' as const }
  const owner = { chatId, access: 'full' as const }
  f.voice.context({ ...owner, history: [original] })
  f.scripts.push('say The hall.', 'say At noon.', 'say Yes.')
  f.words('Which venue?')
  await f.done()
  const live = f.events.find(e => e.type === 'live-speech')!
  const spoken = { id: live.id, words: 'Which venue?', spoken: true as const, reply: 'The hall.' }
  f.voice.context({ ...owner, history: [original, spoken] })
  f.words('When?')
  await f.done()
  const second = JSON.parse(f.prompts[1]!)
  expect(second.history).toEqual([{ words: original.words, outcome: 'stopped' }])
  expect(second.recent.map((m: { words: string }) => m.words)).toEqual([spoken.words])
  const latest = f.events.findLast(e => e.type === 'live-speech')!
  f.voice.context({ ...owner, history: [original, spoken, { id: latest.id, words: 'When?', spoken: true, reply: 'At noon.' },
    { id: 'typed', words: 'Open the map', steps: ['failed: Opened Maps'] }] })
  f.words('Can you repeat that?')
  await f.done()
  const third = JSON.parse(f.prompts[2]!)
  expect(third.history.map((m: { words: string }) => m.words)).toEqual([original.words, spoken.words, 'When?', 'Open the map'])
  expect(third.recent).toEqual([])
})

it('stops waiting for controls on cancellation without issuing stale input', async () => {
  const f = setup()
  const handle = f.mac.handle.bind(f.mac)
  let reads = 0
  f.mac.handle = async (req, gen) => {
    if (req.cmd === 'tree') {
      reads++
      return { ok: true, result: { count: 0, text: '', textAvailable: false } }
    }
    return handle(req, gen)
  }
  f.scripts.push('open Notes\nmore', 'k cmd+n\nsay Created a note.')
  f.words('Open Notes and create a new note.')
  await wait(() => reads > 1)
  f.voice.stop()
  const stopped = reads
  await f.done()
  await new Promise(resolve => setTimeout(resolve, 150))
  expect(reads).toBe(stopped)
  expect(f.acts().map(a => a.do)).toEqual(['open_app'])
  expect(f.voice.busy).toBe(false)
})

const passed = (f: Call) => f.events.flatMap(e => e.type === 'live-speech' && e.turn ? [e.turn] : [])

it('hands work that fails twice to the chat with its reason, steps and view', async () => {
  const f = setup()
  f.scripts.push('open Notes\nmore', 'c e999\nmore', 'c e998\nmore', 'c e997\nmore', 'say I can’t finish this in this turn.')
  f.words('Open Notes and sort out my packing list')
  await wait(() => passed(f).length === 1)
  const [turn] = passed(f)
  expect(turn!.completed.join(' ')).toContain('Notes')
  expect(turn!.reason).toBeTruthy()
  expect(turn!.view!.app).toBe('Notes')
  expect(f.speech.join(' ')).not.toMatch(/can’t finish/)
  expect(f.speech.at(-1)).toBe(PASSED_ON)
})

it('never ends on the fast model giving up', async () => {
  const f = setup()
  f.scripts.push('done', 'done', 'done', 'done')
  f.words('Which of these three flats suits us best?')
  await wait(() => passed(f).length === 1)
  expect(f.speech).toHaveLength(1)
  expect(f.speech[0]).toBe(PASSED_ON)
})

it('keeps a refused approval with the fast model', async () => {
  const f = setup('ask')
  const button = f.mac.apps.find(a => a.name === 'Mail')!.root.children!.find(e => e.label === 'Send')!
  f.scripts.push('read Mail\nmore', 'c ' + button.id + '\nmore', 'say Okay, not sent.')
  f.words('Send the message')
  await wait(() => f.events.some(e => e.type === 'approval-request'))
  f.voice.receive({ type: 'playing', id: f.speech.length })
  f.words('no')
  await f.done()
  expect(passed(f)).toEqual([])
  expect(f.mac.log.some(a => a.sent)).toBe(false)
})

it('signs in itself when a step reaches a password field, and never hands that on', async () => {
  const f = setup()
  const field = f.mac.apps.find(a => a.name === 'Mail')!.root.children!.find(e => e.label === 'Subject')!
  Object.assign(field, { secure: true })
  f.scripts.push('read Mail\nmore', 't@' + field.id + ' marmalade\nmore', 'handoff')
  const signIn = vi.spyOn(f.service, 'signIn')
  f.words('Fill in marmalade in Mail')
  await f.done()
  expect(passed(f)).toEqual([])
  expect(f.mac.log.some(a => a.do === 'type')).toBe(false)
  expect(f.speech).toEqual([NONE])
  // Not the user's words but a model's step: the sign-in asks the user first.
  expect(signIn.mock.calls.map(c => c[2])).toEqual([true])
})

function browserWithTab() {
  const mac = new ReplayMac('normal')
  mac.prepareLaunch('Google Chrome', 'front')
  const chrome = mac.get('Google Chrome')
  const strip = chrome.root.children![0]!.children!
  strip.push(Object.assign({ id: 'e901', role: 'AXTab', label: 'Work' }, { selected: true }))
  const press = mac.one.bind(mac)
  mac.one = async (action, ...args) => {
    const result = await press(action, ...args)
    if ('keys' in action && action.keys === 'cmd+t') {
      for (const tab of strip) Object.assign(tab, { selected: false })
      strip.push(Object.assign({ id: 'e902', role: 'AXTab', label: 'New Tab' }, { selected: true }))
    }
    return result
  }
  return mac
}

it('lets a matching commit use the browser action already in flight', async () => {
  vi.useFakeTimers()
  const mac = browserWithTab()
  const answer = vi.fn(async () => gateReply('visit', {
    url: 'https://shop.example/', browser: '', newTab: true, left: ''
  }))
  const f = setup('full', gateModels(fakeGate, answer, ['Google Chrome']), mac)
  f.words('Open shop.example', false)
  await vi.advanceTimersByTimeAsync(1500)
  expect(f.acts().filter(action => action.text === 'https://shop.example/')).toHaveLength(1)
  f.words('Open shop.example.')
  await vi.advanceTimersByTimeAsync(1500)
  expect(answer).toHaveBeenCalledOnce()
  expect(f.acts().filter(action => action.keys === 'cmd+t')).toHaveLength(1)
  expect(passed(f)).toEqual([])
})

it('does not relaunch the same browser or revisit its new tab while the user restates the destination', async () => {
  const f = setup('full', undefined, browserWithTab())
  f.scripts.push('urlNew shop.example\ndone', 'replace Google Chrome', 'urlHere shop.example', 'done')
  f.words('Open shop.example', false)
  await wait(() => f.acts().some(action => action.text === 'https://shop.example/'))
  f.words('Open shop.example in Chrome', false)
  await wait(() => f.prompts.length === 2)
  f.words('Open shop.example in Chrome, open shop.example', false)
  await wait(() => f.prompts.length === 3)
  f.words('Open shop.example in Chrome, open shop.example.')
  await f.done()
  expect(f.acts().filter(action => action.text === 'https://shop.example/')).toHaveLength(1)
  expect(f.acts().filter(action => action.keys === 'cmd+t')).toHaveLength(1)
  expect(passed(f)).toEqual([])
})

it('retries an uninstalled launch in the same model format, with navigation available', async () => {
  const calls: { system: string; native: boolean }[] = []
  const f = setup('full', gateModels(fakeGate, async (_, init) => {
    const body = JSON.parse(String(init?.body))
    calls.push({ system: body.messages[0].content, native: !!body.tools })
    const state = JSON.parse(body.messages[1].content)
    if (calls.length === 1) return gateReply('open', { target: 'River Museum', left: '', last: true })
    expect(state.allowed).toContain('visit')
    expect(state.allowed).toContain('open')
    expect(state.result).toContain('not an installed app')
    return gateReply('visit', { url: 'https://river-museum.example/', browser: '', newTab: true, left: '' })
  }, ['Google Chrome']))
  f.words('Open the River Museum.')
  await f.done()
  expect(calls).toHaveLength(2)
  expect(calls[0]).toEqual(calls[1])
  expect(calls[0]!.native).toBe(false)
  expect(f.acts().filter(action => action.text === 'https://river-museum.example/')).toHaveLength(1)
  expect(passed(f)).toEqual([])
})

it('can prepare repeated tabs while the user speaks and creates them only on a matching commit', async () => {
  const mac = new FakeComputer({ live: true })
  mac.front = mac.apps.find(app => app.name === 'Google Chrome')!
  const answer = vi.fn(async () => gateReply('visit', {
    url: 'https://shop.example/', browser: '', newTab: true, left: '', count: 4
  }))
  const f = setup('full', gateModels(fakeGate, answer, ['Google Chrome']), mac)
  f.words('Open four new tabs of shop.example', false)
  await wait(() => f.traces.some(line => line.includes(' tool_call ')))
  expect(answer).toHaveBeenCalledOnce()
  expect(f.acts()).toEqual([])
  f.words('Open four new tabs of shop.example.')
  await f.done()
  expect(answer).toHaveBeenCalledOnce()
  expect(f.acts().filter(action => action.keys === 'cmd+t')).toHaveLength(4)
})

it.each([
  ['Open shop.example.', 1],
  ['Open four new tabs of shop.example.', 4]
])('dispatches the complete navigation in one model call for %s', async (words, count) => {
  const calls = vi.fn(async () => gateReply('visit', {
    url: 'https://shop.example/', browser: '', newTab: true, left: '', count
  }))
  const mac = new FakeComputer({ live: true })
  mac.front = mac.apps.find(app => app.name === 'Google Chrome')!
  const f = setup('full', gateModels(fakeGate, calls, ['Google Chrome']), mac)
  f.words(words)
  await f.done()
  expect(calls).toHaveBeenCalledOnce()
  expect(passed(f)).toEqual([])
  expect(f.acts().filter(action => action.keys === 'cmd+t')).toHaveLength(count)
  expect(f.acts().filter(action => action.text === 'https://shop.example/')).toHaveLength(count)
  expect(f.acts().some(action => action.do === 'open_app')).toBe(false)
})

it.each([
  ['open Notes', 'Open Notes'], ['blank Notes', 'Start a new note in Notes'], ['urlNew shop.example', 'Open shop.example']
])('takes %s as finished once it worked, however empty the window still looks', async (step, words) => {
  const nexts: string[] = []
  const f = setup('full', gateModels(fakeGate, async (_, init) => {
    const { dispatched, next } = JSON.parse(JSON.parse(String(init?.body)).messages[1].content)
    if (dispatched?.length) {
      nexts.push(next)
      return gateReply('report', { stuck: false, wants: 'shown', say: 'It is open, but nothing is listed yet.' })
    }
    const [name, target] = step.split(' ') as [string, string]
    return name === 'urlNew' ? gateReply('visit', { url: target, browser: 'Google Chrome', newTab: true, say: 'Opening it now.' })
      : gateReply(name, { target, ...name === 'open' && { last: false }, say: 'Opening it now.' })
  }, ['Notes', 'Google Chrome']))
  const chrome = f.mac.apps.find(a => a.name === 'Google Chrome')!
  // Without a readable tab, nothing confirms which page is open.
  chrome.root.children!.push(Object.assign({ id: 'e900', role: 'AXTab', label: 'Shop' }, { selected: true }))
  f.words(words)
  await f.done()
  expect(passed(f)).toEqual([])
  expect(f.speech).toEqual([])
  for (const next of nexts) {
    expect(next).toContain('The last step worked')
    // What is left comes before stopping.
    expect(next.indexOf('still to do')).toBeGreaterThan(0)
    expect(next.indexOf('still to do')).toBeLessThan(next.indexOf('use done'))
  }
})

it.each([
  ['an open page', 'visit', { url: 'shop.example', browser: 'Google Chrome', newTab: true }],
  ['an opened app', 'open', { target: 'Notes', last: false }]
])('never counts %s as finished without its own confirmation, or when more was wanted', async (_, name, input) => {
  const unsure = name === 'visit'
  const f = setup('full', gateModels(fakeGate, async (_, init) => {
    const { dispatched } = JSON.parse(JSON.parse(String(init?.body)).messages[1].content)
    return dispatched?.length ? gateReply('report', { stuck: false, wants: unsure ? 'shown' : 'found', say: 'It is open, but nothing is listed yet.' })
      : gateReply(name, { ...input, say: 'Opening it now.' })
  }, ['Notes', 'Google Chrome']))
  f.words('Open it and tell me the price')
  await wait(() => passed(f).length === 1)
  expect(passed(f)).toMatchObject([{ reason: expect.stringContaining('nothing is listed yet') }])
})

it('goes on after a click in the middle of a request, with no word about being done', async () => {
  const nexts: string[] = []
  const f = setup('full', gateModels(fakeGate, async (_, init) => {
    const { dispatched, next, window } = JSON.parse(JSON.parse(String(init?.body)).messages[1].content)
    const id = (label: string) => new RegExp('(e\\d+) \\w+ "' + label + '"').exec(window)![1]
    if (!dispatched?.length) return gateReply('open', { target: 'Notes', last: false })
    nexts.push(next)
    return dispatched.length === 1 ? gateReply('click', { target: id('Packing list'), left: 'pin it' })
      : dispatched.length === 2 ? gateReply('click', { target: id('Pin note') }) : gateReply('done')
  }, ['Notes']))
  f.mac.apps.find(a => a.name === 'Notes')!.root.children!.push(
    { id: 'e900', role: 'AXButton', label: 'Packing list' }, { id: 'e901', role: 'AXButton', label: 'Pin note' })
  f.words('Open Notes, find the packing list and pin it')
  await f.done()
  expect(nexts).toHaveLength(2)
  expect(nexts[0]).toContain('The last step worked')
  for (const next of nexts.slice(1)) expect(next).toMatch(/^Check completed against every part/)
  expect(f.speech).toEqual([])
})

it('can apply a selected item when the caller asked for both presses', async () => {
  const f = setup('full', gateModels(fakeGate, async (_, init) => {
    const { dispatched, window } = JSON.parse(JSON.parse(String(init?.body)).messages[1].content)
    if (!dispatched?.length) return gateReply('open', { target: 'Notes', last: false })
    if (dispatched.length === 1) return gateReply('click', { target: 'e900', left: 'apply it' })
    if (dispatched.length === 2) {
      expect(window).toContain('[already activated] button "Ocean Blue"')
      return gateReply('click', { target: 'e901 button "Apply theme"', last: true })
    }
    return gateReply('done', { left: '' })
  }, ['Notes']))
  f.mac.apps.find(a => a.name === 'Notes')!.root.children!.push(
    { id: 'e900', role: 'AXButton', label: 'Ocean Blue' },
    { id: 'e901', role: 'AXButton', label: 'Apply theme' }
  )
  f.words('Select the Ocean Blue theme in Notes and apply it')
  await f.done()
  expect(f.mac.log.filter(a => a.do === 'click').map(a => a.id)).toEqual(['e900', 'e901'])
  expect(passed(f)).toEqual([])
  expect(f.speech).toEqual([])
})

it('keeps dictated text due when the last click used the same words', async () => {
  const mac = new FakeComputer({ live: true })
  mac.apps.find(app => app.name === 'Notes')!.root.children!.push(
    { id: 'e900', role: 'AXButton', label: 'Packing list' },
    { id: 'e901', role: 'AXTextArea', label: 'Note', value: '' }
  )
  await mac.one({ do: 'open_app', app: 'Notes' }, undefined, mac.abortGen, () => {})
  const f = setup('full', gateModels(fakeGate, async (_, init) => {
    const { toolsUsed } = JSON.parse(JSON.parse(String(init?.body)).messages[1].content)
    if (!toolsUsed?.length) return gateReply('click', { target: 'e900', left: '', last: true })
    if (toolsUsed.length === 1) return gateReply('enterText', { field: 'e901', text: 'packing list' })
    return gateReply('done')
  }, ['Notes']), mac)
  await f.voice['front'].look()
  f.words('Click Packing List and type packing list')
  await f.done()
  expect(f.acts().filter(action => action.do === 'click').map(action => action.id)).toEqual(['e900'])
  expect(f.acts().filter(action => action.do === 'type').map(action => action.text)).toEqual(['packing list'])
  expect(passed(f)).toEqual([])
})

it.each([
  ['e901', ['e900', 'e901'], true, false], ['e902', ['e900'], true, false],
  ['e901', ['e900', 'e901'], false, false], ['e902', ['e900'], false, true]
] as const)('checks whether %s matches unused request words, expected presses %j, opens app %s, prepares early %s',
  async (target, clicks, launch, early) => {
    const mac = new FakeComputer({ live: true, closed: launch ? ['Notes'] : [] })
    mac.apps.find(a => a.name === 'Notes')!.root.children!.push(
      { id: 'e900', role: 'AXButton', label: 'Packing list' }, { id: 'e901', role: 'AXButton', label: 'Pin note' },
      { id: 'e902', role: 'AXButton', label: 'Share packing list' }
    )
    if (!launch) await mac.one({ do: 'open_app', app: 'Notes' }, undefined, mac.abortGen, () => {})
    const f = setup('full', gateModels(fakeGate, async (_, init) => {
      const { dispatched } = JSON.parse(JSON.parse(String(init?.body)).messages[1].content)
      const count = dispatched?.length ?? 0
      if (launch && !count) return gateReply('open', { target: 'Notes', left: 'Open the packing list and also pin it.' })
      if (count === Number(launch)) return gateReply('click', { target: 'e900', left: launch ? 'Pin the packing list.' : '' })
      if (count === Number(launch) + 1) return gateReply('click', { target, left: '' })
      return gateReply('done')
    }, ['Notes']), mac)
    if (!launch) await f.voice['front'].look()
    const request = (launch ? 'Open Notes, ' : '') + 'open the packing list and also pin it'
    if (early) {
      f.words(request, false)
      f.voice.receive({ type: 'still' })
      await wait(() => f.traces.some(line => line.includes('ahead_ready')))
      expect(f.acts().filter(action => action.do === 'click')).toEqual([])
    }
    f.words(request)
    await f.done()
    if (early) expect(f.traces.some(line => line.includes('ahead_ms'))).toBe(true)
    expect(f.mac.log.filter(a => a.do === 'click').map(a => a.id)).toEqual(clicks)
    expect(f.speech).toEqual([])
    expect(passed(f)).toEqual([])
  }
)

it.each(['Show me the newest estimate.', 'Show it.'])('ends an accepted dated choice when the remainder only echoes %s', async left => {
  const words = 'Show me the newest estimate.'
  const mac = new FakeComputer({ live: true })
  mac.apps.find(a => a.name === 'Notes')!.root.children!.push(
    { id: 'e900', role: 'AXButton', label: 'Estimate, 17 December' }, { id: 'e901', role: 'AXButton', label: 'Estimate, 18 December' }
  )
  await mac.one({ do: 'open_app', app: 'Notes' }, undefined, mac.abortGen, () => {})
  let decisions = 0
  const f = setup('full', gateModels(fakeGate, async () => {
    if (++decisions > 1) return gateReply('handoff')
    return gateReply('chooseDate', { ids: ['e900', 'e901'], order: 'newest', left })
  }, ['Notes']), mac)
  await f.voice['front'].look()
  f.words(words)
  await f.done()
  expect(f.mac.log.filter(a => a.do === 'click').map(a => a.id)).toEqual(['e901'])
  expect(decisions).toBe(1)
  expect(passed(f)).toEqual([])
  expect(f.speech).toEqual([])
})

it('keeps the click\'s remaining work even if the next decision says done', async () => {
  const f = setup('full', gateModels(fakeGate, async (_, init) => {
    const { dispatched, result } = JSON.parse(JSON.parse(String(init?.body)).messages[1].content)
    if (!dispatched?.length) return gateReply('open', { target: 'Notes', last: false })
    if (dispatched.length === 1) return gateReply('click', { target: 'e900', left: 'archive them' })
    if (String(result).includes('Still to do: archive them'))
      return gateReply('click', { target: 'e901', left: '' })
    return gateReply('done', { left: '' })
  }, ['Notes']))
  f.mac.apps.find(a => a.name === 'Notes')!.root.children!.push(
    { id: 'e900', role: 'AXButton', label: 'Meeting notes' },
    { id: 'e901', role: 'AXButton', label: 'Archive note' }
  )
  f.words('Open the meeting notes and archive them')
  await f.done()
  expect(f.mac.log.filter(a => a.do === 'click').map(a => a.id)).toEqual(['e900', 'e901'])
  expect(passed(f)).toEqual([])
})

it('can retire a remaining action after the model checks that the click performed it', async () => {
  const f = setup('full', gateModels(fakeGate, async (_, init) => {
    const { dispatched, stillToDo, result } = JSON.parse(JSON.parse(String(init?.body)).messages[1].content)
    if (!dispatched?.length) return gateReply('open', { target: 'Notes', last: false })
    if (dispatched.length === 1) return gateReply('click', { target: 'e900', left: 'Use the compact view.' })
    expect(stillToDo).toBe('Use the compact view.')
    expect(result).toContain('Compact view')
    return gateReply('done', { left: '', checked: stillToDo })
  }, ['Notes']))
  f.mac.apps.find(a => a.name === 'Notes')!.root.children!.push({ id: 'e900', role: 'AXButton', label: 'Compact view' })
  f.words('Open Notes and use the compact view')
  await f.done()
  expect(f.mac.log.filter(a => a.do === 'click').map(a => a.id)).toEqual(['e900'])
  expect(passed(f)).toEqual([])
})

it.each([undefined, '', 'Open the most recent receipt.'])('does not replace a click that landed in an unchanged window (left=%j)', async left => {
  let decisions = 0
  const f = setup('full', gateModels(fakeGate, async (_, init) => {
    decisions++
    const { dispatched } = JSON.parse(JSON.parse(String(init?.body)).messages[1].content)
    if (!dispatched?.length) return gateReply('open', { target: 'Notes', left: 'Open the most recent receipt.' })
    if (dispatched.length === 1) return gateReply('click', { target: 'e900', left })
    return gateReply('click', { target: 'e901', left: '' })
  }, ['Notes']))
  f.mac.apps.find(a => a.name === 'Notes')!.root.children!.push(
    { id: 'e900', role: 'AXButton', label: 'Receipt, 20 December' },
    { id: 'e901', role: 'AXButton', label: 'Receipt, 19 December' })
  f.words('Open Notes and open the most recent receipt.')
  await vi.waitFor(() => expect(f.voice.busy).toBe(false), { timeout: 4000 })
  expect(f.mac.log.filter(a => a.do === 'click').map(a => a.id)).toEqual(['e900'])
  expect(passed(f)).toEqual([])
  expect(f.speech).toEqual([])
  expect(decisions).toBe(2)
})

it('does not treat a quoted name for the same change as a separate requested step', async () => {
  let decisions = 0
  const f = setup('full', gateModels(fakeGate, async (_, init) => {
    decisions++
    const { dispatched } = JSON.parse(JSON.parse(String(init?.body)).messages[1].content)
    if (!dispatched?.length) return gateReply('open', { target: 'Notes' })
    if (dispatched.length === 1) return gateReply('click', { target: 'e900', left: 'select the amber theme' })
    return gateReply('handoff')
  }, ['Notes']))
  f.mac.apps.find(a => a.name === 'Notes')!.root.children!.push({ id: 'e900', role: 'AXButton', label: 'Theme: Green' })
  f.words('Open Notes and please select the amber theme.')
  await f.done()
  expect(f.mac.log.filter(a => a.do === 'click').map(a => a.id)).toEqual(['e900'])
  expect(f.speech).toEqual([])
  expect(passed(f)).toEqual([])
  expect(decisions).toBe(2)
})

it.each([true, false])('only uses a newly revealed control for the same remaining step (%s)', async newlyRevealed => {
  let observed = ''
  const f = setup('full', gateModels(fakeGate, async (_, init) => {
    const { dispatched, window } = JSON.parse(JSON.parse(String(init?.body)).messages[1].content)
    if (!dispatched?.length) return gateReply('open', { target: 'Notes', left: 'Open the most recent receipt.' })
    if (dispatched.length === 1) return gateReply('click', { target: 'e900', left: 'Open the most recent receipt.' })
    if (dispatched.length === 2) {
      observed = window
      return gateReply('click', { target: newlyRevealed ? 'e903' : 'e901', left: '' })
    }
    return gateReply('done', { left: '' })
  }, ['Notes']))
  const notes = f.mac.apps.find(a => a.name === 'Notes')!
  notes.root.children!.push(
    { id: 'e900', role: 'AXButton', label: 'Current receipt' },
    { id: 'e901', role: 'AXButton', label: 'Receipt, 20 December' })
  const act = f.mac.one.bind(f.mac)
  vi.spyOn(f.mac, 'one').mockImplementation(async (...args) => {
    const result = await act(...args)
    if ('id' in args[0] && args[0].id === 'e900') notes.root.children!.push(
      { id: 'e903', role: 'AXButton', label: 'New receipt dated 21 December' })
    return result
  })
  f.words('Open Notes and open the most recent receipt.')
  await f.done()
  expect(observed).toContain('New receipt dated 21 December')
  expect(f.mac.log.filter(a => a.do === 'click').map(a => a.id)).toEqual(newlyRevealed ? ['e900', 'e903'] : ['e900'])
})

it('looks in the opened app when a terminal launch leaves the rest of the request unspecified', async () => {
  const f = setup('full', gateModels(fakeGate, async (_, init) => {
    const { dispatched } = JSON.parse(JSON.parse(String(init?.body)).messages[1].content)
    if (!dispatched?.length) return gateReply('open', { target: 'Notes', last: true })
    return gateReply('click', { target: 'e900', left: '' })
  }, ['Notes']))
  f.mac.apps.find(a => a.name === 'Notes')!.root.children!.push({ id: 'e900', role: 'AXButton', label: 'Packing list' })
  f.words('Open Notes and open the packing list.')
  await f.done()
  expect(f.mac.log.filter(a => a.do === 'click').map(a => a.id)).toEqual(['e900'])
})

// The user asked for an answer. Scrolling to read on is not one, whatever the model calls it.
it.each([
  ['it read first', true, 'say what changes'], ['the scroll came first', false, 'say what changes'],
  // It read for them and calls it done without a word. They saw no result.
  ['it read first and forgot the answer', true, ''],
  ['it started with a scroll and forgot the answer', false, '']
] as const)('never ends on a scroll while an answer is due, %s', async (_, reads, left) => {
  let calls = 0
  const f = setup('full', gateModels(fakeGate, async (_, init) => {
    const { dispatched } = JSON.parse(JSON.parse(String(init?.body)).messages[1].content)
    calls++
    if (reads && calls === 1) return gateReply('read', { target: 'Mail' })
    if (!dispatched?.length) return gateReply('scroll', { lines: 20, viewportOnly: false })
    return gateReply('done', { left })
  }, ['Mail']))
  await f.mac.one({ do: 'open_app', app: 'Mail' }, undefined, f.mac.abortGen, () => {})
  f.words('Read this and tell me what changes')
  // Nothing said would be a dead end: it goes on to the chat.
  await wait(() => passed(f).length === 1)
  expect(f.mac.log.filter(a => a.do === 'scroll')).toHaveLength(1)
})

it.each([false, true])('counts a site search as delivered only when its result is visible, result=%s', async visible => {
  let afterSearch = 0
  const f = setup('full', gateModels(fakeGate, async (_, init) => {
    const { dispatched } = JSON.parse(JSON.parse(String(init?.body)).messages[1].content)
    if (dispatched?.length) {
      afterSearch++
      return gateReply('clarify', { say: 'Which city library do you mean?' })
    }
    return gateReply('searchSite', { site: '', query: 'book about coral reefs', browser: 'Google Chrome', left: '' })
  }, ['Google Chrome']))
  const chrome = f.mac.apps.find(app => app.name === 'Google Chrome')!
  const page = chrome.root.children!.find(row => row.role === 'AXWebArea')!
  page.children = [
    { id: 'e900', role: 'AXTextField', label: 'Search catalog' }
  ]
  const one = f.mac.one.bind(f.mac)
  f.mac.one = async (...args: Parameters<FakeComputer['one']>) => {
    const result = await one(...args)
    if (args[0].do === 'key' && 'keys' in args[0] && args[0].keys === 'return') {
      page.children!.push({ id: 'e901', role: 'AXHeading', label: 'Loading search results for book about coral reefs' })
      if (visible) setTimeout(() => {
        page.children = [...page.children!.filter(row => row.id !== 'e901'),
          { id: 'e902', role: 'AXHeading', label: 'Book about coral reefs results' }]
      }, 750)
    }
    return result
  }
  f.words('Search this city library for a book about coral reefs')
  await vi.waitFor(() => expect(f.voice.busy).toBe(false), { interval: 10, timeout: 3500 })
  expect(f.acts().filter(action => action.do === 'type').map(action => action.text)).toEqual(['book about coral reefs'])
  expect(f.acts().filter(action => action.keys === 'return')).toHaveLength(1)
  expect(afterSearch).toBe(0)
  expect(passed(f)).toHaveLength(0)
  if (visible) expect(page.children!.some(row => row.id === 'e902')).toBe(true)
  expect(f.speech).toEqual(visible ? [] : ['The site didn’t show search results.'])
})

it.each([{}, { search: true }])('keeps a manually entered search query unfinished until a result is reported, %j', async purpose => {
  const f = setup('full', gateModels(fakeGate, async (_, init) => {
    const { window, resultDue, toolsUsed } = JSON.parse(JSON.parse(String(init?.body)).messages[1].content)
    if (toolsUsed?.includes('k return')) {
      expect(window).toContain('Guide to Coral Reefs')
      expect(resultDue).toBeUndefined()
      return gateReply('report', { stuck: false, wants: 'found', say: 'The catalog lists Guide to Coral Reefs.' })
    }
    if (resultDue) return gateReply('key', { target: 'return', last: true })
    if (!window) return gateReply('read', { target: 'Google Chrome' })
    return gateReply('enterText', { field: 'e900', text: 'coral reefs', ...purpose })
  }, ['Google Chrome']))
  const chrome = f.mac.apps.find(app => app.name === 'Google Chrome')!
  const page = chrome.root.children!.find(row => row.role === 'AXWebArea')!
  page.children = [
    { id: 'e900', role: 'AXTextField', label: 'Search catalog' }
  ]
  const one = f.mac.one.bind(f.mac)
  f.mac.one = async (...args: Parameters<FakeComputer['one']>) => {
    const result = await one(...args)
    if (args[0].do === 'key' && 'keys' in args[0] && args[0].keys === 'return')
      page.children!.push({ id: 'e901', role: 'AXLink', label: 'Guide to Coral Reefs' })
    return result
  }
  f.words('Search the catalog for a book about coral reefs')
  await f.done()
  expect(f.acts().filter(action => action.do === 'type').map(action => action.text)).toEqual(['coral reefs'])
  expect(f.acts().filter(action => action.keys === 'return')).toHaveLength(1)
  expect(f.speech).toEqual(['The catalog lists Guide to Coral Reefs.'])
})

it('leaves a requested draft in a search field without submitting it', async () => {
  const f = setup('full', gateModels(fakeGate, async (_, init) => {
    const { window, toolsUsed } = JSON.parse(JSON.parse(String(init?.body)).messages[1].content)
    if (toolsUsed?.some((tool: string) => tool.startsWith('t@'))) return gateReply('done', { left: '' })
    if (!window) return gateReply('read', { target: 'Google Chrome' })
    return gateReply('enterText', { field: 'e900', text: 'coral reefs', search: false })
  }, ['Google Chrome']))
  const chrome = f.mac.apps.find(app => app.name === 'Google Chrome')!
  chrome.root.children!.find(row => row.role === 'AXWebArea')!.children = [
    { id: 'e900', role: 'AXTextField', label: 'Search catalog' }
  ]
  f.words('Type coral reefs in the search box and leave it there')
  await f.done()
  expect(f.acts().filter(action => action.do === 'type').map(action => action.text)).toEqual(['coral reefs'])
  expect(f.acts().some(action => action.keys === 'return')).toBe(false)
  expect([f.speech, passed(f)]).toEqual([[], []])
})

it('ends a plain scroll without a word', async () => {
  let calls = 0
  const f = setup('full', gateModels(fakeGate, async (_, init) => {
    calls++
    return JSON.parse(String(init?.body)).tools ? nativeReply('scroll', { lines: -100, viewportOnly: true })
      : gateReply('scroll', { lines: -100 })
  }, ['Mail']))
  await f.mac.one({ do: 'open_app', app: 'Mail' }, undefined, f.mac.abortGen, () => {})
  f.words('Go back up to the top.')
  await f.done()
  expect(f.mac.log.filter(a => a.do === 'scroll')).toHaveLength(1)
  expect([f.speech, passed(f)]).toEqual([[], []])
  expect(calls).toBe(2)
})

it.each([true, false])('does what the model itself says is still left before it counts as done, left=%s', async left => {
  const results: unknown[] = []
  const f = setup('full', gateModels(fakeGate, async (_, init) => {
    const { dispatched, result, window } = JSON.parse(JSON.parse(String(init?.body)).messages[1].content)
    const id = (label: string) => new RegExp('(e\\d+) \\w+ "' + label + '"').exec(window)![1]
    results.push(result)
    if (!dispatched?.length) return gateReply('open', { target: 'Notes', last: false })
    if (dispatched.length === 1) return gateReply('click', { target: id('Packing list'), left: left ? 'pin it' : '' })
    if (dispatched.length === 3) return gateReply('done', { left: '' })
    return String(result).startsWith('Not done yet') ? gateReply('click', { target: id('Pin note'), last: true })
      : gateReply('done', { left: left ? 'pin it' : '' })
  }, ['Notes']))
  f.mac.apps.find(a => a.name === 'Notes')!.root.children!.push(
    { id: 'e900', role: 'AXButton', label: 'Packing list' }, { id: 'e901', role: 'AXButton', label: 'Pin note' })
  f.words('Open Notes, find the packing list and pin it')
  await f.done()
  expect(f.mac.log.filter(a => a.do === 'click')).toHaveLength(left ? 2 : 1)
  expect(results.includes('Not done yet. Still to do: pin it')).toBe(left)
  expect(f.speech).toEqual([])
  expect(passed(f)).toEqual([])
})

it.each(['switch to', 'go to'])('continues a confirmed chain through "%s" without a second app decision', async transition => {
  const sent: string[] = []
  const f = setup('full', gateModels(fakeGate, async (_, init) => {
    const state = JSON.parse(JSON.parse(String(init?.body)).messages[1].content)
    if (!state.words) return gateReply('wait')
    sent.push(state.app ?? '')
    if (!state.dispatched?.length) return gateReply('open', { target: 'Notes', last: false })
    if (state.dispatched.length === 1) return gateReply('click', { target: 'e900', left: transition + ' TextEdit and open Guide' })
    if (state.app === 'TextEdit') return gateReply('click', { target: 'e901', left: '' })
    return gateReply('handoff')
  }, ['Notes', 'TextEdit']))
  f.mac.apps.find(a => a.name === 'Notes')!.root.children!.push({ id: 'e900', role: 'AXButton', label: 'Files' })
  f.mac.apps.find(a => a.name === 'TextEdit')!.root.children!.push({ id: 'e901', role: 'AXButton', label: 'Guide' })
  f.words('Open Notes, open Files, then ' + transition + ' TextEdit and open Guide.')
  await f.done()
  expect(f.acts().map(a => a.id ?? (a.do === 'open_app' ? a.app : a.do))).toEqual(['Notes', 'e900', 'TextEdit', 'e901'])
  expect(sent.filter(app => app === 'Notes')).toHaveLength(1)
  expect(passed(f)).toEqual([])
})

/** A window whose list arrives `ms` after a click on its tab. The fast model only takes what it is shown. */
function latePage(ms: number, reply: (id: (label: string) => string | undefined, sent: any) => Response | undefined) {
  const sent: any[] = []
  const f = setup('full', gateModels(fakeGate, async (_, init) => {
    const s = JSON.parse(JSON.parse(String(init?.body)).messages[1].content)
    sent.push(s)
    const id = (label: string) => new RegExp('(e\\d+) \\w+ "' + label).exec(s.window ?? '')?.[1]
    if (!s.dispatched?.length) return gateReply('open', { target: 'Notes', last: false })
    if (s.dispatched.length === 3) return gateReply('done', { left: '' })
    return reply(id, s) ?? (s.dispatched.length === 1 ? gateReply('click', { target: id('Files'), left: 'open the newest one' })
      : id('Trip form') ? gateReply('click', { target: id('Trip form'), last: true }) : gateReply('handoff'))
  }, ['Notes']))
  const notes = f.mac.apps.find(a => a.name === 'Notes')!.root
  const old = { id: 'e901', role: 'AXButton', label: 'Welcome letter' }
  notes.children!.push({ id: 'e900', role: 'AXLink', label: 'Files' }, old)
  const handle = f.mac.handle.bind(f.mac)
  let pressed = false
  f.mac.handle = async (req: any, gen: any) => {
    const result = await handle(req, gen)
    if (!pressed && f.mac.log.some((a: any) => a.do === 'click')) {
      pressed = true
      setTimeout(() => { notes.children = [...notes.children!.filter(c => c !== old), { id: 'e902', role: 'AXButton', label: 'Trip form' }] }, ms)
    }
    return result
  }
  const done = () => vi.waitFor(() => expect(f.voice.busy).toBe(false), { interval: 5, timeout: 4500 })
  return { ...f, done, sent, clicks: () => f.mac.log.filter((a: any) => a.do === 'click').map((a: any) => a.id) }
}

it.each([0, 600, 2200])('opens the newest item of a list that arrives %i ms after the click', async ms => {
  const f = latePage(ms, () => undefined)
  f.words('Open Notes, go into files and open the newest one')
  await f.done()
  expect(f.clicks()).toEqual(['e900', 'e902'])
  expect(passed(f)).toEqual([])
  // Said again after the click, the next row looked like the newest one.
  expect(f.sent.at(-1).next).not.toMatch(/fits: click it/)
})

it('does not take the old list for the new one', async () => {
  // This model opens the top row of whatever it is shown.
  const f = latePage(600, (id, s) => s.dispatched.length === 2 ? gateReply('click', { target: id('Welcome letter') ?? id('Trip form'), last: true }) : undefined)
  f.words('Open Notes, go into files and open the newest one')
  await f.done()
  expect(f.clicks()).toEqual(['e900', 'e902'])
})

it('keeps the unfinished request when its named control appears after the click', async () => {
  const left = 'Open the trip form in Files.'
  const f = latePage(0, (id, state) => state.dispatched.length === 1
    ? gateReply('click', { target: id('Files'), left })
    : state.stillToDo === left && id('Trip form')
      ? gateReply('click', { target: id('Trip form'), left: '' }) : gateReply('done'))
  f.words('Open Notes and go into Files to open the trip form.')
  await f.done()
  expect(f.clicks()).toEqual(['e900', 'e902'])
  expect(f.speech).toEqual([])
  expect(passed(f)).toEqual([])
})

it('hands over the window as it is now after clicks that failed', async () => {
  let failed = 0
  const f = setup('full', gateModels(fakeGate, async (_, init) => {
    const { dispatched, window } = JSON.parse(JSON.parse(String(init?.body)).messages[1].content)
    if (!dispatched?.length) return gateReply('open', { target: 'Notes', last: false })
    return gateReply('click', { target: /(e9\d+) button/.exec(window)![1], last: false })
  }, ['Notes']))
  const notes = f.mac.apps.find(a => a.name === 'Notes')!.root
  notes.children!.push({ id: 'e900', role: 'AXButton', label: 'Milk' })
  const handle = f.mac.handle.bind(f.mac)
  f.mac.handle = async (req: any, gen: any) => {
    if (!JSON.stringify(req).includes('"do":"click"')) return handle(req, gen)
    notes.children = [notes.children![0]!, { id: 'e' + (910 + ++failed), role: 'AXButton', label: 'Arrived after click ' + failed }]
    return { ok: false, error: 'e900 has no place on screen (it may be hidden or gone): read the tree again.' }
  }
  f.words('Open Notes and sort out my packing list')
  await wait(() => passed(f).length === 1)
  expect(passed(f)[0]!.completed.join()).toContain('Notes')
  expect(passed(f)[0]!.view!.text).toContain('Arrived after click ' + failed)
})

it('asks nothing while the list is still on its way', async () => {
  const f = latePage(2200, (id, s) => s.dispatched.length === 2 && !id('Trip form') ? gateReply('clarify', { say: 'Which file?' }) : undefined)
  f.words('Open Notes, go into files and open the newest one')
  await f.done()
  expect(f.clicks()).toEqual(['e900', 'e902'])
  expect(f.speech.join()).not.toContain('Which file?')
})

it('hands over what nothing fits, once, with the steps done and the window as it is now', async () => {
  const f = latePage(0, (id, s) => s.dispatched.length === 1
    ? gateReply('click', { target: id('Files'), left: 'compare them all' })
    : s.dispatched.length === 2 ? gateReply('handoff') : undefined)
  f.words('Open Notes, go into files and compare them all')
  await wait(() => passed(f).length === 1)
  const turn = passed(f)[0]!
  expect(turn.completed).toHaveLength(2)
  expect(turn.view!.text).toContain('Trip form')
})

it.each([
  'The page is open. Nothing searched yet: pick its search field or button by ID, type "lamp" and press Return.',
  'Could not confirm shop.example opened. Nothing typed.'
])('never takes a half done step as done: %s', async result => {
  const execute = Desktop.prototype.execute
  vi.spyOn(Desktop.prototype, 'execute').mockImplementationOnce(async function (this: Desktop, ...args) {
    await execute.apply(this, args)
    return result
  })
  const offered: string[][] = []
  const f = setup('full', gateModels(fakeGate, async (_, init) => {
    const { dispatched, next, allowed } = JSON.parse(JSON.parse(String(init?.body)).messages[1].content)
    if (!dispatched?.length) return gateReply('visit', { url: 'shop.example', browser: 'Google Chrome', newTab: true })
    offered.push(allowed)
    expect(next ?? '').not.toContain('The last step worked')
    return gateReply('handoff')
  }, ['Google Chrome']))
  f.words('Find a lamp on shop.example')
  await wait(() => passed(f).length === 1 && f.speech.length > 0)
  expect(offered[0]).not.toContain('done')
  expect(f.speech).toEqual([PASSED_ON])
})

it('never stays silent about something it had to read for the user', async () => {
  const offered: string[][] = []
  const f = setup('full', gateModels(fakeGate, async (_, init) => {
    const { dispatched, window, allowed } = JSON.parse(JSON.parse(String(init?.body)).messages[1].content)
    offered.push(allowed)
    if (!dispatched?.length) return gateReply('open', { target: 'Mail', last: false })
    return window && offered.length > 2 ? gateReply('report', { stuck: false, wants: 'found', say: 'The subject is empty.' })
      : gateReply('read', { target: 'Mail' })
  }, ['Mail']))
  f.words('Open Mail and read me the subject')
  await f.done()
  // Once Mail is open there is nothing to say. Once it was read there is.
  expect(offered[1]).toContain('done')
  expect(offered[2]).not.toContain('done')
  expect(f.speech).toEqual(['The subject is empty.'])
})

it.each([
  [600, []], [3000, ['Opening Notes.']]
])('says nothing about a step that takes %i ms but for a slow one', async (takes, heard) => {
  vi.useFakeTimers()
  const f = setup()
  const handle = f.mac.handle.bind(f.mac)
  f.mac.handle = async (req, gen) => {
    if (req.cmd === 'act') await new Promise(resolve => setTimeout(resolve, takes))
    return handle(req, gen)
  }
  f.scripts.push('open Notes\nsay Pulling up your Notes window now.\ndone')
  f.words('Open Notes')
  await vi.advanceTimersByTimeAsync(takes + 400)
  expect(f.acts().map(a => a.app)).toEqual(['Notes'])
  expect(f.speech).toEqual(heard)
  expect(passed(f)).toEqual([])
  expect(f.voice.busy).toBe(false)
})

it('still says that work was passed on when the first time had another line', async () => {
  vi.useFakeTimers()
  const f = setup()
  const handle = f.mac.handle.bind(f.mac)
  f.mac.handle = async (req, gen) => {
    if (req.cmd === 'act') await new Promise(resolve => setTimeout(resolve, 1500))
    return handle(req, gen)
  }
  f.scripts.push('open Notes\nmore', 'handoff', 'handoff')
  f.words('Open Notes and work out which list is longest')
  await vi.advanceTimersByTimeAsync(2500)
  expect(passed(f)).toHaveLength(1)
  expect(f.speech).toEqual(['Opening Notes.'])
  f.words('Plan the trip as well')
  await vi.advanceTimersByTimeAsync(500)
  expect(passed(f)).toHaveLength(2)
  expect(f.speech).toEqual(['Opening Notes.', PASSED_ON])
})

it('says once a call that work was passed on, then only answers, questions and failures', async () => {
  const f = setup()
  f.scripts.push('handoff\nsay I will read all of their reviews and compare them for you.', 'handoff\nsay I will plan the trip now.', 'say Four.')
  f.words('Read their reviews and compare them')
  await wait(() => passed(f).length === 1)
  f.words('Plan the trip as well')
  await wait(() => passed(f).length === 2)
  f.words('Two plus two?')
  await wait(() => f.speech.length === 2)
  expect(f.speech).toEqual([PASSED_ON, 'Four.'])
})

it('passes a job on instead of saying it is not done', async () => {
  const f = setup('full', gateModels(fakeGate, async (_, init) => {
    const { window } = JSON.parse(JSON.parse(String(init?.body)).messages[1].content)
    return window ? gateReply('report', { stuck: false, wants: 'found', say: 'Mail is open. No price is shown in it yet.' })
      : gateReply('read', { target: 'Mail', say: 'Checking Mail now.' })
  }, ['Mail']))
  f.words('Find the price in my mail')
  await wait(() => passed(f).length === 1 && f.speech.length === 1)
  expect(passed(f)).toMatchObject([{ reason: expect.stringContaining('No price is shown in it yet.'), view: { app: 'Mail' } }])
  expect(f.speech[0]).not.toMatch(/price|yet|model/)
})

it.each([503, 429, 408, 0])('gives the request to the chat model when the fast one cannot be reached (%i)', async status => {
  const f = setup('full', gateModels(fakeGate, async () => {
    if (!status) throw Error('offline')
    return new Response('', { status })
  }, ['Notes']))
  f.words('Open Notes')
  await wait(() => passed(f).length === 1 && f.speech.length === 1)
  expect(passed(f)[0]!.reason).toContain('not answering')
  expect(f.speech[0]).toMatch(/not answering|isn’t answering/)
  expect(f.speech[0]).not.toMatch(/model/)
})

it('puts an answer on screen in one request, and passes it on when no card will hold it', async () => {
  const card = { style: 'list', title: 'Tip on 64', lines: ['20% is 12.80', 'Total 76.80'] }
  const asked: string[][] = []
  const replies = [gateReply('show', { ...card, say: 'It is on your screen.' }),
    gateReply('show', { ...card, lines: ['see https://example.test'], say: 'It is up.' }),
    gateReply('handoff', { say: 'I will work out how to show that.' })]
  const f = setup('full', gateModels(fakeGate, async (_, init) => {
    asked.push(JSON.parse(JSON.parse(String(init?.body)).messages[1].content).allowed)
    return replies.shift()!
  }, ['Notes']))
  const paint = vi.spyOn(f.service, 'screenMark').mockResolvedValue(true)
  f.words('Write that on my screen')
  await f.done()
  expect(asked).toHaveLength(1)
  expect(paint.mock.calls[0]![1].items).toMatchObject([{ type: 'card', title: 'Tip on 64' }])
  expect(f.speech).toEqual([])
  expect(f.acts()).toEqual([])
  f.words('And that page')
  await wait(() => passed(f).length === 1)
  expect(asked[2]).toEqual(['show', 'handoff'])
  expect(paint).toHaveBeenCalledTimes(1)
  expect(f.speech).toEqual([PASSED_ON])
})

// The real call of 19 December in shape: the user sends a password, and nobody may ever see, say or keep it.
const signInPage = (f: ReturnType<typeof setup>) => {
  const safari = f.mac.apps.find(a => a.name === 'Safari')!
  const field = { id: 'e990', role: 'AXTextField', label: 'Password', value: '', secure: true }
  safari.root.children!.push(field)
  f.mac.front = safari
  return field
}
const IN = 'Signed in to atlas.example as jo…'
/** What Helm's own sign-in says without a saved-logins store (src/main/logins/sign-in.test.ts has the real one). */
const NONE = 'Saved logins aren’t available here. Please fill this one in yourself.'
const signsIn = (f: ReturnType<typeof setup>) => vi.spyOn(f.service, 'signIn').mockImplementation(async () => ({ title: 'Sign in', text: IN, isError: false }))
const everything = (f: ReturnType<typeof setup>) => JSON.stringify([f.prompts, f.speech, f.events, f.traces])

it('signs in by itself when the user hands a password over, and says once where passwords go', async () => {
  const f = setup()
  signInPage(f)
  const signIn = signsIn(f)
  f.words('I just sent you my password, sign in with it.')
  await f.done()
  expect(f.speech).toEqual([KEPT_OUT + IN])
  expect(f.acts()).toEqual([])
  f.words('Sign in with it.')
  await f.done()
  f.words('Here is my password.')
  await f.done()
  expect(f.speech).toEqual([KEPT_OUT + IN, IN, IN])
  expect(signIn.mock.calls.map(c => c[2])).toEqual([false, false, false])
  expect(f.prompts).toEqual([])
  f.scripts.push('say Great, what next?')
  f.words('I’m in.')
  await f.done()
  expect(f.speech.at(-1)).toBe('Great, what next?')
})

it('keeps a spoken password from every model, the chat and the logs', async () => {
  const f = setup()
  f.words('I will give you my password now.')
  await f.done()
  f.words('mari', false)
  f.words('marigold', false)
  f.words('marigold')
  await f.done()
  expect(f.speech).toEqual([KEPT_OUT + NONE])
  expect(f.prompts).toEqual([])
  expect(everything(f)).not.toMatch(/mari/)
  expect(f.events.filter(e => e.type === 'live-speech').at(-1)).toMatchObject({ text: HIDDEN })
  // The next request does not carry it either.
  f.scripts.push('say It is sunny.')
  f.words('What is the weather like today?')
  await f.done()
  expect(f.prompts).toHaveLength(1)
  expect(everything(f)).not.toMatch(/mari/)
})

it('hides a typed password before the chat shows it, and answers itself', async () => {
  const f = setup()
  signInPage(f)
  f.scripts.push('say Sure.')
  f.words('Open the page for my timetable please.')
  await f.done()
  // The page in front asks for a password, so a bare word is one.
  expect(await f.voice.typed('marigold')).toBe('hide')
  await wait(() => f.speech.length === 2)
  expect(f.speech[1]).toBe(KEPT_OUT + NONE)
  expect(await f.voice.typed('open Spotify')).toBeUndefined()
  expect(await f.voice.typed('scroll down')).toBeUndefined()
  expect(await f.voice.typed('Spotify')).toBeUndefined()
  expect(everything(f)).not.toMatch(/marigold/)
})

it('forgets the word before "that is my password"', async () => {
  const f = setup()
  f.voice.context({ chatId, access: 'full', history: [{ id: 't1', words: 'marigold', reply: 'What does marigold refer to?' }] })
  f.words('That’s my password, sign in with it.')
  await f.done()
  f.scripts.push('say It is sunny.')
  f.words('What is the weather like today?')
  await f.done()
  expect(f.prompts).toHaveLength(1)
  expect(f.prompts[0]).not.toMatch(/marigold/)
  expect(f.prompts[0]).toContain(HIDDEN)
})

it('still does the rest of a sentence that mentions a password', async () => {
  const f = setup()
  f.scripts.push('open Spotify', 'say Spotify is open.')
  f.words('I just sent you my password, now open Spotify and play some jazz')
  await f.done()
  expect(f.prompts.length).toBeGreaterThan(0)
  expect(f.speech).not.toContain(KEPT_OUT + NONE)
})

it('never joins a hidden line with the words right after it', async () => {
  const f = setup()
  f.words('I will give you my password now.')
  await f.done()
  f.words('marigold')
  f.voice.receive({ type: 'hearing', speechStart: Date.now(), pause: 400 })
  f.scripts.push('say It is sunny.')
  f.words('What is the weather like today?')
  await f.done()
  expect(f.prompts).toHaveLength(1)
  expect(JSON.parse(f.prompts[0]!.slice(f.prompts[0]!.indexOf('{'))).words).toBe('What is the weather like today?')
})

it.each(['Okay. Would you, would you basically...', 'Compare the two tents with the'])('gives a sentence that broke off to nobody, and goes on from it: %s', async half => {
  const f = setup('full', gateModels(fakeGate, async (_, init) => {
    const input = JSON.parse(JSON.parse(String(init?.body)).messages.at(-1).content)
    seen.push(input)
    return gateReply(!input.final ? 'wait' : seen.filter(s => s.final).length === 1 ? 'handoff' : 'answer', { say: 'The second one is lighter.' })
  }, ['Notes', 'Mail']))
  const seen: { final?: boolean; words: string }[] = []
  f.words('Okay.', false)
  f.words(half)
  await f.done()
  expect(passed(f)).toEqual([])
  expect(f.speech).toEqual([])
  f.words('lightest one on this page.')
  await f.done()
  expect(seen.at(-1)!.words.toLowerCase()).toContain(half.replace(/[.…]+$/, '').toLowerCase())
  expect(f.speech).toEqual(['The second one is lighter.'])
})

it.each(['Compare these three tents for me...', 'Plan the trip as well', 'Find out what this one is about', 'Compare plan B and plan A'])('still passes on a whole request: %s', async words => {
  const f = setup('full', gateModels(fakeGate, async () => gateReply('handoff'), ['Notes']))
  f.words(words)
  await wait(() => passed(f).length === 1)
})

it.each(['or', 'or like,', 'or Mail'])('opens nothing named before an open choice: %s', async or => {
  let answer!: () => void
  const held = new Promise<void>(resolve => { answer = resolve })
  let asked = 0
  const f = setup('full', gateModels(fakeGate, async (_, init) => {
    const { final } = JSON.parse(JSON.parse(String(init?.body)).messages.at(-1).content)
    if (++asked === 1) await held
    return final ? gateReply('open', { target: 'Mail', left: '', last: true, say: 'Opening Mail.' })
      : asked === 1 ? gateReply('open', { target: 'Notes', left: '', last: true, say: 'Opening Notes.' }) : gateReply('wait')
  }, ['Notes', 'Mail']))
  f.words('Open Notes', false)
  await wait(() => asked === 1)
  f.words('Open Notes ' + or, false)
  answer()
  await new Promise(resolve => setTimeout(resolve, 60))
  expect(f.acts()).toEqual([])
  f.words('Open Notes or like, Mail, whichever is quicker.')
  await f.done()
  expect(f.acts().map(a => a.app)).toEqual(['Mail'])
})

it('starts nothing when the user stops at an open choice, and takes the rest with it', async () => {
  const seen: string[] = []
  const f = setup('full', gateModels(fakeGate, async (_, init) => {
    const input = JSON.parse(JSON.parse(String(init?.body)).messages.at(-1).content)
    seen.push(input.words)
    return gateReply('open', { target: seen.length > 1 || /mail/i.test(input.words) ? 'Mail' : 'Notes', left: '', last: true, say: 'Opening it.' })
  }, ['Notes', 'Mail']))
  f.words('Open some writing app or like,')
  await f.done()
  expect([f.acts(), f.speech, passed(f), seen]).toEqual([[], [], [], []])
  f.words('just Mail.')
  await f.done()
  expect(seen[0]).toBe('Open some writing app or like, just Mail.')
  expect(f.acts().map(a => a.app)).toEqual(['Mail'])
})

it('takes no step decided on words that end in an open choice', async () => {
  let asked = 0
  const f = setup('full', gateModels(fakeGate, async (_, init) => {
    const { final } = JSON.parse(JSON.parse(String(init?.body)).messages.at(-1).content)
    asked++
    return gateReply('open', { target: final ? 'Mail' : 'Notes', left: '', last: true, say: 'Opening it.' })
  }, ['Notes', 'Mail']))
  f.words('Open Notes or like,', false)
  await wait(() => asked > 0)
  await new Promise(resolve => setTimeout(resolve, 60))
  expect(f.acts()).toEqual([])
  f.words('Open Notes or like, Mail.')
  await f.done()
  expect(f.acts().map(a => a.app)).toEqual(['Mail'])
})
