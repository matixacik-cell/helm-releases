// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { MemoryApi, MemoryChat } from '@shared/memory'
import { localFakeBackend } from '../../lib/backend'
import { ControllerProvider, useController, type Controller } from '../../state/controller'
import { INITIAL_STATE } from '../../state/store'
import { ChatMemory } from './ChatParts'
import { ChatView } from '../../components/ChatView'
import type { Chat } from '../../types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
for (const k of ['ResizeObserver', 'IntersectionObserver'] as const)
  (globalThis as Record<string, unknown>)[k] ??= class { observe() {} unobserve() {} disconnect() {} takeRecords() { return [] } }
window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as never
Element.prototype.scrollTo ??= function () {}

it('handles “remember that” locally, with no draft in the transcript or model turn', async () => {
  const box = document.createElement('div')
  const root = createRoot(box)
  const backend = localFakeBackend({ stepMs: 0 })
  const send = vi.spyOn(backend, 'send')
  let ctl!: Controller
  let proposal: MemoryChat['proposal']
  let listener: (() => void) | undefined
  const actions: string[] = []
  const memory: MemoryApi = {
    list: async () => ({ notes: [], enabled: true, folder: 'ZZ-TEST', skipped: 0 }),
    chat: async () => ({ global: true, enabled: true, given: [], proposal }),
    act: async action => {
      actions.push(action.kind)
      proposal = action.kind === 'offer' ? { key: 'ZZ-TEST', text: action.text, why: '' } : undefined
      listener?.()
    },
    onChange: fn => { listener = fn; return () => { listener = undefined } }
  }
  function View() {
    ctl = useController()
    return ctl.selectedChat ? <ChatMemory chat={ctl.selectedChat.id} /> : null
  }
  const old = window.helm
  Object.defineProperty(window, 'helm', { value: { ...old, memory }, configurable: true })
  try {
    await act(async () => root.render(<ControllerProvider backend={backend} host={{}} initialState={INITIAL_STATE}><View /></ControllerProvider>))
    for (const choice of ['No', 'Save']) {
      await act(async () => ctl.send('Remember that ZZ-TEST uses short replies.'))
      expect(box.textContent).toContain('Remember this?')
      expect(ctl.selectedChat?.timeline).toEqual([])
      const button = [...box.querySelectorAll('button')].find(el => el.textContent === choice)!
      await act(async () => button.click())
      expect(box.textContent).not.toContain('Remember this?')
    }
    expect(send).not.toHaveBeenCalled()
    expect(actions).toEqual(['offer', 'dismiss', 'offer', 'save'])
  } finally {
    act(() => root.unmount())
    Object.defineProperty(window, 'helm', { value: old, configurable: true })
  }
})

it('asks for the notes when the AI starts fresh: a new chat and after /clear, not on every message', async () => {
  const box = document.createElement('div')
  const root = createRoot(box)
  const backend = localFakeBackend({ stepMs: 0 })
  const send = vi.spyOn(backend, 'send')
  let ctl!: Controller
  function View() { ctl = useController(); return null }
  const say = async (text: string) => {
    await act(async () => ctl.send(text))
    await vi.waitFor(async () => { await act(async () => {}); expect(ctl.selectedChat?.running).toBeFalsy() })
  }
  try {
    await act(async () => root.render(<ControllerProvider backend={backend} host={{}} initialState={INITIAL_STATE}><View /></ControllerProvider>))
    await say('ZZ-TEST one')
    await say('ZZ-TEST two')
    await act(async () => { await ctl.clearChat(ctl.selectedChat!.id) })
    await say('ZZ-TEST three')
    expect(send.mock.calls.map(([req]) => req.memory)).toEqual(['first', 'continue', 'first'])
  } finally { act(() => root.unmount()) }
})

it('one Memory chip over the chat box, also after the notes arrive', async () => {
  const box = document.createElement('div')
  const root = createRoot(box)
  let data: MemoryChat = { global: true, enabled: true, given: [] }
  let listener: (() => void) | undefined
  const memory: MemoryApi = {
    list: async () => ({ notes: [], enabled: true, folder: 'ZZ-TEST', skipped: 0 }),
    chat: async () => data,
    act: async () => {},
    onChange: fn => { listener = fn; return () => { listener = undefined } }
  }
  const c1: Chat = { id: 'c1', projectId: null, dir: '/w', title: 'ZZ-TEST', brain: 'claude', access: 'full', timeline: [], running: false, needsYou: false, createdAt: 0, updatedAt: 0 }
  function View() { return <ChatView chat={useController().state.chats.c1!} /> }
  const old = window.helm
  Object.defineProperty(window, 'helm', { value: { ...old, memory }, configurable: true })
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    await act(async () => root.render(<ControllerProvider backend={localFakeBackend({ stepMs: 0 })} host={{}} initialState={{ ...INITIAL_STATE, chats: { c1 }, selectedChatId: 'c1' }}><View /></ControllerProvider>))
    data = { ...data, given: [{ id: 'n1', title: 'ZZ-TEST writing', titleOnly: false }] }
    await act(async () => listener?.())
    expect(box.querySelectorAll('[data-memory-chip]')).toHaveLength(1)
    // Sharing a key with the chat box drew it twice.
    expect(errors.mock.calls.filter(c => String(c[0]).includes('same key'))).toEqual([])
  } finally {
    act(() => root.unmount())
    errors.mockRestore()
    Object.defineProperty(window, 'helm', { value: old, configurable: true })
  }
})
