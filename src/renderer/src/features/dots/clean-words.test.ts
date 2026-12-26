/** What a dot's chat leaves out of its conversation. */
import { describe, expect, it } from 'vitest'
import type { Chat, TimelineItem } from '../../types'
import { applyEvent } from '../../lib/timeline'
import { cleanDotTimeline } from '../../lib/dot-messages'

const card = { kind: 'dot-setup', id: 'q', proposal: { cards: [{ kind: 'question', question: 'Topics?', options: ['A', 'B'] }] } } as TimelineItem

describe('a dot chat’s words', () => {
  it('leaves out a line after its card that only points at the card, keeps its hello and real words', () => {
    const items = [
      { kind: 'text', id: 'hello', done: true, text: 'Hi, I’m Researcher. A few quick questions first.' },
      card,
      { kind: 'text', id: 'recap', done: true, text: 'I sent you a question card: pick as many topics as fit.' },
      { kind: 'user', id: 'u', at: 1, text: 'Companies and competitors' },
      { kind: 'text', id: 'later', done: true, text: 'Got it. Which card do you use for expenses?' }
    ] as TimelineItem[]
    expect(cleanDotTimeline(items).map((i) => i.id)).toEqual(['hello', 'q', 'u', 'later'])
  })

  it('never shows "No save point" in a dot chat, also one saved before', () => {
    const saved = [{ kind: 'changes', id: 't1', files: [], saved: false, note: 'No save point: this folder is not a git repo, so Tinihero cannot undo its changes.' }] as unknown as TimelineItem[]
    expect(cleanDotTimeline(saved)).toEqual([])
    const chat = (id: string) => ({ id, projectId: null, title: 'x', brain: 'claude', access: 'full', running: true, needsYou: false, createdAt: 0, updatedAt: 0, timeline: [] }) as unknown as Chat
    const event = { type: 'changes', chatId: 'x', turnId: 't1', files: [], saved: false, note: 'No save point: this folder is not a git repo, so Tinihero cannot undo its changes.' } as never
    expect(applyEvent(chat('dot_researcher'), event).timeline).toEqual([])
    expect(applyEvent(chat('code-chat'), event).timeline).toHaveLength(1)
  })
})

const confirmation = { kind: 'dot-setup', id: 'q', proposal: { cards: [{ kind: 'job', role: 'Assistant', text: 'Read my inbox' }] } } as TimelineItem

it('leaves a genuine follow-up after a confirmation card, without changing history', () => {
  const card = confirmation
  const items = [
    card,
    { kind: 'worked', id: 'w', ms: 200 },
    { kind: 'text', id: 'extra', text: 'Hi Morgan — I can help. Keep `a — b`.', done: false },
    { kind: 'user', id: 'u', text: 'A — B' },
    { ...card, id: 'q2' },
    { kind: 'text', id: 'repeat', text: 'Gmail noted.', done: true },
    { kind: 'text', id: 'receipt', text: 'I sent a card.', done: true }
  ] as TimelineItem[]
  expect(cleanDotTimeline(items).map((item) => item.id)).toEqual(['q', 'w', 'u', 'q2'])
  const shown = cleanDotTimeline(items.map((item) => item.kind === 'text' ? { ...item, done: true } : item))
  expect(shown.map((item) => item.id)).toEqual(['q', 'w', 'extra', 'u', 'q2'])
  expect(shown[2]).toMatchObject({ text: 'Hi Morgan, I can help. Keep `a — b`.' })
  expect(shown[3]).toMatchObject({ text: 'A — B' })
  expect(items[0]).toBe(card)
  const receipt = { kind: 'text', id: 'followup', text: 'I sent a card. Outlook needs access first.', done: true } as const
  expect(cleanDotTimeline([card, receipt])[1]).toMatchObject({ text: 'Outlook needs access first.' })
})

it('keeps the introduction in place and never paints a waiting message after a question', () => {
  const intro = { kind: 'text', id: 'hello', done: true, text: "Hi Morgan, I'm CEO. What should I take off your plate first?" } as const
  const filler = "I've put a question on your screen. Pick an option or type your own answer."
  for (let length = filler.length; length > 0; length--) {
    const tail = { kind: 'text', id: 'tail', done: length === filler.length, text: filler.slice(0, length) } as const
    expect(cleanDotTimeline([intro, card, tail])).toEqual([intro, card])
  }
})

it('removes filler only in a card turn, keeping real questions and details', () => {
  const followup = (text: string) => cleanDotTimeline([confirmation, { kind: 'text', id: 'a', text, done: true }]).at(1)
  for (const words of ['Let me know!', 'Waiting for your response.', 'I’ll wait for your answer.', 'Take your time. No rush.', 'I’ll wait.', 'Just let me know when you’re ready.']) {
    expect(followup(words)).toBeUndefined()
  }
  expect(followup('Waiting on your answer. The train leaves at 6. Let me know.')).toMatchObject({ text: 'The train leaves at 6.' })
  expect(followup('Let me know if you need access to the shared folder.')).toMatchObject({ text: 'Let me know if you need access to the shared folder.' })
  expect(followup('Here is the card number you asked for.')).toMatchObject({ text: 'Here is the card number you asked for.' })
  expect(followup('Which card covers travel?')).toMatchObject({ text: 'Which card covers travel?' })
})
