import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EngineEvent } from '@shared/engine'
import { streamEvents } from './stream-events'

const delta = (text: string, chatId = 'c', messageId = 'm'): EngineEvent => ({ type: 'text-delta', chatId, messageId, text })

function capture() {
  vi.useFakeTimers()
  const events: EngineEvent[] = []
  return { ...streamEvents((event) => events.push(event)), events }
}

afterEach(() => vi.useRealTimers())

describe('engine text updates', () => {
  it('shows the first text immediately and combines later deltas without modifying the inputs', () => {
    const stream = capture()
    stream.push(delta('Working.'))
    const firstBuffered = delta(' First ')
    stream.push(firstBuffered)
    stream.push(delta('part.'))
    expect(stream.events).toEqual([delta('Working.')])
    vi.advanceTimersByTime(32)
    expect(stream.events).toEqual([delta('Working.'), delta(' First part.')])
    expect(firstBuffered).toEqual(delta(' First '))
  })

  it('preserves order at a new message or a terminal event', () => {
    const stream = capture()
    const done = { type: 'turn-done', chatId: 'c', reason: 'complete' } as const
    stream.push(delta('The '))
    stream.push(delta('answer.'))
    stream.push(delta('Another chat.', 'other'))
    stream.push(delta(' A second chat delta.', 'other'))
    stream.push(done)
    vi.advanceTimersByTime(32)
    expect(stream.events).toEqual([delta('The '), delta('answer.'), delta('Another chat.', 'other'), delta(' A second chat delta.', 'other'), done])
  })
})
