import { describe, expect, it } from 'vitest'
import { fitSidebar, foldsAway } from './sidebar-width'
import { codexWidths } from './widths'

describe('the workspace sidebar', () => {
  it('starts at 280 with the strip, so the page begins 284 pt in', () => {
    const w = codexWidths('codex', false, true)
    expect(w.rail + w.sidebar).toBe(284)
  })
  it('stays between 232 and 420 and always leaves the page 320', () => {
    expect(fitSidebar('tasks', 100, 1320)).toBe(232)
    expect(fitSidebar('tasks', 900, 1320)).toBe(420)
    expect(fitSidebar('tasks', 420, 720)).toBe(392)
    expect(fitSidebar('settings', 100, 1320)).toBe(208)
  })
  it('folds away when dragged under half its minimum', () => {
    expect(foldsAway('tasks', 116)).toBe(false)
    expect(foldsAway('tasks', 115)).toBe(true)
  })
})
