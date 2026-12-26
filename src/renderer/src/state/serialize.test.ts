import { describe, expect, it, vi } from 'vitest'
import { serializeState, type AppState } from './store'

describe('saving state', () => {
  const chat = (id: string, text: string) => ({ id, title: text, timeline: [{ kind: 'text', id: 't', text }] })
  const state = (o: Record<string, unknown>) => ({ projects: [{ id: 'p', name: 'x"y' }], chats: { a: chat('a', 'one'), 'b"c': chat('b', 'caf\u00e9 \n') }, draft: undefined, activeProjectId: 'p', ...o }) as unknown as AppState
  const plain = (s: AppState) => {
    const { projects, chats, draft, activeProjectId } = s
    return JSON.stringify({ projects, chats, draft, activeProjectId })
  }
  it('gives exactly the text JSON.stringify gives', () => {
    for (const s of [state({}), state({ draft: { text: 'hi' } }), state({ activeProjectId: null }), state({ chats: {} })]) expect(serializeState(s)).toBe(plain(s))
  })
  it('does not turn an unchanged chat into JSON again', () => {
    const s = state({})
    serializeState(s)
    const spy = vi.spyOn(JSON, 'stringify')
    serializeState(s)
    const big = spy.mock.calls.filter(([v]) => (v as { timeline?: unknown })?.timeline !== undefined)
    spy.mockRestore()
    expect(big).toEqual([])
  })
  it('a replaced chat shows up', () => {
    const s = state({})
    serializeState(s)
    const next = { ...s, chats: { ...s.chats, a: chat('a', 'changed') } } as unknown as AppState
    expect(serializeState(next)).toBe(plain(next))
  })
})
