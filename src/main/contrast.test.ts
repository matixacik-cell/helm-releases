/**
 * Text must stay readable at low screen brightness. Reads theme.css the way the
 * browser cascades it, in dark and light modes,
 * and checks each text token against every surface text sits on (WCAG ratio).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const CSS = readFileSync(join(__dirname, '..', 'renderer', 'src', 'theme.css'), 'utf8')

type Block = { attrs: Record<string, string> | null; vars: Record<string, string> }

/** The @theme defaults and every :root[data-...] block, in source order. */
function blocks(): Block[] {
  const out: Block[] = []
  const re = /(@theme|:root((?:\[data-[a-z]+='[a-z]+'\])+))\s*\{([^}]*)\}/g
  for (const m of CSS.matchAll(re)) {
    const attrs = m[2] ? Object.fromEntries([...m[2].matchAll(/\[data-([a-z]+)='([a-z]+)'\]/g)].map((a) => [a[1]!, a[2]!])) : null
    const vars: Record<string, string> = {}
    for (const v of m[3]!.matchAll(/--color-([a-z0-9-]+):\s*(#[0-9a-f]{6})\s*;/gi)) vars[v[1]!] = v[2]!.toLowerCase()
    out.push({ attrs, vars })
  }
  return out
}

function look(theme: 'dark' | 'light'): Record<string, string> {
  const on: Record<string, string> = {}
  if (theme === 'light') on.theme = 'light'
  const vars: Record<string, string> = {}
  for (const b of blocks()) {
    if (b.attrs && !Object.entries(b.attrs).every(([k, v]) => on[k] === v)) continue
    Object.assign(vars, b.vars)
  }
  return vars
}

function lum(hex: string): number {
  const n = parseInt(hex.slice(1), 16)
  return [n >> 16, (n >> 8) & 255, n & 255]
    .map((c) => {
      const v = c / 255
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
    })
    .reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i]!, 0)
}
function contrast(a: string, b: string): number {
  const [x, y] = [lum(a), lum(b)]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

/** Surfaces text sits on: main panel, sidebar/frame, cards, composer, row hover/tiles, menus. */
const SURFACES = ['app', 'frame', 'raised', 'field', 'tile', 'pop']
/** Minimum ratio per text token on every surface, and on the selected sidebar row (pill). */
const MIN: Record<string, { all: number; pill: number }> = {
  fg: { all: 12, pill: 8 }, // primary: near-white / near-black
  fg2: { all: 9, pill: 5.5 }, // secondary
  fg3: { all: 6, pill: 3.8 }, // tertiary: meta, section labels, icons
  fg4: { all: 4.5, pill: 3 } // hints: placeholders, shortcuts, empty states
}

describe('text contrast (readable at low brightness)', () => {
  it.each(['dark', 'light'] as const)('%s', (theme) => {
    const v = look(theme)
    const fails: string[] = []
    for (const [tok, min] of Object.entries(MIN)) {
      for (const s of [...SURFACES, 'pill']) {
        const r = contrast(v[tok]!, v[s]!)
        const need = s === 'pill' ? min.pill : min.all
        if (r < need) fails.push(`${tok} ${v[tok]} on ${s} ${v[s]}: ${r.toFixed(2)} < ${need}`)
      }
    }
    // Hierarchy kept: each step is a visible notch quieter than the one above it.
    const steps = ['fg', 'fg2', 'fg3', 'fg4'].map((t) => contrast(v[t]!, v.app!))
    for (let i = 1; i < steps.length; i++) if (steps[i]! > steps[i - 1]! / 1.15) fails.push(`fg${i + 1} too close to the level above (${steps.map((s) => s.toFixed(1)).join(' > ')})`)
    expect(fails).toEqual([])
  })

  it('the Dynamic Island text reads on black', () => {
    const v = look('dark')
    expect(contrast(v['island-fg']!, v.island!)).toBeGreaterThanOrEqual(12)
    expect(contrast(v['island-fg2']!, v.island!)).toBeGreaterThanOrEqual(9)
    expect(contrast(v['island-fg3']!, v.island!)).toBeGreaterThanOrEqual(6)
    expect(contrast(v['island-fg4']!, v.island!)).toBeGreaterThanOrEqual(4.5)
  })
})
