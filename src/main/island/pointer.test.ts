import { describe, expect, it } from 'vitest'
import { ISLAND_MOTION } from '@shared/island'
import { LeaveWatch, pointerZone } from './pointer'

const win = { x: 500, y: 0, width: 400, height: 560 }
const card = { x: 500, y: 0, width: 400, height: 200 }
const grace = ISLAND_MOTION.leaveGraceMs

describe('pointerZone', () => {
  it('on the card, in the slack band under it, or out', () => {
    expect(pointerZone({ x: 700, y: 199 }, card, win)).toBe('in')
    expect(pointerZone({ x: 700, y: 202 }, card, win)).toBe('slack')
    expect(pointerZone({ x: 700, y: 199 + ISLAND_MOTION.slackPx + 1 }, card, win)).toBe('out')
  })
  it('past the window edge is out, even within the slack distance', () => {
    expect(pointerZone({ x: 700, y: -2 }, card, win)).toBe('out')
    expect(pointerZone({ x: 902, y: 100 }, card, win)).toBe('out')
    expect(pointerZone({ x: 497, y: 100 }, card, win)).toBe('out')
  })
})

describe('LeaveWatch', () => {
  it('folds on the first sample out of the band (no timer to wait for)', () => {
    const w = new LeaveWatch(true)
    expect(w.sample(0, { x: 700, y: 100 }, card, win)).toBe(false)
    expect(w.sample(8, { x: 700, y: 300 }, card, win)).toBe(true)
  })
  it('folds straight away through the top or side edge', () => {
    for (const p of [{ x: 700, y: -1 }, { x: 900, y: 100 }]) {
      const w = new LeaveWatch(true)
      w.sample(0, { x: 700, y: 3 }, card, win)
      expect(w.sample(8, p, card, win)).toBe(true)
    }
  })
  it('gives a shaky hand a grace in the band, and no more', () => {
    const w = new LeaveWatch(true)
    w.sample(0, { x: 700, y: 199 }, card, win)
    expect(w.sample(8, { x: 700, y: 201 }, card, win)).toBe(false)
    expect(w.sample(8 + grace - 1, { x: 700, y: 201 }, card, win)).toBe(false)
    expect(w.sample(8 + grace, { x: 700, y: 201 }, card, win)).toBe(true)
  })
  it('coming back onto the card ends the grace', () => {
    const w = new LeaveWatch(true)
    w.sample(0, { x: 700, y: 199 }, card, win)
    w.sample(8, { x: 700, y: 201 }, card, win)
    w.sample(16, { x: 700, y: 199 }, card, win)
    expect(w.sample(16 + grace - 1, { x: 700, y: 201 }, card, win)).toBe(false)
  })
  it('skips the grace when the pointer is plainly moving away', () => {
    const w = new LeaveWatch(true)
    w.sample(0, { x: 700, y: 199 }, card, win)
    expect(w.sample(8, { x: 700, y: 204 }, card, win)).toBe(true)
  })
  it('leaves a card that opened on its own alone until the pointer has been on it', () => {
    const w = new LeaveWatch(false)
    expect(w.sample(0, { x: 100, y: 400 }, card, win)).toBe(false)
    expect(w.sample(1000, { x: 700, y: 201 }, card, win)).toBe(false)
    w.sample(2000, { x: 700, y: 100 }, card, win)
    expect(w.sample(2008, { x: 100, y: 400 }, card, win)).toBe(true)
  })
  it('a hover that flicks straight past still folds (armed from the start)', () => {
    expect(new LeaveWatch(true).sample(0, { x: 100, y: 400 }, card, win)).toBe(true)
  })
})
