/** What the usage pop-up says: what is LEFT per plan, the limit that stops it first on top, and the keys with no limit. */
import { providerGroup, usageKeys, usageKind, type BrainSetup, type ProviderId } from '@shared/providers'
import { ACCOUNT_LABELS, ACCOUNT_PROVIDERS, type AccountProvider, type UsageWindow } from '@shared/subscription-accounts'
import { relativeReset, type AccountRow } from '../../features/subscriptions/accounts'
import { providerMark, subscriptionMark } from '../ui/BrandIcon'

type Mark = ReturnType<typeof providerMark>

export interface Limit {
  label: string
  /** How it is read out: "weekly Fable limit". */
  spoken: string
  left: number
  /** Whole percent, never rounded up: "24", "<1". */
  shown: string
  /** `near` = 10% or less. Only `near` and `out` get a colour. */
  level: 'fine' | 'near' | 'out'
  /** "2d 2h" */
  reset?: string
  resetsAt?: number
}
export interface Plan {
  id: string
  provider: AccountProvider
  name: string
  /** Whose account, only when the provider has more than one. */
  who: string
  mark: Mark
  /** The one that stops the whole plan first, then the rest, least left first. A limit of one model leads only when nothing else is known. */
  limits: Limit[]
  /** In place of limits: signed out, or nothing reported. */
  note: string
  checking: boolean
}
export interface KeyItem { id: ProviderId; name: string; mark: Mark; kind: string }

const NAMES: Record<AccountProvider, string> = { ...ACCOUNT_LABELS, chatgpt: 'Codex' }

function limit(label: string, spoken: string, w: UsageWindow): Limit {
  const left = Math.max(0, Math.min(100, 100 - w.used))
  return {
    label, spoken, left,
    shown: left > 0 && left < 1 ? '<1' : String(Math.floor(left)),
    level: left <= 0 ? 'out' : left <= 10 ? 'near' : 'fine',
    ...(w.resetsAt ? { reset: relativeReset(w.resetsAt), resetsAt: w.resetsAt } : {})
  }
}

/** The least left first; of two that are out, the one that comes back last. */
const tightest = (a: Limit, b: Limit): number => a.left - b.left || (a.left === 0 ? (b.resetsAt ?? 0) - (a.resetsAt ?? 0) : 0)

function limitsOf(a: AccountRow): Limit[] {
  if (!a.connected) return []
  const whole = [
    ...(a.fiveHour ? [limit('5-hour', '5-hour limit', a.fiveHour)] : []),
    ...(a.weekly ? [limit('Weekly', 'weekly limit', a.weekly)] : [])
  ]
  // The program says it is out, whatever the windows still say.
  if (a.outUntil !== undefined && !whole.some((l) => l.level === 'out')) whole.push(limit('Plan limit', 'plan limit', { used: 100, ...(a.outUntil ? { resetsAt: a.outUntil } : {}) }))
  const models = (a.modelWeeks ?? []).map((w) => limit(`Weekly ${w.model}`, `weekly ${w.model} limit`, w))
  const [lead, ...rest] = whole.sort(tightest)
  return lead ? [lead, ...[...rest, ...models].sort(tightest)] : models.sort(tightest)
}

/** Every plan, in the model picker's order, whichever account is in use or answered first. */
export function plansOf(accounts: readonly AccountRow[]): Plan[] {
  return ACCOUNT_PROVIDERS.flatMap((provider) => {
    const own = accounts.filter((a) => a.provider === provider)
    return own.map((a, i) => ({
      id: a.id, provider, name: NAMES[provider], who: own.length > 1 ? a.email ?? `Account ${i + 1}` : '',
      mark: provider === 'claude' ? 'claude' : subscriptionMark(provider),
      limits: limitsOf(a), note: a.connected ? 'No limit reported' : 'Signed out', checking: !!a.checking
    }))
  })
}

/** Keys and makers' plans that report no limit. */
export const keysOf = (brains: BrainSetup | null): KeyItem[] =>
  usageKeys(brains).map((id) => ({ id, name: providerGroup(id), mark: providerMark(id), kind: usageKind(brains, id) }))
