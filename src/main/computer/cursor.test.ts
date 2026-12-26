import { COLORWAY_IDS, COLORWAYS } from '@shared/colorways'
import { describe, expect, it } from 'vitest'
import {
  ARC_MAX_PX,
  BLOOM_IN_MS,
  BLOOM_OUT_MS,
  BLOOM_X,
  ARROW_ART,
  PRESS_MS,
  PRESS_SCALE,
  EDGE_FADE_MS,
  EDGE_PX,
  FADE_MS,
  GLIDE_MAX_MS,
  GLIDE_MIN_MS,
  GLOW_X,
  REST_HEADING,
  SETTLE_DELAY_MS,
  SETTLE_MS,
  arcControl,
  centerOf,
  cursorHtml,
  cursorTheme,
  displayFor,
  edgeFalloff,
  glideMs,
  glidePath,
  headingAfter,
  headingOf,
  leadMs,
  nearestAngle,
  pressScale,
  springProgress,
  toLocal
} from './cursor-html'
import { pointFor } from './service'

describe("Tinihero's cursor: timing", () => {
  it('glides take 140-200 ms, longer for longer trips; the action starts 80% of the way', () => {
    expect(glideMs(null, { x: 10, y: 10 })).toBe(GLIDE_MIN_MS)
    expect(glideMs({ x: 0, y: 0 }, { x: 0, y: 0 })).toBe(140)
    expect(glideMs({ x: 0, y: 0 }, { x: 480, y: 0 })).toBe(170)
    expect(glideMs({ x: 0, y: 0 }, { x: 3000, y: 2000 })).toBe(GLIDE_MAX_MS)
    expect(leadMs(200)).toBe(160)
    // Total added time per action stays within 200 ms.
    expect(leadMs(GLIDE_MAX_MS)).toBeLessThanOrEqual(200)
  })
  it("Codex's click: the glow blooms in fast and eases back over ~300 ms; it settles and fades in <= 300 ms", () => {
    expect(BLOOM_IN_MS).toBeLessThanOrEqual(100)
    expect(BLOOM_OUT_MS).toBe(300)
    expect(SETTLE_MS).toBeLessThanOrEqual(300)
    // It holds its heading until the bloom has peaked.
    expect(SETTLE_DELAY_MS).toBeGreaterThanOrEqual(BLOOM_IN_MS)
    expect(FADE_MS).toBe(200)
    // The screen-edge glow: in and out over about 300 ms, clear about 110 px from the edge.
    expect(EDGE_FADE_MS).toBe(300)
    expect(EDGE_PX).toBe(110)
    // Glow ~2.5x the arrow while moving, ~5x on a click.
    expect(GLOW_X).toBe(2.5)
    expect(BLOOM_X).toBe(5)
  })
})

describe("Tinihero's cursor: heading and arc", () => {
  it('headings: 0 = up, clockwise; never the long way round', () => {
    expect(headingOf(0, -1)).toBeCloseTo(0)
    expect(headingOf(1, 0)).toBeCloseTo(90)
    expect(headingOf(0, 1)).toBeCloseTo(180)
    expect(headingOf(-1, -1)).toBeCloseTo(-45)
    expect(REST_HEADING).toBe(-45)
    expect(nearestAngle(-45, 300)).toBe(315)
    expect(nearestAngle(170, -170)).toBe(-190)
  })

  it('the arc bows a little off the straight line (up; right on a vertical trip), at most 80 px', () => {
    const c = arcControl({ x: 0, y: 0 }, { x: 400, y: 0 })
    expect(c.x).toBeCloseTo(200)
    expect(c.y).toBeLessThan(0)
    expect(-c.y).toBeCloseTo(64)
    const left = arcControl({ x: 400, y: 0 }, { x: 0, y: 0 })
    expect(left.y).toBeLessThan(0)
    const down = arcControl({ x: 0, y: 0 }, { x: 0, y: 300 })
    expect(down.x).toBeGreaterThan(0)
    const far = arcControl({ x: 0, y: 0 }, { x: 3000, y: 0 })
    expect(-far.y).toBeCloseTo(ARC_MAX_PX)
  })

  it('a glide ends exactly on the target, curves, turns into its travel direction and never spins', () => {
    const from = { x: 100, y: 500 }
    const to = { x: 600, y: 200 }
    const pts = glidePath(from, to, REST_HEADING)
    expect(pts[0]).toMatchObject({ x: 100, y: 500, a: REST_HEADING })
    expect(pts.at(-1)).toMatchObject({ x: 600, y: 200 })
    // Not a straight line: the middle sample sits off the chord.
    const mid = pts[Math.floor(pts.length / 2)]!
    const chordY = 500 + ((mid.x - 100) / 500) * -300
    expect(Math.abs(mid.y - chordY)).toBeGreaterThan(10)
    // Heading: from rest (-45) into the up-right travel direction, each step a small turn.
    const travel = headingOf(500, -300)
    expect(pts.at(-1)!.a).toBeGreaterThan(travel)
    expect(pts.at(-1)!.a).toBeLessThan(travel + 60)
    for (let i = 1; i < pts.length; i++) expect(Math.abs(pts[i]!.a - pts[i - 1]!.a)).toBeLessThan(40)
  })

  it('a glide left from an arrow pointing up-left turns the short way', () => {
    const pts = glidePath({ x: 500, y: 300 }, { x: 100, y: 320 }, REST_HEADING)
    for (const p of pts) expect(p.a).toBeLessThan(0)
    expect(pts.at(-1)!.a).toBeGreaterThan(-150)
  })

  it('after it lands it points the way it came through the click, then eases back to its up-left rest (no snap)', () => {
    expect(headingAfter(90, 0)).toBe(90)
    expect(headingAfter(90, SETTLE_DELAY_MS)).toBe(90)
    const half = headingAfter(90, SETTLE_DELAY_MS + SETTLE_MS / 2)
    expect(half).toBeGreaterThan(-45)
    expect(half).toBeLessThan(90)
    expect(headingAfter(90, SETTLE_DELAY_MS + SETTLE_MS)).toBe(REST_HEADING)
    expect(headingAfter(-170, SETTLE_DELAY_MS + SETTLE_MS - 1)).toBeLessThan(-45)
  })
})

describe("Tinihero's cursor: geometry", () => {
  const displays = [
    { id: 1, bounds: { x: 0, y: 0, width: 1512, height: 982 } },
    { id: 2, bounds: { x: 1512, y: -200, width: 2560, height: 1440 } }
  ]
  it('picks the display a point is on (else the nearest) and draws in its own coordinates', () => {
    expect(displayFor({ x: 100, y: 100 }, displays)?.id).toBe(1)
    expect(displayFor({ x: 2000, y: 0 }, displays)?.id).toBe(2)
    expect(displayFor({ x: -50, y: 400 }, displays)?.id).toBe(1)
    expect(toLocal({ x: 2000, y: 0 }, displays[1]!.bounds)).toEqual({ x: 488, y: 200 })
  })
  it('targets are element centers', () => {
    expect(centerOf([100, 200, 50, 20])).toEqual({ x: 125, y: 210 })
    expect(centerOf([100, 200, 0, 20])).toBeNull()
    expect(centerOf(undefined)).toBeNull()
  })
  it('where it goes per action: x,y, the element, or the field with the keyboard', () => {
    expect(pointFor({ do: 'click', x: 10.4, y: 20.6 }, {})).toEqual({ x: 10, y: 21 })
    expect(pointFor({ do: 'click', id: 'e1' }, { target: { frame: [0, 0, 100, 40] } })).toEqual({ x: 50, y: 20 })
    expect(pointFor({ do: 'type', text: 'x' }, { focused: { frame: [10, 10, 200, 30] } })).toEqual({ x: 110, y: 25 })
    expect(pointFor({ do: 'menu', path: ['File', 'Save'] }, {})).toBeNull()
  })
})

describe("Tinihero's cursor: the motion", () => {
  it('a spring: reaches the target at the planned time, overshoots by a hair, settles', () => {
    expect(springProgress(0, 160)).toBe(0)
    expect(springProgress(160, 160)).toBeCloseTo(1, 3)
    let peak = 0
    for (let t = 0; t <= 480; t++) peak = Math.max(peak, springProgress(t, 160))
    expect(peak).toBeGreaterThan(1)
    expect(peak).toBeLessThan(1.01)
    expect(springProgress(480, 160)).toBe(1)
    // Never moves backwards before it arrives.
    for (let t = 1; t <= 160; t++) expect(springProgress(t, 160)).toBeGreaterThanOrEqual(springProgress(t - 1, 160))
  })
  it('a click presses the arrow to 0.88 and back in 140 ms', () => {
    expect(PRESS_SCALE).toBe(0.88)
    expect(PRESS_MS).toBe(140)
    expect(pressScale(0)).toBe(1)
    expect(pressScale(45)).toBeCloseTo(0.88, 2)
    expect(pressScale(140)).toBe(1)
    let low = 1
    for (let t = 0; t <= 140; t++) low = Math.min(low, pressScale(t))
    expect(low).toBeCloseTo(0.88, 2)
  })
  it('the edge glow falls smoothly into nothing (no band at its inner end)', () => {
    expect(edgeFalloff(0)).toBe(1)
    expect(edgeFalloff(1)).toBe(0)
    let prev = 1
    for (let x = 0.02; x <= 1; x += 0.02) {
      const k = edgeFalloff(x)
      expect(k).toBeLessThan(prev)
      prev = k
    }
    // Its slope dies out at the end.
    expect(edgeFalloff(0.96) - edgeFalloff(1)).toBeLessThan(0.001)
  })
})

describe("Tinihero's cursor: the page", () => {
  it('uses the selected colorway in both modes and keeps the Classic blue', () => {
    for (const id of COLORWAY_IDS) {
      for (const mode of ['light', 'dark'] as const) {
        const { accent, accentText } = COLORWAYS[id][mode]
        expect(cursorTheme(id, mode === 'dark')).toEqual({ accent, ink: accentText })
      }
    }
    expect(cursorTheme(undefined, false)).toEqual({ accent: '#2f6fe4', ink: '#ffffff' })
    expect(cursorTheme(undefined, true)).toEqual({ accent: '#3c6fd8', ink: '#ffffff' })
  })

  it('the arrow (Accent-glass) + tag, glows and shadows: the only effects, transforms + opacity only, no loop', () => {
    const html = cursorHtml(cursorTheme(undefined, true))
    expect(html).toContain('--accent:#3c6fd8')
    expect(html).toContain(ARROW_ART)
    // Accent body lighter at the top, a soft inner highlight, a white outline.
    expect(ARROW_ART).toMatch(/color-mix\(in srgb,var\(--accent\) 70%,#ffffff\)/)
    expect(ARROW_ART).toMatch(/fill="#ffffff" stroke="#ffffff"[\s\S]*fill="url\(#b\)"[\s\S]*rgba\(255,255,255,/)
    // The name tag rides on its own (it trails by a few ms and stays upright), above the arrow and the glow.
    expect(html).toMatch(/<\/svg>\s*<\/div><div id="tag">Tinihero<\/div>/)
    expect(html).toMatch(/#tag\{[^}]*padding:3px 7px;border-radius:6px;background:var\(--accent\);color:var\(--accent-ink\);font:600 11px/)
    expect(html).not.toMatch(/blur\(|text-shadow|infinite/)
    // Shadows: the arrow's lift and the tag's, nothing else.
    expect([...html.matchAll(/([#\w-]+)\{[^}]*drop-shadow\(/g)].map((m) => m[1])).toEqual(['#art'])
    expect([...html.matchAll(/([#\w-]+)\{[^}]*box-shadow:/g)].map((m) => m[1])).toEqual(['#tag'])
    // CSS gradients: the cursor's glow (#glow) and the screen's edges (#edge); the art's own are SVG.
    expect([...html.matchAll(/([#\w-]+)\{[^}]*gradient\(/g)].map((m) => m[1])).toEqual(['#edge', '#glow'])
    const edge = /#edge\{[^}]*\}/.exec(html)![0]
    expect(edge.match(/linear-gradient/g)).toHaveLength(4)
    expect(edge).toContain(`transparent) ${EDGE_PX}px`)
    expect(edge).toMatch(/opacity:0;transition:opacity 300ms ease;will-change:opacity/)
    // CSS motion is opacity only; the page's script writes transforms (and the bloom animates transform + opacity).
    for (const m of html.matchAll(/transition:([^;}]+)/g)) for (const part of m[1]!.split(/,(?![^(]*\))/)) expect(part.trim()).toMatch(/^opacity /)
    const animated = [...html.matchAll(/\.animate\(([\s\S]*?),\s*\{ (?:duration|delay)/g)].flatMap((m) => [...m[1]!.matchAll(/(\w+):/g)].map((k) => k[1]))
    expect(animated.length).toBeGreaterThan(4)
    for (const k of animated) expect(['transform', 'opacity', 'offset', 'easing']).toContain(k)
    expect(html).toContain('prefers-reduced-motion')
    // The Surprise: as Helm lets go the tag says so, then the cursor fades (nothing loops).
    expect(html).toMatch(/farewell\(text\)/)
    expect(html).toContain("tag.textContent = 'Tinihero'")
    // The loop only runs while something moves.
    expect(html).toMatch(/if \(busy\) raf = requestAnimationFrame\(tick\)/)
  })
})
