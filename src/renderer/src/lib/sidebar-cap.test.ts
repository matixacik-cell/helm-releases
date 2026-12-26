import { describe, expect, it } from 'vitest'
import { capRows, fillCap, fillSlots, hiddenCount, openedOf, RECENT_CAP, setOpened, SHOW_MORE_STEP, visibleRows, WORKSPACE_CAP } from './sidebar-cap'

interface C {
  id: number
  pinned?: boolean
  hot?: boolean
}
const chats = (n: number, extra: (i: number) => Partial<C> = () => ({})): C[] => Array.from({ length: n }, (_, i) => ({ id: i, ...extra(i) }))
const cap = (items: C[], base = RECENT_CAP) => capRows(items, { base, pinned: (c) => !!c.pinned, keep: (c) => !!c.hot })
const ids = (cs: C[]) => cs.map((c) => c.id)

describe('sidebar cap ("Show more")', () => {
  it('Recent tasks shows the newest 10; each Show more adds 15; Show less is back to 10', () => {
    const c = cap(chats(40))
    expect(c.chunks).toBe(2)
    expect(ids(visibleRows(c, 0))).toEqual(ids(chats(10)))
    expect(hiddenCount(c, 0)).toBe(30)
    expect(visibleRows(c, 1)).toHaveLength(10 + SHOW_MORE_STEP)
    expect(hiddenCount(c, 1)).toBe(15)
    expect(visibleRows(c, 2)).toHaveLength(40)
    expect(hiddenCount(c, 2)).toBe(0)
  })

  it('a short list has no Show more', () => {
    const c = cap(chats(10))
    expect(c.chunks).toBe(0)
    expect(hiddenCount(c, 0)).toBe(0)
  })

  it('pinned chats stay on top and do not count toward the 10', () => {
    const c = cap(chats(20, (i) => ({ pinned: i < 3 })))
    const v = visibleRows(c, 0)
    expect(v).toHaveLength(13)
    expect(ids(v).slice(0, 3)).toEqual([0, 1, 2])
  })

  it('selected, running, waiting and unread chats always show, in their normal place', () => {
    const c = cap(chats(40, (i) => ({ hot: i === 25 || i === 39 })))
    const v = ids(visibleRows(c, 0))
    expect(v).toEqual([...ids(chats(10)), 25, 39])
    expect(hiddenCount(c, 0)).toBe(28)
  })

  it('a workspace shows 5', () => {
    const c = cap(chats(12), WORKSPACE_CAP)
    expect(visibleRows(c, 0)).toHaveLength(5)
    expect(hiddenCount(c, 0)).toBe(7)
    expect(visibleRows(c, 1)).toHaveLength(12)
  })

  it('remembers presses per list in memory only', () => {
    expect(openedOf('recent')).toBe(0)
    setOpened('recent', 2)
    expect(openedOf('recent')).toBe(2)
    setOpened('recent', 0)
    expect(openedOf('recent')).toBe(0)
  })
})

describe('fill the space (Recent tasks)', () => {
  it('rows that fit for a given height: one row is kept for Show more', () => {
    // 30 px rows. 300 px = 10 rows: 40 chats -> 9 chat rows + Show more as the 10th.
    expect(fillSlots(300, 30, 40)).toBe(9)
    expect(fillSlots(315, 30, 40)).toBe(9)
    expect(fillSlots(330, 30, 40)).toBe(10)
    // Everything fits: no Show more at all.
    expect(fillSlots(300, 30, 10)).toBe(Infinity)
    expect(fillSlots(300, 30, 11)).toBe(9)
    // A tiny window still shows 3 chats (the sidebar may scroll then).
    expect(fillSlots(40, 30, 40)).toBe(3)
    expect(fillSlots(-20, 30, 40)).toBe(3)
  })

  it('fills exactly the slots, in order, newest first', () => {
    const c = fillCap(chats(40), { slots: 9, pinned: (x) => !!x.pinned, keep: (x) => !!x.hot })
    expect(ids(visibleRows(c, 0))).toEqual(ids(chats(9)))
    expect(hiddenCount(c, 0)).toBe(31)
    expect(visibleRows(c, 1)).toHaveLength(24)
    expect(visibleRows(c, 3)).toHaveLength(40)
  })

  it('pinned and chats that matter take a slot instead of a plain older chat', () => {
    const c = fillCap(chats(40, (i) => ({ pinned: i === 20, hot: i === 30 })), { slots: 9, pinned: (x) => !!x.pinned, keep: (x) => !!x.hot })
    const v = ids(visibleRows(c, 0))
    expect(v).toHaveLength(9)
    expect(v).toEqual([0, 1, 2, 3, 4, 5, 6, 20, 30])
  })

  it('more must-show chats than slots all still show', () => {
    const many = fillCap(chats(10, () => ({ hot: true })), { slots: 3, pinned: () => false, keep: (x) => !!x.hot })
    expect(visibleRows(many, 0)).toHaveLength(10)
  })
})
