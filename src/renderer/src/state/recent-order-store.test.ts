/**
 * The order of Recent tasks in the app state: kept beside the chats, never in
 * them; a new chat on top; an order that is missing or broken changes nothing.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { INITIAL_STATE, loadState, newChat, orderedRecentChats, recentChats, reducer, serializeState, type AppState } from './store'

const bag = new Map<string, string>()
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: { getItem: (k: string) => bag.get(k) ?? null, setItem: (k: string, v: string) => void bag.set(k, v), removeItem: (k: string) => void bag.delete(k), clear: () => bag.clear() }
})
beforeEach(() => bag.clear())

/** Three chats, a the oldest: today's order is c, b, a. */
function three(): { state: AppState; a: string; b: string; c: string } {
  let state = INITIAL_STATE
  const made = ['A', 'B', 'C'].map((title, i) => newChat(null, state.draft, title, 1000 + i))
  for (const chat of made) state = reducer(state, { type: 'chat/create', chat })
  return { state, a: made[0]!.id, b: made[1]!.id, c: made[2]!.id }
}
const ids = (state: AppState) => orderedRecentChats(state).map((c) => c.id)

describe('Recent tasks order in the store', () => {
  it('with no order the list is today\'s: newest first', () => {
    const { state, a, b, c } = three()
    expect(state.recentOrder).toEqual([])
    expect(ids(state)).toEqual([c, b, a])
    expect(ids(state)).toEqual(recentChats(state, Infinity).map((x) => x.id))
  })

  it('a drop keeps the list the user made, and changes no chat', () => {
    const { state, a, b, c } = three()
    const next = reducer(state, { type: 'recent/order', order: [a, c, b] })
    expect(ids(next)).toEqual([a, c, b])
    expect(next.chats).toBe(state.chats)
    expect(reducer(next, { type: 'recent/order', order: [a, c, b] })).toBe(next)
  })

  it('a new chat appears on top of the ones the user placed', () => {
    const { state, a, b, c } = three()
    let next = reducer(state, { type: 'recent/order', order: [a, c, b] })
    const fresh = newChat(null, next.draft, 'New', 5000)
    next = reducer(next, { type: 'chat/create', chat: fresh })
    expect(ids(next)).toEqual([fresh.id, a, c, b])
  })

  it('a placed chat keeps its place when it gets new messages; a deleted one just leaves', () => {
    const { state, a, b, c } = three()
    let next = reducer(state, { type: 'recent/order', order: [a, c, b] })
    next = { ...next, chats: { ...next.chats, [b]: { ...next.chats[b]!, updatedAt: 9000 } } }
    expect(recentChats(next, Infinity)[0]!.id).toBe(b)
    expect(ids(next)).toEqual([a, c, b])
    next = reducer(next, { type: 'chat/delete', id: c })
    expect(ids(next)).toEqual([a, b])
  })

  it('survives a restart; every chat is saved exactly as before', () => {
    const { state, a, b, c } = three()
    const before = JSON.parse(serializeState(state)) as { chats: Record<string, unknown>; recentOrder: unknown }
    const next = reducer(state, { type: 'recent/order', order: [b, a, c] })
    const saved = serializeState(next)
    const after = JSON.parse(saved) as { chats: Record<string, unknown>; recentOrder: unknown }
    expect(after.chats).toEqual(before.chats)
    expect(after.recentOrder).toEqual([b, a, c])
    localStorage.setItem('helm.state.v1', saved)
    expect(ids(loadState())).toEqual([b, a, c])
  })

  it('a save from before the feature, or a broken order, loads as today\'s order with every chat there', () => {
    const { state, a, b, c } = three()
    const old = JSON.parse(serializeState(state)) as Record<string, unknown>
    delete old.recentOrder
    localStorage.setItem('helm.state.v1', JSON.stringify(old))
    expect(loadState().recentOrder).toEqual([])
    expect(ids(loadState())).toEqual([c, b, a])
    for (const broken of ['oops', { a: 1 }, [1, null, {}], ['not-a-chat']]) {
      localStorage.setItem('helm.state.v1', JSON.stringify({ ...old, recentOrder: broken }))
      const loaded = loadState()
      expect(Object.keys(loaded.chats).sort()).toEqual([a, b, c].sort())
      expect(ids(loaded)).toEqual([c, b, a])
    }
  })
})
