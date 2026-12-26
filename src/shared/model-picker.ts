/**
 * The composer's model picker: provider buttons that show only the
 * company's logo (DeepSeek, Kimi, MiniMax, GLM, Qwen, Anthropic, ChatGPT, then the rest). Picking one shows that
 * provider's newest models, or, while it is not connected, the two ways to connect it:
 * "Log in with subscription" and "Use API key".
 *
 * Built on the same catalog as Settings > Subscriptions (`MODELS` filled by `applyBrainSetup`,
 * `PROVIDERS`): no second model list. Pure data, used by the renderer and its tests.
 *
 * Subscriptions: Anthropic's is the official Claude Code login. ChatGPT, Gemini, Copilot and Kimi run on
 * their vendors' official programs (brain 'cli', src/shared/subscriptions.ts): `BrainSetup.subscriptions`
 * says which are installed and signed in, and their models arrive tagged `via: 'subscription'`.
 * GitHub Copilot gets its logo only once it is connected (Settings > Subscriptions connects it).
 */
import { API_KEY_PROVIDERS, LEAD_MAKERS, MENU_MAKERS, makerPlan, type MakerPlan } from './api-key-providers'

import type { BrainId } from './engine'
import { BRAIN_READY, MODELS, modelMenu, type ModelOption } from './models'
import { OWN_API_GROUP, piModelProvider, piModels, planOf, providerGroup, providerInfo, type BrainSetup, type PiModelEntry, type ProviderId } from './providers'
import { parseSubscriptionModel, subscriptionInfo, subscriptionModelId, subscriptionModels, type SubscriptionId } from './subscriptions'

export type PickerProviderId = ProviderId | 'github'

/** How a model would run: on the user's subscription (a login) or billed per use to an API key. */
export type ModelVia = 'subscription' | 'api'

export interface PickerProvider {
  id: PickerProviderId
  /** Tooltip / aria-label of its logo button. */
  label: string
  /** The model-menu groups whose rows belong here. */
  groups: readonly string[]
  /** The API key it saves (null = Your own API: address + model, in Settings). */
  keyProvider: ProviderId | null
  /** What its subscription is called ("Claude Pro or Max"); null = it has none. */
  subscription: string | null
  /** The subscription engine behind "Log in with subscription" (src/shared/subscriptions.ts). */
  sub?: SubscriptionId
  /** Its logo shows only while it is connected (GitHub Copilot: connected in Settings > Subscriptions). */
  onlyWhenConnected?: boolean
  /** Not one of the logos: the logo picker (Classic, Dots) shows it only once its key is saved. */
  more?: true
}

const keyMaker = (id: (typeof LEAD_MAKERS)[number], label: string, login?: Pick<PickerProvider, 'subscription' | 'sub'>): PickerProvider =>
  ({ id, label, groups: [providerGroup(id)], keyProvider: id, subscription: null, ...login })

/** In the order the logos stand (these five makers lead). */
export const PICKER_PROVIDERS: readonly PickerProvider[] = [
  keyMaker('deepseek', 'DeepSeek'),
  keyMaker('moonshotai', 'Kimi', { subscription: 'Kimi membership', sub: 'kimi' }),
  keyMaker('minimax', 'MiniMax'),
  keyMaker('zai', 'GLM'),
  keyMaker('qwen', 'Qwen'),
  { id: 'anthropic', label: 'Anthropic', groups: ['Anthropic'], keyProvider: 'anthropic', subscription: 'Claude Pro or Max' },
  { id: 'openai', label: 'ChatGPT', groups: ['OpenAI'], keyProvider: 'openai', subscription: 'ChatGPT Plus or Pro', sub: 'chatgpt' },
  { id: 'google', label: 'Gemini', groups: ['Google'], keyProvider: 'google', subscription: 'Google AI Pro', sub: 'gemini' },
  { id: 'openrouter', label: 'OpenRouter', groups: ['OpenRouter'], keyProvider: 'openrouter', subscription: null },
  { id: 'custom', label: 'Your own API', groups: [OWN_API_GROUP], keyProvider: null, subscription: null },
  { id: 'github', label: 'GitHub Copilot', groups: ['GitHub'], keyProvider: null, subscription: 'Copilot Pro or Business', sub: 'copilot', onlyWhenConnected: true }
]

/** Every other maker a key works for, in the order the menu lists them. */
const FURTHER_PROVIDERS: readonly PickerProvider[] = API_KEY_PROVIDERS.filter(({ id }) => !PICKER_PROVIDERS.some((p) => p.id === id))
  .map(({ id }) => ({ id, label: id === 'xai' ? 'Grok' : providerGroup(id), groups: [providerGroup(id)], keyProvider: id, subscription: null, more: true as const }))
  .sort((a, b) => Number(isMenuMaker(b)) - Number(isMenuMaker(a)) || MENU_MAKERS.indexOf(a.id) - MENU_MAKERS.indexOf(b.id))

/** Which logo a chat's model sits under (the picker opens there). */
export function pickerProviderOf(brain: BrainId, model: string | undefined): PickerProviderId {
  if (brain === 'claude') return 'anthropic'
  if (brain === 'cli') {
    const sub = parseSubscriptionModel(model)?.sub
    return sub === 'gemini' ? 'google' : sub === 'copilot' ? 'github' : sub === 'kimi' ? 'moonshotai' : 'openai'
  }
  const p = model ? piModelProvider(model) : 'gate'
  return p && p !== 'gate' && p !== 'ollama' && p !== 'lmstudio' ? makerPlan(p)?.maker ?? p : 'custom'
}

/** The state of a provider's "Log in with subscription" button. */
export type SubscriptionState = 'signed-in' | 'available' | 'soon' | 'none'

export interface PickerRow {
  brain: BrainId
  model: ModelOption
  via: ModelVia
  /** The heading it is listed under: its tab's provider. */
  group: string
  /** Its maker is not connected yet: a click connects it first. */
  connect?: true
  /** Only the maker's plan runs it: it is not on the list for API keys. */
  planOnly?: true
}

export interface PickerTab {
  provider: PickerProvider
  /** At least one of its models can run now. */
  connected: boolean
  /** Models that run now (newest first). */
  rows: PickerRow[]
  /** Not connected: its newest models, shown greyed under the connect buttons. */
  preview: ModelOption[]
  subscription: SubscriptionState
  /** Its API key is saved (never the key itself). */
  keySaved: boolean
}

/** Whether a provider's subscription is signed in / can be signed in here / is not built yet. */
export function subscriptionState(setup: BrainSetup | null, p: PickerProvider): SubscriptionState {
  if (!p.subscription) return 'none'
  if (p.id === 'anthropic') {
    // The official Claude Code login: works today wherever Claude Code is installed.
    if (setup?.claude.path && setup.claude.auth === 'login' && setup.claude.loggedIn) return 'signed-in'
    return 'available'
  }
  if (!p.sub || !subscriptionInfo(p.sub)?.available) return 'soon'
  // The official program is installed on Connect when missing, so a supported one is always "available".
  return setup?.subscriptions?.[p.sub]?.connected ? 'signed-in' : 'available'
}

/** How one model runs: Claude follows its login choice, Pi models their entry's tag (default: key). */
export function modelVia(_setup: BrainSetup | null, brain: BrainId, model: ModelOption): ModelVia {
  if (brain === 'claude') return 'subscription'
  return model.via ?? 'api'
}

/** A provider's newest models (greyed while it is not connected). */
export function frontierModels(p: PickerProvider): ModelOption[] {
  if (p.id === 'anthropic') return MODELS.claude.models.filter((m) => !m.older)
  if (!p.keyProvider) return []
  return (providerInfo(p.keyProvider)?.models ?? []).map((m) => ({ id: `${p.keyProvider}/${m.id}`, label: m.label, short: m.label, hint: m.hint }))
}

/**
 * The tabs from this machine's setup. `brains` = the brains whose models may be listed
 * (ready ones + the chat's own), as for the menu before. `picked` = the chat's model, always listed.
 */
export function pickerTabs(setup: BrainSetup | null, brains: readonly BrainId[], picked?: string): PickerTab[] {

  const sections = modelMenu(brains.filter(brain => BRAIN_READY[brain]), picked)
  return [...PICKER_PROVIDERS, ...FURTHER_PROVIDERS].filter((p) => !p.onlyWhenConnected || (p.sub && setup?.subscriptions?.[p.sub]?.connected)).map((p) => {
    const rows: PickerRow[] = p.groups
      .flatMap((g) => (sections.find((s) => s.group === g)?.rows ?? []).map((r) => ({ ...r, group: p.label })))
      .map((r) => ({ ...r, via: modelVia(setup, r.brain, r.model) }))
    const keySaved = p.keyProvider ? !!setup?.keys.includes(p.keyProvider) : p.id === 'custom' && !!(setup?.custom?.baseUrl || setup?.gate)
    // The chat's own brain is listed even when it is not ready: that does not make the provider connected.
    const connected = rows.some((r) => BRAIN_READY[r.brain])
    return { provider: p, connected, rows, preview: connected ? [] : frontierModels(p), subscription: subscriptionState(setup, p), keySaved }
  })
}

/** The makers the workspace menu's Default list always shows, connected or not. */
export function isMenuMaker(p: Pick<PickerProvider, 'id'>): boolean {
  return MENU_MAKERS.some((id) => id === p.id)
}

/**
 * A maker's models while it is not connected (its rows say "Connect"), newest first: what its plan runs, the first way
 * to connect Claude, ChatGPT and Kimi, then what only a key gives. A name both have is one row.
 */
export function connectRows(tab: PickerTab): PickerRow[] {
  const p = tab.provider
  if (tab.connected || !p.keyProvider) return []
  const byKey = (providerInfo(p.keyProvider)?.models ?? []).map((m) => ({ id: `${p.keyProvider}/${m.id}`, label: m.label, short: m.label, hint: m.hint, older: m.hint.startsWith('Older') }))
  // Google's own program runs some of the models its key does: the key's list is the full one.
  const sub = p.sub && p.sub !== 'gemini' ? p.sub : undefined
  // Kimi's program leaves its own name out of its models; next to the key's "Kimi K3" they carry it.
  const full = (label: string) => (sub === 'kimi' && !/^kimi\b/i.test(label) ? `Kimi ${label}` : label)
  const onPlan: readonly ModelOption[] = p.id === 'anthropic' ? MODELS.claude.models : !sub ? [] :
    (subscriptionInfo(sub)?.models ?? []).map((m) => ({ id: subscriptionModelId(sub, m.id), label: full(m.label), short: full(m.label), hint: m.hint, ...(m.older ? { older: true } : {}) }))
  const named = (list: readonly ModelOption[]) => new Set(list.map((m) => plainName(m.label)))
  const [plan, key] = [named(onPlan), named(byKey)]
  const rows: PickerRow[] = [
    ...onPlan.map((model): PickerRow => ({ brain: sub ? 'cli' : 'claude', model, via: 'subscription', group: p.label, connect: true, ...(model.older || key.has(plainName(model.label)) ? {} : { planOnly: true }) })),
    ...byKey.filter((m) => !plan.has(plainName(m.label))).map((model): PickerRow => ({ brain: 'deepseek', model, via: 'api', group: p.label, connect: true }))
  ]
  return [...rows.filter((r) => !r.model.older), ...rows.filter((r) => r.model.older)]
}

/** The same model on the maker's API key (else that key's first one), for a place a plan may not go. Undefined = no key saved. */
export function onApiKey(setup: BrainSetup | null, model: string | undefined): { plan: MakerPlan; entry: PiModelEntry | undefined } | undefined {
  const plan = planOf(model)
  if (!plan) return undefined
  const all = setup ? piModels(setup) : []
  const name = plainName((all.find((m) => m.id === model) ?? subscriptionModels(setup?.subscriptions).find((m) => m.id === model))?.label ?? '')
  const mine = all.filter((m) => m.provider === plan.maker)
  return { plan, entry: mine.find((m) => plainName(m.label) === name) ?? mine[0] }
}

/** Kimi's plan says "K3.1 Pro", its API "Kimi K3.1 Pro", Claude's login "Opus 5.6": one model. */
const plainName = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/^(?:kimi|claude)(?=.)/, '')

/**
 * The model the user clicked, now that its maker is connected. A plan and a key name the same model differently
 * ("opus" and "anthropic/claude-opus-5-6"), so its name counts too. Undefined = this key or plan does not have it.
 */
export function connectedRow(tab: PickerTab, wanted: PickerRow): PickerRow | undefined {
  const name = plainName(wanted.model.label)
  return tab.rows.find((r) => r.brain === wanted.brain && r.model.id === wanted.model.id) ??
    tab.rows.find((r) => plainName(r.model.label) === name || plainName(r.model.id.slice(r.model.id.indexOf('/') + 1)) === name)
}
