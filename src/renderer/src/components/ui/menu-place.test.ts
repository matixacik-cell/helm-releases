import { describe, expect, it } from 'vitest'
import { placeVertical } from './Menu'

describe('menu placement (always inside the window)', () => {
  it('opens on the asked side when it fits', () => {
    expect(placeVertical({ top: 600, bottom: 630 }, 900, 300, 'top')).toEqual({ side: 'top', maxHeight: 586 })
  })
  it('a long menu above a low button is capped to the room above and scrolls (the screenshot bug)', () => {
    expect(placeVertical({ top: 600, bottom: 630 }, 720, 1400, 'top')).toEqual({ side: 'top', maxHeight: 586 })
  })
  it('flips below when there is more room there', () => {
    expect(placeVertical({ top: 60, bottom: 90 }, 900, 500, 'top')).toEqual({ side: 'bottom', maxHeight: 796 })
    expect(placeVertical({ top: 800, bottom: 830 }, 900, 500, 'bottom')).toEqual({ side: 'top', maxHeight: 786 })
  })
})

describe('the model picker popover always fits (provider logos + models + effort)', () => {
  it('a 1100x720 window, composer at the bottom: opens above, capped to the room there', () => {
    const v = placeVertical({ top: 640, bottom: 668 }, 720, 760, 'top')
    expect(v.side).toBe('top')
    expect(v.maxHeight).toBe(626)
  })
  it('a short window with the composer near the top (split pane): opens below instead', () => {
    expect(placeVertical({ top: 120, bottom: 148 }, 720, 520, 'top')).toEqual({ side: 'bottom', maxHeight: 558 })
  })
})
