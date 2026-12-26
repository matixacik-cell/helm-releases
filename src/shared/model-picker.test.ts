import { afterEach, describe, expect, it } from 'vitest'
import { BRAIN_READY, applyBrainSetup, defaultChoice, effortsFor, normalizeChoice, parseEffort, pickerLabel } from './models'
import { PICKER_PROVIDERS, connectRows, connectedRow, isMenuMaker, pickerProviderOf, pickerTabs } from './model-picker'
import { providerInfo, type BrainSetup } from './providers'
import { LEAD_MAKERS } from './api-key-providers'

const base = (over: Partial<BrainSetup> = {}): BrainSetup => ({
  claude: { path: '/usr/local/bin/claude', loggedIn: true, authMethod: 'claude.ai', auth: 'login' },
  keys: [],
  gate: false,
  custom: null,
  pi: true,
  gitBash: true,
  ...over
})

function tabs(setup: BrainSetup) {
  applyBrainSetup(setup)
  const brains = (['claude', 'deepseek', 'cli'] as const).filter((b) => BRAIN_READY[b])
  return Object.fromEntries(pickerTabs(setup, brains).map((t) => [t.provider.id, t]))
}

afterEach(() => applyBrainSetup(base({ gate: true })))

describe('model picker catalog (one tab per provider logo)', () => {
  it('logos in the user order: the five makers, then Claude and ChatGPT, then the rest', () => {
    expect(PICKER_PROVIDERS.filter((p) => !p.onlyWhenConnected).map((p) => p.label)).toEqual(['DeepSeek', 'Kimi', 'MiniMax', 'GLM', 'Qwen', 'Anthropic', 'ChatGPT', 'Gemini', 'OpenRouter', 'Your own API'])
    // + GitHub Copilot's logo, only once that subscription is connected (Settings > Subscriptions).
    expect(PICKER_PROVIDERS.filter((p) => p.onlyWhenConnected).map((p) => p.label)).toEqual(['GitHub Copilot'])
  })

  it('Anthropic on the Claude login: current and older Claude models, tagged Subscription', () => {
    const t = tabs(base()).anthropic!
    expect(t.connected).toBe(true)
    expect(t.subscription).toBe('signed-in')
    expect(t.rows.filter((r) => !r.model.older).map((r) => r.model.short)).toEqual(['Fable 5.2', 'Opus 5.6', 'Sonnet 5.6', 'Haiku 5.5'])
    expect(t.rows.every((r) => r.via === 'subscription' && r.brain === 'claude')).toBe(true)
  })

  it('Anthropic on an API key: the same models, tagged API', () => {
    const t = tabs(base({ claude: { path: '/c', loggedIn: false, auth: 'apiKey' }, keys: ['anthropic'] })).anthropic!
    expect(t.rows.every((r) => r.via === 'api')).toBe(true)
  })

  it('keeps the complete ChatGPT catalog and model-specific efforts while waiting for Codex', () => {
    const rows = tabs(base({ subscriptions: { chatgpt: { installed: true, connected: true } } })).openai!.rows
    expect(defaultChoice('cli')).toEqual({ model: 'chatgpt/gpt-6.2-astra', effort: 'medium' })
    expect(rows.every((r) => r.via === 'subscription' && r.brain === 'cli' && r.model.group === 'OpenAI')).toBe(true)
    expect(rows.filter((r) => !r.model.older).map((r) => r.model.label)).toEqual(['GPT-6.3 Astra', 'GPT-6.2 Sol', 'GPT-6.1 Terra', 'GPT-6 Luna'])
    const luna = ['low', 'medium', 'high', 'xhigh', 'max']
    const standard = [...luna, 'ultra']
    expect(rows.map(({ model }) => [model.id, model.label, effortsFor('cli', model.id).map((e) => e.id)])).toEqual([
      ['chatgpt/gpt-6.3-astra', 'GPT-6.3 Astra', [...standard, 'persistent']],
      ['chatgpt/gpt-6.2-sol', 'GPT-6.2 Sol', standard],
      ['chatgpt/gpt-6.1-terra', 'GPT-6.1 Terra', standard],
      ['chatgpt/gpt-6-luna', 'GPT-6 Luna', luna],
      ['chatgpt/gpt-6.2-astra', 'GPT-6.2 Astra', standard],
      ['chatgpt/gpt-6.1-sol', 'GPT-6.1 Sol', standard],
      ['chatgpt/gpt-6-astra', 'GPT-6 Astra', standard],
      ['chatgpt/gpt-6-sol', 'GPT-6 Sol', standard],
      ['chatgpt/gpt-5.6-sol', 'GPT-5.6 Sol', standard],
      ['chatgpt/gpt-5.6-terra', 'GPT-5.6 Terra', standard],
      ['chatgpt/gpt-5.6-luna', 'GPT-5.6 Luna', luna],
      ['chatgpt/gpt-5.5', 'GPT-5.5', luna.slice(0, 4)]
    ])
    expect(pickerLabel('cli', { model: rows[0]!.model.id, effort: 'persistent' })).toBe('GPT-6.3 Astra · Persistent')
    expect(normalizeChoice('cli', { model: 'chatgpt/gpt-6-luna', effort: 'ultra' }).effort).toBe('medium')
    expect(parseEffort('cli', 'persistent', 'chatgpt/gpt-6.2-astra')).toBeUndefined()
  })

  it('uses the entire live list and its exact levels, including changes to known models', () => {
    const models = ['gpt-6.3-astra', 'b', 'c', 'd', 'e'].map((id) => ({ id, label: id, hint: '', efforts: ['low', 'high'] }))
    const rows = tabs(base({ subscriptions: { chatgpt: { installed: true, connected: true, models } } })).openai!.rows
    expect(rows.map((r) => r.model.id)).toEqual(models.map((m) => `chatgpt/${m.id}`))
    expect(defaultChoice('cli').model).toBe('chatgpt/gpt-6.3-astra')
    expect(effortsFor('cli', 'chatgpt/gpt-6.3-astra').map((e) => e.id)).toEqual(['low', 'high'])
    expect(normalizeChoice('cli', { model: 'chatgpt/gpt-6.3-astra', effort: 'persistent' }).effort).toBe('low')
  })

  it('ChatGPT and Gemini with no key: not connected, greyed newest models, Log in with subscription ready', () => {
    const all = tabs(base())
    for (const id of ['openai', 'google'] as const) {
      const t = all[id]!
      expect(t.connected).toBe(false)
      expect(t.rows).toEqual([])
      expect(t.subscription).toBe('available')
      expect(t.preview.length).toBeGreaterThan(1)
    }
    expect(all.google!.preview.slice(0, 4).map((m) => m.label)).toEqual(['Gemini Helium', 'Gemini 4 Carbon', 'Gemini 4 Neon', 'Gemini 4 Hydrogen'])
    expect(all.openai!.preview[0]!.id).toBe('openai/gpt-6.3-astra')
  })

  it('a saved key connects the provider: Pi models tagged API (Gemini through Pi google/...)', () => {
    const all = tabs(base({ keys: ['openai', 'google'] }))
    expect(all.openai!.connected).toBe(true)
    expect(all.google!.rows.map((r) => r.model.id)).toEqual(providerInfo('google')!.models.map((m) => `google/${m.id}`))
    expect(all.google!.rows.every((r) => r.via === 'api' && r.brain === 'deepseek')).toBe(true)
    expect(all.google!.keySaved).toBe(true)
  })

  it('subscriptions plug in through setup.subscriptions: signed in, models on the right logo, Copilot only once connected', () => {
    expect(tabs(base({ subscriptions: { chatgpt: { installed: false, connected: false } } })).openai!.subscription).toBe('available')
    expect(tabs(base()).github).toBeUndefined()
    const setup = base({
      subscriptions: {
        chatgpt: { installed: true, connected: true, models: [{ id: 'gpt-6-astra', label: 'GPT-6 Astra', hint: 'Smartest' }] },
        gemini: { installed: true, connected: true },
        copilot: { installed: true, connected: true, models: [{ id: 'claude-sonnet-5.5', label: 'Claude Sonnet 5.5', hint: 'Fast' }] }
      }
    })
    applyBrainSetup(setup)
    const all = tabs(setup)
    expect(all.openai!.subscription).toBe('signed-in')
    expect(all.openai!.connected).toBe(true)
    expect(all.openai!.rows.map((r) => [r.brain, r.model.id, r.via])).toEqual([['cli', 'chatgpt/gpt-6-astra', 'subscription']])
    expect(all.google!.rows.map((r) => r.model.id)).toEqual(['gemini/gemini-4-carbon', 'gemini/gemini-4-hydrogen', 'gemini/gemini-4-neon'])
    expect(all.github!.rows.map((r) => r.model.id)).toEqual(['copilot/claude-sonnet-5.5'])
    expect(pickerProviderOf('cli', 'gemini/gemini-3.8-flash')).toBe('google')
    expect(pickerProviderOf('cli', 'copilot/x')).toBe('github')
    expect(pickerProviderOf('cli', 'chatgpt/gpt-6-astra')).toBe('openai')
  })

  it('OpenRouter: free models first; no subscription button', () => {
    const t = tabs(
      base({
        keys: ['openrouter'],
        openrouter: {
          models: [
            { id: 'a/free-one:free', name: 'A: Free One', free: true, context: 1000 },
            { id: 'b/paid', name: 'B: Paid', free: false, context: 1000 }
          ]
        }
      })
    ).openrouter!
    expect(t.subscription).toBe('none')
    expect(t.rows.map((r) => r.model.label)).toEqual(['A: Free One (Free)', 'B: Paid'])
  })

  it('a pasted key for each maker: its own models on its own logo, billed to the key', () => {
    const makers = { deepseek: 'deepseek-v4-pro', moonshotai: 'kimi-k3.1-pro', minimax: 'MiniMax-M4', zai: 'glm-5.4', qwen: 'qwen4-max' } as const
    const apiKeys = Object.entries(makers).map(([provider, id]) => ({ provider: provider as keyof typeof makers, tail: '7878', models: [{ id, label: id, hint: '' }] }))
    const setup = base({ keys: apiKeys.map((k) => k.provider), apiKeys, subscriptions: { chatgpt: { installed: true, connected: true } } })
    const all = tabs(setup)
    for (const [provider, id] of Object.entries(makers)) {
      expect(all[provider]!.rows.map((r) => [r.model.id, r.via])).toEqual([[`${provider}/${id}`, 'api']])
      expect(pickerProviderOf('deepseek', `${provider}/${id}`)).toBe(provider)
    }
    // Claude and ChatGPT come next and keep every model they had.
    const connected = pickerTabs(setup, ['claude', 'deepseek', 'cli']).filter((t) => t.connected).map((t) => t.provider.id)
    expect(connected).toEqual([...Object.keys(makers), 'anthropic', 'openai'])
    expect(all.anthropic!.rows).toEqual(tabs(base()).anthropic!.rows)
    expect(all.openai!.rows).toHaveLength(12)
  })

  it('a maker without a key shows its newest models greyed; only Kimi also has a login', () => {
    for (const id of LEAD_MAKERS) {
      const t = tabs(base())[id]!
      expect([t.connected, t.subscription, t.rows]).toEqual([false, id === 'moonshotai' ? 'available' : 'none', []])
      expect(t.preview.length).toBeGreaterThan(1)
    }
  })

  it('Your own API: the custom server and the private gate; DeepSeek keys sit under DeepSeek', () => {
    const all = tabs(base({ gate: true, keys: ['deepseek', 'custom'], custom: { baseUrl: 'http://localhost:1234/v1', model: 'qwen' } }))
    expect(all.deepseek!.rows.map((r) => r.model.id)).toEqual(['deepseek/deepseek-flash', 'deepseek/deepseek-v4-pro'])
    const t = all.custom!
    expect(t.connected).toBe(true)
    expect(t.rows.map((r) => r.model.id)).toEqual(['DeepSeek-V4.1-Flash', 'helm-custom/qwen'])
    expect(t.subscription).toBe('none')
  })

  it('Claude not signed in: Anthropic is not connected even when it is the chat brain', () => {
    const setup = base({ claude: { path: '/c', loggedIn: false, auth: 'login' } })
    applyBrainSetup(setup)
    const t = pickerTabs(setup, ['claude', 'deepseek']).find((x) => x.provider.id === 'anthropic')!
    expect(t.connected).toBe(false)
    expect(t.subscription).toBe('available')
    expect(t.preview.map((m) => m.short)).toEqual(['Fable 5.2', 'Opus 5.6', 'Sonnet 5.6', 'Haiku 5.5'])
  })

  it('opens on the provider of the chat model', () => {
    expect(pickerProviderOf('claude', 'opus')).toBe('anthropic')
    expect(pickerProviderOf('deepseek', 'openai/gpt-6.1-sol')).toBe('openai')
    expect(pickerProviderOf('deepseek', 'google/gemini-3.8-flash')).toBe('google')
    expect(pickerProviderOf('deepseek', 'openrouter/x/y:free')).toBe('openrouter')
    expect(pickerProviderOf('deepseek', 'DeepSeek-V4.1-Flash')).toBe('custom')
    expect(pickerProviderOf('deepseek', 'helm-custom/qwen')).toBe('custom')
    expect(pickerProviderOf('deepseek', 'deepseek/deepseek-v4-pro')).toBe('deepseek')
  })
})

describe('the makers the menu always lists', () => {
  const none = base({ claude: { path: null, loggedIn: false, auth: 'login' } })

  it('are the five, Claude, ChatGPT, then Gemini, Grok, Mistral and Groq; each shows its models with nothing connected', () => {
    const lists = Object.values(tabs(none)).map((t) => [t.provider.label, connectRows(t)] as const).filter(([, rows]) => rows.length)
    const menu = Object.values(tabs(none)).filter((t) => isMenuMaker(t.provider)).map((t) => t.provider.label)
    expect(menu).toEqual(['DeepSeek', 'Kimi', 'MiniMax', 'GLM', 'Qwen', 'Anthropic', 'ChatGPT', 'Gemini', 'Grok', 'Mistral', 'Groq'])
    expect(lists.map(([label]) => label).filter((label) => !menu.includes(label))).toEqual(['OpenRouter', 'Together AI', 'Fireworks AI', 'Perplexity', 'Cerebras'])
    const by = Object.fromEntries(lists)
    expect(by.GLM!.slice(0, 4).map((r) => r.model.label)).toEqual(['GLM-5.4', 'GLM-5.3', 'GLM-5.3 FlashX', 'GLM-5.3 Flash'])
    expect(by.Anthropic!.slice(0, 4).map((r) => r.model.label)).toEqual(['Claude Fable 5.2', 'Claude Opus 5.6', 'Claude Sonnet 5.6', 'Claude Haiku 5.5'])
    expect(by.ChatGPT!.slice(0, 4).map((r) => r.model.id)).toEqual(['chatgpt/gpt-6.3-astra', 'chatgpt/gpt-6.2-sol', 'chatgpt/gpt-6.1-terra', 'chatgpt/gpt-6-luna'])
    // What the plan and a key both run is one row; a model only a key gives is there too, and one only the plan runs says so.
    for (const [label, rows] of lists) expect(new Set(rows.map((r) => r.model.label.toLowerCase().replace(/^(kimi|claude) /, ''))).size, label).toBe(rows.length)
    expect(by.ChatGPT!.filter((r) => r.via === 'api').map((r) => r.model.id)).toContain('openai/gpt-5.4')
    expect(lists.flatMap(([, rows]) => rows).filter((r) => r.planOnly).map((r) => r.model.label)).toEqual(['Kimi K3.2 Flash'])
    expect(lists.flatMap(([, rows]) => rows).every((r) => r.connect)).toBe(true)
  })

  it('a connected maker has no row to connect', () => {
    const t = tabs(base({ keys: ['deepseek'] }))
    expect(connectRows(t.deepseek!)).toEqual([])
    expect(connectRows(t.anthropic!)).toEqual([])
    expect(connectRows(t.custom!)).toEqual([])
  })

  it('finds the clicked model again under the name a key gives it, or says it is not there', () => {
    const before = tabs(none)
    const opus = connectRows(before.anthropic!).find((r) => r.model.id === 'opus')!
    const astra = connectRows(before.openai!)[0]!
    const after = tabs({ ...none, keys: ['anthropic', 'openai'], apiKeys: [
      { provider: 'anthropic', tail: 'TEST', models: [{ id: 'claude-opus-5-6', label: 'Claude Opus 5.6', hint: '' }] },
      { provider: 'openai', tail: 'TEST', models: [{ id: 'gpt-6-luna', label: 'GPT-6 Luna', hint: '' }] }
    ] })
    expect(connectedRow(after.anthropic!, opus)).toMatchObject({ brain: 'deepseek', model: { id: 'anthropic/claude-opus-5-6' } })
    expect(connectedRow(after.openai!, astra)).toBeUndefined()
    expect(connectedRow(tabs(base()).anthropic!, opus)).toMatchObject({ brain: 'claude', model: { id: 'opus' } })
  })
})
