import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OPENROUTER_CACHE_MS, OPENROUTER_CACHE_VERSION, OpenRouterModels } from './openrouter-models'
import { buildModelsJson } from './engines/pi/config'

const list = { data: [{ id: 'meta/llama:free', name: 'Llama (free)', pricing: { prompt: '0', completion: '0' }, context_length: 8000 }] }

function fakeFetch(answers: (() => Response)[]) {
  const calls: { url: string; headers: unknown }[] = []
  const impl = (async (url: string, init?: RequestInit) => {
    calls.push({ url, headers: init?.headers })
    const next = answers.shift()
    if (!next) throw new Error('offline')
    return next()
  }) as unknown as typeof fetch
  return { impl, calls }
}

describe('OpenRouterModels', () => {
  it('fetches the public list once without a key, caches it (file 0600), refetches after 6 hours', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'helm-or-'))
    let now = 1_000
    const f = fakeFetch([() => Response.json(list), () => Response.json(list)])
    const or = new OpenRouterModels({ cacheFile: join(dir, 'c.json'), env: { HELM_OPENROUTER_URL: 'http://127.0.0.1:9/api/v1/' }, fetchImpl: f.impl, now: () => now })
    expect((await or.get()).models.map((m) => m.id)).toEqual(['meta/llama:free'])
    expect(f.calls[0]!.url).toBe('http://127.0.0.1:9/api/v1/models')
    expect(f.calls[0]!.headers).toBeUndefined()
    await or.get()
    expect(f.calls.length).toBe(1)
    expect(statSync(join(dir, 'c.json')).mode & 0o777).toBe(0o600)
    expect(JSON.parse(readFileSync(join(dir, 'c.json'), 'utf8')).models.length).toBe(1)
    now += OPENROUTER_CACHE_MS + 1
    await or.get()
    expect(f.calls.length).toBe(2)
  })

  it('no network: one plain line, and the last list is kept', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'helm-or-'))
    let now = 1_000
    const f = fakeFetch([() => Response.json(list)])
    const or = new OpenRouterModels({ cacheFile: join(dir, 'c.json'), env: {}, fetchImpl: f.impl, now: () => now })
    await or.get()
    now += OPENROUTER_CACHE_MS + 1
    const r = await or.get()
    expect(r.error).toMatch(/^Can't reach OpenRouter/)
    expect(r.models.length).toBe(1)
    const bad = new OpenRouterModels({ cacheFile: join(dir, 'd.json'), env: {}, fetchImpl: fakeFetch([() => new Response('x', { status: 500 })]).impl })
    expect((await bad.get()).error).toMatch(/error \(500\)/)
  })
})

describe('Pi models.json for OpenRouter', () => {
  it('adds the live models to Pi built-in openrouter provider, with no key inside', () => {
    const j = buildModelsJson('', { gate: false, openrouter: { baseUrl: 'http://127.0.0.1:5/v1', models: [{ id: 'meta/llama:free', name: 'Llama', free: true, context: 8000 }] } }) as {
      providers: Record<string, { baseUrl?: string; apiKey?: string; models: { id: string; contextWindow: number }[] }>
    }
    expect(j.providers.openrouter!.baseUrl).toBe('http://127.0.0.1:5/v1')
    expect(j.providers.openrouter!.apiKey).toBeUndefined()
    expect(j.providers.openrouter!.models[0]).toMatchObject({ id: 'meta/llama:free', contextWindow: 8000 })
    expect((buildModelsJson('', { gate: false, openrouter: null }) as { providers: Record<string, unknown> }).providers.openrouter).toBeUndefined()
  })

  // The real app, no test address (HELM_OPENROUTER_URL unset): Pi knows OpenRouter's Claude models with the
  // Anthropic-format address (https://openrouter.ai/api) and kept it for Helm's OpenAI-format entry: 404.
  it('without a test address every live model names OpenRouter\'s OpenAI-format address itself', () => {
    const models = [
      { id: 'anthropic/claude-opus-5.5', name: 'Claude Opus 5.5', free: false, context: 1000000, images: true, reasoning: true, maxOutput: 128000 },
      { id: 'meta/llama:free', name: 'Llama', free: true, context: 8000 }
    ]
    const j = buildModelsJson('', { gate: false, openrouter: { models } }) as {
      providers: Record<string, { baseUrl?: string; models: { id: string; api: string; baseUrl: string; input: string[]; maxTokens: number }[] }>
    }
    const p = j.providers.openrouter!
    // Pi's own entries (the ones not in the list) keep their own addresses.
    expect(p.baseUrl).toBeUndefined()
    for (const m of p.models) {
      expect(m.baseUrl).toBe('https://openrouter.ai/api/v1')
      expect(m.api).toBe('openai-completions')
    }
    const claude = p.models.find((m) => m.id === 'anthropic/claude-opus-5.5')!
    expect(claude.input).toEqual(['text', 'image'])
    // The reply cap stays small: a big one is a 402 on a small balance.
    expect(claude.maxTokens).toBe(16000)
    expect(p.models.find((m) => m.id === 'meta/llama:free')!.input).toEqual(['text'])
  })

  it('a test address moves the provider and every live model to it', () => {
    const j = buildModelsJson('', { gate: false, openrouter: { baseUrl: 'http://127.0.0.1:5/v1/', models: [{ id: 'a/b', name: 'B', free: true, context: 0 }] } }) as {
      providers: Record<string, { baseUrl?: string; models: { baseUrl: string }[] }>
    }
    expect(j.providers.openrouter!.baseUrl).toBe('http://127.0.0.1:5/v1')
    expect(j.providers.openrouter!.models[0]!.baseUrl).toBe('http://127.0.0.1:5/v1')
  })

  it('"Other (OpenAI-compatible)": pictures only when the user switched them on', () => {
    const custom = { baseUrl: 'http://localhost:1234/v1', model: 'qwen-vl' }
    const input = (c: typeof custom & { images?: boolean }) =>
      (buildModelsJson('', { gate: false, custom: c }) as { providers: Record<string, { models: { input: string[] }[] }> }).providers['helm-custom']!.models[0]!.input
    expect(input(custom)).toEqual(['text'])
    expect(input({ ...custom, images: true })).toEqual(['text', 'image'])
  })

  it('an older saved list (no pictures field) is used but fetched again at once', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'helm-or-'))
    const file = join(dir, 'c.json')
    writeFileSync(file, JSON.stringify({ at: 1_000, base: 'https://openrouter.ai/api/v1', models: [{ id: 'old/one', name: 'Old', free: true, context: 0 }] }))
    const f = fakeFetch([() => Response.json(list)])
    const or = new OpenRouterModels({ cacheFile: file, env: {}, fetchImpl: f.impl, now: () => 1_001 })
    expect(or.cached().map((m) => m.id)).toEqual(['old/one'])
    expect((await or.get()).models.map((m) => m.id)).toEqual(['meta/llama:free'])
    expect(f.calls.length).toBe(1)
    expect(JSON.parse(readFileSync(file, 'utf8')).v).toBe(OPENROUTER_CACHE_VERSION)
  })
})
