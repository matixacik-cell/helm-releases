import { describe, expect, it } from 'vitest'
import { contextMeter, formatTokens } from './meter'

describe('context meter', () => {
  it('shows 0% before any usage', () => {
    expect(contextMeter(undefined)).toMatchObject({ percent: 0, label: '0%', fill: 0, tone: 'calm' })
  })

  it('rounds to whole percent, like the FakeEngine run (12.3k of 200k = 6%)', () => {
    const m = contextMeter({ usedTokens: 12_300, limitTokens: 200_000 })
    expect(m.label).toBe('6%')
    expect(m.fill).toBeCloseTo(0.0615)
    expect(m.hint).toContain('12.3k of 200k')
  })

  it('shows a visible sliver and "<1%" for tiny usage', () => {
    const m = contextMeter({ usedTokens: 500, limitTokens: 200_000 })
    expect(m.label).toBe('<1%')
    expect(m.fill).toBe(0.04)
  })

  it('changes tone as it fills, and clamps at 100%', () => {
    expect(contextMeter({ usedTokens: 120_000, limitTokens: 200_000 }).tone).toBe('warn')
    const full = contextMeter({ usedTokens: 250_000, limitTokens: 200_000 })
    expect(full).toMatchObject({ percent: 100, label: '100%', fill: 1, tone: 'full' })
    expect(full.hint).toContain('Start a new task soon')
  })

  it('treats a zero limit as unknown', () => {
    expect(contextMeter({ usedTokens: 10, limitTokens: 0 }).label).toBe('0%')
  })

  it('formats token counts', () => {
    expect(formatTokens(950)).toBe('950')
    expect(formatTokens(4_100)).toBe('4.1k')
    expect(formatTokens(200_000)).toBe('200k')
    expect(formatTokens(1_000_000)).toBe('1M')
  })
})
