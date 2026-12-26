/**
 * The AI services a Helm user can plug in, and the models Helm offers for each.
 * Pure data (used by main and renderer).
 *
 * Two engines run them:
 * - brain 'claude' = the official Claude Code CLI, on the user's Claude login
 *   (Pro/Max). Anthropic key models are separate Pi entries.
 * - brain 'deepseek' (historic id; = "the Pi engine") = Pi, Helm's bundled engine,
 *   for every personal provider. Model ids are `provider/model` (Pi's own syntax),
 *   except the private DeepSeek gate model, which keeps its old bare id so saved
 *   chats on the user's Mac stay untouched.
 *
 * The private gate only exists when DEEPSEEK_GATE_TOKEN is set in that machine's
 * Helm .env; it is never offered, named or explained to anyone else.
 */

import { API_KEY_PROVIDERS, LEAD_MAKERS, MAKER_PLANS, apiKeyProvider, makerPlan, type ApiKeyConnection, type ApiKeyProvider, type MakerPlan, type PlanId } from './api-key-providers'
import { PI_MODEL_FACTS } from './pi-model-facts.gen'
import { CHAT_ONLY_HINT, openRouterEfforts, openRouterHint, openRouterShortList, type OpenRouterCatalog, type OpenRouterModel } from './openrouter'
import type { BrainId } from './engine'
import { LOCAL_SERVERS, localReady, localServer, type LocalServerId, type LocalServers } from './local-servers'
import { type LoginId, parseSubscriptionModel, subscriptionModels, subscriptionReady, type SubscriptionStates } from './subscriptions'

export type ProviderId = ApiKeyProvider | PlanId | 'custom'

export interface ProviderModel {
  /** Pi model id (without the provider prefix). */
  id: string
  label: string
  hint: string
}

export interface ProviderInfo {
  id: ProviderId
  label: string
  /** The .env key Helm stores the user's key under (never shown back). */
  envKey: string
  /** Where to get a key (opened in the real browser). */
  keyUrl: string
  /** What a key looks like, for the field placeholder. */
  placeholder: string
  /** Models Helm lists for it (the custom provider uses the user's own model name). */
  models: readonly ProviderModel[]
}

/** The providers with a model list of their own here. The makers Helm leads with come first. */
const LISTED_PROVIDERS: readonly ProviderInfo[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    envKey: 'DEEPSEEK_API_KEY',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    placeholder: 'sk-…',
    models: [
      // DeepSeek's pricing page (api-docs.deepseek.com): these two are the whole list. Its change log puts
      // V4.1 Flash above V4 Pro on every agent test it gives for both (Terminal-Bench 2.1, NL2Repo, CyberGym), and only Flash
      // sees pictures. The first one is what a new key starts with.
      // Pi 1.x's catalog name (DeepSeek retired the old `deepseek-v4-flash` alias; see PI_MODEL_RENAMES).
      { id: 'deepseek-flash', label: 'DeepSeek V4.1 Flash', hint: 'Smartest and cheapest' },
      { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', hint: 'Older, text only' }
    ]
  },
  // The rest: each maker's own models page, 2026-12-25. Newest and strongest first; the first one is what a new key starts with.
  {
    id: 'moonshotai',
    label: 'Kimi (Moonshot)',
    envKey: 'MOONSHOT_API_KEY',
    keyUrl: 'https://platform.kimi.ai/console/api-keys',
    placeholder: 'sk-…',
    models: [
      { id: 'kimi-k3.1-pro', label: 'Kimi K3.1 Pro', hint: 'Smartest' },
      { id: 'kimi-k3.1-pro-highspeed', label: 'Kimi K3.1 Pro Highspeed', hint: 'The same model, faster' },
      { id: 'kimi-k3', label: 'Kimi K3', hint: 'Strong everyday model' }
    ]
  },
  {
    id: 'minimax',
    label: 'MiniMax',
    envKey: 'MINIMAX_API_KEY',
    keyUrl: 'https://platform.minimax.io/user-center/basic-information/interface-key',
    placeholder: 'Your MiniMax key',
    models: [
      { id: 'MiniMax-M4', label: 'MiniMax M4', hint: 'Smartest' },
      { id: 'MiniMax-M4-Highspeed', label: 'MiniMax M4 Highspeed', hint: 'The same model, faster. Costs double' },
      { id: 'MiniMax-M3.1-Flash', label: 'MiniMax M3.1 Flash', hint: 'Cheapest' },
      { id: 'DeepSeek-Flash', label: 'DeepSeek V4.1 Flash', hint: 'DeepSeek’s model, on your MiniMax account' },
      { id: 'MiniMax-M3', label: 'MiniMax M3', hint: 'Older' }
    ]
  },
  {
    id: 'zai',
    label: 'GLM (Z.ai)',
    envKey: 'ZAI_API_KEY',
    keyUrl: 'https://z.ai/manage-apikey/apikey-list',
    placeholder: 'Your Z.ai API key',
    models: [
      { id: 'glm-5.4', label: 'GLM-5.4', hint: 'Smartest' },
      { id: 'glm-5.3', label: 'GLM-5.3', hint: 'Strong. Reads text, not pictures' },
      { id: 'glm-5.3-flashx', label: 'GLM-5.3 FlashX', hint: 'Fast and cheaper' },
      { id: 'glm-5.3-flash', label: 'GLM-5.3 Flash', hint: 'Cheapest' },
      { id: 'glm-5.3-flashx-legal', label: 'GLM-5.3 FlashX Legal', hint: 'Made for legal work' },
      { id: 'glm-5.2', label: 'GLM-5.2', hint: 'Older' },
      { id: 'glm-5.1', label: 'GLM-5.1', hint: 'Older' },
      { id: 'glm-5', label: 'GLM-5', hint: 'Older' },
      { id: 'glm-4.7', label: 'GLM-4.7', hint: 'Older' },
      { id: 'glm-4.6', label: 'GLM-4.6', hint: 'Older' }
    ]
  },
  {
    id: 'qwen',
    label: 'Qwen (Alibaba)',
    envKey: 'DASHSCOPE_API_KEY',
    keyUrl: 'https://modelstudio.console.alibabacloud.com/ap-southeast-1/model/settings/api-key',
    placeholder: 'sk-…',
    models: [
      { id: 'qwen4-max', label: 'Qwen4 Max', hint: 'Smartest' },
      { id: 'qwen3.8-max', label: 'Qwen3.8 Max', hint: 'Strong everyday model' },
      { id: 'qwen3.8-flash', label: 'Qwen3.8 Flash', hint: 'Cheapest' },
      { id: 'qwen4-35b-a3b', label: 'Qwen4 35B', hint: 'Small and quick' },
      { id: 'qwen3.8-27b', label: 'Qwen3.8 27B', hint: 'Small and quick' },
      { id: 'qwen3.7-max', label: 'Qwen3.7 Max', hint: 'Older, text only' },
      { id: 'qwen3.7-plus', label: 'Qwen3.7 Plus', hint: 'Older' },
      { id: 'qwen3.7-flash', label: 'Qwen3.7 Flash', hint: 'Older' },
      { id: 'qwen3.6-plus', label: 'Qwen3.6 Plus', hint: 'Older' },
      { id: 'qwen3.6-flash', label: 'Qwen3.6 Flash', hint: 'Older' }
    ]
  },
  {
    id: 'anthropic',
    label: 'Anthropic (Claude)',
    envKey: 'ANTHROPIC_API_KEY',
    keyUrl: 'https://console.anthropic.com/settings/keys',
    placeholder: 'sk-ant-…',
    models: [
      { id: 'claude-fable-5-2', label: 'Claude Fable 5.2', hint: 'Reads very big projects' },
      { id: 'claude-opus-5-6', label: 'Claude Opus 5.6', hint: 'Smartest' },
      { id: 'claude-sonnet-5-6', label: 'Claude Sonnet 5.6', hint: 'Fast' },
      { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', hint: 'Quickest and cheapest' },
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', hint: 'Older' },
      { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', hint: 'Older' },
      { id: 'claude-fable-5-1', label: 'Claude Fable 5.1', hint: 'Older' },
      { id: 'claude-opus-5', label: 'Claude Opus 5', hint: 'Older' },
      { id: 'claude-sonnet-5', label: 'Claude Sonnet 5', hint: 'Older' },
      { id: 'claude-fable-5', label: 'Claude Fable 5', hint: 'Older' },
      { id: 'claude-opus-4-8', label: 'Claude Opus 4.8', hint: 'Older' },
      { id: 'claude-opus-4-7', label: 'Claude Opus 4.7', hint: 'Older' },
      { id: 'claude-opus-4-6', label: 'Claude Opus 4.6', hint: 'Older' },
      { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', hint: 'Older' },
      { id: 'claude-haiku-4-5-20251001', label: 'Claude Haiku 4.5', hint: 'Older' }
    ]
  },
  {
    id: 'openai',
    label: 'OpenAI',
    envKey: 'OPENAI_API_KEY',
    keyUrl: 'https://platform.openai.com/api-keys',
    placeholder: 'sk-…',
    models: [
      // Pi 1.5.1 does not know the 6.2 and 6.3 ones yet: Helm adds them (engines/pi/catalog-additions.ts).
      { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra', hint: 'Smartest. Costs the most' },
      { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', hint: 'Strong everyday model' },
      { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', hint: 'Fast and cheaper' },
      { id: 'gpt-6-luna', label: 'GPT-6 Luna', hint: 'Quickest and cheapest' },
      { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra', hint: 'Older' },
      { id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol', hint: 'Older' },
      { id: 'gpt-6-astra', label: 'GPT-6 Astra', hint: 'Older' },
      { id: 'gpt-6-sol', label: 'GPT-6 Sol', hint: 'Older' },
      { id: 'gpt-5.6-sol', label: 'GPT-5.6 Sol', hint: 'Older' },
      { id: 'gpt-5.6-terra', label: 'GPT-5.6 Terra', hint: 'Older' },
      { id: 'gpt-5.6-luna', label: 'GPT-5.6 Luna', hint: 'Older' },
      { id: 'gpt-5.5', label: 'GPT-5.5', hint: 'Older' },
      { id: 'gpt-5.5-pro', label: 'GPT-5.5 Pro', hint: 'Older' },
      { id: 'gpt-5.4', label: 'GPT-5.4', hint: 'Older' },
      { id: 'gpt-5.4-pro', label: 'GPT-5.4 Pro', hint: 'Older' },
      { id: 'gpt-5.4-mini', label: 'GPT-5.4 mini', hint: 'Older' },
      { id: 'gpt-5.2', label: 'GPT-5.2', hint: 'Older' },
      { id: 'gpt-5.2-pro', label: 'GPT-5.2 Pro', hint: 'Older' }
    ]
  },
  {
    id: 'google',
    label: 'Google Gemini',
    envKey: 'GEMINI_API_KEY',
    keyUrl: 'https://aistudio.google.com/apikey',
    placeholder: 'AIza…',
    models: [
      // Pi 1.5.1 does not know Helium and Gemini 4 yet: Helm adds them (engines/pi/catalog-additions.ts).
      { id: 'gemini-helium', label: 'Gemini Helium', hint: 'Newest. Smart and fast' },
      { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', hint: 'Smartest' },
      { id: 'gemini-4-neon', label: 'Gemini 4 Neon', hint: 'Strong everyday model' },
      { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', hint: 'Fast and cheaper' },
      { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', hint: 'Quick and cheap' },
      { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite', hint: 'Quickest and cheapest' },
      { id: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash', hint: 'Older' },
      { id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro', hint: 'Older' },
      { id: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash-Lite', hint: 'Older' }
    ]
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    envKey: 'OPENROUTER_API_KEY',
    keyUrl: 'https://openrouter.ai/settings/keys',
    placeholder: 'sk-or-…',
    models: [
      // Used only while OpenRouter's live list is not loaded (openrouter.ai/api/v1/models, 2026-12-25).
      { id: 'deepseek/deepseek-v4-pro-0813', label: 'DeepSeek V4 Pro', hint: 'Cheap and strong' },
      { id: 'deepseek/deepseek-v4.1-flash-1214', label: 'DeepSeek V4.1 Flash', hint: 'Fast and cheap' },
      { id: 'moonshotai/kimi-k3.1-pro', label: 'Kimi K3.1 Pro', hint: 'Kimi’s smartest' },
      { id: 'moonshotai/kimi-k3.2-flash', label: 'Kimi K3.2 Flash', hint: 'Fast and cheaper' },
      { id: 'z-ai/glm-5.4', label: 'GLM-5.4', hint: 'GLM’s smartest' },
      { id: 'minimax/minimax-m4', label: 'MiniMax M4', hint: 'MiniMax’s smartest' },
      { id: 'qwen/qwen4-max', label: 'Qwen4 Max', hint: 'Qwen’s smartest' },
      { id: 'qwen/qwen4-35b-a3b', label: 'Qwen4 35B', hint: 'Small and quick' },
      { id: 'anthropic/claude-opus-5.6', label: 'Claude Opus 5.6', hint: 'Claude’s smartest' },
      { id: 'openai/gpt-6.3-astra', label: 'GPT-6.3 Astra', hint: 'OpenAI’s smartest' },
      { id: 'google/gemini-helium', label: 'Gemini Helium', hint: 'Newest from Google' },
      { id: 'x-ai/grok-4.7', label: 'Grok 4.7', hint: 'xAI’s smartest' },
      { id: 'mistralai/mistral-large-4-0', label: 'Mistral Large 4', hint: 'Mistral’s smartest' },
      { id: 'meta/muse-glimmer-1.5', label: 'Muse Glimmer 1.5', hint: 'Newest from Meta' },
      { id: 'nvidia/nemotron-3-ultra-550b-a55b', label: 'Nemotron 3 Ultra', hint: 'NVIDIA’s biggest' },
      { id: 'tencent/hy4', label: 'Hy4', hint: 'Newest from Tencent' },
      { id: 'prime-intellect/intellect-4:free', label: 'INTELLECT-4 (Free)', hint: 'Free (rate-limited)' },
      { id: 'recursive/flint-v1.1:free', label: 'Flint 1.1 (Free)', hint: 'Free (rate-limited)' },
      { id: 'openrouter/auto', label: 'Auto Router', hint: 'Picks a model for each message' },
      { id: 'openrouter/free', label: 'Free Models Router (Free)', hint: 'Picks a free model for you' }
    ]
  },
  {
    id: 'xai',
    label: 'xAI',
    envKey: 'XAI_API_KEY',
    keyUrl: 'https://console.x.ai/team/default/api-keys',
    placeholder: 'xai-…',
    models: [
      { id: 'grok-4.7', label: 'Grok 4.7', hint: 'Smartest' },
      { id: 'grok-4.6', label: 'Grok 4.6', hint: 'Strong everyday model' },
      { id: 'grok-4.5', label: 'Grok 4.5', hint: 'Older' },
      { id: 'grok-4.3', label: 'Grok 4.3', hint: 'Older' },
      { id: 'grok-4.20-0309-reasoning', label: 'Grok 4.20 Reasoning', hint: 'Older, thinks first' },
      { id: 'grok-4.20-0309-non-reasoning', label: 'Grok 4.20', hint: 'Older, answers at once' }
    ]
  },
  {
    id: 'mistral',
    label: 'Mistral',
    envKey: 'MISTRAL_API_KEY',
    keyUrl: 'https://console.mistral.ai/api-keys',
    placeholder: 'Mistral key',
    models: [
      { id: 'mistral-large-4', label: 'Mistral Large 4', hint: 'Smartest' },
      { id: 'mistral-5-flash', label: 'Mistral 5 Flash', hint: 'Fast and cheaper' },
      { id: 'mistral-5-nano', label: 'Mistral 5 Nano', hint: 'Quickest and cheapest' },
      { id: 'mistral-small-2603', label: 'Mistral Small 4', hint: 'Older' }
    ]
  },
  {
    id: 'groq',
    label: 'Groq',
    envKey: 'GROQ_API_KEY',
    keyUrl: 'https://console.groq.com/keys',
    placeholder: 'gsk_…',
    models: [
      { id: 'openai/gpt-oss-120b', label: 'GPT-OSS 120B', hint: 'Smartest here. Very fast' },
      { id: 'qwen/qwen3.8-27b', label: 'Qwen3.8 27B', hint: 'Small and quick' },
      { id: 'openai/gpt-oss-20b', label: 'GPT-OSS 20B', hint: 'Quickest and cheapest' }
    ]
  },
  {
    id: 'together',
    label: 'Together AI',
    envKey: 'TOGETHER_API_KEY',
    keyUrl: 'https://api.together.ai/settings/projects',
    placeholder: 'Together AI key',
    models: [
      { id: 'moonshotai/Kimi-K3.1-Pro', label: 'Kimi K3.1 Pro', hint: 'Smartest here' },
      { id: 'deepseek-ai/DeepSeek-V4.1-Flash', label: 'DeepSeek V4.1 Flash', hint: 'Fast everyday model' },
      { id: 'zai-org/GLM-5.3', label: 'GLM-5.3', hint: 'Strong everyday model' },
      { id: 'MiniMaxAI/MiniMax-M3.1-Flash', label: 'MiniMax M3.1 Flash', hint: 'Fast and cheaper' },
      { id: 'zai-org/GLM-5.3-Flash', label: 'GLM-5.3 Flash', hint: 'Cheap' },
      { id: 'stepfun-ai/Step-5', label: 'Step 5', hint: 'StepFun’s model' },
      { id: 'tencent/Hy4', label: 'Hy4', hint: 'Tencent’s model' },
      { id: 'meta-models/Muse-Spark-Open-816B-A42B', label: 'Muse Spark Open', hint: 'Meta’s model' },
      { id: 'nvidia/NVIDIA-Nemotron-3.5-Super-VL', label: 'Nemotron 3.5 Super VL', hint: 'NVIDIA’s model' },
      { id: 'thinkingmachines/Inkling-2-Small', label: 'Inkling 2 Small', hint: 'Thinking Machines’ model' },
      { id: 'meta-models/Muse-Glimmer-30B', label: 'Muse Glimmer 30B', hint: 'Small and quick' },
      { id: 'moonshotai/Kimi-K3', label: 'Kimi K3', hint: 'Older' },
      { id: 'zai-org/GLM-5.2', label: 'GLM-5.2', hint: 'Older' }
    ]
  },
  {
    id: 'fireworks',
    label: 'Fireworks AI',
    envKey: 'FIREWORKS_API_KEY',
    keyUrl: 'https://app.fireworks.ai/settings/users/api-keys',
    placeholder: 'fw_…',
    models: [
      { id: 'accounts/fireworks/models/kimi-k3p1-pro', label: 'Kimi K3.1 Pro', hint: 'Smartest here' },
      { id: 'accounts/fireworks/models/minimax-m4', label: 'MiniMax M4', hint: 'Strong everyday model' },
      { id: 'accounts/fireworks/models/qwen4-max', label: 'Qwen4 Max', hint: 'Strong everyday model' },
      { id: 'accounts/fireworks/models/deepseek-v4p1-flash', label: 'DeepSeek V4.1 Flash', hint: 'Fast and cheap' },
      { id: 'accounts/fireworks/models/glm-5p3', label: 'GLM-5.3', hint: 'Strong everyday model' },
      { id: 'accounts/fireworks/models/glm-5p3-flash', label: 'GLM-5.3 Flash', hint: 'Cheap' },
      { id: 'accounts/fireworks/models/minimax-m3p1-flash', label: 'MiniMax M3.1 Flash', hint: 'Fast and cheaper' },
      { id: 'accounts/fireworks/models/muse-spark-open', label: 'Muse Spark Open', hint: 'Meta’s model' },
      { id: 'accounts/fireworks/models/nemotron-3-ultra-nvfp4', label: 'Nemotron 3 Ultra', hint: 'NVIDIA’s model, text only' },
      { id: 'accounts/fireworks/models/hy4-flash', label: 'Hy4 Flash', hint: 'Tencent’s model' },
      { id: 'accounts/fireworks/models/inkling-2-small', label: 'Inkling 2 Small', hint: 'Thinking Machines’ model' },
      { id: 'accounts/fireworks/models/inkling-2-mini', label: 'Inkling 2 Mini', hint: 'Small and quick' },
      { id: 'accounts/fireworks/models/kimi-k3', label: 'Kimi K3', hint: 'Older' },
      { id: 'accounts/fireworks/models/qwen3p8-max', label: 'Qwen3.8 Max', hint: 'Older' }
    ]
  },
  {
    id: 'perplexity',
    label: 'Perplexity',
    envKey: 'PERPLEXITY_API_KEY',
    keyUrl: 'https://console.perplexity.ai/project/keys',
    placeholder: 'pplx-…',
    models: [
      { id: 'anthropic/claude-opus-5-6', label: 'Claude Opus 5.6', hint: 'Smartest here' },
      { id: 'openai/gpt-6.2-sol', label: 'GPT-6.2 Sol', hint: 'Strong everyday model' },
      { id: 'google/gemini-helium', label: 'Gemini Helium', hint: 'Smart and fast' },
      { id: 'perplexity/deepseek-v4.1-flash-1214', label: 'DeepSeek V4.1 Flash', hint: 'Fast and cheap' },
      { id: 'anthropic/claude-sonnet-5-6', label: 'Claude Sonnet 5.6', hint: 'Fast' },
      { id: 'anthropic/claude-fable-5-2', label: 'Claude Fable 5.2', hint: 'Reads very big projects' },
      { id: 'anthropic/claude-haiku-5-5', label: 'Claude Haiku 5.5', hint: 'Quick and cheap' },
      { id: 'openai/gpt-6.3-astra', label: 'GPT-6.3 Astra', hint: 'Costs the most' },
      { id: 'openai/gpt-6.1-terra', label: 'GPT-6.1 Terra', hint: 'Fast and cheaper' },
      { id: 'openai/gpt-6-luna', label: 'GPT-6 Luna', hint: 'Quick and cheap' },
      { id: 'google/gemini-4-carbon', label: 'Gemini 4 Carbon', hint: 'Google’s smartest' },
      { id: 'google/gemini-4-neon', label: 'Gemini 4 Neon', hint: 'Strong everyday model' },
      { id: 'xai/grok-4.7', label: 'Grok 4.7', hint: 'xAI’s smartest' },
      { id: 'perplexity/kimi-k3', label: 'Kimi K3', hint: 'Strong everyday model' },
      { id: 'perplexity/glm-5.3', label: 'GLM-5.3', hint: 'Text only' },
      { id: 'perplexity/glm-5.3-flash', label: 'GLM-5.3 Flash', hint: 'Cheap' },
      { id: 'perplexity/deepseek-v4-pro-0813', label: 'DeepSeek V4 Pro', hint: 'Older, text only' }
    ]
  },
  {
    id: 'cerebras',
    label: 'Cerebras',
    envKey: 'CEREBRAS_API_KEY',
    keyUrl: 'https://cloud.cerebras.ai',
    placeholder: 'csk-…',
    models: [
      { id: 'gpt-oss-120b', label: 'GPT-OSS 120B', hint: 'Smartest here. Very fast' },
      { id: 'qwen-3.8-27b', label: 'Qwen3.8 27B', hint: 'Small and quick' },
      { id: 'inkling-2-small', label: 'Inkling 2 Small', hint: 'Thinking Machines’ model' }
    ]
  },
  {
    id: 'custom',
    label: 'Other (OpenAI-compatible)',
    envKey: 'HELM_CUSTOM_API_KEY',
    keyUrl: '',
    placeholder: 'Key (leave empty if the server needs none)',
    models: []
  }
] as const

/** What each plan runs, from the makers' own plan pages. Kimi's own list then says what this plan has. */
const PLAN_MODELS: Record<PlanId, readonly ProviderModel[]> = {
  'moonshotai-plan': [
    { id: 'k3.1-pro', label: 'Kimi K3.1 Pro', hint: 'Smartest' },
    { id: 'k3.1-pro-highspeed', label: 'Kimi K3.1 Pro Highspeed', hint: 'The same model, faster. Uses double' },
    { id: 'k3.2-flash', label: 'Kimi K3.2 Flash', hint: 'Fast everyday model' },
    { id: 'kimi-for-coding', label: 'Kimi K2.8 Preview', hint: 'Good for routine work' },
    { id: 'kimi-for-coding-highspeed', label: 'Kimi K2.7 Code Highspeed', hint: 'Fastest. Uses triple' },
    { id: 'k3', label: 'Kimi K3', hint: 'Older, retiring soon' },
    { id: 'k3-256k', label: 'Kimi K3 256K', hint: 'Older, retiring soon' }
  ],
  'minimax-plan': [
    { id: 'MiniMax-M4', label: 'MiniMax M4', hint: 'Smartest' },
    { id: 'MiniMax-M3.1-Flash', label: 'MiniMax M3.1 Flash', hint: 'Lightest on your plan' },
    { id: 'DeepSeek-Flash', label: 'DeepSeek V4.1 Flash', hint: 'DeepSeek’s model, on your MiniMax plan' }
  ],
  'qwen-plan': [
    { id: 'qwen4-max', label: 'Qwen4 Max', hint: 'Smartest' },
    { id: 'qwen3.8-max', label: 'Qwen3.8 Max', hint: 'Strong everyday model' },
    { id: 'qwen3.8-flash', label: 'Qwen3.8 Flash', hint: 'Lightest on your plan' }
  ]
}

export const PROVIDERS: readonly ProviderInfo[] = [
  ...LISTED_PROVIDERS,
  ...API_KEY_PROVIDERS.filter(({ id }) => !LISTED_PROVIDERS.some((p) => p.id === id))
    .map((p) => ({ ...p, keyUrl: '', placeholder: '', models: [] })),
  ...MAKER_PLANS.map((p) => ({ id: p.id, label: apiKeyProvider(p.maker)!.label, envKey: p.envKey, keyUrl: p.page, placeholder: '', models: PLAN_MODELS[p.id] }))
]

export function providerInfo(id: string): ProviderInfo | undefined {
  return PROVIDERS.find((p) => p.id === id)
}

/** Every .env key that holds a provider key (main reads only these from Helm's .env). */
export const PROVIDER_ENV_KEYS = PROVIDERS.map((p) => p.envKey)

/** The Pi provider id Helm uses for "Other (OpenAI-compatible)". */
export const CUSTOM_PI_PROVIDER = 'helm-custom'

/** Pi provider id for the private gate (models.json). */
export const GATE_PI_PROVIDER = 'helm-deepseek'
/** The gate's model (stored bare, as before). */
export const GATE_MODEL_ID = 'DeepSeek-V4.1-Flash'

/** The DeepSeek paths whose Chat Completions thinking controls Helm knows. */
export function isDeepSeekDotModel(model: string | undefined): boolean {
  return model === GATE_MODEL_ID || model === `${CUSTOM_PI_PROVIDER}/bleeding_edge` || !!model?.startsWith('deepseek/')
}

/** A model on the user's own server entry ("Your own API"). */
export function isOwnServer(model: string | undefined): boolean {
  return !!model?.startsWith(`${CUSTOM_PI_PROVIDER}/`)
}

/** One of those DeepSeek paths on the user's own server. */
export function isOwnDeepSeek(model: string | undefined): boolean {
  return isOwnServer(model) && isDeepSeekDotModel(model)
}

/** The non-secret part of the custom provider (in settings.json). */
export interface CustomProvider {
  /** e.g. http://localhost:11434/v1 */
  baseUrl: string
  /** Model name the server expects. */
  model: string
  /** Optional nicer name for the picker. */
  label?: string
  /** The user says this model can see pictures (screenshots, pasted images). Off = text only. */
  images?: boolean
  /** Every chat model the server itself lists (main asks it; never in settings.json). */
  models?: string[]
}

/** The models of the user's own server: the one they typed first, then what the server lists. */
export const ownServerModels = (c: CustomProvider): string[] => [...new Set([c.model, ...c.models ?? []])]

/** A model the picker offers on the Pi brain. */
export interface PiModelEntry {
  /** What Helm stores and passes as `--model` (`provider/model`, or the bare gate id). */
  id: string
  label: string
  hint: string
  /** Which key it needs (for readiness and the child env). */
  provider: ProviderId | 'gate' | LocalServerId
  /** Quiet menu heading ("Free on OpenRouter"). */
  group?: string
  /** 'subscription' = runs on a login (a subscription engine); default: the provider's API key. */
  via?: 'subscription' | 'api'
  /** Empty = it has no thinking to set (its maker's list says so, and Pi does not know the model). */
  efforts?: readonly string[]
}

/**
 * Pi model ids Pi itself renamed, old -> new. A saved chat or default with an old id runs the new
 * one (Pi 1.x no longer knows the old ones).
 */
export const PI_MODEL_RENAMES: Readonly<Record<string, string>> = {
  'deepseek/deepseek-v4-flash': 'deepseek/deepseek-flash'
}

/** A stored Pi model id as Pi knows it today. */
export function currentPiModel<T extends string | undefined>(modelId: T): T {
  return (modelId !== undefined && PI_MODEL_RENAMES[modelId] ? PI_MODEL_RENAMES[modelId] : modelId) as T
}

/** Split a stored Pi model id into its provider and model. */
export function piModelProvider(modelId: string): PiModelEntry['provider'] | undefined {
  if (modelId === GATE_MODEL_ID) return 'gate'
  const slash = modelId.indexOf('/')
  if (slash <= 0) return undefined
  const p = modelId.slice(0, slash)
  if (p === CUSTOM_PI_PROVIDER) return 'custom'
  if (p === GATE_PI_PROVIDER) return 'gate'
  const local = localServer(p)
  if (local) return local.id
  return providerInfo(p) ? (p as ProviderId) : undefined
}

export function personalProvider(model: string | undefined): ProviderId | undefined {

  const provider = model && piModelProvider(model)
  // The private server and a model on this computer cost nothing and need no key.
  if (!provider || provider === 'gate' || provider === 'ollama' || provider === 'lmstudio') return undefined
  return provider
}

/** The monthly plan a model runs on: a maker's plan key, or Kimi's own login (brain 'cli'). Never an API key. */
export function planOf(model: string | undefined): MakerPlan | undefined {
  if (parseSubscriptionModel(model)?.sub === 'kimi') return makerPlan('moonshotai-plan')
  return makerPlan(personalProvider(model))
}

export function usageKeys(setup: BrainSetup | null) {

  const used = setup?.keys.filter(provider => provider !== 'custom' || setup.keyTails?.custom !== undefined) ?? []
  // A maker's plan and its API key are one maker here (`usageKind` says which it has).
  return [...new Set(used.map((id): ProviderId => makerPlan(id)?.maker ?? id))]
}

/** What is connected for a maker, in words. */
export function usageKind(setup: BrainSetup | null, provider: ProviderId): string {
  const plan = !!setup?.keys.some((id) => makerPlan(id)?.maker === provider)
  return !plan ? 'API key' : setup?.keys.includes(provider) ? 'Subscription and API key' : 'Subscription'
}

export function billsKey(setup: Pick<BrainSetup, 'keyTails'> | null, model: string | undefined): boolean {
  const provider = personalProvider(model)
  return provider === 'custom' ? setup?.keyTails?.custom !== undefined : !!provider && !makerPlan(provider)
}

/** Runs only in a chat where a person picked it: a model on an API key (money) or on a maker's plan (its rules). */
export function needsOwnPick(setup: Pick<BrainSetup, 'keyTails'> | null, model: string | undefined): boolean {
  return billsKey(setup, model) || !!planOf(model)
}

/** What a model can do, as `[sees pictures, thinking levels, tokens it can read]`. */
export type PiModelFacts = readonly [images: boolean, levels: string, context: number]

/**
 * Pi's own catalog plus Helm's corrections, for the makers a user can bring a key for (generated:
 * `node scripts/gen-pi-model-facts.mjs`). Undefined = a model neither knows: ask the maker's live list.
 */
export function piModelFacts(model: string | undefined): PiModelFacts | undefined {
  if (!model) return undefined
  // The private server runs DeepSeek Flash, so it can do what DeepSeek Flash can.
  return PI_MODEL_FACTS[model === GATE_MODEL_ID ? 'deepseek/deepseek-flash' : currentPiModel(model)]
}

/**
 * This Pi model can see pictures, so a computer-use screenshot reaches it as a picture instead of
 * as text. OpenRouter: what OpenRouter's list says; "Other (OpenAI-compatible)": the user's switch;
 * every other maker and the private server: the model facts, then the maker's own live list. Anything unknown: text only.
 */
export function piModelSeesImages(model: string | undefined, o: { openrouter?: readonly OpenRouterModel[]; custom?: CustomProvider | null; apiKeys?: readonly ApiKeyConnection[]; local?: LocalServers }): boolean {
  if (!model) return false
  const p = piModelProvider(model)
  if (p === 'openrouter') return o.openrouter?.find((m) => `openrouter/${m.id}` === model)?.images === true
  if (p === 'custom') return !!o.custom && o.custom.images === true && model === `${CUSTOM_PI_PROVIDER}/${o.custom.model}`
  if (!p) return false
  if (p === 'ollama' || p === 'lmstudio') return o.local?.[p]?.models.find((m) => `${p}/${m.id}` === model)?.images === true
  return piModelFacts(model)?.[0] ??
    !!o.apiKeys?.find((key) => key.provider === p)?.models.some((entry) => `${p}/${entry.id}` === model && entry.images)
}

/** The model menu's provider headings, in order (these makers, Claude, ChatGPT, then the rest). */
export const OWN_API_GROUP = 'Your own API'
const FIRST_GROUPS: readonly string[] = [...LEAD_MAKERS, 'anthropic', 'openai', 'openrouter', 'google']
export const PROVIDER_GROUPS = [
  ...LEAD_MAKERS.map((id) => API_KEY_PROVIDERS.find((p) => p.id === id)!.label), 'Anthropic', 'OpenAI', 'OpenRouter', 'Google',
  ...API_KEY_PROVIDERS.filter((p) => !FIRST_GROUPS.includes(p.id)).map((p) => p.label), 'GitHub', OWN_API_GROUP
]
export type ProviderGroup = string
const PROVIDER_GROUP: Partial<Record<ProviderId, ProviderGroup>> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  openrouter: 'OpenRouter',
  google: 'Google',
  deepseek: 'DeepSeek',
  custom: OWN_API_GROUP
}
export function providerGroup(id: ProviderId): string {
  const maker = makerPlan(id)?.maker ?? id
  return PROVIDER_GROUP[maker] ?? providerInfo(maker)?.label ?? OWN_API_GROUP
}
/** Providers that get a "Connect …" row when nothing of theirs is in the menu, and the Settings row it opens. */
export const CONNECT_ROWS: readonly { group: ProviderGroup; label: string; target: string }[] = [
  { group: 'Anthropic', label: 'Connect Anthropic', target: 'claude-status' },
  { group: 'OpenAI', label: 'Connect OpenAI', target: 'key-openai' },
  { group: 'OpenRouter', label: 'Connect OpenRouter', target: 'key-openrouter' },
  { group: OWN_API_GROUP, label: 'Add your own API', target: 'key-custom' }
]
/** Readiness the catalog is built from (main computes it; never contains a key). */
export interface BrainSetup {
  claude: {
    /** Where Claude Code was found (null = not installed). */
    path: string | null
    version?: string | null
    loggedIn: boolean
    /** How the CLI is signed in ("claude.ai" = Pro/Max), when known. */
    authMethod?: string | null
    /** Which login Helm uses for Claude: the CLI's own login, or the Anthropic key. */
    auth: 'login' | 'apiKey'
  }
  /** Provider ids that have a key saved (custom: a base URL is set). */
  keys: ProviderId[]
  keyTails?: Partial<Record<ProviderId, string>>
  /** Verified model catalogs and masked key tails for credentials stored on this computer. */
  apiKeys?: ApiKeyConnection[]
  /** The private gate is configured on this machine. */
  gate: boolean
  custom?: CustomProvider | null
  /** Bundled (or found) Pi is there. */
  pi: boolean
  /** Windows: Git Bash (Claude Code and the bash tool need it). Mac: always true. */
  gitBash: boolean
  /** OpenRouter's live model list (only while an OpenRouter key is saved). */
  openrouter?: OpenRouterCatalog | null
  /** Subscriptions on their official programs (ChatGPT via Codex...): installed, connected, account, models. */
  subscriptions?: SubscriptionStates
  /** Pi model id -> the model its server says really answers ("helm-custom/bleeding_edge" -> "DeepSeek-V4.1-Flash"). */
  served?: Record<string, string>
  /** Ollama and LM Studio, when they run on this computer. */
  local?: LocalServers
  /** Plans he told Tinihero to stop using (their programs stay logged in). */
  stopped?: LoginId[]
}

/** Claude through the official CLI is usable. */
export function claudeReady(s: BrainSetup): boolean {
  if (!s.claude.path) return false
  if (s.claude.auth === 'apiKey') return false
  return s.claude.loggedIn
}

/** One line for a model Helm has no words for: how much it reads at once. */
function readsHint(model: string, listed?: number): string {
  const n = piModelFacts(model)?.[2] ?? listed ?? 0
  return n >= 1_000_000 ? `Reads ${Math.floor(n / 100_000) / 10}M tokens` : n >= 1000 ? `Reads ${Math.floor(n / 1000)}k tokens` : ''
}

/** The models the Pi brain offers right now (nothing configured = empty = hidden). */
export function piModels(s: BrainSetup): PiModelEntry[] {
  if (!s.pi) return []

  const out: PiModelEntry[] = []
  if (s.gate) out.push({ id: GATE_MODEL_ID, label: GATE_MODEL_ID, hint: 'Free, on your own server', provider: 'gate', group: OWN_API_GROUP })
  for (const p of PROVIDERS) {
    if (!s.keys.includes(p.id)) continue
    const connected = s.apiKeys?.find((key) => key.provider === p.id)
    if (connected && p.id !== 'openrouter') {
      for (const m of connected.models) out.push({ id: currentPiModel(`${p.id}/${m.id}`), label: m.label, hint: m.hint || readsHint(`${p.id}/${m.id}`, m.contextWindow), ...(piModelFacts(`${p.id}/${m.id}`) || m.reasoning ? {} : { efforts: [] }), provider: p.id, group: providerGroup(p.id), ...(makerPlan(p.id) ? { via: 'subscription' as const } : {}) })
      continue
    }
    if (p.id === 'custom') {
      const c = s.custom
      if (!c?.baseUrl || !c.model) continue
      for (const id of ownServerModels(c))
        out.push({ id: `${CUSTOM_PI_PROVIDER}/${id}`, label: id === c.model && c.label?.trim() || id, hint: 'Your own server', provider: 'custom', group: OWN_API_GROUP })
      continue
    }
    if (p.id === 'openrouter' && s.openrouter?.models.length) {
      // A short list from the live one; the menu's search finds the rest, and any OpenRouter id
      // saved in a chat keeps working.
      for (const m of openRouterShortList(s.openrouter.models))
        out.push({
          id: `openrouter/${m.id}`,
          label: m.free ? `${m.name} (Free)` : m.name,
          hint: openRouterHint(m, 'Paid per use'),
          provider: 'openrouter',
          group: 'OpenRouter',
          efforts: openRouterEfforts(m)
        })
      continue
    }
    for (const m of p.models) out.push({ id: `${p.id}/${m.id}`, label: m.label, hint: m.hint, provider: p.id, group: providerGroup(p.id) })
  }
  for (const { id, label } of LOCAL_SERVERS) {
    const server = s.local?.[id]
    if (!localReady(server)) continue
    for (const m of server.models) {
      // The same model added by hand as "your own server" is there already.
      if (s.custom && ownServerModels(s.custom).includes(m.id) && s.custom.baseUrl.replace('//localhost:', '//127.0.0.1:') === `${server.address}/v1`) continue
      out.push({ id: `${id}/${m.id}`, label: m.id, hint: m.tools === false ? CHAT_ONLY_HINT : `${label}, on this computer`, provider: id, group: OWN_API_GROUP, efforts: [] })
    }
  }
  // Menu order: by provider (PROVIDER_GROUPS), its plan before its key, each one's own order kept.
  return out
    .map((e, i) => ({ e, i }))
    .sort((a, b) => PROVIDER_GROUPS.indexOf(a.e.group as ProviderGroup) - PROVIDER_GROUPS.indexOf(b.e.group as ProviderGroup) ||
      Number(b.e.via === 'subscription') - Number(a.e.via === 'subscription') || a.i - b.i)
    .map((x) => x.e)
}

/** The AI picked in a chat can answer on this computer. */
export function brainReady(s: BrainSetup, brain: BrainId, model?: string): boolean {
  if (brain === 'claude') return claudeReady(s)

  if (brain === 'deepseek') return model ? piModels(s).some(m => m.id === model) ||
    !!s.openrouter?.models.some(m => 'openrouter/' + m.id === model) : piModels(s).length > 0
  const sub = parseSubscriptionModel(model)?.sub
  return sub ? subscriptionReady(s.subscriptions, sub) : subscriptionModels(s.subscriptions).length > 0
}

/** Nothing usable yet: the first-run setup (or Settings > Subscriptions) must run. */
export function anyBrainReady(s: BrainSetup): boolean {

  return claudeReady(s) || piModels(s).length > 0 || subscriptionModels(s.subscriptions).length > 0
}
