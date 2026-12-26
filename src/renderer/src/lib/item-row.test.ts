import { describe, expect, it } from 'vitest'
import type { Chat, TimelineItem } from '../types'
import { sameItemRow, type ItemRowProps } from './item-row'

const chat = (o: Partial<Chat> = {}) => ({ id: 'c', running: true, brain: 'claude', timeline: [], ...o }) as unknown as Chat
const item = (kind: string, id = 'i') => ({ kind, id }) as unknown as TimelineItem
const row = (o: Partial<ItemRowProps> = {}): ItemRowProps => ({ item: item('text'), prev: undefined, isLast: false, live: false, chat: chat(), toolsOpen: false, latestPlan: false, reveal: false, ...o })

describe('sameItemRow', () => {
  it('a text row skips when only the chat object changed: the streaming case', () => {
    const it0 = item('text')
    expect(sameItemRow(row({ item: it0 }), row({ item: it0, chat: chat() }))).toBe(true)
  })
  it('a changed item always draws', () => {
    expect(sameItemRow(row({ item: item('text') }), row({ item: item('text') }))).toBe(false)
  })
  it.each([
    [{ isLast: true }],
    [{ live: true }],
    [{ toolsOpen: true }],
    [{ latestPlan: true }],
    [{ reveal: true }]
  ])('a changed flag draws: %j', (change) => {
    const it0 = item('text')
    expect(sameItemRow(row({ item: it0 }), row({ item: it0, ...change }))).toBe(false)
  })
  it('only the kind of the row before counts (it sets the gap)', () => {
    const it0 = item('text')
    expect(sameItemRow(row({ item: it0, prev: item('text', 'a') }), row({ item: it0, prev: item('text', 'b') }))).toBe(true)
    expect(sameItemRow(row({ item: it0, prev: item('text') }), row({ item: it0, prev: item('user') }))).toBe(false)
    expect(sameItemRow(row({ item: it0 }), row({ item: it0, prev: item('text') }))).toBe(false)
  })
  it('a tool row follows the chat only when running flips', () => {
    const it0 = item('tools')
    expect(sameItemRow(row({ item: it0 }), row({ item: it0, chat: chat() }))).toBe(true)
    expect(sameItemRow(row({ item: it0 }), row({ item: it0, chat: chat({ running: false }) }))).toBe(false)
  })
  it('an approval row follows the chat id and brain', () => {
    const it0 = item('approval')
    expect(sameItemRow(row({ item: it0 }), row({ item: it0, chat: chat() }))).toBe(true)
    expect(sameItemRow(row({ item: it0 }), row({ item: it0, chat: chat({ brain: 'deepseek' } as Partial<Chat>) }))).toBe(false)
  })
  it.each(['user', 'plan', 'automation', 'instructions', 'changes', 'some-future-kind'])('a %s row reads the whole chat, so it draws with it', (kind) => {
    const it0 = item(kind)
    const same = chat()
    expect(sameItemRow(row({ item: it0, chat: same }), row({ item: it0, chat: same }))).toBe(true)
    expect(sameItemRow(row({ item: it0 }), row({ item: it0, chat: chat() }))).toBe(false)
  })
})
