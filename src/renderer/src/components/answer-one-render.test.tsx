// @vitest-environment jsdom
/**
 * An answer showed, then showed AGAIN with another animation when it finished. One answer is one
 * render: the node that streamed is the node that stays, same text, no second enter animation.
 */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { localFakeBackend } from '../lib/backend'
import { applyEvent } from '../lib/timeline'
import { ControllerProvider, useController } from '../state/controller'
import { INITIAL_STATE } from '../state/store'
import type { EngineEvent } from '@shared/engine'
import type { Chat } from '../types'
import { ChatView } from './ChatView'
import { StreamStyle } from './Markdown'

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

const chat = (id: string): Chat => ({ id, projectId: null, dir: '/w', title: 'T', brain: 'claude', access: 'full', timeline: [{ kind: 'user', id: 'u1', at: 1, text: 'Check the page' }], running: true, needsYou: false, createdAt: 0, updatedAt: 0 })
let emit: (e: EngineEvent) => void = () => undefined
function View({ id, dots }: { id: string; dots: boolean }) {
  const ctl = useController()
  emit = (event) => ctl.dispatch({ type: 'chat/engine-event', event })
  const c = ctl.state.chats[id]!
  return dots ? <StreamStyle.Provider value="sentences"><ChatView chat={c} dotConversation /></StreamStyle.Provider> : <ChatView chat={c} />
}
const ANSWER = 'Sure. I checked the Visit page on a phone. The hours fit on one line now. Want the link?'

it.each([
  { type: 'activity', chatId: 'c1', activity: { kind: 'writing', tool: 'Write', file: '/w/dashboard.py', lines: 57 } },
  { type: 'tool-start', chatId: 'c1', id: 'write', kind: 'write', title: 'Wrote dashboard.py', code: { file: 'dashboard.py', adds: 57, dels: 0 } }
] satisfies EngineEvent[])('shows only the filename in the Code writing caption ($type)', async (event) => {
  const id = 'c1'
  const writingChat = applyEvent(chat(id), event)
  await act(async () => root.render(
    <ControllerProvider backend={localFakeBackend()} host={{}} initialState={{ ...INITIAL_STATE, chats: { [id]: writingChat }, selectedChatId: id }}>
      <View id={id} dots={false} />
    </ControllerProvider>
  ))
  expect(host.querySelector('[data-live-step] [data-activity-text]')?.textContent).toBe('Writing dashboard.py')
})

it('keeps one Code activity line after the visible text throughout a mixed turn', async () => {
  const id = 'c1'
  await act(async () => root.render(
    <ControllerProvider backend={localFakeBackend()} host={{}} initialState={{ ...INITIAL_STATE, chats: { [id]: chat(id) }, selectedChatId: id }}>
      <View id={id} dots={false} />
    </ControllerProvider>
  ))
  const line = host.querySelector('[data-activity-line][data-live-step]')
  expect(line).not.toBeNull()
  const send = async (event: EngineEvent) => act(async () => emit(event))
  const expectTail = (messageId: string) => {
    const text = host.querySelector(`[data-answer-text][data-item-id="${messageId}"]`)!
    expect(text.nextElementSibling?.hasAttribute('data-reply-slot')).not.toBe(true)
    expect(host.querySelectorAll('[data-activity-line][data-live-step]')).toHaveLength(1)
    expect(host.querySelector('[data-activity-line][data-live-step]')).toBe(line)
    expect(text.compareDocumentPosition(line!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  }
  await send({ type: 'text-delta', chatId: id, messageId: 'note', text: 'I found the relevant file.' })
  expectTail('note')
  await send({ type: 'message-done', chatId: id, messageId: 'note', text: 'I found the relevant file.' })
  await send({ type: 'activity', chatId: id, activity: { kind: 'thinking', open: true } })
  expectTail('note')
  await send({ type: 'tool-start', chatId: id, id: 'read', kind: 'read', title: 'Read the file' })
  expectTail('note')
  await send({ type: 'tool-end', chatId: id, id: 'read', ok: true })
  await send({ type: 'text-delta', chatId: id, messageId: 'answer', text: 'The file looks good.' })
  expectTail('answer')
  expect(host.querySelector('[data-answer-text][data-item-id="note"]')).not.toBeNull()
  await send({ type: 'message-done', chatId: id, messageId: 'answer', text: 'The file looks good.' })
  await send({ type: 'activity', chatId: id, activity: { kind: 'thinking', open: true } })
  expectTail('answer')
  await send({ type: 'text-delta', chatId: id, messageId: 'final', text: 'The check is complete.' })
  expectTail('final')
  expect(host.querySelector('[data-answer-text][data-item-id="answer"]')).not.toBeNull()
  await send({ type: 'turn-done', chatId: id, reason: 'complete' })
  expect(host.querySelector('[data-activity-line][data-live-step]')).toBeNull()
  expect(host.querySelector('[data-worked-toggle]')).not.toBeNull()
})

for (const dots of [false, true]) {
  describe(dots ? 'a dot chat' : 'a Code chat', () => {
    it('the answer that streamed is the answer that stays: same node, same text, no second animation', async () => {
      const id = dots ? 'dot_jeff' : 'c1'
      await act(async () => root.render(
        <ControllerProvider backend={localFakeBackend({ stepMs: 0 })} host={{}} initialState={{ ...INITIAL_STATE, chats: { [id]: chat(id) }, selectedChatId: id }}>
          <View id={id} dots={dots} />
        </ControllerProvider>
      ))
      for (let i = 0; i < ANSWER.length; i += 6) await act(async () => emit({ type: 'text-delta', chatId: id, messageId: 'm1', text: ANSWER.slice(i, i + 6) }))
      const md = () => host.querySelector('[data-item-id="m1"] .md')
      const before = md()
      expect(before).not.toBeNull()
      const textBefore = before!.textContent
      await act(async () => emit({ type: 'message-done', chatId: id, messageId: 'm1', text: ANSWER }))
      await act(async () => emit({ type: 'turn-done', chatId: id, reason: 'complete' }))
      await act(async () => new Promise((r) => setTimeout(r, 50)))
      const after = md()
      expect(after, 'the finished answer is the same DOM node that streamed').toBe(before)
      expect(after!.textContent).toBe(dots ? ANSWER : textBefore + after!.textContent!.slice(textBefore!.length))
      // No enter animation starts again on the finished answer.
      const row = host.querySelector('[data-item-id="m1"]')!
      expect(row.closest('.fade-in, .fade-up'), 'no enter animation on the row or its wrapper').toBeNull()
    })
  })
}

it('shows a verified chat title under the answer and opens that exact passage', async () => {
  const source = { ...chat('ZZ-TEST-old'), title: 'ZZ-TEST Orchard', running: false }
  const id = 'ZZ-TEST-new'
  const text = 'Friday. [[chat:123456abcdef]]'
  const before = applyEvent(chat(id), { type: 'text-delta', chatId: id, messageId: 'answer', text })
  expect(before.timeline.at(-1)).toMatchObject({ text: 'Friday.' })
  const reply = applyEvent(before, {
    type: 'message-done', chatId: id, messageId: 'answer', text,
    chatSources: [{ chatId: source.id, itemId: 'u1' }]
  })
  function Current() {
    const ctl = useController()
    return <><View id={id} dots={false} /><output>{ctl.state.selectedChatId}/{ctl.ui.passage?.itemId}</output></>
  }
  await act(async () => root.render(
    <ControllerProvider backend={localFakeBackend()} host={{}} initialState={{ ...INITIAL_STATE,
      chats: { [id]: { ...reply, running: false }, [source.id]: source }, selectedChatId: id }}>
      <Current />
    </ControllerProvider>
  ))
  const button = host.querySelector<HTMLButtonElement>('[data-chat-source]')!
  expect(button.textContent).toBe(source.title)
  expect(host.textContent).not.toContain('123456abcdef')
  await act(async () => button.click())
  expect(host.querySelector('output')!.textContent).toBe(source.id + '/u1')
})
