/** Providers supported by the paste field. Order sets the suggestions for ambiguous keys. */
export const API_KEY_PROVIDERS = [
  { id: 'deepseek', label: 'DeepSeek', envKey: 'DEEPSEEK_API_KEY' },
  { id: 'moonshotai', label: 'Kimi (Moonshot)', envKey: 'MOONSHOT_API_KEY' },
  { id: 'minimax', label: 'MiniMax', envKey: 'MINIMAX_API_KEY' },
  { id: 'zai', label: 'GLM (Z.ai)', envKey: 'ZAI_API_KEY' },
  { id: 'qwen', label: 'Qwen (Alibaba)', envKey: 'DASHSCOPE_API_KEY' },
  { id: 'anthropic', label: 'Anthropic', envKey: 'ANTHROPIC_API_KEY', prefixes: ['sk-ant-'] },
  { id: 'openai', label: 'OpenAI', envKey: 'OPENAI_API_KEY', prefixes: ['sk-proj-', 'sk-svcacct-'] },
  { id: 'google', label: 'Google Gemini', envKey: 'GEMINI_API_KEY', prefixes: ['AIza'] },
  { id: 'xai', label: 'xAI', envKey: 'XAI_API_KEY', prefixes: ['xai-'] },
  { id: 'openrouter', label: 'OpenRouter', envKey: 'OPENROUTER_API_KEY', prefixes: ['sk-or-'] },
  { id: 'groq', label: 'Groq', envKey: 'GROQ_API_KEY', prefixes: ['gsk_'] },
  { id: 'mistral', label: 'Mistral', envKey: 'MISTRAL_API_KEY' },
  { id: 'together', label: 'Together AI', envKey: 'TOGETHER_API_KEY' },
  { id: 'fireworks', label: 'Fireworks AI', envKey: 'FIREWORKS_API_KEY', prefixes: ['fw_'] },
  { id: 'perplexity', label: 'Perplexity', envKey: 'PERPLEXITY_API_KEY', prefixes: ['pplx-'] },
  { id: 'cerebras', label: 'Cerebras', envKey: 'CEREBRAS_API_KEY', prefixes: ['csk-'] }
] as const

export type ApiKeyProvider = (typeof API_KEY_PROVIDERS)[number]['id']

/** The makers Helm leads with, in this order everywhere: picker, setup and Settings. */
export const LEAD_MAKERS = ['deepseek', 'moonshotai', 'minimax', 'zai', 'qwen'] as const satisfies readonly ApiKeyProvider[]

/** The makers the model menu always lists and connects in place: those five, then Claude, then ChatGPT. */
export const MENU_KEY_PROVIDERS = [...LEAD_MAKERS, 'anthropic', 'openai'] as const satisfies readonly ApiKeyProvider[]
/** The makers with their own place in the menu's Default list. The rest stand under "More makers" until they are connected. */
export const MENU_MAKERS: readonly ApiKeyProvider[] = [...MENU_KEY_PROVIDERS, 'google', 'xai', 'mistral', 'groq']

/** A maker's name in a sentence: "DeepSeek", "Kimi". */
export const keyMakerName = (id: ApiKeyProvider): string => apiKeyProvider(id)!.label.replace(/\s*\(.*\)$/, '')

export function apiKeyProvider(id: string) {
  return API_KEY_PROVIDERS.find((p) => p.id === id)
}

/** Where the account behind a key lives. A maker with two services takes a key only at its own one; the app finds out which. */
export type KeyRegion = 'intl' | 'cn'

/**
 * Monthly plans that prove themselves with a key of their own and may be used in other tools (each maker's own
 * pages). A plan is a connection of its own beside the maker's API key: its own slot, its own models
 * (`<plan id>/<model>`), so nothing moves from one to the other by itself. Z.ai's plan is not here: its terms allow
 * only the tools Z.ai lists. All three makers say: for a person at work, never for automatic runs.
 * `page` = where the plan key is made.
 */
export const MAKER_PLANS = [
  // www.kimi.com/code/docs/en/kimi-code/community-guidelines.html
  { id: 'moonshotai-plan', maker: 'moonshotai', envKey: 'HELM_KIMI_PLAN_KEY', prefix: 'sk-kimi-',
    page: 'https://www.kimi.ai/code/console' },
  // platform.minimax.io/docs/m-plan/usage-rules.md
  { id: 'minimax-plan', maker: 'minimax', envKey: 'HELM_MINIMAX_PLAN_KEY', prefix: 'sk-cp-',
    page: 'https://platform.minimax.io/console/plan' },
  // docs.modelstudio.console.alibabacloud.com/en/model-studio/token-plan-permissions-and-usage.md
  { id: 'qwen-plan', maker: 'qwen', envKey: 'HELM_QWEN_PLAN_KEY', prefix: 'sk-sp-',
    page: 'https://modelstudio.console.alibabacloud.com/ap-southeast-1/subscription/token-plan/personal' }
] as const satisfies readonly { id: string; maker: ApiKeyProvider; envKey: string; prefix: string; page: string }[]

export type MakerPlan = (typeof MAKER_PLANS)[number]
export type PlanId = MakerPlan['id']
/** A slot in the key vault: a maker's API key, or its plan. */
export type KeyConnectionId = ApiKeyProvider | PlanId

export const makerPlan = (id: string | undefined): MakerPlan | undefined => MAKER_PLANS.find((p) => p.id === id)
/** The plan a maker sells that this app can use. */
export const planOfMaker = (maker: string | undefined): MakerPlan | undefined => MAKER_PLANS.find((p) => p.maker === maker)
export const connectionId = (id: string): KeyConnectionId | undefined => apiKeyProvider(id)?.id ?? makerPlan(id)?.id

/** Where a plan stops, said the same way everywhere. */
export const planChatsOnly = (plan: MakerPlan): string => `Your ${keyMakerName(plan.maker)} plan is for chats only.`

/** Z.ai's own rule (docs.z.ai/devpack/usage-policy.md), under the place where a GLM key goes in. */
export const GLM_PLAN_NOTE = 'Z.ai’s monthly plan only works in the tools Z.ai lists, so GLM needs an API key here.'

/** DeepSeek sells prepaid credit only (api-docs.deepseek.com/quick_start/pricing), said in the same place. */
export const DEEPSEEK_CREDIT_NOTE = 'DeepSeek has no subscription. You top up credit on its site and use an API key here.'

/** What a maker's key field has to say about plans, when there is no plan to add. */
export const noPlanNote = (maker: string | undefined): string | undefined =>
  maker === 'zai' ? GLM_PLAN_NOTE : maker === 'deepseek' ? DEEPSEEK_CREDIT_NOTE : undefined

export function detectApiKeyProvider(value: string): ApiKeyProvider | undefined {
  return API_KEY_PROVIDERS.find((p) => 'prefixes' in p && p.prefixes.some((prefix) => value.startsWith(prefix)))?.id ??
    MAKER_PLANS.find((p) => value.startsWith(p.prefix))?.maker
}

export interface ApiKeyConnection {
  provider: KeyConnectionId
  /** Missing = the international service. */
  region?: 'cn'
  tail: string
  models: { id: string; label: string; hint: string; reasoning?: boolean; images?: boolean; contextWindow?: number; maxTokens?: number }[]
}

/** A key already on this computer. Its value stays in main; `source` is the variable's name. */
export interface FoundApiKey {
  provider: ApiKeyProvider
  source: string
}

export type ConnectApiKeyResult = { ok: true; connection: ApiKeyConnection } | { ok: false; detail: string }
