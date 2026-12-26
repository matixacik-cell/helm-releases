import { describe, expect, it, beforeEach } from 'vitest'
import { INITIAL_STATE, loadState, newChat, reconcilePanes, reducer, savePanes, type Action, type AppState } from './store'
import { focusedPane, leaves, paneCount } from '../lib/split-layout'
import type { Chat } from '../types'

const chat = (id: string, projectId: string | null = null): Chat => ({ ...newChat(projectId, { brain: 'claude', access: 'full' }, id), id })

function setup(...ids: string[]): AppState {
  let s = INITIAL_STATE
  for (const id of ids) s = { ...s, chats: { ...s.chats, [id]: chat(id) } }
  return s
}
const run = (s: AppState, ...actions: Action[]) => actions.reduce(reducer, s)
const open = (s: AppState) => leaves(s.panes.root).map((p) => p.chatId)

describe('split view in the app state', () => {
  it('opening a chat fills the focused pane', () => {
    const s = run(setup('a'), { type: 'chat/select', id: 'a' })
    expect(open(s)).toEqual(['a'])
    expect(s.selectedChatId).toBe('a')
  })

  it('Cmd+D opens a New Task beside it and focuses it', () => {
    const s = run(setup('a'), { type: 'chat/select', id: 'a' }, { type: 'split/open', side: 'right', chatId: null })
    expect(open(s)).toEqual(['a', null])
    expect(s.selectedChatId).toBeNull()
  })

  it('a message from the empty pane lands in that pane', () => {
    const s = run(setup('a'), { type: 'chat/select', id: 'a' }, { type: 'split/open', side: 'right', chatId: null }, { type: 'chat/create', chat: chat('b') })
    expect(open(s)).toEqual(['a', 'b'])
    expect(s.selectedChatId).toBe('b')
  })

  it('clicking a chat opens it in the focused pane', () => {
    const s = run(setup('a', 'b', 'c'), { type: 'chat/select', id: 'a' }, { type: 'split/open', side: 'right', chatId: 'b' }, { type: 'chat/select', id: 'c' })
    expect(open(s)).toEqual(['a', 'c'])
  })

  it('a chat already in a pane takes the focus there, never twice', () => {
    const s = run(setup('a', 'b'), { type: 'chat/select', id: 'a' }, { type: 'split/open', side: 'right', chatId: 'b' }, { type: 'chat/select', id: 'a' })
    expect(open(s)).toEqual(['a', 'b'])
    expect(focusedPane(s.panes).chatId).toBe('a')
    expect(s.selectedChatId).toBe('a')
    const again = reducer(s, { type: 'split/open', side: 'bottom', chatId: 'b' })
    expect(paneCount(again.panes)).toBe(2)
    expect(again.selectedChatId).toBe('b')
  })

  it('dropping on a pane replaces what it shows', () => {
    let s = run(setup('a', 'b', 'c'), { type: 'chat/select', id: 'a' }, { type: 'split/open', side: 'right', chatId: 'b' })
    const left = leaves(s.panes.root)[0]!.id
    s = reducer(s, { type: 'split/replace', paneId: left, chatId: 'c' })
    expect(open(s)).toEqual(['c', 'b'])
    expect(s.selectedChatId).toBe('c')
  })

  it('focus moves carry the open chat with them', () => {
    let s = run(setup('a', 'b'), { type: 'chat/select', id: 'a' }, { type: 'split/open', side: 'right', chatId: 'b' })
    s = reducer(s, { type: 'split/move-focus', move: 'left' })
    expect(s.selectedChatId).toBe('a')
    const history = s.history
    s = reducer(s, { type: 'split/focus', paneId: leaves(s.panes.root)[1]!.id })
    expect(s.selectedChatId).toBe('b')
    expect(s.history).toBe(history)
  })

  it('never goes past 4', () => {
    let s = run(setup('a', 'b', 'c', 'd', 'e'), { type: 'chat/select', id: 'a' })
    for (const id of ['b', 'c', 'd', 'e']) s = reducer(s, { type: 'split/open', side: 'right', chatId: id })
    expect(paneCount(s.panes)).toBe(4)
    expect(open(s)).not.toContain('e')
  })

  it('closing a pane keeps the chat and returns to one pane', () => {
    const s = run(setup('a', 'b'), { type: 'chat/select', id: 'a' }, { type: 'split/open', side: 'right', chatId: 'b' }, { type: 'split/close' })
    expect(open(s)).toEqual(['a'])
    expect(s.selectedChatId).toBe('a')
    expect(s.chats.b).toBeDefined()
  })

  it('deleting a chat closes its pane; the last pane becomes a New Task', () => {
    let s = run(setup('a', 'b'), { type: 'chat/select', id: 'a' }, { type: 'split/open', side: 'right', chatId: 'b' }, { type: 'chat/delete', id: 'a' })
    expect(open(s)).toEqual(['b'])
    expect(s.selectedChatId).toBe('b')
    s = reducer(s, { type: 'chat/delete', id: 'b' })
    expect(open(s)).toEqual([null])
    expect(s.selectedChatId).toBeNull()
  })

  it('archiving a chat closes its pane and the focus stays sensible', () => {
    let s = run(setup('a', 'b'), { type: 'chat/select', id: 'a' }, { type: 'split/open', side: 'right', chatId: 'b' }, { type: 'chat/archive', id: 'a', at: 1 })
    expect(open(s)).toEqual(['b'])
    expect(s.selectedChatId).toBe('b')
    s = reducer(s, { type: 'chat/archive', id: 'b', at: 2 })
    expect(open(s)).toEqual([null])
    expect(s.selectedChatId).toBeNull()
  })

  it('a turn finishing in any open pane is not unread; one that is not open is', () => {
    const done = (id: string): Action => ({ type: 'chat/engine-event', event: { type: 'turn-done', chatId: id, reason: 'complete' } as never })
    const s = run(setup('a', 'b', 'c'), { type: 'chat/select', id: 'a' }, { type: 'split/open', side: 'right', chatId: 'b' }, done('a'), done('c'))
    expect(s.chats.a!.needsYou).toBe(false)
    expect(s.chats.c!.needsYou).toBe(true)
  })

  it('a state made with only selectedChatId gets its pane (screenshots)', () => {
    const s = reconcilePanes({ ...setup('a'), selectedChatId: 'a' })
    expect(open(s)).toEqual(['a'])
  })
})

describe('split view across restarts', () => {
  const store = new Map<string, string>()
  beforeEach(() => {
    store.clear()
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) }
    })
  })

  it('brings back the panes and the focused chat', () => {
    const s = run(setup('a', 'b'), { type: 'chat/select', id: 'a' }, { type: 'split/open', side: 'right', chatId: 'b' })
    store.set('helm.state.v1', JSON.stringify({ chats: s.chats, projects: [] }))
    savePanes(s.panes)
    const back = loadState()
    expect(open(back)).toEqual(['a', 'b'])
    expect(back.selectedChatId).toBe('b')
  })

  it('an archived chat does not come back in a pane', () => {
    const s = run(setup('a', 'b', 'c'), { type: 'chat/select', id: 'a' }, { type: 'split/open', side: 'right', chatId: 'b' }, { type: 'split/open', side: 'right', chatId: 'c' })
    savePanes(s.panes)
    const chats = { ...s.chats, c: { ...s.chats.c!, archivedAt: 5 } }
    store.set('helm.state.v1', JSON.stringify({ chats, projects: [] }))
    expect(open(loadState())).toEqual(['a', 'b'])
  })

  it('keeps an old dot conversation in history and out of restored Code panes', () => {
    const s = run(setup('a', 'b', 'dot_scout'), { type: 'chat/select', id: 'a' }, { type: 'split/open', side: 'right', chatId: 'b' }, { type: 'split/open', side: 'right', chatId: 'dot_scout' })
    savePanes(s.panes)
    store.set('helm.state.v1', JSON.stringify({ chats: s.chats, projects: [] }))
    const back = loadState()
    expect(open(back)).toEqual(['a', 'b'])
    expect(back.chats.dot_scout).toBeDefined()
  })

  it('one pane left forgets the save: the normal home screen next launch', () => {
    const s = run(setup('a', 'b'), { type: 'chat/select', id: 'a' }, { type: 'split/open', side: 'right', chatId: 'b' })
    savePanes(s.panes)
    expect(store.has('helm.panes.v1')).toBe(true)
    savePanes(reducer(s, { type: 'split/close' }).panes)
    expect(store.has('helm.panes.v1')).toBe(false)
  })
})
