import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { notificationFor } from './controller'
import { hiddenCount, visibleItems } from '../lib/chat-window'
import { computeStats } from '../lib/stats'
import { choiceOf, INITIAL_STATE, loadState, newChat, recentChats, reducer, saveState, type AppState } from './store'

const T0 = 1_780_000_000_000

const start = (): { s: AppState; id: string } => {
  let s = reducer(INITIAL_STATE, { type: 'project/add', project: { id: 'p1', name: 'site', path: '/x/site', color: '#5ba4f7' } })
  const chat = newChat('p1', s.draft, 'hello', 1, s.settings.models.claude)
  s = reducer(s, { type: 'chat/create', chat })
  s = reducer(s, { type: 'chat/engine-event', event: { type: 'session', chatId: chat.id, sessionId: 'S1' } })
  return { s, id: chat.id }
}

describe('model + effort in the store', () => {
  it('new chats start from the remembered choice (default Claude Opus 5.6 on High)', () => {
    const { s, id } = start()
    expect(choiceOf(s, s.chats[id]!)).toEqual({ model: 'opus', effort: 'high' })
  })

  it('changing effort mid-chat keeps the conversation and becomes the default for new chats', () => {
    let { s, id } = start()
    s = reducer(s, { type: 'chat/set-effort', id, effort: 'max' })
    expect(s.chats[id]).toMatchObject({ effort: 'max', sessionId: 'S1' })
    expect(s.settings.models.claude.effort).toBe('max')
    s = reducer(s, { type: 'chat/set-model', id, brain: 'claude', model: 'haiku' })
    expect(s.chats[id]).toMatchObject({ model: 'haiku', effort: 'max', sessionId: 'S1' })
    expect(s.settings.models.claude).toEqual({ model: 'haiku', effort: 'max' })
  })

  it("picking the other brain's model switches brain, drops the session and uses that brain's own effort", () => {
    let { s, id } = start()
    s = reducer(s, { type: 'chat/set-model', id, brain: 'deepseek', model: 'DeepSeek-V4.1-Flash' })
    expect(s.chats[id]).toMatchObject({ brain: 'deepseek', model: 'DeepSeek-V4.1-Flash', effort: 'low' })
    expect(s.chats[id]?.sessionId).toBeUndefined()
  })

  it('a bad effort for the brain falls back to its default', () => {
    let { s, id } = start()
    s = reducer(s, { type: 'chat/set-effort', id, effort: 'off' }) // a DeepSeek level, not Claude's
    expect(s.chats[id]?.effort).toBe('high')
  })
})

describe('/clear, /compact, /help', () => {
  const say = (s: AppState, id: string, text: string) => {
    const next = reducer(s, { type: 'chat/user-message', id, text })
    return reducer(next, { type: 'chat/engine-event', event: { type: 'turn-done', chatId: id, reason: 'complete' } })
  }
  /** A chat with something in it to clear. */
  const talked = (): { s: AppState; id: string } => {
    const { s, id } = start()
    return { s: say(s, id, 'before the clear'), id }
  }

  it('/clear forgets the session and the meter, keeps the old items saved, adds a line', () => {
    let { s, id } = talked()
    s = reducer(s, { type: 'chat/engine-event', event: { type: 'usage', chatId: id, usedTokens: 900, limitTokens: 1000 } })
    s = reducer(s, { type: 'chat/engine-started', id, brain: 'claude', access: 'full', model: 'opus', effort: 'high' })
    s = reducer(s, { type: 'chat/clear', id })
    const c = s.chats[id]!
    expect(c.sessionId).toBeUndefined()
    expect(c.engine).toBeUndefined()
    expect(c.usage).toBeUndefined()
    expect(c.timeline.at(-1)).toMatchObject({ kind: 'marker', label: expect.stringMatching(/fresh conversation/) })
  })

  describe('/clear empties the screen', () => {
    it('hides everything up to and including its line, and only that', () => {
      let { s, id } = talked()
      s = reducer(s, { type: 'chat/clear', id })
      expect(visibleItems(s.chats[id]!)).toEqual([])
      expect(hiddenCount(s.chats[id]!)).toBe(s.chats[id]!.timeline.length)
      expect(s.chats[id]!.timeline.length).toBeGreaterThan(1)
      s = say(s, id, 'after the clear')
      expect(visibleItems(s.chats[id]!).filter((i) => i.kind === 'user').map((i) => (i as { text: string }).text)).toEqual(['after the clear'])
    })

    it('Show reveals the old items and the divider', () => {
      let { s, id } = talked()
      s = reducer(s, { type: 'chat/clear', id })
      const all = s.chats[id]!.timeline
      s = reducer(s, { type: 'chat/show-cleared', id })
      expect(hiddenCount(s.chats[id]!)).toBe(0)
      expect(visibleItems(s.chats[id]!)).toEqual(all)
    })

    it.each(['running', 'paused'] as const)('a %s goal ends', (status) => {
      let { s, id } = talked()
      s = { ...s, chats: { ...s.chats, [id]: { ...s.chats[id]!, goal: { text: 'x', limit: 5, turn: 2, status, recent: [], startedAt: T0, startItem: 'u', toldEpoch: 0 } } } }
      s = reducer(s, { type: 'chat/clear', id })
      expect(s.chats[id]!.goal).toBeUndefined()
    })

    it('keeps the title, the sidebar order and the Profile counts', () => {
      let { s, id } = talked()
      s = say(s, id, 'one more')
      const before = s.chats[id]!
      const stats = computeStats(Object.values(s.chats), T0)
      s = reducer(s, { type: 'chat/clear', id })
      const c = s.chats[id]!
      expect(c.title).toBe(before.title)
      expect(c.updatedAt).toBe(before.updatedAt)
      expect(computeStats(Object.values(s.chats), T0)).toEqual(stats)
      expect(c.timeline.filter((i) => i.kind === 'user')).toEqual(before.timeline.filter((i) => i.kind === 'user'))
    })

    it('touches no other chat', () => {
      let { s, id } = talked()
      const other = { ...s.chats[id]!, id: 'other' }
      s = { ...s, chats: { ...s.chats, other } }
      s = reducer(s, { type: 'chat/clear', id })
      expect(s.chats.other).toBe(other)
    })

    it('/clear twice does not stack dividers, and hides what Show revealed', () => {
      let { s, id } = talked()
      s = reducer(s, { type: 'chat/clear', id })
      const once = s.chats[id]!.timeline.length
      s = reducer(s, { type: 'chat/clear', id })
      expect(s.chats[id]!.timeline).toHaveLength(once)
      s = reducer(s, { type: 'chat/show-cleared', id })
      s = reducer(s, { type: 'chat/clear', id })
      expect(s.chats[id]!.timeline).toHaveLength(once)
      expect(visibleItems(s.chats[id]!)).toEqual([])
    })

    it('a chat with nothing in it gets no line and hides nothing', () => {
      let { s, id } = start()
      s = reducer(s, { type: 'chat/clear', id })
      expect(s.chats[id]!.timeline).toEqual([])
      expect(s.chats[id]!.hiddenThrough).toBeUndefined()
    })

    it('a line that is gone (an old edit cut it) hides nothing', () => {
      const { s, id } = talked()
      expect(hiddenCount({ ...s.chats[id]!, hiddenThrough: 'nope' })).toBe(0)
    })

    it('survives a restart', () => {
      const mem = new Map<string, string>()
      ;(globalThis as { localStorage?: unknown }).localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => mem.set(k, v), removeItem: (k: string) => mem.delete(k) }
      let { s, id } = talked()
      s = reducer(s, { type: 'chat/clear', id })
      saveState(s)
      const back = loadState().chats[id]!
      expect(back.hiddenThrough).toBe(s.chats[id]!.hiddenThrough)
      expect(visibleItems(back)).toEqual([])
    })
  })

  it('Claude compares like with like, and the meter lands on the real size straight away', () => {
    let { s, id } = start()
    s = reducer(s, { type: 'chat/engine-event', event: { type: 'usage', chatId: id, usedTokens: 20_000, limitTokens: 1_000_000 } })
    s = { ...s, chats: { ...s.chats, [id]: { ...s.chats[id]!, brain: 'claude', usage: { usedTokens: 46_000, limitTokens: 1_000_000, fixed: 20_000, fixedBrain: 'claude' } } } }
    s = reducer(s, { type: 'chat/compact-start', id })
    s = reducer(s, { type: 'chat/engine-event', event: { type: 'compacted', chatId: id, tokensBefore: 46_000, tokensAfter: 3_000 } })
    // Claude's own usage report that follows (the summary alone) must not win.
    s = reducer(s, { type: 'chat/engine-event', event: { type: 'usage', chatId: id, usedTokens: 3_000, limitTokens: 1_000_000 } })
    s = reducer(s, { type: 'chat/engine-event', event: { type: 'turn-done', chatId: id, reason: 'complete' } })
    const c = s.chats[id]!
    expect(c.timeline.at(-1)).toMatchObject({ kind: 'marker', label: 'Conversation compressed · 26k → 3k' })
    expect(c.usage).toMatchObject({ usedTokens: 23_000, limitTokens: 1_000_000 })
  })

  it('a compress that worked is not a "Done · Worked for..." notification; one that failed is news', () => {
    let { s, id } = start()
    s = reducer(s, { type: 'chat/compact-start', id })
    expect(notificationFor(s, { type: 'turn-done', chatId: id, reason: 'complete' }, new Map())).toBeNull()
    expect(notificationFor(s, { type: 'turn-done', chatId: id, reason: 'error' }, new Map())?.body).toMatch(/problem/)
  })

  it('/compact: running while it works, a calm divider, no "Worked for" line', () => {
    let { s, id } = start()
    s = reducer(s, { type: 'chat/compact-start', id })
    expect(s.chats[id]).toMatchObject({ running: true, compacting: true })
    s = reducer(s, { type: 'chat/engine-event', event: { type: 'compacted', chatId: id, tokensBefore: 12_300, tokensAfter: 2_050 } })
    s = reducer(s, { type: 'chat/engine-event', event: { type: 'turn-done', chatId: id, reason: 'complete' } })
    const c = s.chats[id]!
    expect(c.running).toBe(false)
    expect(c.compacting).toBe(false)
    expect(c.timeline.at(-1)).toEqual({ kind: 'marker', id: expect.any(String), label: 'Conversation compressed · 12k → 2k' })
    expect(c.timeline.some((i) => i.kind === 'worked')).toBe(false)
  })

  it('/help adds the help card (never sent to the brain)', () => {
    let { s, id } = start()
    s = reducer(s, { type: 'chat/help', id })
    expect(s.chats[id]?.timeline.at(-1)?.kind).toBe('help')
  })

  it('a sent message remembers its skill chips', () => {
    let { s, id } = start()
    s = reducer(s, { type: 'chat/user-message', id, text: 'Make it nicer', skills: ['website-design'] })
    expect(s.chats[id]?.timeline.at(-1)).toMatchObject({ kind: 'user', skills: ['website-design'] })
  })
})

describe('settings + workspaces', () => {
  it('settings open/close; selecting a chat or New Task closes them', () => {
    let { s, id } = start()
    s = reducer(s, { type: 'settings/open', page: 'subscriptions' })
    expect(s.settingsPage).toBe('subscriptions')
    s = reducer(s, { type: 'chat/select', id })
    expect(s.settingsPage).toBeNull()
    s = reducer(s, { type: 'settings/open', page: 'about' })
    s = reducer(s, { type: 'task/new' })
    expect(s.settingsPage).toBeNull()
  })

  it('a new default access shows at once on New Task and never moves its AI; settings are validated', () => {
    let { s } = start()
    s = reducer(s, { type: 'settings/set', settings: { ...DEFAULT_SETTINGS, general: { ...DEFAULT_SETTINGS.general, defaultBrain: 'deepseek', defaultAccess: 'ask' } } })
    expect(s.draft).toEqual({ brain: 'claude', access: 'ask' })
    s = reducer(s, { type: 'settings/set', settings: { ...s.settings, appearance: { ...s.settings.appearance, textSize: 'huge' as never } } })
    expect(s.settings.appearance.textSize).toBe('default')
  })

  it('icon, rename (display name only) and remove (chats keep their folder, move to Recent tasks)', () => {
    let { s, id } = start()
    s = reducer(s, { type: 'project/set-icon', id: 'p1', icon: { kind: 'emoji', emoji: '🎮' } })
    expect(s.projects[0]?.icon).toEqual({ kind: 'emoji', emoji: '🎮' })
    s = reducer(s, { type: 'project/set-icon', id: 'p1', icon: null })
    expect(s.projects[0]?.icon).toBeUndefined()
    s = reducer(s, { type: 'project/rename', id: 'p1', name: '  Roblox  ' })
    expect(s.projects[0]).toMatchObject({ name: 'Roblox', path: '/x/site' })
    s = reducer(s, { type: 'project/rename', id: 'p1', name: '   ' })
    expect(s.projects[0]?.name).toBe('Roblox')
    s = reducer(s, { type: 'project/remove', id: 'p1' })
    expect(s.projects).toEqual([])
    expect(s.chats[id]).toMatchObject({ projectId: null, dir: '/x/site', sessionId: 'S1' })
    expect(recentChats(s).map((c) => c.id)).toEqual([id])
  })
})
