// @vitest-environment jsdom
// Work handed over by voice, through the real controller. A follow-up can
// arrive while the chat is still starting, or be a cancellation of one job.
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { EngineEvent } from '@shared/engine'
import { localFakeBackend, type ChatBackend } from '../lib/backend'
import { ControllerProvider, useController, type Controller } from './controller'
import { INITIAL_STATE } from './store'
import type { Chat } from '../types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const running: Chat = { id: 'c1', projectId: null, dir: '/work', title: 'hi', brain: 'claude', model: 'sonnet', access: 'full',
  engine: { brain: 'claude', access: 'full', model: 'sonnet' }, timeline: [], running: true, needsYou: false, createdAt: 0, updatedAt: 0 }
const failed = vi.fn(async () => undefined)
let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  failed.mockClear()
  Object.assign(window, { helm: { liveVoice: { failed } } })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  Reflect.deleteProperty(window, 'helm')
})

async function mount(accept: () => boolean, initial = running) {
  const steers: string[] = []
  const sends: string[] = []
  const starts: { brain: string; model?: string }[] = []
  let push!: (e: EngineEvent) => void
  const base = localFakeBackend({ stepMs: 0 })
  const backend: ChatBackend = { ...base,
    onEvent: fn => { push = fn; return () => undefined },
    start: async req => { starts.push({ brain: req.brain, model: req.model }); return undefined as never },
    steer: async req => { steers.push(req.message.text); return accept() },
    send: async req => { sends.push(req.message.text) }
  }
  let ctl!: Controller
  const Grab = () => { ctl = useController(); return null }
  await act(async () => root.render(
    <ControllerProvider backend={backend} host={{}} initialState={{ ...INITIAL_STATE, chats: { c1: initial }, selectedChatId: 'c1' }}><Grab /></ControllerProvider>
  ))
  const voice = (id: string, text: string, drop?: string, extra = {}) => act(async () => {
    push({ type: 'live-speech', chatId: 'c1', id, text, turn: { completed: [], followup: true, plan: false, background: true, drop, ...extra } })
  })
  const settle = (ms: number) => act(async () => new Promise(r => setTimeout(r, ms)))
  return { steers, sends, starts, chat: () => ctl.state.chats.c1!, bubbles: () => ctl.state.chats.c1!.timeline.filter(i => i.kind === 'user').length, voice, settle, emit: (e: EngineEvent) => act(async () => push(e)) }
}

it('offers a second job again until the starting chat takes it', async () => {
  let ready = false
  const m = await mount(() => ready)
  await m.voice('two', 'Plan a ferry trip')
  await m.settle(50)
  expect(m.steers).toHaveLength(1)
  expect(failed).not.toHaveBeenCalled()
  ready = true
  await m.settle(400)
  expect(m.steers).toHaveLength(2)
  await m.settle(400)
  expect(m.steers).toHaveLength(2)
  expect(m.bubbles()).toBe(1)
  expect(failed).not.toHaveBeenCalled()
})

it('gives a second job its own turn if the first ended meanwhile', async () => {
  const m = await mount(() => false)
  await m.voice('two', 'Plan a ferry trip')
  await m.settle(50)
  await m.emit({ type: 'turn-done', chatId: 'c1', reason: 'complete' })
  await m.settle(500)
  expect(m.sends).toHaveLength(1)
  expect(m.sends[0]).toContain('Plan a ferry trip')
  expect(failed).not.toHaveBeenCalled()
})

it('stops offering a job the user took back', async () => {
  const m = await mount(() => false)
  await m.voice('two', 'Plan a ferry trip')
  await m.settle(50)
  await m.emit({ type: 'live-discard', chatId: 'c1', ids: ['two'] })
  await m.settle(700)
  expect(m.steers).toHaveLength(1)
  expect(failed).not.toHaveBeenCalled()
})

it('tells the running chat to drop only the cancelled job', async () => {
  const m = await mount(() => true)
  await m.voice('note', 'Forget the tents', 'Compare three tents')
  await m.settle(50)
  expect(m.steers[0]).toContain('cancelled this earlier request: "Compare three tents"')
  expect(m.steers[0]).toContain('Carry on with everything else')
  expect(m.steers[0]).not.toContain('Work on this request')
  expect(m.bubbles()).toBe(0)
})

it('never starts a turn only to cancel something', async () => {
  const m = await mount(() => true, { ...running, running: false })
  await m.voice('note', 'Forget the tents', 'Compare three tents')
  await m.settle(50)
  expect(m.steers).toHaveLength(0)
  expect(m.sends).toHaveLength(0)
  expect(failed).toHaveBeenCalledWith('c1', 'note')
})

it('gives a spoken request to the picked model with the call, the steps and the view', async () => {
  const idle: Chat = { ...running, running: false, engine: undefined, timeline: [
    { kind: 'user', id: 'a', text: 'Something for a climber, she is turning thirty.', by: 'live', liveSpeech: true, at: 0 },
    { kind: 'text', id: 'b', text: 'Happy to help with that.', done: true }
  ] }
  const m = await mount(() => false, idle)
  await m.voice('job', 'Find three that match', undefined, { followup: false, completed: ['Opened Safari'], reason: 'The box took no text.',
    view: { app: 'Safari', text: 'Gift ideas' } })
  await m.settle(100)
  expect(m.starts).toEqual([{ brain: 'claude', model: 'sonnet' }])
  expect(m.sends).toHaveLength(1)
  for (const part of ['turning thirty', 'Opened Safari', 'The box took no text.', 'In front now: Safari', 'Gift ideas'])
    expect(m.sends[0]).toContain(part)
  expect(m.sends[0]!.endsWith('Find three that match')).toBe(true)
  expect(m.chat().timeline.find(i => i.id === 'job')).toMatchObject({ titleModel: 'sonnet' })
})

it('keeps a spoken request for the next turn when the running model takes none', async () => {
  const m = await mount(() => false, { ...running, waiting: { since: 0, on: 'model' } as never })
  await m.voice('two', 'Plan a ferry trip')
  await m.settle(100)
  expect(m.steers).toHaveLength(0)
  expect(failed).not.toHaveBeenCalled()
  await m.emit({ type: 'turn-done', chatId: 'c1', reason: 'complete' })
  await m.settle(200)
  expect(m.sends).toHaveLength(1)
  expect(failed).not.toHaveBeenCalled()
})
