import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { blend, shimmerAlphas, sweeping, untilNextSweep } from '../../lib/shimmer'
import { Shimmer } from './Shimmer'

describe('Codex shimmer (summary_shimmer.rs, desktop timing)', () => {
  const peak = (a: number[]) => a.indexOf(Math.max(...a))

  it('rests at 50% before the 600 ms delay and between sweeps', () => {
    for (const t of [0, 300, 599, 1600 + 1, 3000, 4599]) {
      expect(shimmerAlphas(8, t).every((x) => Math.abs(x - 0.5) < 1e-9)).toBe(true)
    }
  })

  it('sweeps left to right over 1 s, peaking at full brightness', () => {
    const early = shimmerAlphas(8, 600 + 300)
    const late = shimmerAlphas(8, 600 + 700)
    expect(peak(early)).toBeLessThan(peak(late))
    expect(Math.max(...shimmerAlphas(8, 600 + 500))).toBeGreaterThan(0.95)
    // Band centre exactly on letter 5 (position 4.5 of 14 columns travelled = 7.5 / 14 s).
    expect(shimmerAlphas(8, 600 + (7.5 / 14) * 1000)[4]).toBeCloseTo(1, 9)
  })

  it('band half-width is max(10% of the label, 3 letters): long labels get a wider band', () => {
    // At mid-sweep on a 40-letter label, 4 letters each side of the centre are still lit.
    const a = shimmerAlphas(40, 600 + 500)
    const lit = a.filter((x) => x > 0.5 + 1e-9).length
    expect(lit).toBe(8)
    const short = shimmerAlphas(8, 600 + 500)
    expect(short.filter((x) => x > 0.5 + 1e-9).length).toBe(6)
  })

  it('repeats every 4 s', () => {
    expect(shimmerAlphas(8, 600 + 450)).toEqual(shimmerAlphas(8, 4600 + 450))
    expect(sweeping(600 + 999)).toBe(true)
    expect(sweeping(600 + 1001)).toBe(false)
    expect(untilNextSweep(600 + 1500)).toBe(2500)
  })

  it('blends text into the panel color', () => {
    expect(blend([218, 220, 217], [25, 27, 26], 0.5)).toBe('rgb(122 124 122)')
    expect(blend([218, 220, 217], [25, 27, 26], 1)).toBe('rgb(218 220 217)')
  })

  it('renders one span per letter plus a screen-reader copy; inactive = plain text', () => {
    const html = renderToStaticMarkup(<Shimmer text="Thinking" />)
    expect((html.match(/aria-hidden/g) ?? []).length).toBe(8)
    expect(html).toContain('<span class="sr-only">Thinking</span>')
    expect(renderToStaticMarkup(<Shimmer text="Ran 3 tools" active={false} />)).toBe('<span class="">Ran 3 tools</span>')
  })
})
