import { readFileSync } from 'node:fs'
import { getSupportedThinkingLevels } from '@earendil-works/pi-ai'
import { getBuiltinModels } from '@earendil-works/pi-ai/providers/all'
import { expect, it } from 'vitest'
import { API_KEY_PROVIDERS } from '@shared/api-key-providers'
import { effortsFor } from '@shared/models'
import { PROVIDERS, piModelFacts } from '@shared/providers'
import { buildModelsJson } from './config'
import { PI_CATALOG_ADDITIONS, PI_PLAN_MODELS, PI_PROVIDER_SETTINGS } from './catalog-additions'
// @ts-expect-error plain .mjs script without types
import { OUT, renderFacts } from '../../../../scripts/gen-pi-model-facts.mjs'

it('is current (node scripts/gen-pi-model-facts.mjs)', () => {
  expect(readFileSync(OUT, 'utf8')).toBe(renderFacts({ API_KEY_PROVIDERS, PI_CATALOG_ADDITIONS, PI_PLAN_MODELS, PI_PROVIDER_SETTINGS, getBuiltinModels }))
})

it('offers exactly the levels the bundled Pi runs a model at, corrections included; a single one is nothing to choose', () => {
  for (const provider of ['deepseek', 'moonshotai', 'zai', 'anthropic', 'openai', 'google', 'xai', 'together'] as const) {
    for (const m of getBuiltinModels(provider)) {
      const fix = PI_PROVIDER_SETTINGS[provider]?.modelOverrides?.[m.id]
      const levels = getSupportedThinkingLevels({ ...m, thinkingLevelMap: { ...m.thinkingLevelMap, ...fix?.thinkingLevelMap } } as typeof m)
      expect(effortsFor('deepseek', `${provider}/${m.id}`).map((e) => e.id), m.id).toEqual(levels.length > 1 ? levels : [])
    }
  }
})

it('a correction names a model Pi has, and reaches Pi', () => {
  const written = (buildModelsJson('', { gate: false }) as { providers: Record<string, { modelOverrides?: object }> }).providers
  for (const [provider, { modelOverrides }] of Object.entries(PI_PROVIDER_SETTINGS)) {
    if (!modelOverrides || provider.endsWith('-plan')) continue
    const ids = getBuiltinModels(provider as 'zai').map((m) => m.id as string)
    for (const id of Object.keys(modelOverrides)) expect(ids, `${provider}/${id}`).toContain(id)
    expect(written[provider]?.modelOverrides).toEqual(modelOverrides)
  }
})

it('knows every model Tinihero lists for a maker', () => {
  for (const p of PROVIDERS) {
    if (p.id === 'openrouter') continue
    for (const m of p.models) expect(piModelFacts(`${p.id}/${m.id}`), `${p.id}/${m.id}`).toBeDefined()
  }
})
