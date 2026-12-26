import { describe, expect, it } from 'vitest'
import type { Drawing } from './overlay/layer'
import { canHideFromPictures, windowsPoints } from './win-points'

/** A main display at 150 % (1920 x 1080 real pixels) and one at 100 % to its right. */
const screen = {
  screenToDipPoint: ({ x, y }: { x: number; y: number }) => (x < 1920 ? { x: Math.floor(x / 1.5), y: Math.floor(y / 1.5) } : { x: 1280 + (x - 1920), y }),
  getDisplayNearestPoint: ({ x }: { x: number }) => ({ scaleFactor: x < 1280 ? 1.5 : 1 })
}
const at = windowsPoints(() => 1.5, screen)
const note = (frame: Drawing['frame'], bounds: Drawing['frame']) => ({ group: 'g', frame, bounds, item: {} }) as unknown as Drawing

describe('where Tinihero draws on Windows', () => {
  it('the main display: the same points', () => {
    expect(at.point({ x: 300, y: 200 })).toEqual({ x: 300, y: 200 })
    expect(at.drawing(note({ x: 100, y: 60, w: 600, h: 400 }, { x: 130, y: 90, w: 40, h: 20 }))).toMatchObject({
      frame: { x: 100, y: 60, w: 600, h: 400 }, bounds: { x: 130, y: 90, w: 40, h: 20 }
    })
  })
  it('a display with another scale: moved and sized to it', () => {
    // 1380 of the helper's points are real pixel 2070: 150 into the second display.
    expect(at.point({ x: 1380, y: 100 })).toEqual({ x: 1430, y: 150 })
    expect(at.drawing(note({ x: 1380, y: 100, w: 200, h: 100 }, { x: 1400, y: 110, w: 20, h: 10 }))).toMatchObject({
      frame: { x: 1430, y: 150, w: 300, h: 150 }, bounds: { x: 1460, y: 165, w: 30, h: 15 }
    })
  })
  it('a note on the screen itself has no window to follow', () => {
    const d = { ...note({ x: 0, y: 0, w: 1, h: 1 }, { x: 0, y: 0, w: 1, h: 1 }), screen: true }
    expect(at.drawing(d)).toBe(d)
  })
  it('is left out of pictures wherever that does not blacken them', () => {
    expect(canHideFromPictures('darwin', '27.0.0')).toBe(true)
    expect(canHideFromPictures('win32', '10.0.19041')).toBe(true)
    expect(canHideFromPictures('win32', '10.0.26100')).toBe(true)
    expect(canHideFromPictures('win32', '10.0.18363')).toBe(false)
  })
})
