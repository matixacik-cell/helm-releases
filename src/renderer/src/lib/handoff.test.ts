import { describe, expect, it } from 'vitest'
import { summaryNote } from '@shared/rewind'
import type { Chat, TimelineItem } from '../types'
import { applyEvent } from './timeline'
import { freshHandoff, handoffNote, missedItems, recapLines, resumableSession, switchSession } from './handoff'
import { prepareContextRecovery } from './context-recovery'

const base = (over: Partial<Chat> = {}): Chat => ({ id: 'c1', projectId: null, title: 'hi', brain: 'claude', model: 'sonnet', access: 'full', timeline: [], running: false, needsYou: false, createdAt: 0, updatedAt: 0, ...over })
let n = 0
const user = (text: string, by?: string): TimelineItem => ({ kind: 'user', id: `u${++n}`, text, ...(by ? { by } : {}) })
const said = (text: string): TimelineItem => ({ kind: 'text', id: `t${++n}`, text, done: true })
const step = (): TimelineItem => ({ kind: 'tools', id: `s${++n}`, steps: [{ id: 'x', kind: 'bash', title: 'Ran ls', status: 'ok', startedAt: 0 }] }) as TimelineItem

describe('whose conversation code', () => {
  it('only the AI that made it gets it back (old saves: the chat\'s AI)', () => {
    expect(resumableSession(base({ sessionId: 's1', sessionOwner: 'claude' }))).toBe('s1')
    expect(resumableSession(base({ sessionId: 's1' }))).toBe('s1')
    // The bug: Google AI's code on a chat now on ChatGPT.
    expect(resumableSession(base({ brain: 'cli', model: 'chatgpt/gpt-6.2-sol', sessionId: 'acp-1', sessionOwner: 'cli:gemini' }))).toBeUndefined()
    expect(resumableSession(base({ brain: 'cli', model: 'chatgpt/gpt-6.2-sol', sessionId: 'thr_1', sessionOwner: 'cli:chatgpt' }))).toBe('thr_1')
    // A chat with no model saved: the caller's resolved model decides.
    expect(resumableSession(base({ brain: 'cli', model: undefined, sessionId: 'thr_1', sessionOwner: 'cli:chatgpt' }), 'chatgpt/gpt-6.2-sol')).toBe('thr_1')
  })

  it('switching parks the code under its AI, and switching back takes it back', () => {
    let c = base({ sessionId: 'claude-1', sessionOwner: 'claude', epoch: 2, restart: { after: 'x' } })
    c = { ...switchSession(c, 'cli', 'gemini/gemini-4-carbon'), brain: 'cli', model: 'gemini/gemini-4-carbon' }
    expect(c.sessionId).toBeUndefined()
    expect(c.parked).toEqual({ claude: 'claude-1' })
    expect(c.restart).toBeUndefined()
    expect(c.epoch).toBe(3)
    c = { ...c, sessionId: 'acp-1', sessionOwner: 'cli:gemini' }
    // Same brain, another program: still a switch (this is the case that broke).
    c = { ...switchSession(c, 'cli', 'chatgpt/gpt-6.2-sol'), brain: 'cli', model: 'chatgpt/gpt-6.2-sol' }
    expect(c.sessionId).toBeUndefined()
    expect(c.parked).toEqual({ claude: 'claude-1', 'cli:gemini': 'acp-1' })
    c = { ...c, sessionId: 'thr_1', sessionOwner: 'cli:chatgpt' }
    c = { ...switchSession(c, 'claude', 'opus'), brain: 'claude', model: 'opus' }
    expect(c.sessionId).toBe('claude-1')
    expect(c.sessionOwner).toBe('claude')
    expect(c.parked).toEqual({ 'cli:gemini': 'acp-1', 'cli:chatgpt': 'thr_1' })
  })

  it('another model of the same AI keeps the conversation', () => {
    const c = base({ sessionId: 's1', sessionOwner: 'claude' })
    expect(switchSession(c, 'claude', 'opus')).toBe(c)
    const g = base({ brain: 'cli', model: 'chatgpt/gpt-6.2-sol', sessionId: 'thr_1', sessionOwner: 'cli:chatgpt' })
    expect(switchSession(g, 'cli', 'chatgpt/gpt-6-luna')).toBe(g)
  })
})

describe('what the next AI missed', () => {
  const story = () => [user('hi, my colour is teal', 'claude'), step(), said('Nice, teal.'), user('what is my colour?', 'cli:gemini'), said('Teal.'), user('make a picture', 'cli:chatgpt'), said('Here is the picture.')]

  it('a new AI with no conversation hears everything, tool steps left out', () => {
    const c = base({ brain: 'cli', model: 'cli:chatgpt', timeline: story().slice(0, 5) })
    const lines = recapLines(missedItems(c, 'cli:chatgpt', undefined))
    expect(lines).toEqual([
      { who: 'user', text: 'hi, my colour is teal' },
      { who: 'assistant', by: 'claude', text: 'Nice, teal.' },
      { who: 'user', text: 'what is my colour?' },
      { who: 'assistant', by: 'cli:gemini', text: 'Teal.' }
    ])
  })

  it('an AI back on its own conversation hears only what came after its last turn', () => {
    const c = base({ timeline: story() })
    const lines = recapLines(missedItems(c, 'claude', 'claude-1'))
    expect(lines.map((l) => l.text)).toEqual(['what is my colour?', 'Teal.', 'make a picture', 'Here is the picture.'])
  })

  it('nothing missed: one AI all along, or the same AI after its own turn', () => {
    const one = base({ timeline: [user('a', 'claude'), said('b'), user('c', 'claude'), said('d')] })
    expect(missedItems(one, 'claude', 's1')).toEqual([])
    // A fresh start on the same AI (edit, branch) is not a hand-off: their own summary covers it.
    expect(missedItems(one, 'claude', undefined)).toEqual([])
    const s = story()
    expect(missedItems(base({ timeline: s }), 'cli:chatgpt', 'thr_1')).toEqual([])
  })

  it('old saves (no tags) count as held by the AI that has the conversation', () => {
    const c = base({ timeline: [user('old'), said('old answer'), user('new', 'cli:gemini'), said('g')] })
    expect(recapLines(missedItems(c, 'claude', 's1')).map((l) => l.text)).toEqual(['new', 'g'])
    expect(missedItems(base({ timeline: [user('old'), said('x')] }), 'claude', undefined)).toEqual([])
  })

  it('after /clear only what shows counts', () => {
    const t = [user('before', 'claude'), said('x'), { kind: 'marker', id: 'm1', label: 'Context cleared' } as TimelineItem, user('after', 'claude'), said('y')]
    const c = base({ timeline: t, hiddenThrough: 'm1' })
    expect(missedItems(c, 'cli:gemini', undefined).map((i) => i.id)).toEqual([t[3]!.id, t[4]!.id])
  })

  it('a pending edit/branch summary already tells the history: no second recap', () => {
    const c = base({ brain: 'cli', model: 'chatgpt/gpt-6.2-sol', timeline: story().slice(0, 5) })
    expect(handoffNote(c, 'cli:chatgpt', undefined)).toMatch(/^\(Note from Tinihero: The user switched AI/)
    const withSummary = { ...c, pendingNote: summaryNote([{ who: 'user', text: 'a' }], 'edit') }
    expect(handoffNote(withSummary, 'cli:chatgpt', undefined)).toBe('')
  })
})

it('tells the chat\'s AI about turns the fast Mac pilot finished alone', () => {
  const chat = base({ sessionId: 's1', sessionOwner: 'claude', timeline: [user('plan my week', 'claude'), said('answer'), user('open Maps', 'claude'), said('Maps is open.')] })
  const after = applyEvent(chat, { type: 'turn-done', chatId: 'c1', reason: 'complete', pilot: true })
  const note = handoffNote(after, 'claude', 's1')
  expect(note).toContain('open Maps')
  expect(note).toContain('Maps is open.')
  expect(note).not.toContain('plan my week')
  expect(handoffNote(applyEvent(chat, { type: 'turn-done', chatId: 'c1', reason: 'complete' }), 'claude', 's1')).toBe('')
})

it('keeps the original goal, recorded work, open approval and source ahead of recent history', () => {
  const c = base({ timeline: [
    user('Fix and verify the report'),
    ...Array.from({ length: 85 }, () => said('x'.repeat(800))),
    step(),
    { kind: 'approval', id: 'approve', toolKind: 'bash', title: 'Publish the report', state: 'waiting' },
    { kind: 'sources', id: 'sources', sources: [{ baseId: 'b', baseName: 'Docs', sourceId: 's', title: 'Rules', kind: 'markdown', path: 'input.md' }] },
    said('Latest outcome')
  ] })
  const note = freshHandoff(c)
  expect(note.length).toBeLessThanOrEqual(6_000)
  expect(note.split('\n').slice(1, 5)).toEqual([
    '- Goal: Fix and verify the report',
    '- Recorded successful step: Ran ls',
    '- Unresolved approval, request again before acting: Publish the report',
    '- Source: Docs/input.md'
  ])
  expect(note).toContain('Latest outcome')
})

it('reserves room before a send only for matching usage, including its attachments', () => {
  const c = base({ sessionId: 's', timeline: [user('Keep working')], usage: { model: 'sonnet', usedTokens: 25_000, limitTokens: 32_000 } })
  const prepare = (model: string, attachments: string[], autoLimit = 50_000) =>
    prepareContextRecovery(c, model, autoLimit, { text: 'Continue', files: attachments })
  expect(prepare('sonnet', [])?.headroom).toBeUndefined()
  expect(prepare('sonnet', ['a.png', 'b.png', 'c.pdf'])?.headroom?.canCompact).toBe(true)
  expect(prepare('sonnet', ['a.png', 'b.png', 'c.pdf'], 0)?.headroom).toBeUndefined()
  expect(prepare('opus', ['a.png', 'b.png', 'c.pdf'])?.headroom).toBeUndefined()
})

it('does not resume a parked copy of history after a confirmed compaction or replacement', () => {
  const c = base({ sessionId: 'old', parked: { deepseek: 'stale' }, timeline: [user('Current turn')] })
  const compacted = applyEvent(c, { type: 'compacted', chatId: c.id })
  expect(switchSession(compacted, 'deepseek', 'deepseek-v5').sessionId).toBeUndefined()
  const replaced = applyEvent(c, { type: 'session', chatId: c.id, sessionId: 'fresh', replacesContext: true })
  expect(replaced).toMatchObject({ sessionId: 'fresh', epoch: 1 })
  expect(replaced.parked).toBeUndefined()
  expect(replaced.timeline.at(-1)).toBe(c.timeline[0])
})

it('a lost conversation leaves one quiet line above the user\'s message and keeps what other AIs hold', () => {
  const c = base({ sessionId: 'gone', parked: { deepseek: 'good' }, timeline: [user('Current turn')] })
  for (const [reloaded, label] of [[true, 'Older messages reloaded from this chat'], [false, 'The earlier conversation was gone, so this one starts fresh']] as const) {
    const next = applyEvent(c, { type: 'session', chatId: c.id, sessionId: 'fresh', replacesContext: true, reloaded })
    expect(next).toMatchObject({ sessionId: 'fresh', epoch: 1, parked: { deepseek: 'good' } })
    expect(next.timeline).toEqual([{ kind: 'marker', id: expect.any(String), label }, c.timeline[0]])
  }
})
