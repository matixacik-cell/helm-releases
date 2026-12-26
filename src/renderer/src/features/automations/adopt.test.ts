import { describe, expect, it } from 'vitest'
import type { AdoptRun } from '@shared/automations'
import { automationChats, INITIAL_STATE, needsYouChats, reducer, recentChats } from '../../state/store'
import { notificationFor } from '../../state/controller'

const T0 = new Date(2026, 10, 7, 8, 0).getTime()

const adopt = (events: AdoptRun['events'], status: AdoptRun['run']['status'] = 'done'): AdoptRun => ({
  run: { id: 'r1', automationId: 'a1', name: 'Site check', trigger: 'schedule', status, queuedAt: T0, startedAt: T0, chatId: 'auto_r1' },
  seed: { chatId: 'auto_r1', title: 'Site check', brain: 'claude', access: 'full', model: 'haiku', effort: 'low', dir: '/tmp/x', prompt: 'Check links', createdAt: T0, automation: { id: 'a1', runId: 'r1', name: 'Site check' } },
  events
})

describe('automation runs in the window', () => {
  it('a run becomes a task built from its events, at their real times, without switching the screen', () => {
    const s = reducer(
      INITIAL_STATE,
      {
        type: 'chat/adopt',
        adopt: adopt([
          { type: 'session', chatId: 'auto_r1', sessionId: 's1', at: T0 + 100 },
          { type: 'text-delta', chatId: 'auto_r1', messageId: 'm1', text: 'All good.', at: T0 + 2000 },
          { type: 'message-done', chatId: 'auto_r1', messageId: 'm1', text: 'All good.', at: T0 + 2100 },
          { type: 'turn-done', chatId: 'auto_r1', reason: 'complete', at: T0 + 65_000 }
        ])
      }
    )
    const c = s.chats.auto_r1!
    expect(s.selectedChatId).toBeNull()
    expect(c.sessionId).toBe('s1')
    expect(c.running).toBe(false)
    expect(c.timeline[0]).toMatchObject({ kind: 'user', text: 'Check links' })
    expect(c.timeline.some((i) => i.kind === 'text' && i.text === 'All good.')).toBe(true)
    const worked = c.timeline.find((i) => i.kind === 'worked')
    expect(worked && worked.kind === 'worked' ? worked.ms : 0).toBe(65_000)
    // Its own sidebar group, not Recent tasks; never in Needs you just for finishing.
    expect(automationChats(s).map((x) => x.id)).toEqual(['auto_r1'])
    expect(recentChats(s)).toHaveLength(0)
    expect(needsYouChats(s)).toHaveLength(0)
    // A second hello does not duplicate or reset it.
    expect(reducer(s, { type: 'chat/adopt', adopt: adopt([]) })).toBe(s)
  })

  it('a live run keeps running, and the window never notifies for it (main does)', () => {
    let s = reducer(INITIAL_STATE, { type: 'chat/adopt', adopt: adopt([], 'running') })
    expect(s.chats.auto_r1!.running).toBe(true)
    s = reducer(s, { type: 'chat/engine-event', event: { type: 'turn-done', chatId: 'auto_r1', reason: 'error' } })
    expect(needsYouChats(s).map((c) => c.id)).toEqual(['auto_r1']) // a failed run IS news
    expect(notificationFor(s, { type: 'turn-done', chatId: 'auto_r1', reason: 'complete' }, new Map())).toBeNull()
  })
})
