import { describe, expect, it } from 'vitest'
import { dotChatId, type DotGroup, type DotSource } from '@shared/dots'
import type { Chat, TimelineItem } from '../../types'
import { groupPreview, groupSidebarPreview, groupThread } from './group-thread'

const group: DotGroup = { id: 'g1', name: 'CEO + Harbor', members: ['ceo', 'out'], createdAt: 0 }
const chat = (id: string, timeline: TimelineItem[], running = false): Chat =>
  ({ id: dotChatId(id), projectId: null, dir: '/d', title: id, brain: 'claude', access: 'full', timeline, running, needsYou: false, createdAt: 0, updatedAt: 0 })
const got = (id: string, at: number, from: string, said: string, group = 'g1', delivery?: DotSource['delivery']): TimelineItem =>
  ({ kind: 'user', id, at, text: `(Group message in …)\n\n${said}`, trigger: 'x', dotSource: { from, group, said, delivery } })

describe('a group’s thread from its members’ chats', () => {
  it('keeps repeated posts through a mix of old and new saved deliveries', () => {
    const a = { id: 'a', at: 5 }
    const b = { id: 'b', at: 6 }
    const posts = groupThread(group, {
      [dotChatId('ceo')]: chat('ceo', [got('c0', 2, 'you', 'Hi'), got('c1', 4, 'you', 'Hi'), got('c2', 10, 'you', 'Hi', 'g1', a), got('c3', 11, 'you', 'Hi', 'g1', b)]),
      [dotChatId('out')]: chat('out', [got('o0', 1, 'you', 'Hi'), got('o1', 3, 'you', 'Hi'), got('o2', 20, 'you', 'Hi', 'g1', a), got('o3', 21, 'you', 'Hi', 'g1', b)])
    })
    expect(posts.map((p) => p.at)).toEqual([1, 3, 5, 6])
    expect(new Set(posts.map((p) => p.key)).size).toBe(4)
  })

  it('updates the sidebar preview when a member replies', () => {
    const id = dotChatId('ceo')
    const before = chat('ceo', [got('c1', 10, 'you', 'Plan the launch.')])
    expect(groupSidebarPreview(group, { [id]: before })).toBe('Plan the launch.')
    expect(groupSidebarPreview(group, { [id]: before, [dotChatId('other')]: chat('other', []) })).toBe('Plan the launch.')
    const after = chat('ceo', [...before.timeline, { kind: 'text', id: 'a1', text: 'I will lead it.', done: true }])
    expect(groupSidebarPreview(group, { [id]: after })).toBe('I will lead it.')
  })

  it('the user\'s message shows once, each member’s answer under it, in order; other turns stay out', () => {
    const chats = {
      [dotChatId('ceo')]: chat('ceo', [
        { kind: 'user', id: 'own', at: 1, text: 'just to CEO' },
        { kind: 'text', id: 'own-a', text: 'private answer', done: true },
        got('c1', 10, 'you', 'Plan the launch.'),
        { kind: 'text', id: 'c1a', text: 'I will lead it.', done: true }
      ]),
      [dotChatId('out')]: chat('out', [
        got('o1', 10, 'you', 'Plan the launch.'),
        { kind: 'text', id: 'o1a', text: 'I will find leads.', done: true }
      ])
    }
    const posts = groupThread(group, chats)
    expect(posts.map((p) => [p.from, p.text])).toEqual([
      ['you', 'Plan the launch.'],
      ['ceo', 'I will lead it.'],
      ['out', 'I will find leads.']
    ])
    expect(groupPreview(posts)).toBe('I will find leads.')
  })

  it('a member’s post to the group shows once, and a reply still being written streams in', () => {
    const chats = {
      [dotChatId('ceo')]: chat('ceo', []),
      [dotChatId('out')]: chat('out', [
        got('o1', 20, 'ceo', 'Welcome to the group.'),
        { kind: 'text', id: 'o1a', text: 'Thanks! Starting', done: false }
      ], true)
    }
    const posts = groupThread(group, chats)
    expect(posts.map((p) => p.from)).toEqual(['ceo', 'out'])
    expect(posts[1]).toMatchObject({ writing: true, text: 'Thanks! Starting' })
  })

  it('a member that has not written yet shows as working; another group’s messages stay out', () => {
    const chats = {
      [dotChatId('out')]: chat('out', [got('o2', 4, 'you', 'Other', 'g2'), got('o1', 5, 'you', 'Hi')], true)
    }
    const posts = groupThread(group, chats)
    expect(posts.map((p) => [p.from, p.text, p.writing])).toEqual([['you', 'Hi', false], ['out', '', true]])
    expect(groupPreview([])).toBe('No messages yet')
  })
})

describe('stacked bots (never one mashed blob)', async () => {
  const { stackCut, stackGeometry } = await import('./GroupChat')
  it('the gap around the front bot stays off the back bot’s face, at every size', () => {
    for (const size of [23, 27, 30, 58]) {
      const { step, width } = stackGeometry(size, 2)
      const cut = stackCut(size, step)
      const r = Number(/a([\d.]+) [\d.]+ 0 1 0/.exec(cut)![1])
      const circleX = Number(/Z M(-?[\d.]+) /.exec(cut)![1]) + r
      expect(circleX).toBeCloseTo(size / 2 - step, 1)
      // The back bot's eyes sit right of its middle: the cut ends well before it.
      expect(circleX + r).toBeLessThan(size * 0.42)
      expect(cut).toMatch(/^path\(evenodd, /)
      expect(width).toBe(size + step)
    }
    expect(stackCut(58, stackGeometry(58, 2).step)).toContain('a35.48 35.48')
    expect(stackCut(23, stackGeometry(23, 2).step)).toContain('a14.88 14.88')
  })
})

describe('group answering: one status line, not a row per bot', async () => {
  const { groupWorking, groupWorkingLabel } = await import('./group-thread')
  const post = (from: string, text: string, writing: boolean) => ({ key: `${from}${text}`, from, text, at: 0, writing })
  it('a bot with no whole sentence yet is "working", not a row; a readable reply shows in place', () => {
    const r = groupWorking([post('you', 'who first?', false), post('ceo', '', true), post('out', 'Bakeries first. I have', true), post('morgan', 'Sure.', false)])
    expect(r.shown.map((p) => p.from)).toEqual(['you', 'out', 'morgan'])
    expect(r.working).toEqual(['ceo'])
    expect(groupWorking([post('ceo', 'Start with', true), post('out', '', true)]).working).toEqual(['ceo', 'out'])
  })
  it('the words: two or more bots by name, one bot its own status', () => {
    expect(groupWorkingLabel(['CEO', 'Harbor Research'])).toBe('CEO and Harbor Research are working…')
    expect(groupWorkingLabel(['A', 'B', 'C'])).toBe('A, B and C are working…')
    expect(groupWorkingLabel(['CEO'], 'Handling it…')).toBe('Handling it…')
    expect(groupWorkingLabel(['CEO'])).toBe('Working on it…')
    expect(groupWorkingLabel([])).toBe('')
  })
})
