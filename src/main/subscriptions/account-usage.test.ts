import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SubscriptionAccountPool } from './account-pool'
import { applyUsage, claudeUsage, claudeUsageSnapshot } from './account-usage'

describe('Claude usage', () => {
  const future = Date.now() + 86_400_000
  const fiveHourReset = new Date(future).toISOString()
  const weeklyReset = new Date(future + 86_400_000).toISOString()
  const weekly = { utilization: 93, resets_at: weeklyReset }
  const modelScoped = [{ display_name: 'Fable', utilization: 100, resets_at: weeklyReset }]

  it.each([
    ['Max with an idle window', { utilization: 0, resets_at: null }, { used: 0 }],
    ['Max with an active window', { utilization: 42, resets_at: fiveHourReset }, { used: 42, resetsAt: future }],
    ['Pro', { utilization: 17, resets_at: fiveHourReset }, { used: 17, resetsAt: future }]
  ])('keeps the five-hour window for %s', (_plan, fiveHour, expected) => {
    const snapshot = claudeUsageSnapshot({ rate_limits: { five_hour: fiveHour, seven_day: weekly } })
    expect(snapshot.usage.fiveHour).toEqual(expected)
    expect(snapshot.blocked).toBe(false)
  })

  it.each([null, undefined])('discards an old five-hour window when Ultra reports %s', (fiveHour) => {
    const dir = mkdtempSync(join(tmpdir(), 'helm-claude-usage-'))
    try {
      const pool = new SubscriptionAccountPool(dir)
      const oldReset = future + 7 * 86_400_000
      pool.add('claude', 'ultra', { connected: true, email: 'ultra@example.test', plan: 'ultra', fiveHour: { used: 100, resetsAt: oldReset } })
      pool.limited('ultra')

      const limits = { ...(fiveHour === null ? { five_hour: null } : {}), seven_day: weekly, model_scoped: modelScoped }
      applyUsage(pool, 'ultra', claudeUsageSnapshot({ rate_limits: { ...limits, seven_day: { ...weekly, utilization: 100 } } }))
      expect(pool.find('ultra')?.outUntil).toBe(Date.parse(weeklyReset))
      expect(pool.next('claude', 'sonnet')).toBeUndefined()

      applyUsage(pool, 'ultra', claudeUsageSnapshot({ rate_limits: limits }))
      const reopened = new SubscriptionAccountPool(dir)
      expect(reopened.view().accounts[0]).toMatchObject({
        weekly: { used: 93 }, modelWeeks: [{ model: 'Fable', used: 100 }]
      })
      expect(reopened.find('ultra')?.fiveHour).toBeUndefined()
      expect(reopened.next('claude', 'sonnet')?.id).toBe('ultra')
      expect(reopened.next('claude', 'fable')).toBeUndefined()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps a partial Claude event and an unavailable snapshot from clearing a known window', () => {
    const snapshot = claudeUsageSnapshot({ rate_limits_available: true, rate_limits: null })
    expect(snapshot.usage).toEqual({})
    const event = claudeUsage({ rate_limit_info: {
      status: 'allowed', rateLimitType: 'seven_day',
      unifiedWindows: { seven_day: { utilization: 0.93, resetsAt: future / 1000 } }
    } })
    expect(event.usage).toEqual({ weekly: { used: 93, resetsAt: future } })
    expect(event.blocked).toBeUndefined()
  })
})
