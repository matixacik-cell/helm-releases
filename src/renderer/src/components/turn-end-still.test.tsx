// @vitest-environment jsdom
/**
 * At the end of a Code turn the answer jumped 79.5 px. Part of it: the reply row (Copy, Branch)
 * arrived under the answer with the view pinned to the bottom. Its exact space is now held (invisible) while the
 * answer is written, and the real row takes that space when the turn ends.
 */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { localFakeBackend } from '../lib/backend'
import { ControllerProvider, useController } from '../state/controller'
import { INITIAL_STATE } from '../state/store'
import type { EngineEvent } from '@shared/engine'
import type { Chat, ToolStep } from '../types'
import { ChatView } from './ChatView'
import { ToolGroup } from './ToolGroup'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
for (const k of ['ResizeObserver', 'IntersectionObserver'] as const)
  (globalThis as Record<string, unknown>)[k] ??= class { observe() {} unobserve() {} disconnect() {} takeRecords() { return [] } }
window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as never
Element.prototype.scrollTo ??= function () {}

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

let emit: (e: EngineEvent) => void = () => undefined
function View() {
  const ctl = useController()
  emit = (event) => ctl.dispatch({ type: 'chat/engine-event', event })
  return <ChatView chat={ctl.state.chats.c1!} />
}

it('the reply row’s space is held under the answer while it is written, then the real row takes it', async () => {
  const chat: Chat = { id: 'c1', projectId: null, dir: '/w', title: 'T', brain: 'claude', access: 'full', timeline: [{ kind: 'user', id: 'u1', at: 1, text: 'Hi' }], running: true, needsYou: false, createdAt: 0, updatedAt: 0 }
  await act(async () => root.render(
    <ControllerProvider backend={localFakeBackend({ stepMs: 0 })} host={{}} initialState={{ ...INITIAL_STATE, chats: { c1: chat }, selectedChatId: 'c1' }}>
      <View />
    </ControllerProvider>
  ))
  await act(async () => emit({ type: 'text-delta', chatId: 'c1', messageId: 'm1', text: 'Sure. The page fits on a phone now.' }))
  // One slot, under the answer and under the live activity line between them.
  const slots = host.querySelectorAll('[data-reply-slot]')
  expect(slots, 'held while writing').toHaveLength(1)
  expect(slots[0]!.getAttribute('aria-hidden')).toBe('true')
  for (const above of ['[data-item-id="m1"]', '[data-activity-line]']) {
    expect(host.querySelector(above)!.compareDocumentPosition(slots[0]!) & Node.DOCUMENT_POSITION_FOLLOWING, `under ${above}`).toBeTruthy()
  }
  await act(async () => emit({ type: 'message-done', chatId: 'c1', messageId: 'm1', text: 'Sure. The page fits on a phone now.' }))
  await act(async () => emit({ type: 'turn-done', chatId: 'c1', reason: 'complete' }))
  expect(host.querySelector('[data-reply-slot]'), 'the real row took its place').toBeNull()
})

it('the end of a turn moves none of its text: everything new comes under it', async () => {
  const chat: Chat = { id: 'c1', projectId: null, dir: '/w', title: 'T', brain: 'claude', access: 'full', timeline: [{ kind: 'user', id: 'u1', at: 1, text: 'Hi' }], running: true, needsYou: false, createdAt: 0, updatedAt: 0 }
  const draw = () => root.render(
    <ControllerProvider backend={localFakeBackend({ stepMs: 0 })} host={{}} initialState={{ ...INITIAL_STATE, chats: { c1: chat }, selectedChatId: 'c1' }}>
      <View />
    </ControllerProvider>
  )
  await act(async () => draw())
  const send = (event: EngineEvent) => act(async () => emit(event))
  await send({ type: 'text-delta', chatId: 'c1', messageId: 'note', text: 'I look at the page first. ' })
  await send({ type: 'message-done', chatId: 'c1', messageId: 'note', text: 'I look at the page first.' })
  await send({ type: 'tool-start', chatId: 'c1', id: 't1', kind: 'read', title: 'Read hours.html' })
  await send({ type: 'tool-end', chatId: 'c1', id: 't1', ok: true })
  await send({ type: 'text-delta', chatId: 'c1', messageId: 'm1', text: 'The hours fit now. ' })
  await send({ type: 'message-done', chatId: 'c1', messageId: 'm1', text: 'The hours fit now.' })
  /** Everything in the list down to the end of the answer. */
  const above = () => {
    const rows = [...host.querySelectorAll('[data-chat-list] > [data-row]')]
    return rows.slice(0, rows.findIndex((r) => r.getAttribute('data-row') === 'm1') + 1)
  }
  const before = above()
  expect(before.map((r) => r.getAttribute('data-row'))).toContain('note')
  await send({ type: 'turn-done', chatId: 'c1', reason: 'complete' })
  expect(above(), 'the same rows, in the same order').toEqual(before)
  const answer = host.querySelector('[data-item-id="m1"]')!
  expect(answer.compareDocumentPosition(host.querySelector('[data-worked]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(host.querySelector('[data-item-id="note"]')).not.toBeNull()

  // Opened again later, the chat is in its usual shape: the note is folded, "Worked for" is above the answer.
  act(() => root.unmount())
  root = createRoot(host)
  const saved: Chat = {
    ...chat, running: false, timeline: [
      ...chat.timeline, { kind: 'text', id: 'note', text: 'I look at the page first.', done: true },
      { kind: 'text', id: 'm1', text: 'The hours fit now.', done: true }, { kind: 'worked', id: 'w1', ms: 3000 }
    ]
  }
  await act(async () => root.render(
    <ControllerProvider backend={localFakeBackend({ stepMs: 0 })} host={{}} initialState={{ ...INITIAL_STATE, chats: { c1: saved }, selectedChatId: 'c1' }}>
      <View />
    </ControllerProvider>
  ))
  expect([...host.querySelectorAll('[data-chat-list] > [data-row]')].map((r) => r.getAttribute('data-row'))).toEqual(['u1', 'w1', 'm1'])
})

it('Classic: the steps above an answer stay as they are when the turn ends; a chat opened later has them folded', async () => {
  const steps: ToolStep[] = [{ id: 't1', kind: 'read', title: 'Read hours.html', status: 'ok' }, { id: 't2', kind: 'read', title: 'Read map.html', status: 'ok' }]
  const group = (live: boolean) => act(async () => root.render(<ToolGroup steps={steps} isLast={false} chatRunning={live} live={live} />))
  await group(true)
  const during = host.innerHTML
  await group(false)
  expect(host.innerHTML).toBe(during)
  await act(async () => root.render(<></>))
  await group(false)
  expect(host.querySelector('[data-tool-group="done"] button[aria-expanded="false"]')).not.toBeNull()
})
