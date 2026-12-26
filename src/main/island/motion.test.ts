import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ISLAND_MOTION } from '@shared/island'

const DIR = join(__dirname, '..', '..', 'renderer', 'src', 'island')
const css = readFileSync(join(DIR, 'shape.css'), 'utf8')
const island = readFileSync(join(DIR, 'Island.tsx'), 'utf8')
const page = readFileSync(join(DIR, 'island.css'), 'utf8')
/** The variables Island.tsx puts on its root (MOTION_VARS). */
const MOTION_VARS = ['--island-grow-ms', '--island-grow-curve', '--island-fold-ms', '--island-fold-curve', '--island-content-ms', '--island-fade-ms']

describe('island hover motion', () => {
  it('opens the moment the pointer arrives; grows ~180 ms on a snappy spring curve; folds quicker; rows from ~60 ms', () => {
    expect(ISLAND_MOTION.openDelayMs).toBeLessThanOrEqual(30)
    expect(ISLAND_MOTION.growMs).toBeGreaterThanOrEqual(160)
    expect(ISLAND_MOTION.growMs).toBeLessThanOrEqual(200)
    expect(ISLAND_MOTION.growCurve).toBe('cubic-bezier(0.2, 0.9, 0.25, 1)')
    expect(ISLAND_MOTION.foldMs).toBeLessThan(ISLAND_MOTION.growMs)
    expect(ISLAND_MOTION.contentDelayMs).toBe(60)
    // No hover-intent timer left in the page.
    expect(island).not.toMatch(/OPEN_MS|openTimer/)
  })
  it('folds quickly once the pointer has left', () => {
    expect(ISLAND_MOTION.leaveGraceMs).toBeLessThanOrEqual(60)
    expect(ISLAND_MOTION.foldMs).toBe(140)
    expect(ISLAND_MOTION.fadeOutMs).toBe(60)
    // The page no longer times the leave: main watches the real pointer (pointer.ts).
    expect(island).not.toMatch(/LEAVE_MS|leaveTimer/)
    expect(css).toMatch(/\.island-row-in \{[^}]*transition: opacity var\(--island-fade-ms\)/)
  })
  it('the CSS takes every timing from the variables the page sets (one source: ISLAND_MOTION)', () => {
    for (const v of MOTION_VARS) {
      expect(island).toContain(`'${v}':`)
      expect(css).toContain(`var(${v})`)
    }
    expect(island).toMatch(/'--island-grow-ms': `\$\{ISLAND_MOTION\.growMs\}ms`/)
    expect(css).toMatch(/\[data-expanded='true'\] \.island-shape \{\s*clip-path: var\(--clip-card\);\s*transition: clip-path var\(--island-grow-ms\) var\(--island-grow-curve\);/)
    expect(css).toMatch(/\.island-shape \{[^}]*transition: clip-path var\(--island-fold-ms\) var\(--island-fold-curve\);/)
  })
  it('only compositor-friendly properties move: clip-path, transform, opacity (never width / height / top / radius)', () => {
    // Split each transition list on its top-level commas only (var(--d, var(...)) has its own).
    const topLevel = (v: string): string[] => {
      const out: string[] = []
      let depth = 0
      let cur = ''
      for (const ch of v) {
        if (ch === '(') depth++
        if (ch === ')') depth--
        if (ch === ',' && depth === 0) {
          out.push(cur)
          cur = ''
        } else cur += ch
      }
      return [...out, cur]
    }
    const props = [...css.matchAll(/transition:\s*([^;]+);/g)].flatMap((m) => topLevel(m[1]!).map((p) => p.trim().split(/\s+/)[0]))
    expect(new Set(props.filter((p) => p !== 'none'))).toEqual(new Set(['clip-path', 'transform', 'opacity']))
    expect(css).toMatch(/will-change: clip-path, transform/)
  })
  it('opening is a DOM attribute flip, not a React state change (nothing re-renders mid-animation)', () => {
    expect(island).toMatch(/el\.dataset\.expanded = String\(open\)/)
    expect(island).not.toMatch(/setExpanded|const \[expanded/)
  })
  it('the pointer always shows: an arrow on the island, a hand on what can be clicked, never cursor: none', () => {
    expect(css + page).not.toMatch(/cursor:\s*none/)
    expect(css).toMatch(/\.island-scope,\s*\.island-scope \* \{\s*cursor: default;/)
    expect(css).toMatch(/cursor: pointer;/)
  })
})
