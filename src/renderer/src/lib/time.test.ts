import { describe, expect, it } from 'vitest'
import { formatDuration, formatSeconds } from './time'

describe('time', () => {
  it('formatSeconds: one decimal under a minute', () => {
    expect(formatSeconds(13_400)).toBe('13.4s')
    expect(formatSeconds(0)).toBe('0.0s')
    expect(formatSeconds(999)).toBe('0.9s')
    expect(formatSeconds(65_000)).toBe('1m 5s')
  })
  it('formatDuration', () => {
    expect(formatDuration(12_000)).toBe('12s')
    expect(formatDuration(100_000)).toBe('1m 40s')
  })
})
