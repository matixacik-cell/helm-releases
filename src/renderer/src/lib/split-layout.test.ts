import { describe, expect, it } from 'vitest'
import {
  clampRatio,
  closePane,
  dividers,
  dropZoneAt,
  equalise,
  focusedPane,
  leaves,
  MAX_PANES,
  MIN_PANE_W,
  moveFocus,
  paneCount,
  paneOfChat,
  paneRects,
  resizeSplit,
  restoreLayout,
  serializeLayout,
  singlePane,
  splitFits,
  splitPane,
  stackPane,
  type PaneLayout
} from './split-layout'

const area = { w: 1600, h: 1000 }
const start = (): PaneLayout => singlePane('a', 'p1')
const two = () => splitPane(start(), 'p1', 'right', 'b', { pane: 'p2', split: 's1' })
const threeColumns = () => splitPane(two(), 'p2', 'right', 'c', { pane: 'p3', split: 's2' })
const bigPlusTwo = () => splitPane(two(), 'p2', 'bottom', 'c', { pane: 'p3', split: 's2' })
const rect = (l: PaneLayout, id: string) => paneRects(l.root).find((r) => r.id === id)!
const near = (a: number, b: number) => expect(a).toBeCloseTo(b, 5)

describe('splitting', () => {
  it('splits to the right: old pane left, new pane right and focused', () => {
    const l = two()
    expect(leaves(l.root).map((p) => p.chatId)).toEqual(['a', 'b'])
    expect(l.focus).toBe('p2')
    near(rect(l, 'p1').w, 0.5)
    near(rect(l, 'p2').x, 0.5)
  })

  it('splits downward and to the left/top in the right order', () => {
    const down = splitPane(start(), 'p1', 'bottom', null, { pane: 'p2' })
    near(rect(down, 'p2').y, 0.5)
    const left = splitPane(start(), 'p1', 'left', 'b', { pane: 'p2' })
    expect(leaves(left.root).map((p) => p.chatId)).toEqual(['b', 'a'])
    const top = splitPane(start(), 'p1', 'top', 'b', { pane: 'p2' })
    near(rect(top, 'p2').y, 0)
    near(rect(top, 'p1').y, 0.5)
  })

  it('builds three columns or one big plus two stacked, as the user did', () => {
    const cols = threeColumns()
    expect(paneRects(cols.root).map((r) => r.y)).toEqual([0, 0, 0])
    const big = bigPlusTwo()
    near(rect(big, 'p1').h, 1)
    near(rect(big, 'p3').y, 0.5)
  })

  it('keeps a chat in one pane only', () => {
    expect(splitPane(two(), 'p1', 'bottom', 'b')).toEqual(two())
    expect(paneOfChat(two(), 'b')?.id).toBe('p2')
  })

  it('the 4th pane always makes a 2x2, in reading order', () => {
    const l = splitPane(threeColumns(), 'p3', 'right', 'd', { pane: 'p4' })
    expect(paneCount(l)).toBe(4)
    const r = paneRects(l.root)
    expect(new Set(r.map((x) => x.w.toFixed(3)))).toEqual(new Set(['0.500']))
    expect(new Set(r.map((x) => x.h.toFixed(3)))).toEqual(new Set(['0.500']))
    expect(leaves(l.root).map((p) => p.chatId)).toEqual(['a', 'b', 'c', 'd'])
    expect(l.focus).toBe('p4')
  })

  it('a 2x2 the user built keeps its proportions', () => {
    const big = bigPlusTwo()
    const resized = resizeSplit(big, 's1', 0.6, area)
    const l = splitPane(resized, 'p1', 'bottom', 'd', { pane: 'p4', split: 's3' })
    near(rect(l, 'p1').w, 0.6)
    expect(paneCount(l)).toBe(4)
  })

  it('never goes past 4 panes', () => {
    const full = splitPane(bigPlusTwo(), 'p1', 'bottom', 'd', { pane: 'p4' })
    expect(paneCount(full)).toBe(MAX_PANES)
    expect(splitPane(full, 'p1', 'right', 'e')).toBe(full)
  })
})

describe('closing', () => {
  it('gives the space to the sibling and moves the focus there', () => {
    const l = closePane(two(), 'p2')
    expect(l.root).toEqual({ kind: 'pane', id: 'p1', chatId: 'a' })
    expect(l.focus).toBe('p1')
  })

  it('keeps the focus when another pane closes', () => {
    const l = closePane(threeColumns(), 'p1')
    expect(l.focus).toBe('p3')
    expect(leaves(l.root).map((p) => p.id)).toEqual(['p2', 'p3'])
  })

  it('closing the last split returns to one pane; that one never closes', () => {
    const one = closePane(two(), 'p1')
    expect(paneCount(one)).toBe(1)
    expect(closePane(one, 'p2')).toBe(one)
  })
})

describe('resizing', () => {
  it('moves a divider', () => {
    const l = resizeSplit(two(), 's1', 0.3, area)
    near(rect(l, 'p1').w, 0.3)
    near(rect(l, 'p2').x, 0.3)
  })

  it('keeps both panes at least the minimum width', () => {
    expect(clampRatio(two(), 's1', 0.02, area) * area.w).toBeCloseTo(MIN_PANE_W, 5)
    expect((1 - clampRatio(two(), 's1', 0.98, area)) * area.w).toBeCloseTo(MIN_PANE_W, 5)
  })

  it('counts every pane on a side (three columns need 2 x minimum on the right)', () => {
    const r = clampRatio(threeColumns(), 's1', 0.9, area)
    expect((1 - r) * area.w).toBeCloseTo(MIN_PANE_W * 2, 5)
  })

  it('double-click gives equal shares along that direction', () => {
    const skew = resizeSplit(resizeSplit(threeColumns(), 's1', 0.5, area), 's2', 0.7, area)
    const l = equalise(skew, 's1')
    for (const id of ['p1', 'p2', 'p3']) near(rect(l, id).w, 1 / 3)
  })

  it('finds a divider for every split', () => {
    expect(dividers(threeColumns().root).map((d) => d.splitId)).toEqual(['s1', 's2'])
  })
})

describe('room to split', () => {
  it('needs two minimum widths side by side, else stack', () => {
    const narrow = { w: 700, h: 1000 }
    expect(splitFits(start(), 'p1', 'right', narrow)).toBe(false)
    expect(splitFits(start(), 'p1', 'bottom', narrow)).toBe(true)
  })

  it('three even columns fit where halving would not', () => {
    const a1440 = { w: 1185, h: 860 }
    expect(splitFits(two(), 'p2', 'right', a1440)).toBe(true)
    const l = splitPane(two(), 'p2', 'right', 'c', { pane: 'p3', split: 's2', area: a1440 })
    for (const id of ['p1', 'p2', 'p3']) near(rect(l, id).w, 1 / 3)
    expect(splitFits(two(), 'p2', 'right', { w: 1000, h: 860 })).toBe(false)
  })

  it('a wide area halves as usual', () => {
    const l = splitPane(two(), 'p2', 'right', 'c', { pane: 'p3', split: 's2', area: { w: 2300, h: 1300 } })
    near(rect(l, 'p3').w, 0.25)
  })

  it('the 4th pane needs room for the whole grid', () => {
    expect(splitFits(bigPlusTwo(), 'p1', 'bottom', { w: 700, h: 1000 })).toBe(false)
    expect(splitFits(bigPlusTwo(), 'p1', 'bottom', area)).toBe(true)
  })

  it('stacking turns a too-narrow side-by-side split into a stack', () => {
    const l = stackPane(two(), 'p2')
    near(rect(l, 'p1').w, 1)
    near(rect(l, 'p2').y, 0.5)
  })
})

describe('focus moves', () => {
  const grid = () => splitPane(bigPlusTwo(), 'p1', 'bottom', 'd', { pane: 'p4' })

  it('moves to the neighbour', () => {
    const l = moveFocus({ ...two(), focus: 'p1' }, 'right')
    expect(l.focus).toBe('p2')
    expect(moveFocus(l, 'left').focus).toBe('p1')
  })

  it('stays when there is nothing that way', () => {
    const l = { ...two(), focus: 'p1' }
    expect(moveFocus(l, 'left')).toBe(l)
    expect(moveFocus(l, 'up')).toBe(l)
  })

  it('walks a 2x2', () => {
    let l: PaneLayout = { ...grid(), focus: 'p1' }
    l = moveFocus(l, 'right')
    expect(focusedPane(l).chatId).toBe('b')
    l = moveFocus(l, 'down')
    expect(focusedPane(l).chatId).toBe('c')
    l = moveFocus(l, 'left')
    expect(focusedPane(l).chatId).toBe('d')
    l = moveFocus(l, 'up')
    expect(focusedPane(l).chatId).toBe('a')
  })
})

describe('drop zones', () => {
  it('the middle replaces, the edges split', () => {
    expect(dropZoneAt(0.5, 0.5)).toBe('center')
    expect(dropZoneAt(0.05, 0.5)).toBe('left')
    expect(dropZoneAt(0.95, 0.5)).toBe('right')
    expect(dropZoneAt(0.5, 0.05)).toBe('top')
    expect(dropZoneAt(0.5, 0.95)).toBe('bottom')
  })
})

describe('saving', () => {
  const exists = (ids: string[]) => (id: string) => ids.includes(id)
  const roundTrip = (l: PaneLayout, ids = ['a', 'b', 'c', 'd']) => restoreLayout(JSON.parse(JSON.stringify(serializeLayout(l))), exists(ids))

  it('survives a restart', () => {
    const l = resizeSplit(threeColumns(), 's1', 0.4, area)
    const back = roundTrip(l)
    expect(back?.focus).toBe('p3')
    near(rect(back!, 'p1').w, 0.4)
    expect(leaves(back!.root).map((p) => p.chatId)).toEqual(['a', 'b', 'c'])
  })

  it('does not save empty panes', () => {
    const l = splitPane(two(), 'p1', 'bottom', null, { pane: 'p3' })
    const saved = serializeLayout(l)!
    expect(leaves(saved.root).map((p) => p.chatId)).toEqual(['a', 'b'])
  })

  it('one pane left is not a split: nothing to save', () => {
    expect(serializeLayout(start())).toBeNull()
    expect(serializeLayout(splitPane(start(), 'p1', 'right', null, { pane: 'p2' }))).toBeNull()
  })

  it('drops panes whose chat was deleted', () => {
    const back = roundTrip(threeColumns(), ['a', 'c'])
    expect(leaves(back!.root).map((p) => p.chatId)).toEqual(['a', 'c'])
  })

  it('down to one chat: back to the single view', () => {
    expect(roundTrip(two(), ['a'])).toBeNull()
  })

  it('ignores a broken save', () => {
    expect(restoreLayout(null, () => true)).toBeNull()
    expect(restoreLayout({ root: { kind: 'pane', id: 'x' } }, () => true)).toBeNull()
    expect(restoreLayout({ root: { kind: 'split', id: 's', dir: 'diagonal', ratio: 0.5, a: {}, b: {} }, focus: 'x' }, () => true)).toBeNull()
    const dup = { root: { kind: 'split', id: 's', dir: 'row', ratio: 0.5, a: { kind: 'pane', id: 'p1', chatId: 'a' }, b: { kind: 'pane', id: 'p2', chatId: 'a' } }, focus: 'p1' }
    expect(restoreLayout(dup, () => true)).toBeNull()
  })

  it('a save pointing at an unknown focus focuses the first pane', () => {
    const raw = { root: { kind: 'split', id: 's', dir: 'row', ratio: 0.5, a: { kind: 'pane', id: 'p1', chatId: 'a' }, b: { kind: 'pane', id: 'p2', chatId: 'b' } }, focus: 'gone' }
    expect(restoreLayout(raw, () => true)?.focus).toBe('p1')
  })
})
