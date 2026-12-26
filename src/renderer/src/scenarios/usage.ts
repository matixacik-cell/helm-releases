/**
 * The usage pop-up open in the real app: `usage`, and `usage-<state>`: two (accounts of one provider), seven (providers), nolimit,
 * checking, error, none, out. `--frames` records its opening.
 */
import type { BrainSetup } from '@shared/providers'
import type { SubscriptionAccountsView } from '@shared/subscription-accounts'
import { localFakeBackend } from '../lib/backend'
import type { HostBridge } from '../state/controller'
import type { AppState } from '../state/store'
import type { Scenario } from './index'

const STATES = ['two', 'seven', 'nolimit', 'checking', 'error', 'none', 'out'] as const
type State = (typeof STATES)[number]
export const USAGE_SCENARIOS = ['usage', ...STATES.map((s) => `usage-${s}`)]

const H = 3_600_000, M = 60_000
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
type Account = SubscriptionAccountsView['accounts'][number]

function accounts(state: State | undefined): Account[] {
  const now = Date.now(), base = { email: null, plan: null, enabled: true, connected: true, inUse: false }
  const claude: Account = { ...base, id: 'c', provider: 'claude', weekly: { used: 76, resetsAt: now + 50 * H }, modelWeeks: [{ model: 'Fable', used: 65, resetsAt: now + 50 * H }] }
  const codex: Account = { ...base, id: 'o', provider: 'chatgpt', fiveHour: { used: 0, resetsAt: now + 4 * H + 44 * M }, weekly: { used: 96, resetsAt: now + 26 * H } }
  const google: Account = { ...base, id: 'g', provider: 'gemini', fiveHour: { used: 0, resetsAt: now + 4 * H + 44 * M }, weekly: { used: 0, resetsAt: now + 167 * H } }
  if (state === 'none') return []
  if (state === 'two') return [{ ...claude, email: 'studio@example.com' }, { ...claude, id: 'c2', email: 'a-much-longer-second-address@example.com', weekly: { used: 12, resetsAt: now + 98 * H }, modelWeeks: [] }, codex, google]
  if (state === 'nolimit') return [claude, { ...base, id: 'o', provider: 'chatgpt' }, { ...google, connected: false }]
  if (state === 'out') return [{ ...claude, weekly: { used: 99.6, resetsAt: now + 50 * H }, checking: true }, { ...codex, weekly: { used: 100, resetsAt: now + 26 * H } }]
  return [claude, codex, google]
}

export async function buildUsage(name: string, o: { fullSidebar: () => Promise<AppState>; friendHost: (over?: Partial<BrainSetup>) => HostBridge }): Promise<Scenario | null> {
  if (!USAGE_SCENARIOS.includes(name)) return null
  const state = name.split('-')[1] as State | undefined
  const keys: BrainSetup['keys'] = state === 'none' ? [] : state === 'seven' ? ['openrouter', 'deepseek', 'zai', 'anthropic'] : ['openrouter']
  const get = async (force?: boolean): Promise<SubscriptionAccountsView> => {
    if (state === 'checking') await new Promise(() => {})
    if (state === 'error' && force) throw new Error('offline')
    return { autoSwitch: true, updatedAt: Date.now(), accounts: accounts(state) }
  }
  const click = (sel: string) => document.querySelector<HTMLElement>(sel)?.click()
  ;(window as unknown as { __helmOnFrames?: () => void }).__helmOnFrames = () => {
    click('[data-rail-item="usage"]')
    setTimeout(() => click('[data-rail-item="usage"]'), 250)
  }
  return {
    backend: localFakeBackend(),
    initialState: { ...(await o.fullSidebar()), activeProjectId: null },
    host: { ...o.friendHost({ keys }), subscriptionAccounts: { get, act: () => get(), onProgress: () => () => {} } },
    run: async () => {
      await wait(500)
      click('[data-rail-item="usage"]')
      await wait(500)
      if (state === 'error') click('[aria-label="Refresh usage"]')
      await wait(1100)
    }
  }
}
