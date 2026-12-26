/**
 * Saving through main (window.helm.state): only what changed goes over, the first save takes the chats
 * out of localStorage, and the way out of the window saves without waiting.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { StatePatch } from '@shared/ipc'
import { INITIAL_STATE, loadState, newChat, reducer, saveState, type AppState } from './store'

const STORAGE_KEY = 'helm.state.v1'
// A node test: a window and a localStorage of its own (the real ones belong to the browser).
const bag = new Map<string, string>()
const fakeStorage = { getItem: (k: string) => bag.get(k) ?? null, setItem: (k: string, v: string) => void bag.set(k, v), removeItem: (k: string) => void bag.delete(k), clear: () => bag.clear() }
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: fakeStorage })
Object.defineProperty(globalThis, 'window', { configurable: true, value: globalThis })
type Fake = { rows: Map<string, string>; meta: Map<string, string>; patches: StatePatch[]; sync: StatePatch[]; refuse: boolean }

function fakeMain(): Fake {
  const f: Fake = { rows: new Map(), meta: new Map(), patches: [], sync: [], refuse: false }
  const apply = (p: StatePatch) => {
    for (const [id, json] of Object.entries(p.chats ?? {})) f.rows.set(id, json)
    for (const [id, dot] of Object.entries(p.dotChats ?? {})) {
      f.rows.set(id, JSON.stringify({ ...JSON.parse(dot.head), timeline: dot.parts.flatMap((part) => JSON.parse(part)) }))
    }
    for (const id of p.removed ?? []) f.rows.delete(id)
    for (const [k, v] of Object.entries(p.meta ?? {})) f.meta.set(k, v)
  }
  const load = () => {
    if (!f.rows.size && !f.meta.size) return null
    const fields = [`"chats":{${[...f.rows].map(([id, j]) => `${JSON.stringify(id)}:${j}`).join(',')}}`]
    for (const [k, v] of f.meta) fields.push(`"${k}":${v}`)
    return `{${fields.join(',')}}`
  }
  ;(window as unknown as { helm: unknown }).helm = {
    state: {
      loadSync: load,
      save: async (p: StatePatch) => {
        f.patches.push(p)
        if (f.refuse) return false
        apply(p)
        return true
      },
      saveSync: (p: StatePatch) => {
        f.sync.push(p)
        if (f.refuse) return false
        apply(p)
        return true
      }
    }
  }
  return f
}

const flush = () => new Promise((r) => setTimeout(r, 0))
const withChats = (...titles: string[]): AppState => titles.reduce((s, t, i) => reducer(s, { type: 'chat/create', chat: newChat(null, s.draft, t, 1000 + i) }), INITIAL_STATE)

describe('saving through main', () => {
  let main: Fake
  beforeEach(() => {
    localStorage.clear()
    main = fakeMain()
  })
  afterEach(() => {
    delete (window as unknown as { helm?: unknown }).helm
    localStorage.clear()
  })

  it('sends everything once, then only the chats that changed, and the gone ones', async () => {
    const s1 = withChats('one', 'two')
    saveState(s1)
    await flush()
    expect(Object.keys(main.patches[0]!.chats!).sort()).toEqual(Object.keys(s1.chats).sort())
    expect(main.patches[0]!.meta).toMatchObject({ projects: '[]' })
    // The same state again: nothing to send.
    saveState(s1)
    await flush()
    expect(main.patches.length).toBe(1)
    // One chat renamed, one deleted.
    const [a, b] = Object.keys(s1.chats)
    const s2 = reducer(reducer(s1, { type: 'chat/rename', id: a!, title: 'renamed' }), { type: 'chat/delete', id: b! })
    saveState(s2)
    await flush()
    const p = main.patches[1]!
    expect(Object.keys(p.chats!)).toEqual([a])
    expect(p.removed).toEqual([b])
    expect(JSON.parse(main.rows.get(a!)!).title).toBe('renamed')
    expect(main.rows.has(b!)).toBe(false)
    // What main holds loads back.
    expect(Object.keys(loadState().chats)).toEqual([a])
  })

  it('the first launch with main empty takes the chats from localStorage and moves the old blob aside', async () => {
    const s = withChats('old')
    const [id] = Object.keys(s.chats)
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ chats: s.chats, projects: [] }))
    const loaded = loadState()
    expect(Object.keys(loaded.chats)).toEqual([id])
    saveState(loaded)
    await flush()
    expect(main.rows.has(id!)).toBe(true)
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
    expect(localStorage.getItem(`${STORAGE_KEY}.moved`)).toContain(id)
    // From now on main is the source, even with the moved blob around.
    expect(Object.keys(loadState().chats)).toEqual([id])
  })

  it('on the way out it saves without waiting; when main refuses, localStorage keeps the state', async () => {
    const s = withChats('bye')
    saveState(s, { sync: true })
    expect(main.sync.length).toBe(1)
    expect(main.rows.size).toBe(1)
    main.refuse = true
    const s2 = reducer(s, { type: 'chat/rename', id: Object.keys(s.chats)[0]!, title: 'kept locally' })
    saveState(s2)
    await flush()
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).chats[Object.keys(s.chats)[0]!].title).toBe('kept locally')
  })

  it('without main (tests, the browser) localStorage is used as before', () => {
    delete (window as unknown as { helm?: unknown }).helm
    const s = withChats('plain')
    saveState(s)
    expect(Object.keys(loadState().chats)).toEqual(Object.keys(s.chats))
  })

  it('saves a long Dot in parts and restores all its rows through the usual load path', async () => {
    const id = 'dot_long'
    const timeline = Array.from({ length: 130 }, (_, i) => ({ kind: 'text' as const, id: String(i), text: `Reply ${i}.`, done: true }))
    const chat = { ...newChat(null, INITIAL_STATE.draft, 'Long Dot'), id, timeline }
    const state = { ...INITIAL_STATE, chats: { [id]: chat } }
    saveState(state)
    await flush()
    const first = main.patches[0]?.dotChats?.[id]
    expect(first?.parts).toHaveLength(5)
    expect(main.patches[0]?.chats).toBeUndefined()
    expect(loadState().chats[id]?.timeline).toEqual(timeline)
    const next = [...timeline.slice(0, -1), { ...timeline.at(-1)!, text: 'Updated reply.' }]
    saveState({ ...state, chats: { [id]: { ...chat, timeline: next } } }, { sync: true })
    expect(main.sync[0]?.dotChats?.[id]?.parts.slice(0, -1)).toEqual(first?.parts.slice(0, -1))
    expect(loadState().chats[id]?.timeline).toEqual(next)
  })
})
