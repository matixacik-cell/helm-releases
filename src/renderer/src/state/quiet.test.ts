/**
 * The silence clock on screen: a quiet turn says how long and on what, real work without
 * words says what it is, a quiet Stop or give-up leaves the AI a truthful note, and the news reaches the user.
 */
import { describe, expect, it } from 'vitest'
import type { EngineEvent } from '@shared/engine'
import { notificationFor } from './controller'
import { INITIAL_STATE, newChat, reducer, type AppState } from './store'
import { liveDoing, quietShort, quietText, quietWho, writingText } from '../lib/live-status'

const T0 = 1_780_000_000_000

function running(brain: 'claude' | 'deepseek' = 'claude'): { s: AppState; id: string } {
  let s = reducer(INITIAL_STATE, { type: 'project/add', project: { id: 'p1', name: 'site', path: '/x/site', color: '#5ba4f7' } })
  const chat = { ...newChat('p1', s.draft, 'hello', T0, s.settings.models.claude), brain }
  s = reducer(s, { type: 'chat/create', chat })
  s = reducer(s, { type: 'chat/user-message', id: chat.id, text: 'build the site', at: T0 })
  return { s, id: chat.id }
}
const ev = (s: AppState, event: EngineEvent) => reducer(s, { type: 'chat/engine-event', event })

describe('the quiet line', () => {
  it('says how long, on what, and the retries, never a funny word', () => {
    const now = T0 + 130_000
    expect(quietText({ on: 'model', since: T0 }, 'Claude', now)).toBe('No word from Claude for 2m 10s')
    expect(quietText({ on: 'model', since: T0, attempt: 3, of: 11 }, 'Claude', now)).toBe('No word from Claude for 2m 10s · trying again (3 of 11)')
    expect(quietText({ on: 'model', since: T0, restarted: true }, 'the AI service', now)).toBe('No word from the AI service for 2m 10s · Tinihero asked again')
    expect(quietText({ on: 'thinking', since: T0 }, 'Claude', now)).toBe('Claude is thinking, no words yet · 2m 10s')
    expect(quietText({ on: 'tool', since: T0, tool: 'Run npm run build' }, 'Claude', now)).toBe('Still running: Run npm run build · 2m 10s')
    expect(quietShort({ on: 'model', since: T0, restarted: true }, 'Claude')).toBe('No word from Claude · Tinihero asked again')
    expect(quietWho('claude')).toBe('Claude')
    expect(quietWho('deepseek')).toBe('the AI service')
  })

  it('shows real work without words as work: writing a long file, thinking', () => {
    expect(writingText({ tool: 'Write', file: '/p/components/Hero.tsx', lines: 340 })).toBe('Writing Hero.tsx (340 lines so far)')
    expect(writingText({ tool: 'mcp__helm-sites__start', lines: 1 })).toBe('Writing a start step')
    // Pi names a server's tools with underscores: the raw name was shown while DeepSeek wrote a computer step.
    expect(writingText({ tool: 'mcp__helm_computer__computer', lines: 1 })).toBe('Writing a computer step')
    let { s, id } = running()
    s = ev(s, { type: 'activity', chatId: id, activity: { kind: 'thinking', open: true } })
    expect(liveDoing(s.chats[id]!)).toBe('Thinking')
    s = ev(s, { type: 'activity', chatId: id, activity: { kind: 'thinking', open: false } })
    s = ev(s, { type: 'activity', chatId: id, activity: { kind: 'writing', tool: 'Write', file: '/p/a.ts', lines: 12 } })
    expect(liveDoing(s.chats[id]!)).toBe('Writing a.ts (12 lines so far)')
    // The finished call becomes its step row.
    s = ev(s, { type: 'tool-start', chatId: id, id: 't1', kind: 'write', title: 'Wrote a.ts' })
    expect(s.chats[id]!.activity?.writing).toBeUndefined()
  })
})

describe('the store', () => {
  it('keeps the wait while the turn runs, and clears it when work shows again or the turn ends', () => {
    let { s, id } = running()
    s = ev(s, { type: 'waiting', chatId: id, wait: { on: 'model', since: T0 } })
    expect(s.chats[id]!.waiting).toEqual({ on: 'model', since: T0 })
    s = ev(s, { type: 'waiting', chatId: id, wait: null })
    expect(s.chats[id]!.waiting).toBeUndefined()
    s = ev(s, { type: 'waiting', chatId: id, wait: { on: 'model', since: T0 } })
    s = ev(s, { type: 'turn-done', chatId: id, reason: 'complete' })
    expect(s.chats[id]!.waiting).toBeUndefined()
    expect(s.chats[id]!.pendingNote).toBeUndefined()
  })

  it('the user\'s Stop during a quiet stretch: the AI is told the truth with the user\'s next message (it is never shown a clock)', () => {
    let { s, id } = running()
    s = ev(s, { type: 'waiting', chatId: id, wait: { on: 'model', since: Date.now() - 40 * 60_000 } })
    s = ev(s, { type: 'turn-done', chatId: id, reason: 'cancelled' })
    expect(s.chats[id]!.pendingNote).toMatch(/^\(Note from Tinihero: your last request got no answer from the AI service for 40 minutes, and the user stopped it\. The wait was the service/)
  })

  it('Tinihero gave up after asking again: the note says Tinihero stopped it; a long step the user stopped gets no such note', () => {
    let { s, id } = running()
    s = ev(s, { type: 'waiting', chatId: id, wait: { on: 'model', since: Date.now() - 10 * 60_000, restarted: true } })
    s = ev(s, { type: 'error', chatId: id, message: 'Claude sent nothing for 10 minutes.' })
    s = ev(s, { type: 'turn-done', chatId: id, reason: 'error' })
    expect(s.chats[id]!.pendingNote).toMatch(/for 10 minutes, and Tinihero stopped it/)
    let b = running()
    b.s = ev(b.s, { type: 'waiting', chatId: b.id, wait: { on: 'tool', since: T0, tool: 'Run the tests' } })
    b.s = ev(b.s, { type: 'turn-done', chatId: b.id, reason: 'cancelled' })
    expect(b.s.chats[b.id]!.pendingNote).toBeUndefined()
  })
})

describe('a message the user slipped in that never landed', () => {
  it('goes back to the user\'s queue when the turn ends in an error (so it is sent next), not shown as read', () => {
    let { s, id } = running()
    s = reducer(s, { type: 'chat/steer-message', id, steerId: 'st1', text: 'are you still there?' })
    s = ev(s, { type: 'error', chatId: id, message: 'Claude sent nothing for 10 minutes.' })
    s = ev(s, { type: 'turn-done', chatId: id, reason: 'error' })
    const c = s.chats[id]!
    expect(c.queue?.map((q) => q.text)).toEqual(['are you still there?'])
    expect(c.queuePaused).toBeUndefined()
    expect(c.timeline.some((i) => i.kind === 'user' && i.id === 'st1')).toBe(false)
  })
})

describe('notifications', () => {
  it('Tinihero cutting a quiet request is news once; giving up says why', () => {
    let { s, id } = running()
    const since = Date.now() - 5 * 60_000
    const restart: EngineEvent = { type: 'waiting', chatId: id, wait: { on: 'model', since, restarted: true } }
    expect(notificationFor(s, restart, new Map())?.body).toBe('Claude went quiet for 5 minutes. Tinihero asked it again.')
    s = ev(s, restart)
    expect(notificationFor(s, restart, new Map())).toBeNull()
    expect(notificationFor(s, { type: 'turn-done', chatId: id, reason: 'error' }, new Map())?.body).toMatch(/^Stopped: no answer from the AI service for 5 minutes\. Try again/)
    // A plain wait with no cut is not news.
    expect(notificationFor(running().s, { type: 'waiting', chatId: id, wait: { on: 'model', since } }, new Map())).toBeNull()
  })
})
