import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EngineEvent } from '@shared/engine'
import { ChatEventBatcher, CHAT_EVENT_FLUSH_MS } from './chat-event-batcher'

const delta = (chatId: string, messageId: string, text: string): EngineEvent => ({ type: 'text-delta', chatId, messageId, text })
const done = (chatId: string, messageId: string, text: string): EngineEvent => ({ type: 'message-done', chatId, messageId, text })

describe('ChatEventBatcher', () => {
  let sent: EngineEvent[][]
  let b: ChatEventBatcher
  beforeEach(() => {
    vi.useFakeTimers()
    sent = []
    b = new ChatEventBatcher((events) => sent.push(events))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('a burst of deltas is one message, one frame later', () => {
    for (const t of ['a', 'b', 'c']) b.push(delta('c1', 'm1', t))
    expect(sent).toEqual([])
    vi.advanceTimersByTime(CHAT_EVENT_FLUSH_MS)
    expect(sent).toEqual([[delta('c1', 'm1', 'abc')]])
  })
  it('the frame is counted from the first event, so a long stream still flows', () => {
    b.push(delta('c1', 'm1', 'a'))
    vi.advanceTimersByTime(CHAT_EVENT_FLUSH_MS - 1)
    b.push(delta('c1', 'm1', 'b'))
    vi.advanceTimersByTime(1)
    expect(sent).toEqual([[delta('c1', 'm1', 'ab')]])
  })
  it('nothing crosses another event: order inside a chat is kept', () => {
    b.push(delta('c1', 'm1', 'a'))
    b.push(done('c1', 'm1', 'a'))
    b.push(delta('c1', 'm2', 'b'))
    b.push(delta('c1', 'm2', 'c'))
    b.flush()
    expect(sent).toEqual([[delta('c1', 'm1', 'a'), done('c1', 'm1', 'a'), delta('c1', 'm2', 'bc')]])
  })
  it('chats interleave without mixing their text', () => {
    b.push(delta('c1', 'm1', 'a'))
    b.push(delta('c2', 'x', '1'))
    b.push(delta('c1', 'm1', 'b'))
    b.push(delta('c2', 'x', '2'))
    b.flush()
    expect(sent).toEqual([[delta('c1', 'm1', 'ab'), delta('c2', 'x', '12')]])
  })
  it('different messages are not merged', () => {
    b.push(delta('c1', 'm1', 'a'))
    b.push(delta('c1', 'm2', 'b'))
    b.flush()
    expect(sent[0]).toHaveLength(2)
  })
  it('flush sends at once, once; an empty flush sends nothing; batching restarts after', () => {
    b.push(delta('c1', 'm1', 'a'))
    b.flush()
    b.flush()
    vi.advanceTimersByTime(100)
    expect(sent).toHaveLength(1)
    b.push(delta('c1', 'm1', 'b'))
    vi.advanceTimersByTime(CHAT_EVENT_FLUSH_MS)
    expect(sent[1]).toEqual([delta('c1', 'm1', 'b')])
  })
})
