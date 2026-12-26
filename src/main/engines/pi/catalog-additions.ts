import type { ApiKeyProvider, PlanId } from '@shared/api-key-providers'

/**
 * Models Pi 1.5.1 (bundled) does not know yet, added through Helm's models.json so the menu can
 * offer the newest ones without a Pi upgrade. OpenAI's and Google's follow Pi 1.8.0's own catalog
 * (@earendil-works/pi-ai 1.8.0, dist/providers/data/{openai,google}.json); the ids are
 * the providers' own (each one's models page). Pi merges them into its built-in
 * provider (same key, same address); a model Pi already knows would take this entry instead.
 *
 * Drop an entry once the bundled Pi lists it itself (`pi --list-models <provider>`).
 * After a change here or a Pi upgrade: `node scripts/gen-pi-model-facts.mjs` (a test fails while it is stale).
 */
export interface PiCatalogModel {
  id: string
  name: string
  api: string
  reasoning: boolean
  thinkingLevelMap: Record<string, string | null>
  input: string[]
  inputLimits: Record<string, unknown>
  cost?: Record<string, unknown>
  contextWindow: number
  maxTokens: number
  compat?: Record<string, boolean | string>
}

const PICTURES = { images: { resize: { maxWidth: 2000, maxHeight: 2000, maxBytes: 4718592, jpegQuality: 80 } } }

/** Thinking levels by name; every other level is not offered. */
function levels(...on: string[]): Record<string, string | null> {
  return Object.fromEntries(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].map((l) => [l, on.includes(l) ? l : null]))
}

/** platform.minimax.io/docs/api-reference/text-anthropic-api: thinking is always on, its depth is `output_config.effort`. */
const minimax = (id: string, name = id): PiCatalogModel => ({
  id, name, api: 'anthropic-messages', reasoning: true,
  thinkingLevelMap: levels('low', 'medium', 'high', 'xhigh', 'max'),
  input: ['text', 'image'], inputLimits: PICTURES, contextWindow: 1000000, maxTokens: 128000,
  compat: { forceAdaptiveThinking: true }
})

/** docs.z.ai: always thinks, low / high / max. The compat block is Pi's own for its GLM-5.3 entries. */
const glm = (id: string, name: string): PiCatalogModel => ({
  id, name, api: 'openai-completions', reasoning: true,
  thinkingLevelMap: levels('low', 'high', 'max'),
  input: ['text', 'image'], inputLimits: PICTURES, contextWindow: 1000000, maxTokens: 131072,
  compat: {
    supportsStore: false, supportsDeveloperRole: false, supportsReasoningEffort: true, maxTokensField: 'max_tokens',
    thinkingFormat: 'zai', supportsStrictMode: true, zaiToolStream: true
  }
})

/** docs.z.ai: before GLM-5.2 a model thinks or does not, with no depth, and reads text only. */
const olderGlm = (id: string, name: string): PiCatalogModel => {
  const now = glm(id, name)
  return { ...now, ...ON_OFF, input: ['text'], contextWindow: 200000, compat: { ...now.compat, supportsReasoningEffort: false } }
}

/** Alibaba's qwen-api-via-openai-chat-completions page: thinking can be switched off, and each family has its own levels. */
const qwen = (id: string, name: string, on: string[]): PiCatalogModel => ({
  id, name, api: 'openai-completions', reasoning: true,
  // `off` is Pi's own switch (enable_thinking: false), so it needs no value.
  thinkingLevelMap: Object.fromEntries(Object.entries(levels(...on)).filter(([level]) => level !== 'off')),
  input: ['text', 'image'], inputLimits: PICTURES, contextWindow: 1000000, maxTokens: 131072,
  compat: {
    supportsStrictMode: true, thinkingFormat: 'qwen', supportsDeveloperRole: false, supportsStore: false,
    supportsReasoningEffort: true
  }
})

/** The same page: these think or do not, with no depth. */
const olderQwen = (id: string, name: string, o: Partial<PiCatalogModel> = {}): PiCatalogModel => {
  const now = qwen(id, name, [])
  return { ...now, ...ON_OFF, ...o, compat: { ...now.compat, supportsReasoningEffort: false } }
}

/** A model on somebody else's service: nothing is sent about thinking, so it thinks as that service sets it. */
const plain = (id: string, name: string, contextWindow: number, input = ['text', 'image'], api = 'openai-completions'): PiCatalogModel =>
  ({ id, name, api, reasoning: false, thinkingLevelMap: {}, input, inputLimits: PICTURES, contextWindow, maxTokens: 16000 })

/** platform.claude.com/docs/en/about-claude/models: always thinks, five levels. The rest is Pi's own for Opus 5.5 and Sonnet 5.5. */
const claude = (id: string, name: string, cost: Record<string, number>): PiCatalogModel => ({
  id, name, api: 'anthropic-messages', reasoning: true,
  thinkingLevelMap: levels('low', 'medium', 'high', 'xhigh', 'max'),
  input: ['text', 'image'],
  inputLimits: { maxRequestBytes: 33554432, images: { maxPerRequest: 600, ...PICTURES.images } },
  cost, contextWindow: 1000000, maxTokens: 128000,
  compat: {
    forceAdaptiveThinking: true, supportsTemperature: false, supportsMidConvoEffort: true, supportsMidConvoSystemMessages: true,
    supportsMidConvoToolChanges: true, supportsStrictTools: true
  }
})

/** Above 272,000 tokens OpenAI charges more, so a chat stays under that. */
const gpt = (id: string, name: string, cost: Record<string, number>, above: Record<string, number>): PiCatalogModel => ({
  id, name, api: 'openai-responses', reasoning: true,
  thinkingLevelMap: levels('low', 'medium', 'high', 'xhigh', 'max'),
  input: ['text', 'image'],
  inputLimits: { maxRequestBytes: 536870912, images: { maxPerRequest: 1500, ...PICTURES.images } },
  cost: { ...cost, tiers: [{ inputTokensAbove: 272000, ...above }] },
  contextWindow: 272000, maxTokens: 128000,
  compat: {
    supportsStrictMode: true, supportsOpenAIGrammarTools: true, supportsAdditionalTools: true, supportsToolSearch: true,
    supportsMidConvoSystemMessages: true, supportsExplicitPromptCacheMode: true, supportsMidConvoEffort: true
  }
})

/** Google also takes xhigh, but Pi 1.5.1 stops with an error on it. Back with the Pi that can send it. */
const gemini = (id: string, name: string, cost: Record<string, number>, maxTokens = 65536, on = ['low', 'medium', 'high']): PiCatalogModel => ({
  id, name, api: 'google-generative-ai', reasoning: true,
  thinkingLevelMap: levels(...on),
  input: ['text', 'image'],
  inputLimits: { maxRequestBytes: 20971520, images: { maxPerRequest: 3600, ...PICTURES.images } },
  cost, contextWindow: 1048576, maxTokens
})

/** www.kimi.com/code/docs/en/kimi-code/models.html: always thinks, low / high / max. The compat block is Pi's own for its Kimi Code entries. */
const kimiPlan = (id: string, name: string, o: Partial<PiCatalogModel> = {}): PiCatalogModel => ({
  id, name, api: 'openai-completions', reasoning: true,
  thinkingLevelMap: levels('low', 'high', 'max'),
  input: ['text', 'image'], inputLimits: PICTURES, contextWindow: 1048576, maxTokens: 131072,
  compat: {
    supportsStrictMode: false, supportsStore: false, supportsDeveloperRole: false, supportsReasoningEffort: true, maxTokensField: 'max_tokens',
    thinkingFormat: 'openai', requiresReasoningContentOnAssistantMessages: true, supportsMidConvoSystemMessages: true, supportsMidConvoToolAdditions: true
  },
  ...o
})

type LevelFix = { thinkingLevelMap: Record<string, string | null>; compat?: { supportsReasoningEffort: boolean } }

/**
 * Effort levels Pi names that make no difference to what it sends, or that the maker does not take
 * (checked against the makers' pages 2026-12-24; `scripts/effort-matrix.mjs` shows what each level sends).
 */
const each = (ids: string[], fix: LevelFix) => Object.fromEntries(ids.map((id) => [id, fix]))
/** Thinks or does not, with no depth: Off and High. */
const ON_OFF: LevelFix = { thinkingLevelMap: { minimal: null, low: null, medium: null } }
/** Always thinks, with no depth Pi can send: one level is nothing to choose. */
const ALWAYS_ON: LevelFix = { thinkingLevelMap: { off: null, minimal: null, low: null, medium: null } }

/** What Pi's own entry of a provider needs before Helm uses it: its address and small corrections. */
export const PI_PROVIDER_SETTINGS: Readonly<Record<string, { baseUrl?: string; compat?: object; modelOverrides?: Record<string, LevelFix> }>> = {
  // platform.kimi.ai/docs/api/models-overview: K2.x take no `reasoning_effort`; K2.7 cannot stop thinking.
  moonshotai: { modelOverrides: { 'kimi-k2.6': ON_OFF, ...each(['kimi-k2.7-code', 'kimi-k2.7-code-highspeed'], ALWAYS_ON) } },
  // platform.claude.com/docs/en/build-with-claude/effort: the lowest level is low (Pi sends "minimal" as low).
  anthropic: {
    modelOverrides: each(['claude-fable-5', 'claude-fable-5-1', 'claude-fable-5-2', 'claude-opus-4-6', 'claude-opus-4-7', 'claude-opus-4-8', 'claude-opus-5',
      'claude-sonnet-4-6', 'claude-sonnet-5'], { thinkingLevelMap: { minimal: null } })
  },
  google: {
    modelOverrides: {
      ...each(['deep-research-max-preview-04-2026', 'deep-research-preview-04-2026', 'gemini-2.5-computer-use-preview-10-2025'], ON_OFF),
      // Pi 1.5.1 lets these two choose for themselves (thinkingBudget -1) whatever the level.
      ...each(['gemini-pro-latest', 'gemini-robotics-er-2-preview'], ALWAYS_ON)
    }
  },
  // docs.x.ai/developers/model-capabilities/text/reasoning
  xai: { modelOverrides: { 'grok-4.3': { thinkingLevelMap: { high: null, xhigh: null } }, 'grok-4.5': { thinkingLevelMap: { xhigh: null } } } },
  // docs.together.ai/docs/glm-5.3-quickstart: always thinks, four levels.
  together: {
    modelOverrides: {
      'zai-org/GLM-5.3': { thinkingLevelMap: { off: null, minimal: null, low: 'low', medium: 'medium', high: 'high', max: 'max' }, compat: { supportsReasoningEffort: true } }
    }
  },
  // Pi's built-in `zai` points at the GLM Coding Plan. Always replaced, so a pasted key pays per use.
  // docs.z.ai/api-reference/llm/chat-completion: a depth is for GLM-5.2 and above.
  zai: { baseUrl: 'https://api.z.ai/api/paas/v4', modelOverrides: each(['glm-4.7', 'glm-5-turbo'], ON_OFF) },
  minimax: {
    // Its earlier thinking must go back unchanged; without this Pi rewrites a block with an empty signature as plain text.
    compat: { allowEmptySignature: true },
    // M3 only thinks or does not: it ignores a depth.
    modelOverrides: { 'MiniMax-M3': ON_OFF }
  },
  qwen: { baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1' },
  perplexity: { baseUrl: 'https://api.perplexity.ai/orchestrator/v1' },
  'minimax-plan': { compat: { allowEmptySignature: true } }
}

const QWEN = [
  qwen('qwen4-max', 'Qwen4 Max', ['low', 'high', 'xhigh']),
  qwen('qwen3.8-max', 'Qwen3.8 Max', ['low', 'medium', 'xhigh']),
  qwen('qwen3.8-flash', 'Qwen3.8 Flash', ['low', 'medium', 'xhigh'])
]

/** A maker's monthly plan is a provider of its own for Pi (shared/api-key-providers.ts MAKER_PLANS), so all its models are here. */
export const PI_PLAN_MODELS: Readonly<Record<PlanId, readonly PiCatalogModel[]>> = {
  'moonshotai-plan': [
    kimiPlan('k3.1-pro', 'Kimi K3.1 Pro'),
    kimiPlan('k3.1-pro-highspeed', 'Kimi K3.1 Pro Highspeed'),
    kimiPlan('k3.2-flash', 'Kimi K3.2 Flash'),
    kimiPlan('kimi-for-coding', 'Kimi K2.8 Preview', { maxTokens: 32768 }),
    // Always thinks, with no depth to set.
    kimiPlan('kimi-for-coding-highspeed', 'Kimi K2.7 Code Highspeed', {
      ...ALWAYS_ON, contextWindow: 262144, maxTokens: 32768,
      compat: {
        supportsStrictMode: false, supportsStore: false, supportsDeveloperRole: false, supportsReasoningEffort: false, maxTokensField: 'max_tokens',
        thinkingFormat: 'deepseek', supportsMidConvoSystemMessages: true
      }
    }),
    kimiPlan('k3', 'Kimi K3'),
    kimiPlan('k3-256k', 'Kimi K3 256K', { contextWindow: 262144 })
  ],
  'minimax-plan': [minimax('MiniMax-M4'), minimax('MiniMax-M3.1-Flash'), minimax('DeepSeek-Flash', 'DeepSeek V4.1 Flash')],
  'qwen-plan': QWEN
}

const fireworks = (slug: string, name: string, contextWindow: number, input?: string[]) => plain(`accounts/fireworks/models/${slug}`, name, contextWindow, input)

/** Checked in each maker's docs on 2026-12-22 and 2026-12-25 (ids, pictures, thinking levels, context and reply size). */
export const PI_CATALOG_ADDITIONS: Readonly<Partial<Record<ApiKeyProvider, readonly PiCatalogModel[]>>> = {
  minimax: [minimax('MiniMax-M4'), minimax('MiniMax-M4-Highspeed'), minimax('DeepSeek-Flash', 'DeepSeek V4.1 Flash')],
  zai: [
    glm('glm-5.4', 'GLM-5.4'), glm('glm-5.3-flashx', 'GLM-5.3-FlashX'), glm('glm-5.3-flashx-legal', 'GLM-5.3-FlashX-Legal'),
    olderGlm('glm-5.1', 'GLM-5.1'), olderGlm('glm-5', 'GLM-5'), olderGlm('glm-4.6', 'GLM-4.6')
  ],
  qwen: [
    ...QWEN,
    qwen('qwen4-35b-a3b', 'Qwen4 35B', ['low', 'high', 'xhigh']),
    qwen('qwen3.8-27b', 'Qwen3.8 27B', ['low', 'medium', 'xhigh']),
    olderQwen('qwen3.7-max', 'Qwen3.7 Max', { input: ['text'] }),
    olderQwen('qwen3.7-plus', 'Qwen3.7 Plus'),
    olderQwen('qwen3.7-flash', 'Qwen3.7 Flash'),
    olderQwen('qwen3.6-plus', 'Qwen3.6 Plus', { maxTokens: 65536 }),
    { ...qwen('qwen3.6-flash', 'Qwen3.6 Flash', ['low', 'medium', 'xhigh']), maxTokens: 65536 }
  ],
  anthropic: [
    claude('claude-opus-5-6', 'Claude Opus 5.6', { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 }),
    claude('claude-sonnet-5-6', 'Claude Sonnet 5.6', { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 })
  ],
  openai: [
    gpt('gpt-6.3-astra', 'GPT-6.3 Astra', { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 }, { input: 16, output: 60, cacheRead: 0.8, cacheWrite: 20 }),
    gpt('gpt-6.2-astra', 'GPT-6.2 Astra', { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 }, { input: 16, output: 60, cacheRead: 0.8, cacheWrite: 20 }),
    gpt('gpt-6.2-sol', 'GPT-6.2 Sol', { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 }, { input: 4, output: 15, cacheRead: 0.2, cacheWrite: 5 })
  ],
  google: [
    gemini('gemini-helium', 'Gemini Helium', { input: 1.5, output: 7.5, cacheRead: 0.075, cacheWrite: 0 }, 65536, ['minimal', 'low', 'medium', 'high']),
    gemini('gemini-4-neon', 'Gemini 4 Neon', { input: 3, output: 15, cacheRead: 0.15, cacheWrite: 0 }),
    gemini('gemini-4-carbon', 'Gemini 4 Carbon', { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 0 }, 32768),
    gemini('gemini-4-hydrogen', 'Gemini 4 Hydrogen', { input: 1.5, output: 7.5, cacheRead: 0.075, cacheWrite: 0 })
  ],
  xai: [
    plain('grok-4.20-0309-reasoning', 'Grok 4.20 Reasoning', 1000000, undefined, 'openai-responses'),
    plain('grok-4.20-0309-non-reasoning', 'Grok 4.20', 1000000, undefined, 'openai-responses')
  ],
  mistral: [
    plain('mistral-5-flash', 'Mistral 5 Flash', 1048576, undefined, 'mistral-conversations'),
    plain('mistral-5-nano', 'Mistral 5 Nano', 1048576, undefined, 'mistral-conversations')
  ],
  // 64K on Cerebras's free tier, more on the paid one.
  cerebras: [plain('inkling-2-small', 'Inkling 2 Small', 65536)],
  together: [
    plain('MiniMaxAI/MiniMax-M3.1-Flash', 'MiniMax M3.1 Flash', 1048576),
    plain('stepfun-ai/Step-5', 'Step 5', 1048576),
    plain('tencent/Hy4', 'Hy4', 1048576),
    plain('thinkingmachines/Inkling-2-Small', 'Inkling 2 Small', 1048576),
    plain('meta-models/Muse-Glimmer-30B', 'Muse Glimmer 30B', 131072)
  ],
  fireworks: [
    fireworks('minimax-m4', 'MiniMax M4', 1000000),
    fireworks('qwen4-max', 'Qwen4 Max', 1000000),
    fireworks('inkling-2-small', 'Inkling 2 Small', 1000000),
    fireworks('inkling-2-mini', 'Inkling 2 Mini', 1000000),
    fireworks('hy4-flash', 'Hy4 Flash', 524000),
    fireworks('nemotron-3-ultra-nvfp4', 'Nemotron 3 Ultra', 262000, ['text'])
  ],
  // docs.perplexity.ai/docs/orchestrator/models: Pi has no list of its own for it.
  perplexity: [
    plain('anthropic/claude-opus-5-6', 'Claude Opus 5.6', 1000000),
    plain('anthropic/claude-sonnet-5-6', 'Claude Sonnet 5.6', 1000000),
    plain('anthropic/claude-fable-5-2', 'Claude Fable 5.2', 1000000),
    plain('anthropic/claude-haiku-5-5', 'Claude Haiku 5.5', 1000000),
    plain('openai/gpt-6.3-astra', 'GPT-6.3 Astra', 272000),
    plain('openai/gpt-6.2-sol', 'GPT-6.2 Sol', 272000),
    plain('openai/gpt-6.1-terra', 'GPT-6.1 Terra', 272000),
    plain('openai/gpt-6-luna', 'GPT-6 Luna', 272000),
    plain('google/gemini-helium', 'Gemini Helium', 1048576),
    plain('google/gemini-4-carbon', 'Gemini 4 Carbon', 1048576),
    plain('google/gemini-4-neon', 'Gemini 4 Neon', 1048576),
    plain('xai/grok-4.7', 'Grok 4.7', 200000),
    plain('perplexity/deepseek-v4.1-flash-1214', 'DeepSeek V4.1 Flash', 1048576),
    plain('perplexity/deepseek-v4-pro-0813', 'DeepSeek V4 Pro', 1048576, ['text']),
    plain('perplexity/kimi-k3', 'Kimi K3', 1048576),
    plain('perplexity/glm-5.3', 'GLM-5.3', 1000000, ['text']),
    plain('perplexity/glm-5.3-flash', 'GLM-5.3 Flash', 1000000)
  ]
}
