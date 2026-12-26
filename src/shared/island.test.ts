import { describe, expect, it } from 'vitest'
import {
  DEFAULT_ISLAND,
  DONE_MS,
  INITIAL_MACHINE,
  ISLAND_DIMS,
  MAX_ROWS,
  RECENT_MS,
  cardRows,
  islandDisplays,
  islandGeometry,
  islandStep,
  nextWake,
  normalizeIsland,
  notchFromProbe,
  parseNotchOverride,
  readAction,
  type IslandDisplay,
  type IslandRow,
  type IslandSnapshot
} from './island'
import { DEFAULT_SETTINGS, normalizeSettings } from './settings'

const row = (id: string, status: IslandRow['status'], extra: Partial<IslandRow> = {}): IslandRow => ({
  id,
  title: `Task ${id}`,
  status,
  step: '',
  approvals: [],
  unread: false,
  at: 1000,
  ...extra
})
const snap = (...rows: IslandRow[]): IslandSnapshot => ({ rows })
const approval = (requestId: string) => ({ chatId: 'c', requestId, kind: 'bash' as const, title: 'Run the tests', brain: 'claude' as const })

describe('island settings', () => {
  it('off by default; idle greeting on; main display only; medium', () => {
    expect(DEFAULT_ISLAND).toEqual({ enabled: false, showIdle: true, otherDisplays: false, size: 'medium' })
    expect(DEFAULT_SETTINGS.island).toEqual(DEFAULT_ISLAND)
    expect(normalizeSettings(undefined).island).toEqual(DEFAULT_ISLAND)
  })
  it('validates every field and drops junk', () => {
    expect(normalizeIsland({ enabled: true, showIdle: false, otherDisplays: true, size: 'large', extra: 1 })).toEqual({ enabled: true, showIdle: false, otherDisplays: true, size: 'large' })
    expect(normalizeIsland({ enabled: 'yes', size: 'huge' })).toEqual(DEFAULT_ISLAND)
    expect(normalizeIsland([1, 2])).toEqual(DEFAULT_ISLAND)
    expect(normalizeSettings({ island: { enabled: true, showIdle: false } }).island).toEqual({ ...DEFAULT_ISLAND, enabled: true, showIdle: false })
  })
})

describe('island state machine', () => {
  it('idle -> working -> done (3 s) -> idle', () => {
    let m = islandStep(INITIAL_MACHINE, snap(), 0, true)
    expect(m.mode).toBe('idle')
    m = islandStep(m, snap(row('a', 'working')), 10, true)
    expect(m).toMatchObject({ mode: 'working', working: 1 })
    m = islandStep(m, snap(row('a', 'done')), 1000, true)
    expect(m.mode).toBe('done')
    expect(nextWake(m, 1000)).toBe(DONE_MS)
    // An unrelated snapshot inside the 3 s keeps "Done"; after it, idle again.
    m = islandStep(m, snap(row('a', 'done')), 2500, true)
    expect(m.mode).toBe('done')
    m = islandStep(m, snap(row('a', 'done')), 1000 + DONE_MS, true)
    expect(m.mode).toBe('idle')
    expect(nextWake(m, 1000 + DONE_MS)).toBeNull()
  })

  it('"Show when idle" off hides it when nothing happens', () => {
    expect(islandStep(INITIAL_MACHINE, snap(row('a', 'done')), 0, false).mode).toBe('hidden')
    expect(islandStep(INITIAL_MACHINE, snap(row('a', 'working')), 0, false).mode).toBe('working')
  })

  it('counts the tasks working at once', () => {
    const m = islandStep(INITIAL_MACHINE, snap(row('a', 'working'), row('b', 'working'), row('c', 'done')), 0, true)
    expect(m).toMatchObject({ mode: 'working', working: 2 })
  })

  it('needs you wins over working, and a NEW request expands it once', () => {
    let m = islandStep(INITIAL_MACHINE, snap(row('a', 'working')), 0, true)
    const seq = m.expandSeq
    m = islandStep(m, snap(row('a', 'waiting', { approvals: [approval('r1')] }), row('b', 'working')), 10, true)
    expect(m.mode).toBe('needs-you')
    expect(m.expandSeq).toBe(seq + 1)
    // The same request again: no second expand.
    m = islandStep(m, snap(row('a', 'waiting', { approvals: [approval('r1')] }), row('b', 'working')), 20, true)
    expect(m.expandSeq).toBe(seq + 1)
    // A plan waiting is a new thing: expands again.
    m = islandStep(m, snap(row('a', 'waiting', { approvals: [approval('r1')] }), row('p', 'waiting', { plan: { planId: 'pl', headline: 'x' } })), 30, true)
    expect(m.expandSeq).toBe(seq + 2)
  })

  it('a task stopping to wait for an approval is not "done"; answered, it works on', () => {
    let m = islandStep(INITIAL_MACHINE, snap(row('a', 'working')), 0, true)
    m = islandStep(m, snap(row('a', 'waiting', { approvals: [approval('r1')] })), 10, true)
    expect(m.doneUntil).toBe(0)
    m = islandStep(m, snap(row('a', 'working')), 20, true)
    expect(m).toMatchObject({ mode: 'working', doneUntil: 0 })
  })
})

describe('card rows', () => {
  it('waiting first, then working, then finished (newest first); old finished ones drop off unless unread', () => {
    const now = 10 * RECENT_MS
    const rows = cardRows(
      snap(
        row('old', 'done', { at: now - RECENT_MS - 1 }),
        row('unread', 'done', { at: now - RECENT_MS - 1, unread: true }),
        row('d1', 'done', { at: now - 10 }),
        row('w', 'working', { at: now - 100 }),
        row('n', 'waiting', { at: now - 500 }),
        row('d2', 'error', { at: now - 5 })
      ),
      now
    ).map((r) => r.id)
    expect(rows).toEqual(['n', 'w', 'd2', 'd1', 'unread'])
  })
  it(`at most ${MAX_ROWS} rows`, () => {
    expect(cardRows(snap(...Array.from({ length: 10 }, (_, i) => row(`r${i}`, 'working'))), 0)).toHaveLength(MAX_ROWS)
  })
})

describe('island geometry', () => {
  const mbp: IslandDisplay = { id: 1, bounds: { x: 0, y: 0, width: 1728, height: 1117 }, workArea: { x: 0, y: 32, width: 1728, height: 1085 }, notch: { width: 185, height: 32 } }
  it('wraps the notch: as tall as it, a wing each side, centered over it', () => {
    const g = islandGeometry(mbp, 'medium')
    const wing = ISLAND_DIMS.medium.wing
    expect(g.notch).toEqual({ width: 185, height: 32 })
    expect(g.pill).toEqual({ width: 185 + 2 * wing, height: 32 })
    // The window is the card's width, centered: the notch sits in the exact middle.
    expect(g.window.width).toBe(Math.max(g.pill.width, ISLAND_DIMS.medium.card))
    expect(g.window.x + g.window.width / 2).toBe(1728 / 2)
    // Fixed at the card's full height from the start (never resized while it animates).
    expect(g.window).toMatchObject({ y: 0, height: g.card.maxHeight })
    expect(g.card.maxHeight).toBeLessThanOrEqual(Math.round(1117 * 0.6))
    expect(g.card.maxHeight).toBeGreaterThan(g.pill.height)
  })
  it('no notch (an external display, Windows): a centered pill of the size\'s height under the top edge', () => {
    const plain: IslandDisplay = { id: 2, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 25, width: 1920, height: 1055 } }
    for (const size of ['small', 'medium', 'large'] as const) {
      const g = islandGeometry(plain, size)
      expect(g.notch).toBeNull()
      expect(g.pill.height).toBe(ISLAND_DIMS[size].height)
      expect(g.window.y).toBe(0)
      expect(g.window.x + g.window.width / 2).toBe(960)
    }
    expect(islandGeometry(plain, 'small').pill.width).toBeLessThan(islandGeometry(plain, 'large').pill.width)
  })
  it('a second display to the left / above: placed in that display\'s own coordinates', () => {
    const left: IslandDisplay = { id: 3, bounds: { x: -2560, y: -300, width: 2560, height: 1440 }, workArea: { x: -2560, y: -275, width: 2560, height: 1415 }, notch: null }
    const g = islandGeometry(left, 'medium')
    expect(g.window.y).toBe(-300)
    expect(g.window.x + g.window.width / 2).toBe(-1280)
  })
  it('never wider than a tiny display', () => {
    const tiny: IslandDisplay = { id: 4, bounds: { x: 0, y: 0, width: 300, height: 400 }, workArea: { x: 0, y: 0, width: 300, height: 400 } }
    expect(islandGeometry(tiny, 'large').window.width).toBe(300)
  })
  it('the main display only, or every display with "other displays"', () => {
    const all = [{ id: 1 }, { id: 2 }, { id: 3 }]
    expect(islandDisplays(all, 2, false)).toEqual([{ id: 2 }])
    expect(islandDisplays(all, 2, true)).toEqual(all)
  })
  it('the notch from the Mac\'s screen description', () => {
    // A 14/16-inch MacBook Pro at its default size (measured on the user's Mac).
    expect(notchFromProbe({ w: 1728, top: 32, left: 771.5, right: 771.5 })).toEqual({ width: 185, height: 32 })
    expect(notchFromProbe({ w: 1920, top: 0, left: 0, right: 0 })).toBeNull()
    expect(notchFromProbe({ w: 1920, top: 25, left: 10, right: 10 })).toBeNull() // not a notch
  })
  it('test knob HELM_ISLAND_NOTCH', () => {
    expect(parseNotchOverride('185x32')).toEqual({ width: 185, height: 32 })
    expect(parseNotchOverride('none')).toBeNull()
    expect(parseNotchOverride(undefined)).toBeUndefined()
    expect(parseNotchOverride('junk')).toBeUndefined()
  })
})

describe('island actions from the page', () => {
  it('only well-formed actions pass', () => {
    expect(readAction({ type: 'open' })).toEqual({ type: 'open' })
    expect(readAction({ type: 'open', chatId: 'c1' })).toEqual({ type: 'open', chatId: 'c1' })
    expect(readAction({ type: 'respond', chatId: 'c1', requestId: 'r', allow: true })).toEqual({ type: 'respond', chatId: 'c1', requestId: 'r', allow: true })
    expect(readAction({ type: 'respond', chatId: 'c1', requestId: 'r', allow: 'yes' })).toBeNull()
    expect(readAction({ type: 'approve-plan', chatId: 'c1', planId: 'p' })).toEqual({ type: 'approve-plan', chatId: 'c1', planId: 'p' })
    expect(readAction({ type: 'revise-plan', chatId: '', planId: 'p' })).toBeNull()
    expect(readAction({ type: 'delete-everything' })).toBeNull()
    expect(readAction('open')).toBeNull()
  })
})
