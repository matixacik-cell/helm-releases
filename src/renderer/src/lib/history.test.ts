import { describe, expect, it } from 'vitest'
import { canGoBack, canGoForward, current, EMPTY_HISTORY, forget, go, visit } from './history'

describe('back/forward history', () => {
  it('visits, goes back and forward, and drops forward entries on a new visit', () => {
    let h = visit(visit(visit(EMPTY_HISTORY, 'a'), 'b'), 'c')
    expect(current(h)).toBe('c')
    h = go(h, -1)
    expect(current(h)).toBe('b')
    expect(canGoForward(h)).toBe(true)
    h = visit(h, 'd')
    expect(h.stack).toEqual(['a', 'b', 'd'])
    expect(canGoForward(h)).toBe(false)
    expect(canGoBack(h)).toBe(true)
  })

  it('ignores re-visiting the current chat and clamps at the ends', () => {
    const h = visit(EMPTY_HISTORY, 'a')
    expect(visit(h, 'a')).toBe(h)
    expect(go(h, -1)).toBe(h)
    expect(go(h, 1)).toBe(h)
  })

  it('forgets a deleted chat and keeps a sensible position', () => {
    const h = go(visit(visit(visit(EMPTY_HISTORY, 'a'), 'b'), 'c'), -1) // at b
    const f = forget(h, 'b')
    expect(f.stack).toEqual(['a', 'c'])
    expect(current(f)).toBe('a')
    expect(forget(visit(EMPTY_HISTORY, 'a'), 'a')).toEqual({ stack: [], index: -1 })
  })
})
