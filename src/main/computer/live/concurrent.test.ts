import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EngineEvent } from '@shared/engine'
import { FakeComputer } from '../../../../scripts/lib/fake-computer.mjs'
import { GATE_MODEL_ID } from '@shared/providers'
import { InProcessHelper } from '../helper'
import { ComputerService } from '../service'
import { Conversation } from './conversation'
import { gateModels } from './model'
import { gateReply } from './model-fixture'
import { SpeechTargets } from './spoken-target'

const cleanup: (() => void)[] = []
afterEach(() => { for (const close of cleanup.splice(0).reverse()) close() })
const eventually = (ready: () => boolean) => vi.waitFor(() => expect(ready()).toBe(true), { interval: 5, timeout: 1800 })
const oldRequest = 'Compare the two documents and check the sources.'
const chatId = 'live'

function setup(answer: (state: { words: string; jobs?: { lastStep?: string }[]; jobsGuide?: string }) => Response,
  add?: (mac: FakeComputer) => void, shotsDir = '', access: 'ask' | 'full' = 'full') {
  const mac = new FakeComputer({ live: true })
  add?.(mac)
  const speech: string[] = []
  const events: EngineEvent[] = []
  const cancel = vi.fn()
  const emit = (event: EngineEvent) => events.push(event)
  const service = new ComputerService({
    helper: new InProcessHelper(mac), enabled: () => true, unavailable: () => null, accessOf: () => access,
    shotsDir, self: { pid: 9999, bundleIds: [] }, emit
  })
  const names = mac.apps.map(a => a.name)
  const voice = new Conversation(service, chatId, access, {
    say: text => speech.push(text), quiet() {}, emit, activity() {}
  }, { names, browser: 'Google Chrome' }, {
    working: () => false, cancel, connected: () => true,
    models: () => gateModels({ model: GATE_MODEL_ID, baseUrl: 'https://gate.invalid', key: 'stub' }, async (_, options) => {
      const state = JSON.parse(JSON.parse(String(options?.body)).messages.at(-1).content)
      return state.words === oldRequest ? gateReply('handoff') : state.words ? answer(state) : gateReply('wait')
    }, names)
  })
  cleanup.push(() => { voice.dispose(); service.stopAll() })
  const words = (text: string) => voice.receive({ type: 'words', role: 'user', text, final: true })
  const jobs = () => events.flatMap(e => e.type === 'live-speech' && e.turn ? [e] : [])
  const start = async () => {
    words(oldRequest)
    await eventually(() => jobs().length === 1)
    voice.modelStarted(jobs()[0]!.id)
    voice.modelEvent({ chatId, type: 'tool-start', id: 'step', kind: 'computer', tool: 'computer', title: 'Reading the first document' })
  }
  const act = (app: string | undefined, ...actions: unknown[]) => service.run(chatId, 'claude', { action: 'act', app, actions })
  const actions = () => mac.log.filter(e => e.do)
  const pauseKey = async (app: string) => {
    let entered!: () => void, release!: () => void
    const started = new Promise<void>(resolve => { entered = resolve })
    const held = new Promise<void>(resolve => { release = resolve })
    cleanup.push(release)
    const handle = mac.handle.bind(mac)
    mac.handle = async (req, gen) => {
      if (req.cmd === 'act' && Array.isArray(req.actions) && req.actions.some(a => a.keys === 'cmd+f')) {
        entered()
        await held
      }
      return handle(req, gen)
    }
    const work = act(app, { do: 'key', keys: 'cmd+f' })
    await started
    return { release, work }
  }
  return { mac, voice, words, jobs, start, act, actions, pauseKey, cancel, service, speech, events }
}

it.each([
  ['Google Chrome', 'Notes'], ['Safari', 'Mail'], ['Mail', 'TextEdit'],
  ['TextEdit', 'Safari'], ['Notes', 'Google Chrome'], ['Google Chrome', 'Finder']
])('keeps the selected model in %s while Live independently opens %s', async (first, next) => {
  const f = setup(() => gateReply('open', { target: next, left: '', last: true }))
  f.mac.front = f.mac.apps.find(a => a.name === first)!
  await f.start()
  const held = await f.pauseKey(first)
  f.words('In the meantime, open ' + next + '.')
  await new Promise(resolve => setTimeout(resolve, 50))
  expect(f.actions()).toEqual([])
  held.release()
  expect((await held.work).isError).toBe(false)
  await eventually(() => f.mac.front.name === next)
  expect(f.actions().map(({ app, do: action }) => [app, action])).toEqual([[first, 'key'], [next, 'open_app']])
  expect(f.jobs()).toHaveLength(1)
  expect(f.cancel).not.toHaveBeenCalled()
  expect((await f.act(undefined, { do: 'key', keys: 'space' })).isError).toBe(true)
  expect((await f.act(first, { do: 'key', keys: 'space' })).isError).toBe(true)
  expect(f.actions()).toHaveLength(2)
  expect((await f.act(first, { do: 'focus_app', app: first })).isError).toBe(false)
  const view = await f.service.run(chatId, 'claude', { action: 'tree', app: first })
  expect(view.isError).toBe(false)
  expect((await f.act(first, { do: 'key', keys: 'space' })).isError).toBe(false)
  expect(f.actions().at(-1)).toMatchObject({ app: first, do: 'key' })
})

it.each(['Are you there?', 'Hello.', 'What are you doing?', 'Any progress yet?'])(
  'answers "%s" before the background computer step finishes', async words => {
    const f = setup(state => {
      expect(state.jobs?.[0]?.lastStep).toBe('Reading the first document')
      expect(state.jobsGuide).toContain('check that you are listening')
      return gateReply('answer', { say: 'I’m here. I’m still reading the first document.' })
    })
    await f.start()
    const held = await f.pauseKey(f.mac.front.name)
    const at = Date.now()
    f.words(words)
    await eventually(() => f.speech.some(line => line.includes('still reading')))
    expect(Date.now() - at).toBeLessThan(1000)
    expect(f.actions()).toEqual([])
    expect(f.jobs()).toHaveLength(1)
    expect(f.cancel).not.toHaveBeenCalled()
    held.release()
    expect((await held.work).isError).toBe(false)
  })

it('finishes a confirmed draft in another app while the selected model works', async () => {
  const prompt = 'How do I repot basil? What soil should I use?'
  const decisions = [
    () => gateReply('open', { target: 'Workbench', left: 'start a new chat and draft both questions' }),
    () => gateReply('click', { target: 'e811', left: 'draft both questions' }),
    () => gateReply('enterText', { field: 'e812', text: prompt, search: false, left: '' }),
    () => gateReply('handoff')
  ]
  const reply = vi.fn(() => decisions.shift()!())
  const f = setup(reply, mac => {
    const app = mac.apps.find(a => a.name === 'Mail')!
    app.name = 'Workbench'
    app.bundleId = 'app.workbench.example'
    app.root.children = [
      { id: 'e811', role: 'AXButton', label: 'New chat' },
      { id: 'e812', role: 'AXTextArea', label: 'Message', value: '', focused: true }
    ]
  })
  await f.start()
  f.words('While you work, open Workbench, start a new chat and draft two questions about repotting basil and which soil to use.')
  await eventually(() => f.actions().some(a => a.do === 'type'))
  await new Promise(resolve => setTimeout(resolve, 50))
  expect(f.actions().map(a => a.do)).toEqual(['open_app', 'click', 'type'])
  expect(f.actions().at(-1)).toMatchObject({ app: 'Workbench', text: prompt })
  expect(f.jobs()).toHaveLength(1)
  expect(reply).toHaveBeenCalledTimes(3)
})

it('lets a new desktop step proceed while a background send waits for approval', async () => {
  const f = setup(() => gateReply('wait'), undefined, '', 'ask')
  const mail = f.mac.apps.find(a => a.name === 'Mail')!
  const send = mail.root.children!.find(row => row.label === 'Send')!
  f.mac.front = mail
  await f.start()
  const waiting = f.act('Mail', { do: 'click', id: send.id })
  const card = () => f.events.find(e => e.type === 'approval-request')
  await eventually(() => !!card())
  const result = await f.service.runVoice(chatId, 'Open Notes', undefined, {
    access: 'full', final: true, history: '', target: {}, targets: new SpeechTargets({ names: ['Notes'] }),
    fast: { async *stream() { throw Error('The listener owns this request') } },
    event() {}, card() {}, answered() {},
    async listen(host) {
      const state = await host.read('Notes')
      return host.act({ do: 'open_app', app: 'Notes' }, state, () => undefined)
    }
  }, () => true)
  expect(result.isError).toBe(false)
  expect(f.mac.front.name).toBe('Notes')
  f.service.respond(card()!.requestId, true)
  expect((await waiting).isError).toBe(true)
  expect(f.actions().map(a => a.do)).toEqual(['open_app'])
})

it('asks for a missing detail on an independent request without handing it to the running job', async () => {
  const f = setup(() => gateReply('clarify', { independent: true, say: 'Which folder should I use?' }))
  await f.start()
  f.words('While you work, use the other folder for a new note.')
  await eventually(() => f.speech.includes('Which folder should I use?'))
  expect(f.jobs()).toHaveLength(1)
  expect(f.cancel).not.toHaveBeenCalled()
})

it('can resume a picture-only terminal after an independent app switch', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'helm-voice-photo-'))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  const f = setup(() => gateReply('open', { target: 'Notes', left: '', last: true }), mac => {
    const app = mac.apps.find(a => a.name === 'Mail')!
    app.name = 'Terminal'
    app.bundleId = 'com.apple.Terminal'
    app.root.children = []
    mac.front = app
  }, dir)
  await f.start()
  f.words('In the meantime, open Notes.')
  await eventually(() => f.mac.front.name === 'Notes')
  expect((await f.act('Terminal', { do: 'focus_app', app: 'Terminal' })).isError).toBe(false)
  const photo = await f.service.run(chatId, 'claude', { action: 'shot', app: 'Terminal' })
  expect(photo.image).toBeTruthy()
  expect((await f.act('Terminal', { do: 'key', keys: 'space' })).isError).toBe(false)
  expect(f.actions().at(-1)).toMatchObject({ app: 'Terminal', do: 'key' })
})

it('takes the next desktop slot before an already queued chat-model step', async () => {
  const f = setup(() => gateReply('wait'))
  await f.start()
  const front = f.mac.front.name
  const held = await f.pauseKey(front)
  const queued = f.act(front, { do: 'key', keys: 'space' })
  const live = f.service.runVoice(chatId, 'Open Notes', undefined, {
    access: 'full', final: true, history: '', target: {}, targets: new SpeechTargets({ names: ['Notes'] }),
    fast: { async *stream() { throw Error('The listener owns this request') } },
    event() {}, card() {}, answered() {},
    async listen(host) {
      const state = await host.read('Notes')
      return host.act({ do: 'open_app', app: 'Notes' }, state, () => undefined)
    }
  }, () => true)
  held.release()
  expect((await held.work).isError).toBe(false)
  expect((await live).isError).toBe(false)
  expect((await queued).text).toContain('Read your target app again')
  expect(f.actions().map(({ app, do: action }) => [app, action])).toEqual([[front, 'key'], ['Notes', 'open_app']])
})
