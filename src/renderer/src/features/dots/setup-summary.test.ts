import { describe, expect, it } from 'vitest'
import type { SetupCard } from '@shared/dots'
import type { TimelineItem } from '../../types'
import { openSets, pendingSummary, type SetupItem } from './setup-summary'

const set = (id: string, cards: SetupCard[], answers: Record<number, string> = {}, sent?: boolean): SetupItem => ({ kind: 'dot-setup', id, proposal: { cards }, answers, ...(sent ? { sent } : {}) }) as SetupItem
const job: SetupCard = { kind: 'job', role: 'Watches example.com', text: 'Watch it.' }
const watch: SetupCard = { kind: 'watch', watch: 'site', target: 'https://example.com', task: 'Say so', why: '' }
const ai: SetupCard = { kind: 'ai', brain: 'claude', model: 'haiku', why: '' }
const done: SetupCard = { kind: 'done', summary: 'Ready' }
const text = (id: string): TimelineItem => ({ kind: 'text', id, text: 'ok', done: true }) as TimelineItem

describe('dots: when the dot hears the user\'s setup answers', () => {
  it('waits while any open card still waits (the real run: the job card was answered, the AI card was not yet)', () => {
    // A summary sent after the job card started a turn and locked the newer AI card: aiChosen stayed false.
    const tl = [set('s1', [job], { 0: 'yes' }), text('t1'), set('s2', [watch, ai], { 0: 'yes' })]
    expect(pendingSummary(tl)).toBeNull()
  })

  it('then ONE message reports every open set, with the right count', () => {
    const tl = [set('s1', [job], { 0: 'yes' }), text('t1'), set('s2', [watch, ai, done], { 0: 'yes', 1: 'yes', 2: 'yes' })]
    const s = pendingSummary(tl)!
    expect(s.itemIds).toEqual(['s1', 's2'])
    expect(s.label).toBe('You confirmed 3 of 3')
    expect(s.text).toContain('- Your job: confirmed and saved')
    expect(s.text).toContain('- Watcher "example.com goes down": confirmed and saved')
    expect(s.text).toContain('- The AI: confirmed and saved')
    expect(s.text).toContain('- Setup: finished')
  })

  it('reported sets and question cards are never reported again; Start working alone says nothing', () => {
    const q: SetupCard = { kind: 'question', question: 'What?', options: ['a', 'b'] }
    expect(openSets([set('q', [q], { 0: 'a' }), set('s1', [job], { 0: 'yes' }, true)])).toEqual([])
    const s = pendingSummary([set('s3', [done], { 0: 'yes' })])!
    expect(s.text).toBeNull()
    expect(pendingSummary([set('s4', [watch], { 0: 'no' })])!.label).toBe('You said not now')
  })
})
