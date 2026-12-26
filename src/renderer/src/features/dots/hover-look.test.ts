/** The eyes moved far too little and only over the face. Now: anywhere over the tile/row, far. */
import { describe, expect, it } from 'vitest'
import { BOT_SHAPES } from '@shared/blob-shapes'
import { CapeMotion, HEADS, drawCape } from '@shared/cape'
import { hoverGaze } from './hover-look'

/** The middle between the eyes, in head radii, after it has looked at `gaze` for two seconds. */
function eyeMid(gaze: { x: number; y: number }, shape: (typeof BOT_SHAPES)[number] = 'circle') {
  const m = new CapeMotion('idle', 0, { seed: 1 })
  for (let t = 1 / 60; t < 2; t += 1 / 60) m.step(t, false, gaze)
  const start = drawCape(HEADS[shape], m.pose(), 55).paths[2].split('Z').slice(0, 2).map((d) => d.match(/^M(-?[\d.]+) (-?[\d.]+)C.*? (-?[\d.]+) (-?[\d.]+)C/)!.slice(1).map(Number))
  return { x: start.reduce((n, q) => n + (q[0]! + q[2]!) / 4, 0) / 30.5, y: start.reduce((n, q) => n + q[1]! / 2, 0) / 30.5 }
}

describe('hover: the eyes go clearly toward the pointer', () => {
  it('about a quarter of the head off centre at full reach, every direction', () => {
    const c = eyeMid({ x: 0, y: 0 })
    for (const [x, y] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const p = eyeMid({ x, y })
      expect((p.x - c.x) * x + (p.y - c.y) * y, `${x},${y}`).toBeGreaterThan(0.24)
    }
  })
  it('every shape still moves its eyes a clear way', () => {
    for (const s of BOT_SHAPES) expect(eyeMid({ x: 1, y: 0 }, s).x - eyeMid({ x: 0, y: 0 }, s).x, s).toBeGreaterThan(0.1)
  })
  it('measured from the face across the whole row: its far end is full reach, the face itself is centre', () => {
    const face = { left: 20, top: 10, width: 33, height: 33 }
    const row = { left: 8, top: 0, width: 209, height: 56 }
    const centre = hoverGaze({ x: 36.5, y: 26.5 }, face, row)
    expect(centre.x).toBeCloseTo(0, 9)
    expect(centre.y).toBeCloseTo(0, 9)
    expect(hoverGaze({ x: 217, y: 26.5 }, face, row).x).toBeCloseTo(1, 5)
    // The short side (less than a face to the row's edge): its edge is full reach too.
    expect(hoverGaze({ x: 8, y: 26.5 }, face, row).x).toBeLessThan(-0.95)
    expect(hoverGaze({ x: 120, y: 0 }, face, row).y).toBeLessThan(-0.6)
  })
})
