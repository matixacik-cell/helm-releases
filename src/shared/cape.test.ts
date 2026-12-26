import { describe, expect, it } from 'vitest'
import { BLOB_COLORS, BLOB_COLOR_IDS, BOT_SHAPES, blobColorId, botShapeId } from './blob'
import { CapeMotion, DOZE_AFTER, HEADS, capeGlyph, capePaint, capeStill, capeSvg, drawCape, type CapePose, type HeroState } from './cape'

const STATES: HeroState[] = ['idle', 'thinking', 'typing', 'done', 'asleep']
const DT = 1 / 60
/** What the eye follows, in the 100 box: parts of the figure rather than raw springs. */
const PARTS: Record<string, (p: CapePose) => number> = {
  eyes: (p) => p.eyeX * 7.5 + p.headX * 3, eyesDown: (p) => p.eyeY * 5 + p.headY * 1.8, tilt: (p) => p.tilt * 0.8, lift: (p) => p.lift * 50,
  squash: (p) => p.squash * 50, swing: (p) => p.swing * 50, drag: (p) => p.drag * 50, sink: (p) => p.sleep * 15, wind: (p) => p.wind * 8, tapL: (p) => p.tapL * 7, tapR: (p) => p.tapR * 7,
  smile: (p) => p.smile * 7, scale: (p) => p.scale * 50
}
const play = (m: CapeMotion, from: number, to: number, life = true): CapePose[] => {
  const out: CapePose[] = []
  for (let t = from + DT; t <= to; t += DT) { m.step(t, life); out.push(m.pose()) }
  return out
}

/** How high it is, until it first touches the ground. */
const m2 = (poses: CapePose[]): number[] => poses.map((p) => p.lift).slice(0, Math.max(1, poses.findIndex((p) => p.lift <= 0.001)))

describe('a Hero in its cape', () => {
  it('opens every saved shape and colour', () => {
    expect(BOT_SHAPES).toEqual(['circle', 'cloud', 'tilted', 'star4', 'flower', 'heart', 'scallop', 'egg', 'pill', 'triangle', 'pentagon', 'splat', 'hexagon'])
    expect(BLOB_COLOR_IDS).toEqual(['white', 'brown', 'red', 'orange', 'amber', 'yellow', 'sky', 'blue', 'lavender', 'purple', 'pink', 'grey'])
    expect([blobColorId('teal'), blobColorId('green'), blobColorId('mauve'), blobColorId(undefined)]).toEqual(['sky', 'sky', 'white', 'white'])
    expect([botShapeId('egg'), botShapeId('star6'), botShapeId(undefined)]).toEqual(['egg', 'circle', 'circle'])
    for (const c of BLOB_COLOR_IDS) for (const v of Object.values(capePaint(BLOB_COLORS[c]))) expect(v).toMatch(/^#[0-9a-f]{6}$/)
  })

  it('drops in from above, squashes where it lands, and settles where it always stands', () => {
    const m = new CapeMotion('idle', 0, { seed: 7, drop: 5 })
    const poses = play(m, 0, 2.4), high = m2(poses)
    expect(poses[0]!.lift).toBeGreaterThan(4)
    expect(high.every((v, i) => i === 0 || v <= high[i - 1]! + 1e-9)).toBe(true)
    expect(Math.min(...poses.map((p) => p.squash))).toBeLessThan(-0.08)
    expect(poses.at(-1)!.lift).toBeLessThan(0.05)
    expect([poses.at(-1)!.x, poses.at(-1)!.y]).toEqual([0, 0])
  })

  it('flies to another place and size without a jump, and arrives', () => {
    const m = new CapeMotion('idle', 0, { seed: 7 })
    play(m, 0, 1)
    m.moveTo({ x: 6, y: -4, size: 0.2 })
    const poses = play(m, 1, 4)
    let was = { x: 0, y: 0 }
    for (const p of poses) { expect(Math.hypot(p.x - was.x, p.y - was.y)).toBeLessThan(1); was = p }
    expect(was.x).toBeCloseTo(6, 1)
    expect(was.y).toBeCloseTo(-4, 1)
    expect(poses.at(-1)!.scale).toBeCloseTo(0.2, 1)
  })

  it('draws every state, shape and size with sound paths near its box, the eyes always on the head', () => {
    for (const state of STATES) for (const id of BOT_SHAPES) {
      const m = new CapeMotion(state, 0, { seed: 7 })
      for (const p of [capeStill(state), ...play(m, 0, 3).filter((_, i) => i % 37 === 0)]) for (const px of [16, 55]) {
        const g = drawCape(HEADS[id], p, px), paths = [g.paths[1], ...g.paths[2].split('Z').slice(0, 2), g.paths[0]]
        expect(g.paths.join('')).not.toMatch(/NaN|undefined|Infinity|e-/)
        const nums = paths.map((d) => [...d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((q) => [+q[1]!, +q[2]!] as const))
        expect(Math.max(...nums.flat(2).map(Math.abs)), `${state} ${id}`).toBeLessThan(66)
        const width = (i: number) => [Math.min(...nums[i]!.map((q) => q[0])), Math.max(...nums[i]!.map((q) => q[0]))] as const
        const head = width(0)
        expect(width(1)[0], `${state} ${id}`).toBeGreaterThan(head[0])
        expect(width(2)[1], `${state} ${id}`).toBeLessThan(head[1])
      }
    }
  })

  it('never jumps: every change, begun at any moment, keeps place and speed', () => {
    const smooth = (poses: CapePose[], what: string) => {
      for (const [name, of] of Object.entries(PARTS)) {
        const v = poses.map(of)
        const step = v.slice(2).map((x, i) => Math.abs(x - v[i + 1]!)), bend = v.slice(2).map((x, i) => Math.abs(x - 2 * v[i + 1]! + v[i]!))
        // The most a part may move in one frame, and how much that may change from frame to frame. Eyes are quick.
        expect(Math.max(...step), `${what} ${name} step`).toBeLessThan(name === 'eyes' ? 3.2 : 2.6)
        expect(Math.max(...bend), `${what} ${name} bend`).toBeLessThan(name === 'eyes' ? 2.6 : 1.7)
      }
    }
    for (const a of STATES) for (const b of STATES) for (const after of [0.12, 0.37, 1.9]) {
      const m = new CapeMotion(a, 0, { seed: 11 })
      const poses = play(m, 0, 1.3)
      m.set(b, 1.3)
      poses.push(...play(m, 1.3, 1.3 + after))
      // Changed again in the middle of the change.
      m.set(a, 1.3 + after)
      poses.push(...play(m, 1.3 + after, 3.2 + after))
      smooth(poses, `${a} ${b} ${after}`)
    }
  }, 30_000)

  it('lets the cloth follow the body late, swing past and settle', () => {
    const m = new CapeMotion('idle', 0, { seed: 3 })
    m.step(DT, false)
    let first = 0
    for (let t = 0.05; t < 0.2; t += DT) { m.step(t, false, { x: 1, y: 0 }); first = Math.max(first, Math.abs(m.pose().swing)) }
    expect(first).toBeGreaterThan(0.02)
    for (let t = 0.2; t < 4; t += DT) m.step(t, false, { x: 1, y: 0 })
    expect(Math.abs(m.pose().swing)).toBeLessThan(0.003)
    expect(m.still).toBe(true)
  })

  it('takes the same path at any frame rate', () => {
    const run = (dt: number) => { const m = new CapeMotion('idle', 0, { seed: 5 }); m.set('thinking', 0); for (let i = 1; i * dt < 1.2001; i++) m.step(i * dt, true); return m.pose() }
    const a = run(1 / 120), b = run(1 / 40)
    for (const [name, of] of Object.entries(PARTS)) expect(Math.abs(of(a) - of(b)), name).toBeLessThan(1.2)
  })

  it('rests between glances, and nods off only when left alone for long', () => {
    const m = new CapeMotion('idle', 0, { seed: 21 })
    let quiet = 0, n = 0, slept = 0
    for (let t = DT; t < DOZE_AFTER; t += DT) { m.step(t, true); n++; if (m.still) quiet++; slept = Math.max(slept, m.pose().sleep) }
    expect(quiet / n).toBeGreaterThan(0.12)
    expect(slept).toBeLessThan(0.01)
    for (let t = DOZE_AFTER; t < DOZE_AFTER + 6; t += DT) m.step(t, true)
    expect(m.pose().sleep).toBeGreaterThan(0.95)
    m.set('thinking', DOZE_AFTER + 6)
    for (let t = DOZE_AFTER + 6; t < DOZE_AFTER + 7.2; t += DT) m.step(t, true)
    expect(m.pose().sleep).toBeLessThan(0.01)
  })

  it('gives pages without React, and icons, the same figure', () => {
    expect(capeSvg('#e64343', 'circle', 48)).toContain('<path')
    expect(capeGlyph()).not.toMatch(/NaN/)
  })
})
