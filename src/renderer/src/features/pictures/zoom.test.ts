import { describe, expect, it } from 'vitest'
import { clampView, counterText, FIT, fitSize, maxScale, step, toggleZoom, wheelFactor, zoomAt } from './zoom'

const stage = { w: 1000, h: 600 }

describe('picture viewer geometry', () => {
  it('fits a picture as big as the stage allows, keeping its shape', () => {
    expect(fitSize({ w: 2000, h: 1000 }, stage)).toEqual({ w: 1000, h: 500 })
    expect(fitSize({ w: 1024, h: 1536 }, stage)).toEqual({ w: 400, h: 600 })
  })

  it('never blows a small picture up past twice its pixels', () => {
    expect(fitSize({ w: 100, h: 50 }, stage)).toEqual({ w: 200, h: 100 })
  })

  it('gives nothing for an unknown size or an empty stage', () => {
    expect(fitSize({ w: 0, h: 0 }, stage)).toEqual({ w: 0, h: 0 })
    expect(fitSize({ w: 10, h: 10 }, { w: 0, h: 0 })).toEqual({ w: 0, h: 0 })
  })

  it('lets the user zoom to at least 4x, further for a big picture, never past 12x', () => {
    expect(maxScale({ w: 500, h: 500 }, { w: 500, h: 500 })).toBe(4)
    expect(maxScale({ w: 4000, h: 2000 }, { w: 1000, h: 500 })).toBe(8)
    expect(maxScale({ w: 40000, h: 20000 }, { w: 1000, h: 500 })).toBe(12)
  })

  it('zooming keeps the point under the pointer still', () => {
    const fit = { w: 1000, h: 500 }
    const v = zoomAt(FIT, 2, { x: 200, y: 100 }, fit, stage, 8)
    expect(v.scale).toBe(2)
    // The picture's point under the pointer, (at - x) / scale, is the same before and after.
    expect((200 - v.x) / v.scale).toBe((200 - 0) / 1)
    expect((100 - v.y) / v.scale).toBe((100 - 0) / 1)
    expect(v.x).toBe(-200)
    expect(v.y).toBe(-100)
  })

  it('zooming out to the fitted size re-centres the picture', () => {
    const fit = { w: 1000, h: 500 }
    expect(zoomAt({ scale: 3, x: 400, y: 50 }, 0.5, { x: 0, y: 0 }, fit, stage, 8)).toEqual(FIT)
  })

  it('a zoomed picture cannot be dragged off the screen', () => {
    const fit = { w: 1000, h: 500 }
    // At 2x it is 2000 x 1000 on a 1000 x 600 stage: 500px of room each side, 200px up and down.
    expect(clampView({ scale: 2, x: 9999, y: -9999 }, fit, stage)).toEqual({ scale: 2, x: 500, y: -200 })
    // Smaller than the stage on one side: that side stays centred.
    expect(clampView({ scale: 1.1, x: 0, y: 80 }, { w: 400, h: 500 }, stage)).toEqual({ scale: 1.1, x: 0, y: 0 })
  })

  it('double-click goes to the real size of a big picture, 2.5x of a small one, and back to fit', () => {
    const big = toggleZoom(FIT, { x: 0, y: 0 }, { w: 4000, h: 2000 }, { w: 1000, h: 500 }, stage)
    expect(big.scale).toBe(4)
    const small = toggleZoom(FIT, { x: 0, y: 0 }, { w: 1100, h: 550 }, { w: 1000, h: 500 }, stage)
    expect(small.scale).toBe(2.5)
    expect(toggleZoom(big, { x: 10, y: 10 }, { w: 4000, h: 2000 }, { w: 1000, h: 500 }, stage)).toEqual(FIT)
  })

  it('a pinch zooms faster than a mouse wheel, and both go the right way', () => {
    expect(wheelFactor(-10, true)).toBeGreaterThan(1)
    expect(wheelFactor(10, false)).toBeLessThan(1)
    expect(wheelFactor(-10, true) - 1).toBeGreaterThan(wheelFactor(-10, false) - 1)
    // One huge wheel jump is capped.
    expect(wheelFactor(-5000, false)).toBe(wheelFactor(-100, false))
  })

  it('counts and steps without wrapping around', () => {
    expect(counterText(2, 7)).toBe('3 / 7')
    expect(step(0, -1, 7)).toBe(0)
    expect(step(6, 1, 7)).toBe(6)
    expect(step(3, 1, 7)).toBe(4)
  })
})
