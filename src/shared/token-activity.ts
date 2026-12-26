/**
 * Settings > Profile "Activity": tokens per local day, across every model.
 * Pure helpers shared by main (the reader) and the renderer (the grid).
 *
 * Tokens counted = what the model newly read or wrote: input + cache writes +
 * output. Cache reads are NOT counted (one day of the user's real data: 11.1M with this
 * formula, 552M with cache reads). Only numbers, model names and times pass
 * through here, never message content.
 */
import { familyOf } from './model-family'

/** "2026-11-08" -> model id -> tokens. */
export type TokenDays = Record<string, Record<string, number>>

export interface TokenActivity {
  days: TokenDays
  /** A background read of the history is running. */
  scanning: boolean
}

/** One model reply. `key` is the same whichever source sees it, so it is counted once. */
export interface TokenSpend {
  key: string
  /** Epoch ms of the reply. */
  at: number
  model: string
  input: number
  cacheWrite: number
  output: number
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)

export function spendTotal(s: Pick<TokenSpend, 'input' | 'cacheWrite' | 'output'>): number {
  return s.input + s.cacheWrite + s.output
}

/** The user's local day of an instant (same shape as the grid's keys). */
export function localDay(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/**
 * A Pi assistant message (live `message_end`, or a line of a saved session) as a
 * spend. Both places carry the same message, so both give the same key.
 */
export function piSpendOf(message: unknown): TokenSpend | null {
  if (!message || typeof message !== 'object') return null
  const m = message as Record<string, unknown>
  const usage = m.usage as Record<string, unknown> | undefined
  if (m.role !== 'assistant' || !usage || typeof m.timestamp !== 'number') return null
  const model = typeof m.model === 'string' && m.model ? m.model : 'unknown'
  // Counted under the model its server says answered ("bleeding_edge" -> DeepSeek-V4.1-Flash); the key keeps the name asked for.
  const served = typeof m.responseModel === 'string' && m.responseModel.trim() ? m.responseModel.trim() : model
  const spend = { input: num(usage.input), cacheWrite: num(usage.cacheWrite), output: num(usage.output) }
  if (spendTotal(spend) <= 0) return null
  return { key: `p:${model}:${m.timestamp}:${spend.input}:${spend.cacheWrite}:${spend.output}`, at: m.timestamp, model: served, ...spend }
}

/** The name a person knows a model's maker by (shared/model-family.ts), 'Other' when its name says nothing. */
export function modelFamily(model: string): string {
  return familyOf(model)?.name ?? 'Other'
}

/** A day's models as families, biggest first, without the empty ones. */
export function familiesOf(models: Record<string, number> | undefined): { family: string; tokens: number }[] {
  const by = new Map<string, number>()
  for (const [model, tokens] of Object.entries(models ?? {})) {
    if (tokens > 0) by.set(modelFamily(model), (by.get(modelFamily(model)) ?? 0) + tokens)
  }
  return [...by.entries()].map(([family, tokens]) => ({ family, tokens })).sort((a, b) => b.tokens - a.tokens)
}

export function dayTotal(models: Record<string, number> | undefined): number {
  return Object.values(models ?? {}).reduce((a, b) => a + b, 0)
}

/** 950k, 11.1M, 1.2B. */
export function shortTokens(n: number): string {
  const v = Math.max(0, Math.round(n))
  if (v < 1_000) return String(v)
  const units: [number, string][] = [
    [1_000_000_000, 'B'],
    [1_000_000, 'M'],
    [1_000, 'k']
  ]
  for (let i = 0; i < units.length; i++) {
    const [size, unit] = units[i]!
    if (v < size) continue
    const x = v / size
    const text = x >= 100 ? String(Math.round(x)) : x.toFixed(1).replace(/\.0$/, '')
    // 999,950 rounds to "1000k": say 1M instead.
    if (text === '1000' && i > 0) return `1${units[i - 1]![1]}`
    return `${text}${unit}`
  }
  return String(v)
}

/** "Nov 8: 11.1M tokens, Claude 9.8M, DeepSeek 1.3M". */
export function tokenTip(day: string, models: Record<string, number> | undefined): string {
  const total = dayTotal(models)
  if (total <= 0) return `${day}: no tokens`
  const split = familiesOf(models).map((f) => `${f.family} ${shortTokens(f.tokens)}`)
  return [`${day}: ${shortTokens(total)} ${total === 1 ? 'token' : 'tokens'}`, ...split].join(', ')
}

/**
 * Color step 0-4. Steps come from a day's rank among the days with tokens, so one
 * huge day cannot flatten every other day. `sorted` = those days' totals, ascending.
 */
export function tokenLevel(n: number, sorted: readonly number[]): number {
  if (n <= 0 || sorted.length === 0) return 0
  let lo = 0
  let hi = sorted.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (sorted[mid]! <= n) lo = mid + 1
    else hi = mid
  }
  return Math.min(4, Math.max(1, Math.ceil((lo / sorted.length) * 4)))
}
