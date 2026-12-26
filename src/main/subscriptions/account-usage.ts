import type { SubscriptionAccount, UsageWindow } from '@shared/subscription-accounts'
import type { SubscriptionAccountPool } from './account-pool'

export function object(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}
}

export function quotaTime(value: unknown): number | undefined {
  if (typeof value === 'string') {
    const at = Date.parse(value)
    return Number.isFinite(at) && /\d{4}/.test(value) ? at : undefined
  }
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? (value < 1e12 ? value * 1000 : value) : undefined
}

function window(used: unknown, reset: unknown, scale: number): UsageWindow | undefined {
  if (typeof used !== 'number' || !Number.isFinite(used)) return undefined
  const at = quotaTime(reset)
  return { used: Math.min(100, Math.max(0, used * scale)), ...(at ? { resetsAt: at } : {}) }
}

type Usage = Pick<SubscriptionAccount, 'fiveHour' | 'weekly' | 'modelWeeks'>
interface Update {
  usage: Usage
  modelWeek?: UsageWindow & { model: string }
  blocked?: boolean
  reset?: number
}

export function codexUsage(value: unknown): Update {
  const x = object(value)
  const bucket = object(object(x.rateLimitsByLimitId).codex ?? x.rateLimits)
  if (typeof bucket.limitId === 'string' && bucket.limitId !== 'codex') {
    const modelWeek = codexModelWeek(bucket, bucket.limitId)
    return { usage: {}, ...(modelWeek ? { modelWeek } : {}) }
  }
  const usage: Usage = {}
  for (const raw of [bucket.primary, bucket.secondary]) {
    const w = object(raw)
    const parsed = window(w.usedPercent, w.resetsAt, 1)
    if (parsed && w.windowDurationMins === 300) usage.fiveHour = parsed
    if (parsed && w.windowDurationMins === 10080) usage.weekly = parsed
  }
  const byLimit = object(x.rateLimitsByLimitId)
  if (x.rateLimitsByLimitId) {
    usage.modelWeeks = Object.entries(byLimit)
      .filter(([id]) => id !== 'codex')
      .map(([id, raw]) => codexModelWeek(object(raw), id))
      .filter((w): w is NonNullable<typeof w> => !!w)
  }
  if (x.ordinaryUsageAllowed === true) return { usage, blocked: false }
  if (x.ordinaryUsageAllowed === false || typeof bucket.rateLimitReachedType === 'string' || [usage.fiveHour, usage.weekly].some((w) => w && w.used >= 100 && (w.resetsAt ?? Infinity) > Date.now())) {
    return { usage, blocked: true }
  }
  return { usage }
}

function codexModelWeek(bucket: Record<string, unknown>, id: string): (UsageWindow & { model: string }) | undefined {
  for (const raw of [bucket.primary, bucket.secondary]) {
    const w = object(raw)
    const parsed = window(w.usedPercent, w.resetsAt, 1)
    if (parsed && w.windowDurationMins === 10080) {
      const model = bucket.limitName ?? bucket.normalModelSlug ?? id
      if (typeof model === 'string') return { ...parsed, model }
    }
  }
}

export function claudeUsage(value: unknown): Update {
  const r = object(object(value).rate_limit_info)
  const windows = object(r.unifiedWindows)
  const usage: Usage = {}
  for (const [kind, field] of [['five_hour', 'fiveHour'], ['seven_day', 'weekly']] as const) {
    const w = object(windows[kind] ?? (r.rateLimitType === kind ? r : undefined))
    const parsed = window(w.utilization, w.resetsAt, 100)
    if (parsed) usage[field] = parsed
  }
  const modelWeeks: NonNullable<Usage['modelWeeks']> = []
  for (const [kind, raw] of Object.entries(windows)) {
    if (!kind.startsWith('seven_day_')) continue
    const w = object(raw)
    const parsed = window(w.utilization, w.resetsAt, 100)
    if (parsed) modelWeeks.push({ ...parsed, model: claudeModelWindow(kind) })
  }
  if (modelWeeks.length) usage.modelWeeks = modelWeeks
  const model = typeof r.rateLimitType === 'string' && r.rateLimitType.startsWith('seven_day_') ? claudeModelWindow(r.rateLimitType) : undefined
  const parsed = model && window(r.utilization, r.resetsAt, 100)
  const modelWeek = model && parsed ? { ...parsed, model } : undefined
  const reset = quotaTime(r.resetsAt)
  const general = r.rateLimitType == null || r.rateLimitType === 'five_hour' || r.rateLimitType === 'seven_day'
  const update = { usage, ...(modelWeek ? { modelWeek } : {}) }
  if (general && r.status === 'rejected') return { ...update, blocked: true, ...(reset ? { reset } : {}) }
  if (general && r.status === 'allowed' && quotaSnapshot(usage).blocked === false) return { ...update, blocked: false }
  return update
}

/** Claude's control response uses percentages while rate_limit_event uses fractions. */
export function claudeUsageSnapshot(value: unknown): Update {
  const response = object(value)
  if (response.rate_limits_available === false) return { usage: {} }
  const limits = object(response.rate_limits)
  const usage: Usage = {}
  for (const [kind, field] of [['five_hour', 'fiveHour'], ['seven_day', 'weekly']] as const) {
    const w = object(limits[kind])
    const parsed = window(w.utilization, w.resets_at, 1)
    if (parsed) usage[field] = parsed
  }
  if (Array.isArray(limits.model_scoped)) {
    usage.modelWeeks = limits.model_scoped.flatMap((raw): NonNullable<Usage['modelWeeks']> => {
      const row = object(raw)
      const w = window(row.utilization, row.resets_at, 1)
      return w && typeof row.display_name === 'string' ? [{ ...w, model: row.display_name }] : []
    })
  }
  // The full snapshot marks a weekly-only plan with a null or absent session window.
  // An idle session window still has numeric utilization, even without a reset.
  const weeklyOnly = !!usage.weekly && limits.five_hour == null
  if (weeklyOnly) usage.fiveHour = undefined
  return quotaSnapshot(usage, weeklyOnly ? 1 : 2)
}

/** Antigravity's usage subcommand returns a separate quota group for Gemini models. */
export function googleUsage(value: unknown): Update {
  const result = object(value)
  const command = object(result.command)
  const groups = object(command.data).groups
  const usage: Usage = {}
  if (result.status !== 'SUCCESS' || command.name !== 'usage' || !Array.isArray(groups)) return { usage }
  for (const raw of groups) {
    const group = object(raw)
    if (!Array.isArray(group.buckets)) continue
    for (const rawBucket of group.buckets) {
      const bucket = object(rawBucket)
      if (typeof bucket.remaining_fraction !== 'number') continue
      const w = window(1 - bucket.remaining_fraction, bucket.reset_time, 100)
      if (!w) continue
      if (typeof group.name === 'string' && /\bgemini\b/i.test(group.name)) {
        if (bucket.window === '5h') usage.fiveHour = w
        if (bucket.window === 'weekly') usage.weekly = w
      } else if (bucket.window === 'weekly' && typeof group.name === 'string') {
        const weeks = usage.modelWeeks ??= []
        weeks.push({ ...w, model: group.name })
      }
    }
  }
  return quotaSnapshot(usage)
}

function quotaSnapshot(usage: Usage, windowCount = 2): Update {
  const active = [usage.fiveHour, usage.weekly].filter((w): w is UsageWindow => !!w && (w.resetsAt ?? Infinity) > Date.now())
  if (active.some((w) => w.used >= 100)) return { usage, blocked: true }
  if (active.length === windowCount) return { usage, blocked: false }
  return { usage }
}

function claudeModelWindow(kind: string): string {
  return kind.slice('seven_day_'.length).split('_').map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ')
}

export function applyUsage(pool: SubscriptionAccountPool, id: string, update: Update): void {
  const modelWeeks = new Map((pool.find(id)?.modelWeeks ?? []).map((w) => [w.model, w]))
  for (const w of update.usage.modelWeeks ?? []) modelWeeks.set(w.model, w)
  if (update.modelWeek) modelWeeks.set(update.modelWeek.model, update.modelWeek)
  // A fresh weekly-only snapshot replaces a block that may have come from an old session window.
  const weeklyOnlyBlock = update.blocked === true && 'fiveHour' in update.usage && !update.usage.fiveHour
  pool.update(id, {
    ...update.usage,
    ...(modelWeeks.size ? { modelWeeks: [...modelWeeks.values()] } : {}),
    ...(weeklyOnlyBlock ? { outUntil: update.usage.weekly?.resetsAt ?? null } : {})
  })
  if (Object.keys(update.usage).length || update.modelWeek || update.blocked !== undefined) pool.refreshed()
  if (update.blocked === true && !weeklyOnlyBlock) pool.limited(id, update.reset)
  const account = pool.find(id)
  const previous = account?.outUntil
  // Claude confirms headroom in its shared windows. A new subscription in the same profile
  // can have room before the previous subscription's reset, so that reset must stop blocking it.
  if (update.blocked === false && previous !== undefined && (account?.provider === 'claude' || previous === null || previous <= Date.now())) {
    pool.update(id, { outUntil: undefined })
  }
}

export function codexLimit(value: unknown): boolean {
  const x = object(value)
  // rateLimitExceeded (requests per minute) and image/model bucket notifications are not a plan limit.
  return x.codexErrorInfo === 'usageLimitExceeded' || object(x.codexErrorInfo).usageLimitExceeded != null ||
    /\b(?:you(?:'ve| have) hit your usage limit|your (?:chatgpt|codex) (?:plan |usage )?limit (?:has been )?reached)\b/i.test(errorText(value))
}

export function claudeLimit(value: unknown): boolean {
  const x = object(value)
  if (x.type === 'assistant' && x.error === 'rate_limit') {
    const content = object(x.message).content
    return Array.isArray(content) && content.some((block) => claudeLimit(object(block).text))
  }
  return /(?:^|\n)(?:Error:\s*)?(?:You(?:'ve| have) hit your limit\b|Claude usage limit reached\b|Usage limit reached\b)/i.test(errorText(value))
}

export function googleLimit(value: unknown): boolean {
  const x = object(value)
  const data = object(x.data)
  return data.status === 'RESOURCE_EXHAUSTED' || /\b(?:usage limit (?:reached|exceeded)|quota (?:has been )?(?:exceeded|exhausted)|resource.has been exhausted|exhausted your quota)\b/i.test(errorText(value))
}

function errorText(value: unknown): string {
  if (typeof value === 'string') return value
  const x = object(value)
  return typeof x.message === 'string' ? x.message : typeof x.result === 'string' ? x.result : ''
}
