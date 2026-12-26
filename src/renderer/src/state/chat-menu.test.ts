import { describe, expect, it } from 'vitest'
import { chatsOf, INITIAL_STATE, loadState, needsYouChats, newChat, recentChats, reducer, saveState, type AppState } from './store'

const at = (s: AppState, title: string, t: number, projectId: string | null = null) => {
  const c = newChat(projectId, s.draft, title, t)
  return { s: reducer(s, { type: 'chat/create', chat: c }), id: c.id }
}

describe('task menu (right-click a chat)', () => {
  it('pinned chats sit at the top of Recent tasks and their workspace, newest first among themselves; unpin puts them back', () => {
    let s = reducer(INITIAL_STATE, { type: 'project/add', project: { id: 'p1', name: 'site', path: '/x/site', color: '#fff' } })
    const a = at(s, 'old', 1)
    const b = at(a.s, 'mid', 2)
    const c = at(b.s, 'new', 3)
    s = c.s
    expect(recentChats(s).map((x) => x.title)).toEqual(['new', 'mid', 'old'])
    s = reducer(s, { type: 'chat/pin', id: a.id, pinned: true })
    s = reducer(s, { type: 'chat/pin', id: b.id, pinned: true })
    expect(recentChats(s).map((x) => x.title)).toEqual(['mid', 'old', 'new'])
    s = reducer(s, { type: 'chat/pin', id: b.id, pinned: false })
    expect(recentChats(s).map((x) => x.title)).toEqual(['old', 'new', 'mid'])
    expect('pinned' in s.chats[b.id]!).toBe(false)
    // Same order rule inside a workspace.
    const w1 = at(s, 'w-old', 4, 'p1')
    const w2 = at(w1.s, 'w-new', 5, 'p1')
    s = reducer(w2.s, { type: 'chat/pin', id: w1.id, pinned: true })
    expect(chatsOf(s, 'p1').map((x) => x.title)).toEqual(['w-old', 'w-new'])
  })

  it('a pin survives a restart (saved with the chat)', () => {
    const store = new Map<string, string>()
    const ls = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) }
    const prev = (globalThis as { localStorage?: unknown }).localStorage
    ;(globalThis as { localStorage?: unknown }).localStorage = ls
    try {
      const a = at(INITIAL_STATE, 'keep me', 1)
      saveState(reducer(a.s, { type: 'chat/pin', id: a.id, pinned: true }))
      expect(loadState().chats[a.id]?.pinned).toBe(true)
    } finally {
      ;(globalThis as { localStorage?: unknown }).localStorage = prev
    }
  })

  it('rename trims and ignores a blank name', () => {
    const a = at(INITIAL_STATE, 'first', 1)
    let s = reducer(a.s, { type: 'chat/rename', id: a.id, title: '  Landing page  ' })
    expect(s.chats[a.id]?.title).toBe('Landing page')
    s = reducer(s, { type: 'chat/rename', id: a.id, title: '   ' })
    expect(s.chats[a.id]?.title).toBe('Landing page')
  })

  it('mark as unread puts it back in Needs you; mark as read takes it out', () => {
    const a = at(INITIAL_STATE, 'x', 1)
    const b = at(a.s, 'y', 2) // looking at y
    let s = reducer(b.s, { type: 'chat/mark-unread', id: a.id })
    expect(needsYouChats(s).map((c) => c.id)).toEqual([a.id])
    s = reducer(s, { type: 'chat/mark-done', id: a.id })
    expect(needsYouChats(s)).toHaveLength(0)
  })

  it('delete removes a pinned, open chat and goes home', () => {
    const a = at(INITIAL_STATE, 'x', 1)
    let s = reducer(a.s, { type: 'chat/pin', id: a.id, pinned: true })
    expect(s.selectedChatId).toBe(a.id)
    s = reducer(s, { type: 'chat/delete', id: a.id })
    expect(s.chats[a.id]).toBeUndefined()
    expect(s.selectedChatId).toBeNull()
    expect(recentChats(s)).toHaveLength(0)
  })
})
