import { getBuiltinModels, type BuiltinProvider } from '@earendil-works/pi-ai/providers/all'
import { apiKeyProvider, makerPlan, type ApiKeyConnection } from '@shared/api-key-providers'
import { keyBaseUrl, usesMessagesFormat } from '../../api-key-catalog'
import { PI_CATALOG_ADDITIONS, PI_PLAN_MODELS, PI_PROVIDER_SETTINGS } from './catalog-additions'

/** Keep Pi's own settings for known models. Only fill the gaps in the installed catalog. */
export function discoveredProviders(connections: readonly ApiKeyConnection[], fixtureBase?: string) {
  return Object.fromEntries(connections.filter(({ provider }) => provider !== 'openrouter').flatMap(({ provider, region, models }) => {
    const plan = makerPlan(provider)
    const info = plan ?? apiKeyProvider(provider)!
    // Pi adds `/v1/messages` itself in Anthropic's format.
    const address = fixtureBase ?? (usesMessagesFormat(provider) ? keyBaseUrl(provider, region).replace(/\/v1$/, '') : keyBaseUrl(provider, region))
    const settings = plan ? { ...PI_PROVIDER_SETTINGS[provider], baseUrl: address } : PI_PROVIDER_SETTINGS[provider]
    // The maker's list says how much a model reads on this very plan (Kimi: a quarter on the smallest one).
    const additions = plan
      ? PI_PLAN_MODELS[plan.id].map((model) => ({ ...model, contextWindow: Math.min(model.contextWindow, models.find((m) => m.id === model.id)?.contextWindow ?? Infinity) }))
      : PI_CATALOG_ADDITIONS[apiKeyProvider(provider)!.id] ?? []
    const known = new Set([...(plan ? [] : getBuiltinModels(provider as BuiltinProvider)), ...additions].map((model) => model.id))
    const api = usesMessagesFormat(provider) ? 'anthropic-messages' : provider === 'google' ? 'google-generative-ai' :
      provider === 'openai' || provider === 'xai' ? 'openai-responses' : 'openai-completions'
    const newModels = models.filter(({ id }) => !known.has(id)).map(({ id, label, reasoning, images, contextWindow, maxTokens }) => ({
      id,
      name: label,
      api,
      baseUrl: address,
      ...(reasoning ? { reasoning: true } : {}),
      ...(images ? { input: ['text', 'image'] } : {}),
      ...(contextWindow ? { contextWindow } : {}),
      ...(maxTokens ? { maxTokens } : {})
    }))
    if (!newModels.length && !settings && !fixtureBase) return []
    return [[provider, { ...settings, ...(fixtureBase ? { baseUrl: fixtureBase } : {}), apiKey: `$${info.envKey}`, models: [...additions, ...newModels] }]]
  }))
}
