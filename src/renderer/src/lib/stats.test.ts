import { describe, expect, it } from 'vitest'
import { computeStats, dayKey } from './stats'
import type { Chat } from '../types'

const DAY = 86_400_000
const now = new Date(2026, 10, 7, 15, 0, 0).getTime()
const chat = (id: string, days: number[]): Chat =>
  ({
    id,
    projectId: null,
    title: id,
    brain: 'claude',
    access: 'full',
    timeline: days.map((d, i) => ({ kind: 'user', id: `${id}-${i}`, text: 'hi', at: now - d * DAY })),
    running: false,
    needsYou: false,
    createdAt: now - Math.max(0, ...days) * DAY,
    updatedAt: now
  }) as Chat

describe('profile stats', () => {
  it('counts tasks, active days, the streak', () => {
    const s = computeStats([chat('a', [0, 0, 1]), chat('b', [2, 5])], now)
    expect(s.chats).toBe(2)
    expect(s.activeDays).toBe(4) // today, -1, -2, -5
    expect(s.streak).toBe(3)
    expect(s.perDay.get(dayKey(now))).toBe(2)
  })

  it('a streak survives until tonight: yesterday still counts when today is empty', () => {
    expect(computeStats([chat('a', [1, 2])], now).streak).toBe(2)
    expect(computeStats([chat('a', [2, 3])], now).streak).toBe(0)
    expect(computeStats([], now)).toMatchObject({ chats: 0, activeDays: 0, streak: 0 })
  })
})

describe('profile stats: the redesign', () => {
  it('longest streak, files changed, top model and top workspaces', () => {
    const a = { ...chat('a', [0, 1, 2, 10, 11, 12, 13]), model: 'opus', projectId: 'p1' } as Chat
    const b = { ...chat('b', [3]), brain: 'deepseek', model: 'openai/gpt-5.5', projectId: null } as Chat
    a.timeline = [...a.timeline, { kind: 'changes', id: 'x', files: [{ name: 'a.ts', additions: 1, deletions: 0 }, { name: 'b.ts', additions: 2, deletions: 1 }], saved: true } as never]
    const s = computeStats([a, b], now)
    expect(s.longestStreak).toBe(4) // days -13..-10
    expect(s.streak).toBe(4) // today, -1, -2, -3 (b's message)
    expect(s.filesChanged).toBe(2)
    expect(s.topModel).toMatchObject({ brain: 'claude', model: 'opus', messages: 7 })
    expect(s.topWorkspaces).toEqual([
      { projectId: 'p1', messages: 7 },
      { projectId: null, messages: 1 }
    ])
  })

  it('nothing yet: no model, no workspaces', () => {
    expect(computeStats([], now)).toMatchObject({ longestStreak: 0, filesChanged: 0, topModel: null, topWorkspaces: [] })
  })
})
