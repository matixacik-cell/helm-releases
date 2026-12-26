/**
 * Subscriptions: a user's own paid plan (ChatGPT, Google AI, GitHub Copilot, Kimi) used through
 * the vendor's OFFICIAL command-line program, signed in with the vendor's own login page.
 * Helm never sees or reuses the subscription's token: it starts the vendor's program and
 * talks to it, exactly like Claude runs on the official `claude` program.
 *
 * One brain runs them all: brain 'cli'. Its model ids are `<subscription>/<model>`
 * ("chatgpt/gpt-6.2-sol"). Pure data + helpers (main and renderer).
 */

export type SubscriptionId = 'chatgpt' | 'gemini' | 'copilot' | 'kimi'

/** Every plan with a login button: the subscriptions, and Claude, which has a brain of its own (Claude Code). */
export type LoginId = SubscriptionId | 'claude'

/** The brain id of every subscription chat. */
export const CLI_BRAIN = 'cli' as const

const LUNA_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
const CODEX_EFFORTS = [...LUNA_EFFORTS, 'ultra']

export interface SubscriptionModel {
  /** Codex model/list. An empty list means no effort control. */
  efforts?: readonly string[]
  older?: boolean
  /** The vendor program's own model id ("gpt-6.1-sol"). */
  id: string
  label: string
  hint: string
  /** The model sells a faster speed (ChatGPT's Fast): the composer shows the Fast switch. */
  fast?: FastTier
}

/** A faster speed a model offers (Codex model/list `serviceTiers`: id "priority", name "Fast"). */
export interface FastTier {
  /** What Codex wants back as turn/start `serviceTier`. */
  id: string
  /** "2x", "1.5x": from the vendor's own line ("2x speed, increased usage"), when it says. */
  speed?: string
  /** The vendor says it uses up the plan's limits faster. */
  moreUsage: boolean
}

export interface SubscriptionInfo {
  id: SubscriptionId
  /** What the user knows they pay for ("ChatGPT"). */
  label: string
  /** The plans it covers, one short line. */
  plans: string
  /** The official program Helm drives ("Codex"). */
  program: string
  /** The model menu / Settings card it sits in. */
  group: 'OpenAI' | 'Google' | 'GitHub' | 'Kimi (Moonshot)'
  /** Newest models, used until the program's own live list arrives. */
  models: readonly SubscriptionModel[]
  /** The vendor's page about the program (opened in the real browser). */
  docsUrl: string
  /** false = not built yet: Settings shows it as coming, the menu never lists it. */
  available: boolean
}

export const SUBSCRIPTIONS: readonly SubscriptionInfo[] = [
  {
    id: 'chatgpt',
    label: 'ChatGPT',
    plans: 'ChatGPT Plus, Pro, Business, Edu or Enterprise plan',
    program: 'Codex',
    group: 'OpenAI',
    // Codex 0.177.3 and 0.179.0. Its live list replaces these rows, including their effort levels.
    models: [
      { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', hint: 'Smartest', efforts: [...CODEX_EFFORTS, 'persistent'] },
      { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', hint: 'Strong everyday model', efforts: CODEX_EFFORTS },
      { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', hint: 'Fast', efforts: CODEX_EFFORTS },
      { id: 'gpt-6-luna', label: 'GPT-6 Luna', hint: 'Quickest, for easy jobs', efforts: LUNA_EFFORTS },
      { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra', hint: 'Older', older: true, efforts: CODEX_EFFORTS },
      { id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol', hint: 'Older', older: true, efforts: CODEX_EFFORTS },
      { id: 'gpt-6-astra', label: 'GPT-6 Astra', hint: 'Older', older: true, efforts: CODEX_EFFORTS },
      { id: 'gpt-6-sol', label: 'GPT-6 Sol', hint: 'Older', older: true, efforts: CODEX_EFFORTS },
      { id: 'gpt-5.6-sol', label: 'GPT-5.6 Sol', hint: 'Older', older: true, efforts: CODEX_EFFORTS },
      { id: 'gpt-5.6-terra', label: 'GPT-5.6 Terra', hint: 'Older', older: true, efforts: CODEX_EFFORTS },
      { id: 'gpt-5.6-luna', label: 'GPT-5.6 Luna', hint: 'Older', older: true, efforts: LUNA_EFFORTS },
      { id: 'gpt-5.5', label: 'GPT-5.5', hint: 'Older', older: true, efforts: ['low', 'medium', 'high', 'xhigh'] }
    ],
    docsUrl: 'https://developers.openai.com/codex/cli',
    available: true
  },
  {
    id: 'gemini',
    label: 'Google AI',
    plans: 'Google AI Pro or Ultra plan, or a free Google account',
    // Google shut Gemini CLI off for personal Google accounts and moved Google AI
    // plans to Antigravity CLI (`agy`). Helm no longer runs Gemini CLI anywhere.
    program: 'Antigravity CLI',
    group: 'Google',
    // Gemini models in agy 1.5.23 (its changelog: Gemini 4 Hydrogen, Carbon and Neon). Only used
    // until the program's own live list arrives (the session's Model picker replaces this one).
    models: [
      { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', hint: 'Smartest' },
      { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', hint: 'Strong everyday model' },
      { id: 'gemini-4-neon', label: 'Gemini 4 Neon', hint: 'Fast' }
    ],
    docsUrl: 'https://antigravity.google/docs/cli',
    available: true
  },
  {
    id: 'copilot',
    label: 'GitHub Copilot',
    plans: 'Copilot Pro, Pro+, Business or Enterprise plan',
    program: 'Copilot CLI',
    group: 'GitHub',
    // The newest model on GitHub's supported-models page; the live list from its
    // session (every model the plan has) replaces it.
    models: [{ id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra', hint: 'From your Copilot plan' }],
    docsUrl: 'https://github.com/github/copilot-cli',
    available: true
  },
  {
    id: 'kimi',
    label: 'Kimi',
    plans: 'Kimi membership',
    program: 'Kimi Code CLI',
    group: 'Kimi (Moonshot)',
    // www.kimi.com/code/docs/en/kimi-code/models.html (2026-12-25). `kimi-code/` is the program's own name for the
    // membership. Its live list, which depends on the plan, replaces these rows.
    models: [
      { id: 'kimi-code/k3.1-pro', label: 'K3.1 Pro', hint: 'Smartest' },
      { id: 'kimi-code/k3.2-flash', label: 'K3.2 Flash', hint: 'Fast' }
    ],
    docsUrl: 'https://www.kimi.com/code/docs/en/kimi-code-cli/guides/getting-started.html',
    available: true
  }
] as const

export function subscriptionInfo(id: string | undefined): SubscriptionInfo | undefined {
  return SUBSCRIPTIONS.find((s) => s.id === id)
}

/** This computer's state of one subscription (main computes it; never holds a token). */
export interface SubscriptionState {
  /** The official program is there (Helm's own copy or the user's). */
  installed: boolean
  version?: string | null
  /** Signed in with the subscription (not an API key). */
  connected: boolean
  /** This provider is configured in Settings > Subscriptions. */
  managedAccounts?: number
  /** "Connected as <account>": the email the program reports, when it does. */
  account?: string | null
  /** The plan the program reports ("plus", "pro"...), when it does. */
  plan?: string | null
  /** The program's live model list (newest first), when it gave one. */
  models?: SubscriptionModel[]
  /** One plain line when something is wrong (signed in with an API key, program broken...). */
  problem?: string | null
  /**
   * Which copy of the program Helm uses, in plain words ("Using Codex from the ChatGPT app"),
   * or, when none was usable, why one was passed over (a too-old Codex in the ChatGPT app).
   */
  where?: string | null
  /** Disconnect only: what else the user may want to do (a program with no sign-out of its own). */
  note?: string
}

export type SubscriptionStates = Partial<Record<SubscriptionId, SubscriptionState>>

/** "chatgpt/gpt-6.1-sol" -> { sub: 'chatgpt', model: 'gpt-6.1-sol' }. */
export function parseSubscriptionModel(id: string | undefined): { sub: SubscriptionId; model: string } | undefined {
  if (!id) return undefined
  const slash = id.indexOf('/')
  if (slash <= 0) return undefined
  const sub = id.slice(0, slash)
  const model = id.slice(slash + 1)
  return subscriptionInfo(sub) && model ? { sub: sub as SubscriptionId, model } : undefined
}

export function subscriptionModelId(sub: SubscriptionId, model: string): string {
  return `${sub}/${model}`
}

/** What Connect is doing right now (pushed to the Settings card while it runs). */
export interface SubscriptionProgress {
  id: LoginId
  step: 'install' | 'signin' | 'done' | 'error'
  /** One plain line ("Downloading Codex… 42%"). */
  text: string
  /** 0-100 while a download runs. */
  percent?: number
  /** The sign-in page the program printed (the card offers it in case the browser did not open). */
  url?: string
  /** The program also takes a code from that page (Claude): the row shows a field for it. */
  code?: boolean
}

/** The program's model id -> a friendly name ("gpt-6.1-sol" -> "GPT-6.1 Sol"). */
export function prettyModelName(id: string): string {
  return id
    .split('-')
    .map((w, i) => (i === 0 && /^gpt$/i.test(w) ? 'GPT' : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ')
    .replace(/^GPT (\d)/, 'GPT-$1')
}

/** A model the 'cli' brain offers right now (a connected subscription). */
export interface SubscriptionMenuEntry {
  /** `<subscription>/<model>`. */
  id: string
  label: string
  hint: string
  sub: SubscriptionId
  efforts?: readonly string[]
  older?: boolean
  group: SubscriptionInfo['group']
}

/** The models of every connected subscription (nothing connected = empty = the brain is hidden). */
export function subscriptionModels(states: SubscriptionStates | undefined): SubscriptionMenuEntry[] {
  const out: SubscriptionMenuEntry[] = []
  for (const info of SUBSCRIPTIONS) {
    const st = states?.[info.id]
    if (!info.available || !st?.installed || !st.connected) continue
    const list = st.models?.length ? st.models : info.models
    for (const m of list) {
      // A saved account can predate the older flag. Match the bundled ids until Codex refreshes it.
      const older = m.older ?? info.models.find((known) => known.id === m.id)?.older
      out.push({
        id: subscriptionModelId(info.id, m.id), label: m.label, hint: `Your ${info.label} plan · ${m.hint}`,
        sub: info.id, group: info.group, ...(older ? { older } : {}), ...(m.efforts ? { efforts: m.efforts } : {})
      })
    }
  }
  return out
}

/** A subscription can run chats on this computer. */
export function subscriptionReady(states: SubscriptionStates | undefined, id: SubscriptionId): boolean {
  const st = states?.[id]
  return !!subscriptionInfo(id)?.available && !!st?.installed && !!st.connected
}

/**
 * Codex model/list entry -> its Fast speed, if it has one. Codex 0.171 lists
 * `serviceTiers: [{ id: "priority", name: "Fast", description: "2x speed, increased usage" }]`;
 * older ones only `additionalSpeedTiers: ["fast"]`.
 */
export function fastTierFrom(model: Record<string, unknown>): FastTier | undefined {
  const tiers = Array.isArray(model.serviceTiers) ? (model.serviceTiers as Record<string, unknown>[]) : []
  const t = tiers.find((x) => typeof x?.id === 'string' && x.id && (/fast/i.test(String(x.name ?? '')) || x.id === 'priority' || x.id === 'fast'))
  if (t) {
    const line = String(t.description ?? '')
    const speed = /(\d+(?:\.\d+)?)\s*x\b/i.exec(line)?.[1]
    return { id: String(t.id), ...(speed ? { speed: `${speed}x` } : {}), moreUsage: /usage|limit/i.test(line) }
  }
  const legacy = Array.isArray(model.additionalSpeedTiers) ? model.additionalSpeedTiers : []
  return legacy.includes('fast') ? { id: 'fast', moreUsage: true } : undefined
}

/** The Fast speed of the chat's model ("chatgpt/gpt-6.1-sol"), from the live model list. */
export function fastTierOf(states: SubscriptionStates | undefined, modelId: string | undefined): FastTier | undefined {
  const p = parseSubscriptionModel(modelId)
  if (!p) return undefined
  return states?.[p.sub]?.models?.find((m) => m.id === p.model)?.fast
}

/** The Fast switch's tooltip: what it does and what it costs, in the vendor's own terms. */
export function fastTooltip(t: FastTier, on: boolean): string {
  const quicker = t.speed ? `Fast: answers come about ${t.speed} quicker.` : 'Fast: answers come quicker.'
  const cost = t.moreUsage ? "It uses up your ChatGPT plan's limits faster." : "It may use up your ChatGPT plan's limits faster."
  return `${quicker} ${cost} ${on ? 'On for this chat.' : 'Off: normal speed.'}`
}
