// @vitest-environment jsdom
// A password typed while a Live call is open: it reaches no brain, and the chat
// only ever holds a stand-in for it.
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { EngineEvent } from '@shared/engine'
import type { VoiceStatus } from '@shared/live-voice'
import { HIDDEN } from '@shared/private-line'
import { localFakeBackend, type ChatBackend } from '../lib/backend'
import { ControllerProvider, useController, type Controller } from './controller'
import { INITIAL_STATE } from './store'
import type { Chat } from '../types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const typed = vi.fn(async (_chat: string, _text: string): Promise<'hide' | 'say' | undefined> => undefined)
let status!: (s: VoiceStatus | null) => void
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  typed.mockReset().mockResolvedValue(undefined)
  Object.assign(window, { helm: { liveVoice: { typed, failed: async () => undefined, status: async () => null, onStatus: (fn: typeof status) => { status = fn; return () => undefined } } } })
  root = createRoot(document.body.appendChild(document.createElement('div')))
})
afterEach(() => {
  act(() => root.unmount())
  document.body.replaceChildren()
  Reflect.deleteProperty(window, 'helm')
})

const earlier: Chat['timeline'] = [{ kind: 'user', id: 'u0', text: 'Open my timetable' }]
async function mount(running: boolean, timeline = earlier, title = 'Timetable') {
  const reached: string[] = []
  let push!: (e: EngineEvent) => void
  const backend: ChatBackend = { ...localFakeBackend({ stepMs: 0 }), onEvent: fn => { push = fn; return () => undefined },
    start: async () => undefined as never, steer: async req => { reached.push(req.message.text); return true },
    send: async req => { reached.push(req.message.text) } }
  const chat: Chat = { id: 'c1', projectId: null, dir: '/work', title, brain: 'claude', model: 'sonnet', access: 'full',
    engine: { brain: 'claude', access: 'full', model: 'sonnet' }, timeline, running, needsYou: false, createdAt: 0, updatedAt: 0 }
  let ctl!: Controller
  const Grab = () => { ctl = useController(); return null }
  await act(async () => root.render(<ControllerProvider backend={backend} host={{}} initialState={{ ...INITIAL_STATE, chats: { c1: chat }, selectedChatId: 'c1' }}><Grab /></ControllerProvider>))
  await act(async () => status({ state: 'listening', chatId: 'c1', minutes: 0 }))
  return { reached, ctl: () => ctl, saved: () => JSON.stringify(ctl.state), emit: (e: EngineEvent) => act(async () => push(e)), wait: () => act(async () => new Promise(r => setTimeout(r, 30))) }
}

it.each([['send', false], ['steer', true], ['queueMessage', true]] as const)('%s keeps it from every brain and the chat', async (how, running) => {
  typed.mockResolvedValue('hide')
  const m = await mount(running)
  await act(async () => { void m.ctl()[how]('marigold') })
  await m.wait()
  expect(m.reached).toEqual([])
  expect(m.saved()).not.toContain('marigold')
  expect(m.ctl().state.chats.c1!.timeline).toMatchObject([...earlier, { kind: 'user', text: HIDDEN }])
})

it.each([['send', false], ['steer', true], ['queueMessage', true]] as const)('%s passes anything else on, judged once', async (how, running) => {
  const m = await mount(running)
  await act(async () => { void m.ctl()[how]('open spark7') })
  await m.wait()
  expect(typed).toHaveBeenCalledTimes(1)
  expect(how === 'queueMessage' ? m.saved() : m.reached.join()).toContain('open spark7')
})

it('asks nobody without a call, or on a call in another chat', async () => {
  const m = await mount(false)
  await act(async () => status({ state: 'listening', chatId: 'c2', minutes: 0 }))
  await act(async () => { void m.ctl().send('sunflower22') })
  await m.wait()
  expect(typed).not.toHaveBeenCalled()
  expect(m.reached.join()).toContain('sunflower22')
})

it('judges by itself when the call cannot answer', async () => {
  typed.mockRejectedValue(Error('gone'))
  const m = await mount(false)
  await act(async () => { void m.ctl().send('sunflower22') })
  await m.wait()
  expect(m.reached).toEqual([])
  expect(m.saved()).not.toContain('sunflower22')
})

it('takes the word before "that is my password" out of the chat, the answer and the title', async () => {
  const m = await mount(false, [{ kind: 'user', id: 'u1', text: 'marigold' }, { kind: 'text', id: 'a1', text: 'What does marigold refer to?', done: true }], 'marigold')
  await m.emit({ type: 'live-speech', chatId: 'c1', id: 'v1', text: 'That’s my', preview: true })
  await m.emit({ type: 'live-speech', chatId: 'c1', id: 'v1', text: 'That’s my password, sign in with it.', preview: false })
  expect(m.saved()).not.toContain('marigold')
  expect(m.ctl().state.chats.c1!.timeline[1]).toMatchObject({ text: `What does ${HIDDEN} refer to?` })
})
