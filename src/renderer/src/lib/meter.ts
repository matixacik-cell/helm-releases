/**
 * Context meter math: how full the brain's context window is.
 * Tones: calm under 60%, warn from 60%, full from 85% (time for a fresh chat).
 */
import { usagePercent } from '@shared/engine'
import type { Usage } from '../types'

export type MeterTone = 'calm' | 'warn' | 'full'

export interface Meter {
  /** Whole percent 0-100. */
  percent: number
  /** Text next to the bar: "3%", "<1%" for a sliver, "0%" when unknown. */
  label: string
  /** Bar fill 0-1. Never fully empty once anything was used, so the bar is visible. */
  fill: number
  tone: MeterTone
  /** Tooltip text in plain English. */
  hint: string
}

export function contextMeter(usage: Usage | undefined): Meter {
  if (!usage || usage.limitTokens <= 0) {
    return { percent: 0, label: '0%', fill: 0, tone: 'calm', hint: 'No messages yet, the AI’s memory for this chat is empty' }
  }
  const percent = usagePercent(usage.usedTokens, usage.limitTokens)
  const sliver = usage.usedTokens > 0 && percent === 0
  const label = sliver ? '<1%' : `${percent}%`
  const raw = Math.min(1, Math.max(0, usage.usedTokens / usage.limitTokens))
  const fill = usage.usedTokens > 0 ? Math.max(raw, 0.04) : 0
  const tone: MeterTone = percent >= 85 ? 'full' : percent >= 60 ? 'warn' : 'calm'
  const used = formatTokens(usage.usedTokens)
  const limit = formatTokens(usage.limitTokens)
  const hint =
    tone === 'full'
      ? `${label} of the AI’s memory used (${used} of ${limit}). Start a new task soon.`
      : `${label} of the AI’s memory for this chat used (${used} of ${limit})`
  return { percent, label, fill, tone, hint }
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${trim(n / 1_000_000)}M`
  if (n >= 1_000) return `${trim(n / 1_000)}k`
  return String(Math.max(0, Math.round(n)))
}

function trim(v: number): string {
  return v >= 100 ? String(Math.round(v)) : v.toFixed(1).replace(/\.0$/, '')
}
