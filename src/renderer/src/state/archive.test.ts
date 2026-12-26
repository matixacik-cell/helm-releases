import { beforeEach, describe, expect, it, vi } from 'vitest'
import { archivedChats, automationChats, canArchive, chatsOf, INITIAL_STATE, loadState, needsYouChats, newChat, recentChats, reducer, saveState, type AppState } from './store'
import { normalizeSettings } from '@shared/settings'
import type { Chat } from '../types'

const draft = INITIAL_STATE.draft
const withChat = (s: AppState, patch: Partial<Chat> = {}, projectId: string | null = null): [AppState, Chat] => {
  const chat = { ...newChat(projectId, draft, 'hello', 1000), ...patch }
  return [reducer(s, { type: 'chat/create', chat }), chat]
}

describe('archive', () => {
  it('hides it from every list and keeps everything', () => {
    const [s0, a] = withChat(INITIAL_STATE, { pinned: true, sessionId: 'S1', timeline: [{ kind: 'user', id: 'u', text: 'hi' }] })
    const s = reducer(reducer({ ...s0, selectedChatId: null }, { type: 'chat/mark-unread', id: a.id }), { type: 'chat/archive', id: a.id, at: 5000 })
    expect(recentChats(s)).toEqual([])
    expect(needsYouChats(s)).toEqual([])
    expect(archivedChats(s).map((c) => c.id)).toEqual([a.id])
    expect(s.chats[a.id]).toMatchObject({ pinned: true, needsYou: true, sessionId: 'S1', archivedAt: 5000 })
    expect(s.chats[a.id]?.timeline).toEqual(a.timeline)
  })

  it('hides workspace chats and automation runs too', () => {
    const project = { id: 'p', name: 'p', path: '/p', color: '#fff' }
    const [s0, a] = withChat({ ...INITIAL_STATE, projects: [project] }, {}, 'p')
    const [s1, b] = withChat(s0, { automation: { id: 'x', runId: 'r', name: 'n' } })
    let s = reducer(s1, { type: 'chat/archive', id: a.id, at: 1 })
    s = reducer(s, { type: 'chat/archive', id: b.id, at: 2 })
    expect(chatsOf(s, 'p')).toEqual([])
    expect(automationChats(s)).toEqual([])
    expect(archivedChats(s).map((c) => c.id)).toEqual([b.id, a.id])
  })

  it('leaves the open chat and forgets it in back/forward', () => {
    const [s0, a] = withChat(INITIAL_STATE)
    expect(s0.selectedChatId).toBe(a.id)
    const s = reducer(s0, { type: 'chat/archive', id: a.id, at: 1 })
    expect(s.selectedChatId).toBeNull()
    expect(s.history.stack).not.toContain(a.id)
  })

  it('refuses a running chat', () => {
    const [s0, run] = withChat(INITIAL_STATE, { running: true })
    expect(reducer(s0, { type: 'chat/archive', id: run.id, at: 1 })).toBe(s0)
    expect(canArchive(s0.chats[run.id] as Chat)).toBe(false)
  })

  it('restore brings it back exactly as it was (the brain restarts on the next message)', () => {
    const [s0, a] = withChat(INITIAL_STATE, { pinned: true, sessionId: 'S1', engine: { brain: 'claude', access: 'full' } })
    const unread = reducer({ ...s0, selectedChatId: null }, { type: 'chat/mark-unread', id: a.id })
    const before = unread.chats[a.id] as Chat
    const archived = reducer(unread, { type: 'chat/archive', id: a.id, at: 9 })
    expect(archived.chats[a.id]?.engine).toBeUndefined()
    const back = reducer(archived, { type: 'chat/restore', id: a.id })
    const { engine: _e, ...expected } = before
    expect(back.chats[a.id]).toEqual(expected)
    expect(needsYouChats(back).map((c) => c.id)).toEqual([a.id])
    expect(back.selectedChatId).toBeNull()
  })

  it('Undo on the open chat opens it again', () => {
    const [s0, a] = withChat(INITIAL_STATE)
    const s = reducer(reducer(s0, { type: 'chat/archive', id: a.id, at: 9 }), { type: 'chat/restore', id: a.id, select: true })
    expect(s.selectedChatId).toBe(a.id)
    expect(s.chats[a.id]?.archivedAt).toBeUndefined()
  })

  describe('between launches', () => {
    beforeEach(() => {
      const store = new Map<string, string>()
      vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) })
    })
    it('round-trips through saving', () => {
      const [s0, a] = withChat(INITIAL_STATE, { timeline: [{ kind: 'user', id: 'u', text: 'kept' }] })
      saveState(reducer(s0, { type: 'chat/archive', id: a.id, at: 77 }))
      const loaded = loadState()
      expect(loaded.chats[a.id]?.archivedAt).toBe(77)
      expect(loaded.chats[a.id]?.timeline).toEqual([{ kind: 'user', id: 'u', text: 'kept' }])
      expect(recentChats(loaded)).toEqual([])
    })
  })
})

describe('the Archived nav item', () => {
  it('stays in More on a saved sidebar from before it existed', () => {
    const s = normalizeSettings({ sidebar: { order: ['automations', 'sites', 'together', 'knowledge', 'skills', 'terminal', 'wiki'], hidden: ['terminal', 'wiki'] } })
    expect(s.sidebar.hidden).toContain('archive')
    expect(s.sidebar.order).toContain('archive')
  })
  it('a sidebar that already has it keeps the user\'s choice', () => {
    const s = normalizeSettings({ sidebar: { order: ['archive', 'automations'], hidden: [] } })
    expect(s.sidebar.hidden).not.toContain('archive')
  })
})
