import { describe, expect, it } from 'vitest'
import { INITIAL_AUTOSCROLL, isAtBottom, jumpToLatest, onContentGrow, onScroll, onUserScrollUp, showJumpPill } from './autoscroll'

const at = (scrollTop: number, scrollHeight = 2000, clientHeight = 800) => ({ scrollTop, scrollHeight, clientHeight })

describe('auto-scroll', () => {
  it('follows new content while stuck to the bottom', () => {
    const r = onContentGrow(INITIAL_AUTOSCROLL)
    expect(r.scroll).toBe(true)
    expect(r.state.stuck).toBe(true)
  })

  it('counts "nearly at the bottom" as the bottom', () => {
    expect(isAtBottom(at(1200))).toBe(true)
    expect(isAtBottom(at(1170))).toBe(true)
    expect(isAtBottom(at(1100))).toBe(false)
  })

  it('stops following once the user scrolls up, and shows the pill when new content lands', () => {
    let s = onScroll(INITIAL_AUTOSCROLL, at(600))
    expect(s.stuck).toBe(false)
    const r = onContentGrow(s)
    expect(r.scroll).toBe(false)
    s = r.state
    expect(s.unseen).toBe(true)
    expect(showJumpPill(s, at(600, 2100))).toBe(true)
  })

  it('a wheel-up unsticks even inside the slop', () => {
    const s = onUserScrollUp(INITIAL_AUTOSCROLL)
    expect(s.stuck).toBe(false)
    expect(onContentGrow(s).scroll).toBe(false)
  })

  it('scrolling back to the bottom sticks again and hides the pill', () => {
    let s = onContentGrow(onScroll(INITIAL_AUTOSCROLL, at(100))).state
    s = onScroll(s, at(1200))
    expect(s).toEqual({ stuck: true, unseen: false })
    expect(showJumpPill(s, at(1200))).toBe(false)
  })

  it('no pill for a small scroll-up with nothing new', () => {
    const s = onScroll(INITIAL_AUTOSCROLL, at(1100))
    expect(showJumpPill(s, at(1100))).toBe(false)
    expect(showJumpPill(s, at(500))).toBe(true)
  })

  it('jump to latest resets everything', () => {
    expect(jumpToLatest()).toEqual(INITIAL_AUTOSCROLL)
  })

  it('returns the same object when nothing changes (no extra renders)', () => {
    expect(onScroll(INITIAL_AUTOSCROLL, at(1200))).toBe(INITIAL_AUTOSCROLL)
  })
})
