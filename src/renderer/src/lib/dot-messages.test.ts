import { describe, expect, it } from 'vitest'
import { dotCallWireText, readDotCall } from '@shared/dot-call'
import { projectPhoneTimeline } from '../features/phone/project'
import { INITIAL_STATE, newChat, reducer, serializeState } from '../state/store'
import type { TimelineItem } from '../types'
import { cleanDotTimeline, dotBubbleTimeline, dotChatWords, migrateDotCalls } from './dot-messages'
import { dotTimeGroups, dotTimeLabel } from './dot-time'

const callId = '725F9D48-8DA9-4756-8CFE-13F9237F2841'
const voice = dotCallWireText(callId, 'Hi')
const dot = { ...newChat(null, { brain: 'deepseek', access: 'full' }, 'Jeff'), id: 'dot_jeff' }

describe('dot voice messages', () => {
  it('stores the spoken words, preserves call matching on older phones, and copies a clean transcript', () => {
    const state = reducer({ ...INITIAL_STATE, chats: { [dot.id]: dot } }, { type: 'chat/user-message', id: dot.id, text: voice })
    const chat = state.chats[dot.id]!
    expect(chat.timeline[0]).toMatchObject({ kind: 'user', text: 'Hi', voiceCallId: callId })
    expect(serializeState(state)).not.toContain('Reply in the language I spoke')
    expect(projectPhoneTimeline(chat, 'Jeff')[0]).toMatchObject({ kind: 'user', text: voice })
    expect(dotChatWords(chat.timeline, 'Jeff')).toBe('You (Voice call): Hi')
  })

  it('cleans old history, and leaves unrecognized user text alone', () => {
    const items: TimelineItem[] = [
      { kind: 'user', id: 'voice', text: voice },
      { kind: 'user', id: 'trigger', text: 'Instructions for the model', trigger: 'Every morning' },
      { kind: 'text', id: 'reply', text: 'Hello.\n[helm-dot-setup] {}', done: true }
    ]
    const chat = migrateDotCalls({ ...dot, timeline: items })
    expect(chat.timeline[0]).toMatchObject({ id: 'voice', text: 'Hi', voiceCallId: callId })
    expect(projectPhoneTimeline(chat, 'Jeff')[1]).toEqual({ kind: 'marker', id: 'trigger', label: 'Every morning' })
    expect(dotChatWords(chat.timeline, 'Jeff')).toBe('You (Voice call): Hi\n\nJeff: Hello.')
    expect(readDotCall(voice.replace(callId, 'not-a-call'))).toBeUndefined()
    expect(readDotCall(`I saw this in a log: ${voice}`)).toBeUndefined()
  })
})

it('groups timestamps by gaps and local days', () => {
  const first = new Date(2026, 10, 25, 9, 23).getTime()
  const now = new Date(2026, 10, 26, 12, 19).getTime()
  const messages: TimelineItem[] = [
    { kind: 'user', id: 'first', at: first, text: 'Hello' },
    { kind: 'user', id: 'same-group', at: first + 60_000, text: 'Another message' },
    { kind: 'user', id: 'scheduled', at: first + 90_000, text: 'Hidden', trigger: 'Scheduled' },
    { kind: 'user', id: 'later', at: first + 32 * 60_000, text: 'Back again' },
    { kind: 'user', id: 'today', at: now, text: 'New day' }
  ]
  expect([...dotTimeGroups(messages, 0).keys()]).toEqual(['first', 'later', 'today'])
  // The words: Today, Yesterday, then the date.
  expect(dotTimeLabel(first, now)).toBe('Yesterday 9:23 AM')
  expect(dotTimeLabel(first - 86_400_000, now)).toBe('Nov 24 9:23 AM')
  expect(dotTimeLabel(now, now)).toBe('Today 12:19 PM')
})

it('a turn a schedule started after a quiet spell gets its own time', () => {
  const evening = new Date(2026, 11, 6, 23, 20).getTime()
  const midnight = new Date(2026, 11, 7, 0, 0).getTime()
  const messages: TimelineItem[] = [
    { kind: 'user', id: 'his', at: evening, text: 'can you check on it' },
    { kind: 'text', id: 'reply', done: true, text: 'Let me check.' },
    { kind: 'user', id: 'night', at: midnight, text: '(Dot trigger: check)', trigger: 'Checking on Harbor Research' }
  ]
  expect([...dotTimeGroups(messages, 0).entries()]).toEqual([['his', evening], ['night', midnight]])
  expect(dotTimeLabel(midnight, new Date(2026, 11, 8, 15, 0).getTime())).toBe('Yesterday 12:00 AM')
})

describe('a turn that only messaged other dots: one quiet line', async () => {
  const { dotTalkLine, isDotTalk } = await import('./dot-messages')
  it('Claude’s tool and Pi’s command both count; anything else keeps "Worked for"', () => {
    expect(isDotTalk({ tool: 'mcp__helm-browser__dot_message' })).toBe(true)
    expect(isDotTalk({ tool: 'bash', detail: `helm-browser dot-group '{"members":["Ceo"]}'` })).toBe(true)
    expect(isDotTalk({ tool: 'mcp__helm-browser__dot_memory' })).toBe(false)
    expect(dotTalkLine([{ tool: 'mcp__helm-browser__dot_message', title: 'Messaged Ceo' }])).toBe('Messaged Ceo')
    expect(dotTalkLine([{ tool: 'mcp__helm-browser__dot_message', title: 'Messaged Ceo' }, { tool: 'Read', title: 'Read notes' }])).toBeNull()
    expect(dotTalkLine([])).toBeNull()
  })
})


it('keeps the real reply and follow-ups, hiding private work across desktop, phone and copied chats', () => {
  const timeline: TimelineItem[] = [
    { kind: 'user', id: 'ask', at: 1, text: 'Finding things will be my main job.' },
    { kind: 'text', id: 'reply', text: 'Got it. Finding things will be my main job.', done: true },
    { kind: 'tools', id: 'private-work', steps: [
      { id: 'memory', kind: 'other', title: 'Updated memory', tool: 'mcp__helm-browser__dot_memory', status: 'ok' },
      { id: 'note', kind: 'bash', title: 'Saved life.md', detail: 'helm-browser dot-note notes/life.md', status: 'ok' }
    ] },
    { kind: 'text', id: 'partial', text: 'Updated life.', done: false },
    { kind: 'text', id: 'recap', text: 'Updated `notes/life.md`.', done: true },
    { kind: 'text', id: 'path', text: '/home/helm/Dots/finder/notes/life.md', done: true },
    { kind: 'text', id: 'offer', text: 'Want me to check for new entries every morning?', done: true }
  ]
  expect(cleanDotTimeline(timeline).map(({ id }) => id)).toEqual(['ask', 'reply', 'offer'])
  const phone = projectPhoneTimeline({ timeline }, 'Finder')
  expect(phone.map(({ id }) => id)).toEqual(['ask', 'reply'])
  expect(phone[1]).toMatchObject({ text: 'Got it. Finding things will be my main job.\n\nWant me to check for new entries every morning?' })
  expect(dotChatWords(timeline, 'Finder')).toBe('You: Finding things will be my main job.\n\nFinder: Got it. Finding things will be my main job.\n\nFinder: Want me to check for new entries every morning?')
})

it('appends later text blocks to the same bubble, but never crosses a card or a turn', () => {
  const items: TimelineItem[] = [
    { kind: 'text', id: 'intro', text: 'I checked the inbox.', done: true },
    { kind: 'tools', id: 'work', steps: [{ id: 's', kind: 'read', title: 'Read the inbox', status: 'ok' }] },
    { kind: 'text', id: 'result', text: 'Two replies are due.', done: true },
    { kind: 'dot-setup', id: 'q', proposal: { cards: [{ kind: 'question', question: 'Which first?', options: ['A', 'B'] }] } },
    { kind: 'text', id: 'waiting', text: 'Waiting on your answer.', done: true },
    { kind: 'text', id: 'more', text: 'The other deadline is Friday.', done: true },
    { kind: 'worked', id: 'worked', ms: 5000 },
    { kind: 'user', id: 'next', text: 'A' },
    { kind: 'text', id: 'answer', text: 'Got it.', done: true }
  ]
  const visible = dotBubbleTimeline(items)
  expect(visible.map((i) => i.id)).toEqual(['intro', 'work', 'q', 'worked', 'next', 'answer'])
  expect(visible[0]).toMatchObject({ text: 'I checked the inbox.\n\nTwo replies are due.' })
  expect(projectPhoneTimeline({ timeline: items }, 'Scout').map((i) => i.id)).toEqual(visible.map((i) => i.id))
  expect(items[0]).toMatchObject({ text: 'I checked the inbox.' })
})
