import type { SubscriptionModel } from './subscriptions'

export const ACCOUNT_PROVIDERS = ['claude', 'chatgpt', 'gemini'] as const
export type AccountProvider = (typeof ACCOUNT_PROVIDERS)[number]
export const ACCOUNT_LABELS: Record<AccountProvider, string> = { claude: 'Claude', chatgpt: 'ChatGPT', gemini: 'Google AI' }

export interface UsageWindow {
  used: number
  resetsAt?: number
}

export interface SubscriptionAccount {
  id: string
  provider: AccountProvider
  email: string | null
  plan: string | null
  enabled: boolean
  connected: boolean
  models?: SubscriptionModel[]
  fiveHour?: UsageWindow
  weekly?: UsageWindow
  modelWeeks?: (UsageWindow & { model: string })[]
  /** Null means the provider reported a limit without a reset time. */
  outUntil?: number | null
  /** Its provider's live check is still running: this row is the last saved result. */
  checking?: boolean
}

export interface SubscriptionAccountsView {
  autoSwitch: boolean
  updatedAt?: number
  /** Providers whose live check is still running (their rows show the last saved result). */
  checking?: AccountProvider[]
  accounts: (SubscriptionAccount & { inUse: boolean })[]
}

export type SubscriptionAccountAction =
  | { kind: 'add'; provider: AccountProvider }
  | { kind: 'cancel'; provider: AccountProvider }
  | { kind: 'remove'; id: string }
  | { kind: 'enable'; id: string; enabled: boolean }
  | { kind: 'move'; id: string; before: string | null }
  | { kind: 'auto'; enabled: boolean }

export interface AccountSignInProgress {
  provider: AccountProvider
  text: string
  url?: string
}

export function resetTime(at: number): string {
  const d = new Date(at)
  const today = new Date()
  const day = d.toDateString() === today.toDateString() ? {} : { weekday: 'short' as const }
  return new Intl.DateTimeFormat(undefined, { ...day, hour: 'numeric', minute: '2-digit' }).format(d)
}
