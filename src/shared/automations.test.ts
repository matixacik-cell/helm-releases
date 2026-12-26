// Schedule math runs in a DST time zone (changing TZ at runtime is honoured by Node).
;(globalThis as unknown as { process: { env: Record<string, string> } }).process.env.TZ = 'America/New_York'

import { describe, expect, it } from 'vitest'
import { describeSchedule, latestSlot, nextSlot, normalizeSchedule, parseCron, runArg, scheduleProblem, specOf, validateInput, whenWords } from './automations'

const at = (y: number, mo: number, d: number, h = 0, m = 0) => new Date(y, mo - 1, d, h, m).getTime()
const fmt = (t: number | null) => {
  if (t === null) return null
  const d = new Date(t)
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`
}

describe('schedule math', () => {
  it('weekdays at 8:00 skips the weekend', () => {
    // Fri 2026-11-06 09:00 -> Mon 2026-11-09 08:00
    expect(fmt(nextSlot({ kind: 'weekdays', time: '8:00' }, at(2026, 11, 6, 9)))).toBe('2026-11-9 8:00')
    expect(fmt(latestSlot({ kind: 'weekdays', time: '8:00' }, at(2026, 11, 8, 12)))).toBe('2026-11-6 8:00')
  })

  it('every 15 minutes is on the clock', () => {
    expect(fmt(nextSlot({ kind: 'minutes', every: 15 }, at(2026, 3, 2, 10, 7)))).toBe('2026-3-2 10:15')
    expect(fmt(nextSlot({ kind: 'minutes', every: 15 }, at(2026, 3, 2, 10, 15)))).toBe('2026-3-2 10:30')
    expect(fmt(latestSlot({ kind: 'minutes', every: 15 }, at(2026, 3, 2, 10, 15)))).toBe('2026-3-2 10:15')
  })

  it('every 6 hours on the hour', () => {
    expect(fmt(nextSlot({ kind: 'hours', every: 6 }, at(2026, 3, 2, 13, 0)))).toBe('2026-3-2 18:00')
  })

  it('weekly on chosen days', () => {
    // Sat 2026-11-07 -> Mon / Thu
    expect(fmt(nextSlot({ kind: 'weekly', days: [1, 4], time: '9:30' }, at(2026, 11, 7)))).toBe('2026-11-9 9:30')
    expect(fmt(nextSlot({ kind: 'weekly', days: [1, 4], time: '9:30' }, at(2026, 11, 9, 9, 30)))).toBe('2026-11-12 9:30')
  })

  it('DST spring forward: a daily 2:30 runs once, right after the gap', () => {
    // 2026-03-08 02:00 -> 03:00 in New York.
    const s = { kind: 'daily', time: '2:30' } as const
    const first = nextSlot(s, at(2026, 3, 7, 12))
    expect(fmt(first)).toBe('2026-3-8 3:30')
    expect(fmt(nextSlot(s, first!))).toBe('2026-3-9 2:30')
  })

  it('DST spring forward: interval slots in the missing hour are skipped (no duplicates)', () => {
    const s = { kind: 'minutes', every: 30 } as const
    const seen: string[] = []
    let t = at(2026, 3, 8, 1, 0)
    for (let i = 0; i < 4; i++) {
      t = nextSlot(s, t)!
      seen.push(fmt(t)!)
    }
    expect(seen).toEqual(['2026-3-8 1:30', '2026-3-8 3:00', '2026-3-8 3:30', '2026-3-8 4:00'])
  })

  it('DST fall back: a daily 1:30 runs once', () => {
    // 2026-11-01 02:00 -> 01:00 in New York (1:30 happens twice).
    const s = { kind: 'daily', time: '1:30' } as const
    const first = nextSlot(s, at(2026, 10, 31, 12))!
    expect(fmt(first)).toBe('2026-11-1 1:30')
    const second = nextSlot(s, first)!
    expect(fmt(second)).toBe('2026-11-2 1:30')
    expect(second - first).toBe(25 * 3600_000)
  })

  it('catch-up: the latest missed slot is ONE slot, however long Tinihero was off', () => {
    const s = { kind: 'daily', time: '8:00' } as const
    // Off for 3 days: only the newest missed run is owed.
    expect(fmt(latestSlot(s, at(2026, 11, 7, 12)))).toBe('2026-11-7 8:00')
  })

  it('cron: weekdays, steps, names, Sunday as 7, and the day-of-month OR weekday rule', () => {
    expect(parseCron('*/20 9-10 * * mon-fri')).toMatchObject({ minutes: [0, 20, 40], hours: [9, 10], dow: [1, 2, 3, 4, 5], dom: null })
    expect(parseCron('0 8 * * 7').dow).toEqual([0])
    expect(parseCron('0 8 * * 1-7').dow).toBeNull()
    // The 1st of the month OR a Monday.
    const s = { kind: 'cron', expr: '0 8 1 * 1' } as const
    expect(fmt(nextSlot(s, at(2026, 11, 26)))).toBe('2026-11-30 8:00') // Monday
    expect(fmt(nextSlot(s, at(2026, 11, 30, 9)))).toBe('2026-12-1 8:00') // the 1st
    expect(() => parseCron('0 8 * *')).toThrow(/5 parts/)
    expect(() => parseCron('61 8 * * *')).toThrow(/outside/)
    expect(nextSlot({ kind: 'cron', expr: '0 0 30 2 *' }, at(2026, 1, 1))).toBeNull()
  })

  it('rejects odd steps in plain words', () => {
    expect(scheduleProblem({ kind: 'minutes', every: 7 })).toMatch(/1, 2, 5/)
    expect(scheduleProblem({ kind: 'weekly', days: [], time: '8:00' })).toMatch(/at least one day/)
    expect(() => specOf({ kind: 'daily', time: '25:00' })).toThrow(/time/)
  })
})

describe('words', () => {
  it('describes schedules in plain English', () => {
    expect(describeSchedule({ kind: 'weekdays', time: '8:00' })).toBe('Every weekday at 8:00')
    expect(describeSchedule({ kind: 'minutes', every: 1 })).toBe('Every minute')
    expect(describeSchedule({ kind: 'hours', every: 2 })).toBe('Every 2 hours')
    expect(describeSchedule({ kind: 'weekly', days: [5, 1, 3], time: '09:30' })).toBe('Mon, Wed and Fri at 9:30')
    expect(describeSchedule({ kind: 'weekly', days: [0], time: '18:00' })).toBe('Every Sunday at 18:00')
    expect(describeSchedule({ kind: 'cron', expr: ' 0 8 * * * ' })).toBe('Cron: 0 8 * * *')
  })

  it('says when, relative to today', () => {
    const now = at(2026, 11, 7, 12)
    expect(whenWords(at(2026, 11, 7, 8), now)).toBe('Today 8:00')
    expect(whenWords(at(2026, 11, 8, 8), now)).toBe('Tomorrow 8:00')
    expect(whenWords(at(2026, 11, 6, 8), now)).toBe('Yesterday 8:00')
    expect(whenWords(at(2026, 11, 10, 8), now)).toBe('Tue 8:00')
  })
})

describe('input', () => {
  it('validates the editor input', () => {
    expect(() => validateInput({ name: ' ', prompt: 'x' })).toThrow(/name/)
    expect(() => validateInput({ name: 'x', prompt: '' })).toThrow(/what to do/)
    const v = validateInput({ name: 'A\nB', prompt: ' do it ', brain: 'deepseek', access: 'ask', schedule: { kind: 'minutes', every: 1 }, workspace: '', notify: { finished: false } })
    expect(v).toMatchObject({ name: 'A B', prompt: 'do it', brain: 'deepseek', access: 'ask', workspace: null, notify: { finished: false, needsYou: true } })
    expect(normalizeSchedule({ kind: 'nope' })).toEqual({ kind: 'weekdays', time: '8:00' })
  })

  it('reads --run-automation from an argv', () => {
    expect(runArg(['/Applications/Helm.app/Contents/MacOS/Helm', '--run-automation', 'abc123'])).toBe('abc123')
    expect(runArg(['Helm.exe', '--run-automation=abc_1'])).toBe('abc_1')
    expect(runArg(['Helm', '--run-automation', '../../etc'])).toBeNull()
    expect(runArg(['Helm'])).toBeNull()
  })
})

describe('short schedule words (template pills)', () => {
  it('says it the short way where it can', async () => {
    const { shortSchedule } = await import('./automations')
    expect(shortSchedule({ kind: 'weekdays', time: '8:00' })).toBe('Weekdays at 8:00')
    expect(shortSchedule({ kind: 'daily', time: '07:30' })).toBe('Daily at 7:30')
    expect(shortSchedule({ kind: 'weekly', days: [1], time: '10:00' })).toBe('Mondays at 10:00')
    expect(shortSchedule({ kind: 'weekly', days: [1, 3], time: '10:00' })).toBe('Mon and Wed at 10:00')
    expect(shortSchedule({ kind: 'hours', every: 6 })).toBe('Every 6 hours')
  })
})
