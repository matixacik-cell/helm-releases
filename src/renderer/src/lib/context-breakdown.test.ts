import { describe, expect, it } from 'vitest'
import { contextBreakdown, compressState, measureFixed, liveItems, REF, SKILL_TOKENS, IMAGE_TOKENS, MIN_COMPRESS_TOKENS, PI_KEEP_RECENT_TOKENS } from './context-breakdown'
import { applyEvent } from './timeline'
import type { Chat, TimelineItem } from '../types'

const user = (text: string, extra: Partial<Extract<TimelineItem, { kind: 'user' }>> = {}): TimelineItem => ({ kind: 'user', id: `u${text.length}`, text, ...extra })
const say = (text: string): TimelineItem => ({ kind: 'text', id: `t${text.length}`, text, done: true })

function chat(p: Partial<Chat> = {}): Chat {
  return { id: 'c1', projectId: null, title: 't', brain: 'claude', access: 'full', timeline: [], running: false, needsYou: false, sessionId: 's1', createdAt: 0, updatedAt: 0, ...p }
}
const row = (b: ReturnType<typeof contextBreakdown>, key: string) => b.rows.find((r) => r.key === key)!

describe('context breakdown', () => {
  it('rows add up to exactly what the engine reported', () => {
    const c = chat({ usage: { usedTokens: 30_000, limitTokens: 200_000, fixed: 13_000, fixedBrain: 'claude' }, timeline: [user('hi', { attachments: ['/a/shot.png'], skills: ['grilling'] }), say('hello')] })
    const b = contextBreakdown({ chat: c })
    expect(b.rows.reduce((n, r) => n + r.tokens, 0)).toBe(30_000)
    expect(b.measured).toBe(true)
    expect(row(b, 'tools').tokens).toBe(REF.claude.tools)
    expect(row(b, 'instructions').tokens).toBe(13_000 - REF.claude.tools)
    expect(row(b, 'attachments').tokens).toBe(IMAGE_TOKENS)
    expect(row(b, 'skills').tokens).toBe(SKILL_TOKENS)
    expect(row(b, 'messages').tokens).toBe(30_000 - 13_000 - IMAGE_TOKENS - SKILL_TOKENS)
    expect(row(b, 'skills').value).toBe('1 loaded · about 1.5k')
    expect(row(b, 'skills').hint).toBe('grilling')
    expect(row(b, 'tools').value).toBe('about 6.1k · 3%')
  })

  it('no skills = "0 loaded, load on use"; no attachments = no Attachments row', () => {
    const b = contextBreakdown({ chat: chat({ usage: { usedTokens: 15_000, limitTokens: 200_000, fixed: 11_000, fixedBrain: 'claude' }, timeline: [user('hi')] }) })
    expect(row(b, 'skills').value).toBe('0 loaded, load on use')
    expect(b.rows.map((r) => r.key)).toEqual(['instructions', 'tools', 'skills', 'messages'])
    // Measured fixed part, nothing estimated on top: Messages is an exact remainder.
    expect(row(b, 'messages').value).toBe('4k · 2%')
  })

  it('a chat without a measurement (or on another brain) uses the reference size, labelled "about"', () => {
    const b = contextBreakdown({ chat: chat({ brain: 'deepseek', usage: { usedTokens: 10_000, limitTokens: 128_000, fixed: 11_000, fixedBrain: 'claude' } }) })
    expect(b.measured).toBe(false)
    expect(row(b, 'tools').tokens + row(b, 'instructions').tokens).toBe(REF.pi.fixed)
    expect(row(b, 'messages').value).toMatch(/^about /)
  })

  it('never goes negative: the fixed part is capped at what was used', () => {
    const b = contextBreakdown({ chat: chat({ usage: { usedTokens: 2_000, limitTokens: 200_000 }, timeline: [user('x', { attachments: ['a.png', 'b.png'] })] }) })
    for (const r of b.rows) expect(r.tokens).toBeGreaterThanOrEqual(0)
    expect(b.rows.reduce((n, r) => n + r.tokens, 0)).toBe(2_000)
  })

  it('empty chat: everything zero', () => {
    const b = contextBreakdown({ chat: null })
    expect(b.rows.every((r) => r.tokens === 0)).toBe(true)
    expect(b.meter.label).toBe('0%')
  })

  it('the divider a compress leaves is a boundary, and so is the old wording in saved chats', () => {
    for (const label of ['Conversation compressed · 26k → 3k', 'Conversation compressed', 'Compacted the conversation · 12k → 2k tokens']) {
      expect(liveItems([user('before'), { kind: 'marker', id: 'm', label }, user('after')])).toHaveLength(1)
    }
  })

  it('only counts attachments and skills the brain still sees (after the last compaction / fresh start)', () => {
    const tl: TimelineItem[] = [user('a', { attachments: ['a.png'], skills: ['x'] }), { kind: 'marker', id: 'm', label: 'Compacted the conversation · 12k → 2k tokens' }, user('bb')]
    expect(liveItems(tl)).toHaveLength(1)
    const b = contextBreakdown({ chat: chat({ usage: { usedTokens: 20_000, limitTokens: 200_000, fixed: 11_000, fixedBrain: 'claude' }, timeline: tl }) })
    expect(b.rows.find((r) => r.key === 'attachments')).toBeUndefined()
    expect(row(b, 'skills').tokens).toBe(0)
  })
})

describe('measuring the fixed part', () => {
  it('first usage report minus the conversation so far', () => {
    expect(measureFixed(12_000, [user('x'.repeat(400))])).toBe(12_000 - 100)
    expect(measureFixed(50, [user('x'.repeat(4000))])).toBe(0)
  })

  it('the first usage event of a fresh session stores it; later events keep it', () => {
    let c = chat({ sessionId: undefined, timeline: [user('x'.repeat(400))] })
    c = applyEvent(c, { type: 'usage', chatId: 'c1', usedTokens: 11_100, limitTokens: 200_000 }, 1)
    expect(c.usage).toMatchObject({ fixed: 11_000, fixedBrain: 'claude' })
    c = applyEvent(c, { type: 'usage', chatId: 'c1', usedTokens: 25_000, limitTokens: 200_000 }, 2)
    expect(c.usage).toEqual({ usedTokens: 25_000, limitTokens: 200_000, fixed: 11_000, fixedBrain: 'claude' })
  })
})

describe('Compress context button', () => {
  const used = { usedTokens: 20_000, limitTokens: 200_000, fixed: 11_000, fixedBrain: 'claude' as const }
  it('enabled with a real conversation', () => {
    expect(contextBreakdown({ chat: chat({ usage: used, timeline: [user('hi')] }) }).compress).toEqual({ enabled: true })
  })
  it('disabled with a plain reason', () => {
    expect(compressState(null, 0)).toMatchObject({ enabled: false, reason: 'Start a task first.' })
    expect(compressState(chat({ usage: used, running: true }), 9_000).reason).toMatch(/Wait for the AI/)
    expect(compressState(chat({ usage: used, running: true, compacting: true }), 9_000)).toMatchObject({ enabled: false, busy: true })
    expect(compressState(chat({ usage: undefined }), 0).reason).toMatch(/Nothing to compress yet/)
    expect(compressState(chat({ usage: used, sessionId: undefined }), 9_000).reason).toMatch(/Nothing to compress yet/)
    expect(compressState(chat({ usage: used }), MIN_COMPRESS_TOKENS - 1)).toEqual({ enabled: false, reason: 'Not enough conversation to compress.' })
    // Pi keeps the newest 20k tokens word for word: below that its /compact has nothing to do.
    expect(compressState(chat({ brain: 'deepseek', usage: used }), 5_000)).toEqual({ enabled: false, reason: 'Not enough conversation to compress. Pi keeps the newest 20k tokens.' })
    expect(compressState(chat({ brain: 'deepseek', usage: used }), PI_KEEP_RECENT_TOKENS + 1)).toEqual({ enabled: true })
  })
})
