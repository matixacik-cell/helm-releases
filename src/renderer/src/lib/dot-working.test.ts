import { describe, expect, it } from 'vitest'
import type { Chat, TimelineItem } from '../types'
import { DOT_LINE_MIN_MS, dotReplyShown, dotRows, dotWorking, holdDotLine, type DotWorkingLine } from './dot-working'
import { shownWhileWriting } from './markdown-blocks'
import { applyEvent } from './timeline'

const earlier: TimelineItem[] = [
  { kind: 'user', id: 'q0', at: 1, text: 'Can you check the launch checklist?' },
  { kind: 'text', id: 'a0', done: true, text: 'The preview builds and the signup form works.' }
]
// The user just sent "hi".
const sent: Chat = {
  id: 'dot_jeff', projectId: null, title: 'Jeff', brain: 'deepseek', access: 'full',
  timeline: [...earlier, { kind: 'user', id: 'hi', at: 2, text: 'hi' }],
  running: true, needsYou: false, createdAt: 1, updatedAt: 2
}
const reply = (chat: Chat, text: string) => applyEvent(chat, { type: 'text-delta', chatId: chat.id, messageId: 'reply', text })
const tail = (chat: Chat) => chat.timeline.at(-1)!

describe('a Dots chat working line', () => {
  it('waits right under the user\'s message before any words', () => {
    expect(dotWorking(sent)).toMatchObject({ label: 'Working on it', typing: false, afterUser: true })
  })

  it('keeps its line under the user\'s message while the first sentence is written, and draws no empty bubble', () => {
    const typing = reply(sent, 'Hey')
    // Markdown holds an unfinished word back, so the bubble would be empty.
    expect(shownWhileWriting('Hey')).toBe('')
    expect(dotReplyShown(tail(typing))).toBe(false)
    expect(dotWorking(typing)).toMatchObject({ label: 'Working on it', typing: true, afterUser: true })
  })

  it('turns into the answer once it has a sentence to read', () => {
    const words = reply(reply(sent, 'Hey'), '! What should we work on')
    expect(dotReplyShown(tail(words))).toBe(true)
    expect(dotWorking(words)).toBeNull()
    const done = applyEvent(words, { type: 'message-done', chatId: sent.id, messageId: 'reply', text: 'Hey! What should we work on today?' })
    expect(dotWorking(done)).toBeNull()
  })

  it('keeps an ongoing reply as the indicator after the user sends a follow-up into it', () => {
    const words = reply(sent, 'I checked the preview. ')
    const followUp: TimelineItem = { kind: 'user', id: 'follow-up', at: 3, text: 'Check the signup too.', steer: 'pending' }
    expect(dotWorking({ ...words, timeline: [...words.timeline, followUp] })).toBeNull()
  })

  it('comes back under a finished part only for real work', () => {
    const done = applyEvent(reply(sent, 'Let me look. '), { type: 'message-done', chatId: sent.id, messageId: 'reply', text: 'Let me look.' })
    const thinking = applyEvent(done, { type: 'activity', chatId: sent.id, activity: { kind: 'thinking', open: true } })
    expect(dotWorking(thinking)).toMatchObject({ label: 'Mulling it over', afterUser: false })
    const step = applyEvent(done, { type: 'tool-start', chatId: sent.id, id: 'open', kind: 'read', title: 'Checking the preview' })
    expect(dotWorking(step)).toMatchObject({ label: 'Checking the preview', afterUser: false })
    expect(dotWorking(step)?.step?.title).toBe('Checking the preview')
  })

  it('says when the model went quiet, even mid-answer', () => {
    const quiet = { ...reply(sent, 'Hey there '), waiting: { on: 'model' as const, since: 1 } }
    expect(dotWorking(quiet)).toMatchObject({ quiet: true, step: undefined })
    expect(dotWorking(quiet)?.label).toMatch(/^No word from/)
  })

  it('shows nothing when idle or while a card waits for the user', () => {
    expect(dotWorking({ ...sent, running: false })).toBeNull()
    const card: TimelineItem = { kind: 'approval', id: 'ok', toolKind: 'bash', title: 'Send the email', state: 'waiting' }
    expect(dotWorking({ ...sent, timeline: [...sent.timeline, card] })).toBeNull()
  })

  it('keeps finished replies and other rows', () => {
    expect(dotReplyShown({ kind: 'text', id: 'x', done: true, text: 'Hi' })).toBe(true)
    expect(dotReplyShown({ kind: 'text', id: 'x', done: true, text: '  ' })).toBe(false)
    expect(dotReplyShown({ kind: 'user', id: 'u', at: 1, text: '' })).toBe(true)
  })
})

describe('the working line holds (a quick web search flashed)', () => {
  const line = (label: string, extra: Partial<DotWorkingLine> = {}): DotWorkingLine => ({ label, step: undefined, typing: false, quiet: false, afterUser: true, ...extra })
  it('stays at least 700 ms: a quick step or a gap keeps it, then the words change', () => {
    const a = holdDotLine(null, line('Searching the web'), true, 0)
    expect(a.held?.line.label).toBe('Searching the web')
    // The step ended 80 ms in: the line stays until 700 ms.
    const gap = holdDotLine(a.held, null, true, 80)
    expect(gap).toEqual({ held: a.held, wakeAt: DOT_LINE_MIN_MS })
    // A new step before then: still the first words, look again at 700 ms.
    const quick = holdDotLine(a.held, line('Reading a page'), true, 300)
    expect(quick.held?.line.label).toBe('Searching the web')
    expect(quick.wakeAt).toBe(DOT_LINE_MIN_MS)
    const later = holdDotLine(quick.held, line('Reading a page'), true, DOT_LINE_MIN_MS)
    expect(later.held).toEqual({ line: line('Reading a page'), since: DOT_LINE_MIN_MS })
    expect(holdDotLine(later.held, null, true, DOT_LINE_MIN_MS * 2)).toEqual({ held: null })
  })

  it('keeps the same object for the same line, and goes at once when the turn ends', () => {
    const a = holdDotLine(null, line('Mulling it over'), true, 0).held!
    expect(holdDotLine(a, line('Mulling it over'), true, 10).held).toBe(a)
    expect(holdDotLine(a, line('Mulling it over', { typing: true }), true, 10).held).toEqual({ line: line('Mulling it over', { typing: true }), since: 0 })
    expect(holdDotLine(a, line('Mulling it over'), false, 10)).toEqual({ held: null })
  })
})

it('reserves one work row from the first frame and folds only steps, never a message or question', () => {
  const user = sent.timeline.at(-1)!
  const items: TimelineItem[] = [
    user,
    { kind: 'text', id: 'hello', done: true, text: 'Hi, I am CEO.' },
    { kind: 'tools', id: 't', steps: [] },
    { kind: 'dot-setup', id: 'card', proposal: { cards: [] } },
    { kind: 'text', id: 'extra', text: 'The inbox needs access first.', done: true },
    { kind: 'worked', id: 'summary', ms: 5000 }
  ]
  const expected = [user.id, 'dot-work:' + user.id, 'hello', 'card', 'extra']
  for (let i = 1; i <= items.length; i++) {
    const rows = dotRows(items.slice(0, i), 0, i < items.length)
    expect(rows.map((r) => r.key)).toEqual(expected.slice(0, rows.length))
    if (i >= 3) expect(rows[1]!.foldedAt).toEqual([2])
    if (i === items.length) expect(rows).toHaveLength(expected.length)
  }
  const huge = 'A paragraph.\n\n'.repeat(2000)
  expect(dotRows([user, { kind: 'text', id: 'long', text: huge, done: true }], 0, false).map((r) => r.key)).toEqual([user.id, 'long'])
})

it.each(['cancelled', 'error'] as const)('keeps the work row when a Dot reply ends with %s', (reason) => {
  const chat = reply(sent, 'Here is the first result. ')
  const before = dotRows(chat.timeline, earlier.length, true)
  const ended = applyEvent(chat, { type: 'turn-done', chatId: chat.id, reason })
  const after = dotRows(ended.timeline, earlier.length, false)
  expect(after.slice(0, before.length).map((r) => r.key)).toEqual(before.map((r) => r.key))
  if (reason === 'cancelled') expect(ended.timeline.at(-1)?.kind).toBe('stopped')
})

it.each(['claude', 'deepseek'] as const)('folds at a question and drops all later %s text until the next turn', (brain) => {
  const chatId = sent.id
  const intro = applyEvent({ ...sent, brain }, { type: 'message-done', chatId, messageId: 'hi1', text: 'Hello.' })
  const card = applyEvent(intro, { type: 'dot-setup', chatId, id: 'q', proposal: {
    cards: [{ kind: 'question', question: 'Which day?', options: ['Monday', 'Tuesday'] }]
  } }, 1202)
  expect(dotWorking(card)).toBeNull()
  const rows = dotRows(card.timeline, earlier.length, true)
  expect(rows.map((r) => r.key)).toEqual(['hi', 'dot-work:hi', 'hi1', 'q'])
  expect(rows[1]!.index).toBeGreaterThan(0)
  expect(rows[1]!.item).toMatchObject({ kind: 'worked', ms: 1200 })
  const extra = { chatId, messageId: 'extra', text: 'The train leaves at 6.' }
  expect(applyEvent(card, { type: 'text-delta', ...extra })).toBe(card)
  expect(applyEvent(card, { type: 'message-done', ...extra })).toBe(card)
  const ended = applyEvent(card, { type: 'turn-done', chatId, reason: 'complete' }, 6000)
  expect(ended.timeline.filter((i) => i.kind === 'worked')).toEqual([rows[1]!.item])
  const next = { ...ended, running: true, timeline: [...ended.timeline, { kind: 'user' as const, id: 'answer', text: 'Monday' }] }
  expect(tail(reply(next, 'Monday it is.'))).toMatchObject({ text: 'Monday it is.' })
})

it('paints the final gateway error together with the folded work row', () => {
  const failed = applyEvent(sent, { type: 'error', chatId: sent.id, message: 'Gateway unavailable.' })
  expect(dotRows(failed.timeline, earlier.length, true).map((r) => r.item.kind)).toEqual(['user', 'worked'])
  const ended = applyEvent(failed, { type: 'turn-done', chatId: sent.id, reason: 'error' })
  const rows = dotRows(ended.timeline, earlier.length, false)
  expect(rows.map((r) => r.item.kind)).toEqual(['user', 'worked', 'error'])
  expect(rows[1]!.index).toBeGreaterThan(0)
})
