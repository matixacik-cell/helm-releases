import { describe, expect, it } from 'vitest'
import { WINDOW, WINDOW_ALL, windowStart } from './chat-window'
import type { TimelineItem } from '../types'

/** `turns` turns of 5 items each: user, tools, text, changes, worked. */
function chat(turns: number): TimelineItem[] {
  const out: TimelineItem[] = []
  for (let t = 0; t < turns; t++) {
    out.push({ kind: 'user', id: `u${t}`, text: 'hi' })
    out.push({ kind: 'tools', id: `t${t}`, steps: [] })
    out.push({ kind: 'text', id: `x${t}`, text: 'ok', done: true })
    out.push({ kind: 'changes', id: `c${t}`, files: [], saved: true })
    out.push({ kind: 'worked', id: `w${t}`, ms: 1 })
  }
  return out
}

describe('chat window (long chats draw their latest turns first)', () => {
  it('short chats are drawn whole', () => {
    expect(windowStart(chat(0))).toBe(0)
    expect(windowStart(chat(WINDOW_ALL / 5))).toBe(0)
  })
  it('a long chat starts about WINDOW items back, on a turn start', () => {
    const tl = chat(80) // 400 items
    const from = windowStart(tl)
    expect(tl[from]?.kind).toBe('user')
    expect(tl.length - from).toBeGreaterThanOrEqual(WINDOW)
    expect(tl.length - from).toBeLessThan(WINDOW + 5)
  })
  it('a steered message is not a turn start: the window moves back to the real one', () => {
    const tl = chat(80)
    const at = tl.length - WINDOW
    tl[at] = { kind: 'user', id: 'steer', text: 'also this', steer: 'landed' }
    const from = windowStart(tl)
    expect(from).toBeLessThan(at)
    expect(tl[from]?.kind).toBe('user')
    expect((tl[from] as { steer?: string }).steer).toBeUndefined()
  })
  it('showing earlier: each batch goes WINDOW further back, then to the very top', () => {
    const tl = chat(80)
    let from = windowStart(tl)
    const seen = [from]
    while (from > 0) {
      from = windowStart(tl, from)
      seen.push(from)
    }
    expect(seen.length).toBeGreaterThan(2)
    expect(seen.at(-1)).toBe(0)
    for (let i = 1; i < seen.length; i++) expect(seen[i]!).toBeLessThan(seen[i - 1]!)
  })
})
