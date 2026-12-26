/**
 * Models and effort levels per brain: what the picker lists and which flags
 * each choice becomes. Verified on the installed engines:
 *
 * - Claude Code 2.1.355, Max login. The initialize response lists the
 *   aliases, resolved ids, older models and supportedEffortLevels. Its "default" is
 *   also Opus 5.5. Helm keeps its own default, the rolling opus alias.
 * - Pi 0.85.1 + DeepSeek-V4.1-Flash on the configured gateway: `get_available_thinking_levels`
 *   = off, minimal, low, medium, high; passed as `--thinking <level>`. A maker's model
 *   has its own levels, from Pi's catalog (`piModelFacts`).
 *
 * Pure data + helpers, no Node or DOM imports (used by main and renderer).
 */
import { BRAINS, type BrainId } from './engine'
import { searchModels } from './model-search'
import { openRouterEfforts, openRouterHint, type OpenRouterModel } from './openrouter'
import { parseSubscriptionModel, prettyModelName, subscriptionInfo, subscriptionModels } from './subscriptions'
import { CONNECT_ROWS, GATE_MODEL_ID, OWN_API_GROUP, PROVIDER_GROUPS, claudeReady, currentPiModel, personalProvider, isOwnDeepSeek, isOwnServer, piModelFacts, piModelProvider, piModels, providerInfo, type BrainSetup, type PiModelEntry } from './providers'

export interface ModelOption {
  /** What Helm stores and passes to the engine (`--model` value). */
  id: string
  /** Full name in the picker button ("Claude Opus 5.6"). */
  label: string
  /** Short name in the menu row ("Opus 5.6"). */
  short: string
  /** One line under the row. */
  hint: string
  older?: boolean
  /** Allowed effort ids, when different from the brain. Empty means no effort flag. */
  efforts?: readonly string[]
  /** A quiet heading this row sits under in the menu ("Older models"); rows of one group stay together. */
  group?: string
  /** How it runs, when its engine says ('subscription' = a login, e.g. a ChatGPT plan). Default: an API key. */
  via?: 'subscription' | 'api'
}

/**
 * Claude ids Helm no longer lists (4.x, older 5.x, full ids). A chat saved on one runs the newest
 * model of the same family, with one plain line in the chat (`retiredModelNote`).
 */
const CLAUDE_FAMILY = /^claude-(fable|opus|sonnet|haiku)(?:-|$)/

/** The newest model of an old Claude id's family ('claude-opus-4-1' -> 'opus'), else undefined. */
export function claudeFamilyFallback(id: string | undefined): string | undefined {
  const m = id ? CLAUDE_FAMILY.exec(id) : null
  return m ? m[1] : undefined
}

/** One plain line for a chat whose saved Claude model is no longer offered (undefined = nothing to say). */
export function retiredModelNote(brain: BrainId, id: string | undefined): string | undefined {
  if (brain !== 'claude' || !id || MODELS.claude.models.some((m) => m.id === id)) return undefined
  const to = claudeFamilyFallback(id)
  if (!to) return undefined
  const old = id.replace(/^claude-/, '').replace(/-\d{8}$/, '').replace(/^(\w)/, (c) => c.toUpperCase()).replace(/-(\d+)-(\d+)$/, ' $1.$2').replace(/-(\d+)$/, ' $1')
  return `${old} is no longer offered, so this task now uses ${MODELS.claude.models.find((m) => m.id === to)!.short}.`
}

export interface EffortOption {
  /** Engine value (`--effort` / `--thinking`). */
  id: string
  label: string
}

export interface BrainModels {
  models: readonly ModelOption[]
  efforts: readonly EffortOption[]
  defaultModel: string
  defaultEffort: string
}

function claudeModel(id: string, short: string, hint: string): ModelOption {
  return { id, label: `Claude ${short}`, short, hint, group: 'Anthropic' }
}

function olderClaude(id: string, short: string, efforts?: string[]): ModelOption {
  return { ...claudeModel(id, short, 'Older'), older: true, ...(efforts ? { efforts } : {}) }
}

export const MODELS: Record<BrainId, BrainModels> = {
  claude: {
    models: [
      claudeModel('fable', 'Fable 5.2', 'Reads very big projects'),
      claudeModel('opus', 'Opus 5.6', 'Smartest'),
      claudeModel('sonnet', 'Sonnet 5.6', 'Fast'),
      claudeModel('haiku', 'Haiku 5.5', 'Quickest'),
      olderClaude('claude-opus-5-5', 'Opus 5.5'),
      olderClaude('claude-sonnet-5-5', 'Sonnet 5.5'),
      olderClaude('claude-fable-5-1', 'Fable 5.1'),
      olderClaude('claude-opus-5', 'Opus 5'),
      olderClaude('claude-sonnet-5', 'Sonnet 5'),
      olderClaude('claude-fable-5', 'Fable 5'),
      olderClaude('claude-opus-4-8', 'Opus 4.8'),
      olderClaude('claude-opus-4-7', 'Opus 4.7'),
      olderClaude('claude-opus-4-6', 'Opus 4.6', ['low', 'medium', 'high', 'max']),
      olderClaude('claude-haiku-4-5-20251001', 'Haiku 4.5', [])
    ],
    efforts: [
      { id: 'low', label: 'Low' },
      { id: 'medium', label: 'Medium' },
      { id: 'high', label: 'High' },
      { id: 'xhigh', label: 'Extra high' },
      { id: 'max', label: 'Max' }
    ],
    defaultModel: 'opus',
    defaultEffort: 'high'
  },
  deepseek: {
    // Filled from the user's setup by applyBrainSetup() (their API keys / the private gate).
    models: [{ id: GATE_MODEL_ID, label: GATE_MODEL_ID, short: GATE_MODEL_ID, hint: 'Free, on your own server' }],
    efforts: [
      { id: 'off', label: 'Off' },
      { id: 'minimal', label: 'Minimal' },
      { id: 'low', label: 'Low' },
      { id: 'medium', label: 'Medium' },
      { id: 'high', label: 'High' }
    ],
    defaultModel: 'DeepSeek-V4.1-Flash',
    defaultEffort: 'low'
  },
  cli: {
    // Filled from the connected subscriptions by applyBrainSetup() (`chatgpt/<model>` ...).
    models: [{ id: 'chatgpt/gpt-6.2-sol', label: 'GPT-6.2 Sol', short: 'GPT-6.2 Sol', hint: 'Your ChatGPT plan', group: 'OpenAI', via: 'subscription' }],
    // Shared fallback. Only show Ultra and Persistent when Codex offers them.
    efforts: [
      { id: 'low', label: 'Low' },
      { id: 'medium', label: 'Medium' },
      { id: 'high', label: 'High' },
      { id: 'xhigh', label: 'Extra high' },
      { id: 'max', label: 'Max' }
    ],
    // Keep the original default before the subscription list loads.
    defaultModel: 'chatgpt/gpt-6.2-sol',
    defaultEffort: 'medium'
  }
}

/** OpenRouter's whole live list while a key is saved (set by applyBrainSetup). */
let OPENROUTER_ALL: readonly OpenRouterModel[] = []

/** Which brains are set up on this machine (set by applyBrainSetup; both true until then). */
export const BRAIN_READY: Record<BrainId, boolean> = { claude: true, deepseek: true, cli: true }

/** Provider of each Pi model id (for per-model readiness and the child env). */
export const PI_MODEL_PROVIDER = new Map<string, PiModelEntry['provider']>([[GATE_MODEL_ID, 'gate']])

/**
 * Point the shared catalog at this machine's setup: the Pi brain lists only the
 * models whose key is saved (the private gate only where it is configured), and
 * a brain with nothing usable is hidden from the picker. Main and renderer both
 * call it (renderer after `brains:setup`).
 */
export function applyBrainSetup(setup: BrainSetup): void {
  const entries = piModels(setup)
  const pi = MODELS.deepseek as { models: readonly ModelOption[]; defaultModel: string }
  PI_MODEL_PROVIDER.clear()
  for (const e of entries) PI_MODEL_PROVIDER.set(e.id, e.provider)
  // The whole OpenRouter list (the menu shows a short part; the search row finds the rest).
  OPENROUTER_ALL = setup.pi && setup.keys.includes('openrouter') ? (setup.openrouter?.models ?? []) : []
  for (const m of OPENROUTER_ALL) PI_MODEL_PROVIDER.set(`openrouter/${m.id}`, 'openrouter')
  if (entries.length > 0) {
    pi.models = entries.map((e) => ({ id: e.id, label: e.label, short: e.label, hint: e.hint, ...(e.group ? { group: e.group } : {}), ...(e.via ? { via: e.via } : {}), ...(e.efforts ? { efforts: e.efforts } : {}) }))
  } else pi.models = []
  // A list arriving or disappearing is never a billing selection.
  pi.defaultModel = GATE_MODEL_ID
  BRAIN_READY.claude = claudeReady(setup)
  BRAIN_READY.deepseek = entries.length > 0
  // Subscriptions on their official programs (brain 'cli').
  const subs = subscriptionModels(setup.subscriptions)
  const cli = MODELS.cli as { models: readonly ModelOption[]; defaultModel: string }
  if (subs.length > 0) {
    cli.models = subs.map(({ sub: _sub, ...m }) => ({ ...m, short: m.label, via: 'subscription' as const }))
    // Keep the previous fallback when connected but still waiting for Codex's live catalog.
    cli.defaultModel = subs[0]!.sub === 'chatgpt' && !setup.subscriptions?.chatgpt?.models?.length
      ? 'chatgpt/gpt-6.2-astra' : subs[0]!.id
  }
  BRAIN_READY.cli = subs.length > 0
  const cliInfo = BRAINS.find((b) => b.id === 'cli') as { label: string; model: string } | undefined
  if (cliInfo && subs[0]) {
    const one = new Set(subs.map((e) => e.sub)).size === 1
    cliInfo.label = one ? (subscriptionInfo(subs[0].sub)?.label ?? 'AI') : 'AI'
    cliInfo.model = cli.models.find((m) => m.id === cli.defaultModel)?.label ?? subs[0].label
  }
  // The Pi brain's name in cards and toasts: the private gate keeps "DeepSeek"; otherwise the
  // only provider's name, or plain "AI".
  const providers = [...new Set(entries.map((e) => e.provider))]
  const info = BRAINS.find((b) => b.id === 'deepseek') as { label: string; model: string } | undefined
  if (info) {
    const only = providers.length === 1 ? providers[0] : undefined
    info.label =
      only === 'gate' ? 'DeepSeek' : only === 'custom' ? entries[0]!.label : only ? (providerInfo(only)?.label.replace(/\s*\(.*\)$/, '') ?? 'AI') : 'AI'
    info.model = entries[0]?.label ?? info.model
  }
}

/** Keep Pi separate. Only a subscription default can resolve to another ready subscription. */
export function readyBrain(preferred: BrainId): BrainId {
  if (preferred === 'deepseek' || BRAIN_READY[preferred]) return preferred
  return BRAIN_READY.claude ? 'claude' : BRAIN_READY.cli ? 'cli' : preferred
}

/** A brain's model + effort. */
export interface ModelChoice {
  /** Only his own pick or his first connection sets this. */
  keyModel?: string
  model: string
  effort: string
}

export function defaultChoice(brain: BrainId): ModelChoice {
  const model = MODELS[brain].defaultModel
  return { model, effort: effortOption(brain, undefined, model).id }
}

/** Keep a stored choice only when it is still valid for this brain (old saves, typos). */
export function normalizeChoice(brain: BrainId, choice: Partial<ModelChoice> | undefined): ModelChoice {
  const m = MODELS[brain]
  // An old Claude id (4.x, older 5.x): the newest model of its family.
  if (brain === 'claude' && choice?.model && !m.models.some((x) => x.id === choice!.model)) {
    const to = claudeFamilyFallback(choice.model)
    if (to) choice = { ...choice, model: to }
  }
  // A Pi model Pi has since renamed: keep the choice, under its new id.
  if (brain === 'deepseek' && choice?.model) choice = { ...choice, model: currentPiModel(choice.model) }
  // Keep saved Pi and subscription choices while waiting for the live list.
  const id = choice?.model
  const model = typeof id === 'string' && (m.models.some((x) => x.id === id) ||
    (brain === 'deepseek' && piModelProvider(id) !== undefined) ||
    (brain === 'cli' && parseSubscriptionModel(id) !== undefined)) ? id : m.defaultModel
  // OpenRouter's list tells a model's levels: a saved one waits for it, as saved (every launch reads settings first).
  const waits = brain === 'deepseek' && model.startsWith('openrouter/') && !openRouterOption(model) && piRank(choice?.effort) >= 0
  return { model, effort: waits ? choice!.effort! : effortOption(brain, choice?.effort, model).id,
    ...(brain === 'deepseek' && choice?.keyModel === model && personalProvider(model) ? { keyModel: model } : {}) }
}

export function modelOption(brain: BrainId, model: string | undefined): ModelOption {
  const m = MODELS[brain]
  return (
    m.models.find((x) => x.id === model) ??
    (brain === 'deepseek' ? openRouterOption(model) : brain === 'cli' ? subscriptionOption(model) : undefined) ??
    (brain === 'deepseek' ? { id: model ?? m.defaultModel, label: 'Choose a model', short: 'Choose a model', hint: 'Unavailable' } : m.models.find((x) => x.id === m.defaultModel)!)
  )
}

/** A saved subscription model that is not in today's short list still shows its own name. */
function subscriptionOption(model: string | undefined): ModelOption | undefined {
  const p = parseSubscriptionModel(model)
  const info = subscriptionInfo(p?.sub)
  if (!p || !info) return undefined
  const known = info.models.find((x) => x.id === p.model)
  const label = known?.label ?? prettyModelName(p.model)
  return { id: model!, label, short: label, hint: `Your ${info.label} plan`, group: info.group, via: 'subscription' }
}

const orOption = (m: OpenRouterModel): ModelOption => {
  const label = m.free ? `${m.name} (Free)` : m.name
  return { id: `openrouter/${m.id}`, label, short: label, hint: openRouterHint(m, 'Paid per use'), group: 'OpenRouter', efforts: openRouterEfforts(m) }
}

/** A model picked through the search row (not in the short list) still shows its own name. */
function openRouterOption(model: string | undefined): ModelOption | undefined {
  if (!model?.startsWith('openrouter/')) return undefined
  const m = OPENROUTER_ALL.find((x) => `openrouter/${x.id}` === model)
  return m ? orOption(m) : undefined
}

/** What a brain lists, plus the picked model when that is an OpenRouter one from the search, so a list never hides it. */
export function listedModels(brain: BrainId, picked: string | undefined): readonly ModelOption[] {
  const list = MODELS[brain].models
  const extra = brain === 'deepseek' && !list.some((m) => m.id === picked) ? openRouterOption(picked) : undefined
  return extra ? [...list, extra] : list
}

/** The menu's OpenRouter search row is offered (a key is saved and the live list loaded). */
export function openRouterSearchable(): boolean {
  return OPENROUTER_ALL.length > 0
}

/**
 * OpenRouter's whole catalogue, searched by maker and model name (`searchModels`): free first, then
 * newest, as the list is ordered, at most `limit`.
 */
export function searchOpenRouter(query: string, limit = 12): ModelOption[] {
  return searchModels(query, OPENROUTER_ALL, (m) => `${m.name} ${m.id}${m.free ? ' free' : ''}`).slice(0, limit).map(orOption)
}

/** OpenRouter's whole catalogue for its own page in the menu: newest first, or what a search finds, or only the free ones. */
export function openRouterCatalogue(query: string, freeOnly: boolean): ModelOption[] {
  const list = OPENROUTER_ALL.filter((m) => !freeOnly || m.free)
  const found = query.trim() ? searchModels(query, list, (m) => `${m.name} ${m.id}`) : [...list].sort((a, b) => (b.created ?? 0) - (a.created ?? 0))
  return found.map(orOption)
}

/** Every thinking level Pi has, weakest first. */
const PI_LEVELS: readonly EffortOption[] = [
  { id: 'off', label: 'Off' },
  { id: 'minimal', label: 'Minimal' },
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' },
  { id: 'xhigh', label: 'Extra high' },
  { id: 'max', label: 'Max' }
]

/**
 * Levels on the user's own server. Until 23.12.2026 Helm showed a level there and never sent it, so a level
 * saved before then ("medium", "high") must count as Off. Hence ids of their own: only a pick made since has one.
 */
const OWN_LEVEL = 'think-'
const ownLevels = (...ids: string[]): readonly EffortOption[] =>
  PI_LEVELS.filter((e) => e.id === 'off' || ids.includes(e.id)).map((e) => (e.id === 'off' ? e : { ...e, id: OWN_LEVEL + e.id }))
const OWN_DEEPSEEK_LEVELS = ownLevels('low', 'high', 'max')
/** A model Helm knows nothing about: the three levels every OpenAI-style server names. One it refuses is left out (key-relay.ts). */
const OWN_SERVER_LEVELS = ownLevels('low', 'medium', 'high')

/** A stored level by the name every engine and the phone know: 'think-high' -> 'high'. */
export function plainEffort<T extends string | undefined>(effort: T): T {
  return (effort?.startsWith(OWN_LEVEL) ? effort.slice(OWN_LEVEL.length) : effort) as T
}

const piRank = (id: string | undefined): number => PI_LEVELS.findIndex((e) => e.id === id)

/** Pi's own rule for a level a model does not have (`clampThinkingLevel`): the next one up, else the next one down. */
function nearestPiLevel(levels: readonly EffortOption[], effort: string | undefined): EffortOption {
  const want = piRank(effort) >= 0 ? piRank(effort) : piRank(MODELS.deepseek.defaultEffort)
  return levels.find((e) => piRank(e.id) >= want) ?? levels.at(-1) ?? { id: '', label: '' }
}

/** Prefer the live list, then the bundled one (settings load before subscriptions). Empty = nothing to choose. */
/** A model its maker listed after this app was made: its levels are not known, so none is offered and none is sent. */
export function levelsUnknown(brain: BrainId, model: string): boolean {
  const provider = brain === 'deepseek' && !piModelFacts(model) ? personalProvider(model) : undefined
  return !!provider && provider !== 'openrouter' && provider !== 'custom' && !MODELS.deepseek.models.find((m) => m.id === model)?.efforts
}

export function effortsFor(brain: BrainId, model = MODELS[brain].defaultModel): readonly EffortOption[] {
  const catalog = MODELS[brain]
  if (brain === 'deepseek' && isOwnServer(model)) return isOwnDeepSeek(model) ? OWN_DEEPSEEK_LEVELS : OWN_SERVER_LEVELS
  const facts = brain === 'deepseek' ? piModelFacts(model) : undefined
  // One level = it does not think ("off") or always thinks the same way.
  if (facts) return !facts[1].includes(' ') ? [] : facts[1].split(' ').map((id) => PI_LEVELS.find((e) => e.id === id)!)
  const sub = brain === 'cli' ? parseSubscriptionModel(model) : undefined
  const ids = (catalog.models.find((m) => m.id === model) ?? (brain === 'deepseek' ? openRouterOption(model) : undefined))?.efforts ??
    (sub && subscriptionInfo(sub.sub)?.models.find((m) => m.id === sub.model)?.efforts)
  if (!ids) return levelsUnknown(brain, model) ? [] : catalog.efforts
  return ids.map((id) => PI_LEVELS.find((e) => e.id === id) ?? { id, label: prettyModelName(id) })
}

export function effortOption(brain: BrainId, effort: string | undefined, model?: string): EffortOption {
  const levels = effortsFor(brain, model)
  if (brain === 'deepseek' && isOwnServer(model)) return levels.find((e) => e.id === effort) ?? levels[0]!
  effort = plainEffort(effort)
  if (brain === 'deepseek' && (levels !== MODELS.deepseek.efforts || model?.startsWith('openrouter/'))) return nearestPiLevel(levels, effort)
  // Google AI and Copilot get the nearest level below, as acpEffortChoice sends it.
  const below = brain === 'cli' && !model?.startsWith('chatgpt/') ? levels.filter((e) => piRank(e.id) <= piRank(effort)).at(-1) : undefined
  return levels.find((e) => e.id === effort) ?? below ?? levels.find((e) => e.id === MODELS[brain].defaultEffort) ?? levels[0] ?? { id: '', label: '' }
}

/** The levels Settings > General offers: names most models share. Each model takes its nearest one. */
export const EFFORT_LEVELS: readonly EffortOption[] = PI_LEVELS.filter((e) => e.id !== 'off' && e.id !== 'minimal')

/**
 * The level of this model that is closest to one picked for every model; the lower one when two are as close.
 * Never "off" when the model can think. '' = the model has no levels.
 */
export function nearestEffort(brain: BrainId, level: string, model?: string): string {

  const levels = effortsFor(brain, model)
  const ranked = levels.map((e) => ({ id: e.id, rank: piRank(plainEffort(e.id)) })).filter((e) => e.rank > 0)
  if (!ranked.length) return effortOption(brain, undefined, model).id
  const want = piRank(level)
  return ranked.reduce((best, e) => (Math.abs(e.rank - want) < Math.abs(best.rank - want) ? e : best)).id
}

/**
 * The effort another model starts with. A level he set by hand moves along; the one from Settings > General
 * (`base`) is looked up again, so passing a model with fewer levels never loses it.
 */
export function carriedEffort(brain: BrainId, from: ModelChoice, model: string, base: string | undefined): string {
  return base && effortOption(brain, from.effort, from.model).id === nearestEffort(brain, base, from.model) ? nearestEffort(brain, base, model) : from.effort
}

/** What General's Effort says: the level every connected AI starts new chats on, or a plain word when no one level does. */
export function sharedEffort(models: Record<BrainId, ModelChoice>, base: string | undefined): { id?: string; label: string } {
  const all = Object.keys(models) as BrainId[]
  const ready = all.filter((b) => BRAIN_READY[b])
  const own = (ready.length ? ready : all).map((brain) => ({ brain, ...models[brain] })).filter((c) => effortsFor(c.brain, c.model).length > 0)
  const known = (id: string | undefined) => EFFORT_LEVELS.find((e) => e.id === id)
  // Only models without levels: what the next one would get.
  if (!own.length) return known(base) ?? known(plainEffort(defaultChoice(ready[0] ?? 'claude').effort)) ?? { label: 'Mixed' }
  const level = [base, ...own.map((c) => plainEffort(c.effort))].map(known).find((e) => e && own.every((c) => effortOption(c.brain, c.effort, c.model).id === nearestEffort(c.brain, e.id, c.model)))
  if (level) return level
  const names = new Set(own.map((c) => effortOption(c.brain, c.effort, c.model).label))
  return { label: names.size === 1 ? [...names][0]! : 'Mixed' }
}

/** The picker button: "Claude Opus 5.6 · High". */
export function pickerLabel(brain: BrainId, choice: Partial<ModelChoice> | undefined): string {
  const c = normalizeChoice(brain, choice)
  const label = modelOption(brain, c.model).label
  return c.effort ? `${label} · ${effortOption(brain, c.effort, c.model).label}` : label
}

/**
 * "/effort hi" -> 'high'. Matches the id or the label, case-insensitive, by
 * prefix; "extra", "x-high", "xhigh" all mean Extra high. The menu's rows pass the stored id
 * itself ('think-high' on the user's own server). undefined = no match.
 */
export function parseEffort(brain: BrainId, input: string, model = MODELS[brain].defaultModel): string | undefined {
  const q = input.trim().toLowerCase().replace(/[\s_-]+/g, '')
  if (!q) return undefined
  const efforts = effortsFor(brain, model)
  const exact = efforts.find((e) => e.id === input || e.id === q || e.label.toLowerCase().replace(/\s+/g, '') === q)
  if (exact) return exact.id
  const prefix = efforts.filter((e) => e.id.startsWith(q) || e.label.toLowerCase().replace(/\s+/g, '').startsWith(q))
  return prefix.length === 1 ? prefix[0]!.id : undefined
}

/** The level's name as the AI is told it. undefined = this model has none to set. */
export function effortName(brain: BrainId, effort: string | undefined, model: string | undefined): string | undefined {
  return effortOption(brain, effort, brain === 'deepseek' ? currentPiModel(model) : model).label || undefined
}

/** Claude CLI flags for a choice (invalid values fall back to the defaults). */
export function claudeModelArgs(choice: Partial<ModelChoice>): string[] {
  const c = normalizeChoice('claude', choice)
  return ['--model', c.model, ...(c.effort ? ['--effort', c.effort] : [])]
}

/** Pi `--thinking` level for a choice (a model that does not think runs on "off"). */
export function piThinkingLevel(effort: string | undefined, model?: string): string {
  return plainEffort(effortOption('deepseek', effort, currentPiModel(model)).id) || 'off'
}

/** One provider's part of the model menu: its models, or (nothing connected) one "Connect …" row. */
export interface MenuSection {
  group: string
  rows: { brain: BrainId; model: ModelOption }[]
  /** Set when the provider has no model in the menu: the row opens this Settings > Subscriptions row. */
  connect?: { label: string; target: string }
}

/**
 * The model menu, by provider (Anthropic, OpenAI, OpenRouter, ..., Your own API), newest first
 * inside each. `brains` = the brains whose models may be listed (ready ones + the chat's own).
 * `picked` = the chat's own Pi model, listed even when it is not in OpenRouter's short list.
 */
export function modelMenu(brains: readonly BrainId[], picked?: string): MenuSection[] {
  const byGroup = new Map<string, MenuSection['rows']>()
  for (const b of brains)
    for (const m of listedModels(b, picked)) {
      const g = m.group ?? (b === 'claude' ? 'Anthropic' : b === 'cli' ? 'OpenAI' : OWN_API_GROUP)
      byGroup.set(g, [...(byGroup.get(g) ?? []), { brain: b, model: m }])
    }
  const out: MenuSection[] = []
  for (const g of PROVIDER_GROUPS) {
    const rows = byGroup.get(g)
    if (rows?.length) out.push({ group: g, rows })
    else {
      const c = CONNECT_ROWS.find((x) => x.group === g)
      if (c) out.push({ group: g, rows: [], connect: { label: c.label, target: c.target } })
    }
  }
  return out
}
