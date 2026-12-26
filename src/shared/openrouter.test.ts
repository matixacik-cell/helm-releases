import { describe, expect, it } from 'vitest'
import { OPENROUTER_PAID_CAP, openRouterEfforts, openRouterShortList, parseOpenRouterModels } from './openrouter'
import { piModels, providerInfo, type BrainSetup } from './providers'
import { MODELS, applyBrainSetup, effortsFor, piThinkingLevel } from './models'

const answer = {
  data: [
    { id: 'openai/gpt-5.5', name: 'OpenAI: GPT-5.5', pricing: { prompt: '0.000005', completion: '0.00002' }, context_length: 400000, created: 300 },
    { id: 'meta/llama-free:free', name: 'Meta: Llama (free)', pricing: { prompt: '0', completion: '0' }, context_length: 131072, created: 100 },
    { id: 'acme/zero-price', name: 'Acme Zero', pricing: { prompt: '0', completion: '0' }, created: 50 },
    { id: 'newer/paid', name: 'Newer Paid', pricing: { prompt: '0.000001', completion: '0.000001' }, created: 900 },
    { id: 'img/maker', name: 'Image maker', pricing: { prompt: '0' , completion: '0' }, architecture: { output_modalities: ['image'] } },
    { id: 'bad id with spaces', name: 'x' },
    { id: 'meta/llama-free:free', name: 'duplicate' }
  ]
}

const setup = (over: Partial<BrainSetup> = {}): BrainSetup => ({
  claude: { path: '/x/claude', loggedIn: true, auth: 'login' },
  keys: ['openrouter'],
  gate: false,
  pi: true,
  gitBash: true,
  ...over
})

describe('OpenRouter model list', () => {
  it('free models first (marked), paid after newest first; image makers, bad ids and duplicates left out', () => {
    const list = parseOpenRouterModels(answer)
    expect(list.map((m) => m.id)).toEqual(['acme/zero-price', 'meta/llama-free:free', 'newer/paid', 'openai/gpt-5.5'])
    expect(list.map((m) => m.free)).toEqual([true, true, false, false])
    expect(list[1]).toEqual({ id: 'meta/llama-free:free', name: 'Meta: Llama', free: true, context: 131072, created: 100 })
  })

  it('offers the effort levels OpenRouter lists for a model, Off only where it can stop thinking, none where there is nothing to pick', () => {
    const model = (id: string, reasoning?: object, params = ['tools', 'reasoning']) => ({ id: `zz/${id}`, pricing: { prompt: '1', completion: '1' }, supported_parameters: params, ...(reasoning ? { reasoning } : {}) })
    const list = parseOpenRouterModels({ data: [
      model('some', { mandatory: false, supported_efforts: ['max', 'high', 'low', 'none'] }),
      model('must', { mandatory: true, supported_efforts: ['high', 'medium', 'low'] }),
      model('any', { mandatory: false, supported_efforts: null }),
      model('switch', { mandatory: false }), model('always', { mandatory: true }), model('router'), model('plain', undefined, ['tools'])
    ] })
    const efforts = (id: string) => openRouterEfforts(list.find((m) => m.id === `zz/${id}`)!)
    expect(efforts('some')).toEqual(['off', 'low', 'high', 'max'])
    expect(efforts('must')).toEqual(['low', 'medium', 'high'])
    expect(efforts('any')).toEqual(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
    expect(efforts('switch')).toEqual(['off', 'high'])
    expect(efforts('router')).toEqual(['minimal', 'low', 'medium', 'high'])
    expect([efforts('always'), efforts('plain')]).toEqual([[], []])
    // The picker gets the same.
    applyBrainSetup(setup({ openrouter: { models: list } }))
    expect(effortsFor('deepseek', 'openrouter/zz/some').map((e) => e.label)).toEqual(['Off', 'Low', 'High', 'Max'])
    expect(effortsFor('deepseek', 'openrouter/zz/plain')).toEqual([])
    expect(piThinkingLevel('medium', 'openrouter/zz/some')).toBe('high')
  })

  it('leaves out song makers, which return lyrics as text and bill per song; a talking model stays', () => {
    const audio = (id: string, pricing: object) => ({ id, name: id, pricing, architecture: { output_modalities: ['text', 'audio'] } })
    const list = parseOpenRouterModels({ data: [
      audio('google/lyria-4', { prompt: '0', completion: '0', request: '0.1' }),
      audio('acme/song-maker', { prompt: '0', completion: '0', request: '0.04' }),
      { id: 'google/lyria-3-clip-preview', name: 'Lyria 3 Clip Preview', pricing: { prompt: '0', completion: '0' } },
      audio('openai/gpt-audio', { prompt: '0.0000025', completion: '0.00001' })
    ] })
    expect(list.map((m) => m.id)).toEqual(['openai/gpt-audio'])
  })

  it('a price per request or per picture is not free, whatever the price per word says', () => {
    const zero = { prompt: '0', completion: '0' }
    const list = parseOpenRouterModels({ data: [
      { id: 'zz/per-request', pricing: { ...zero, request: '0.02' } }, { id: 'zz/per-picture', pricing: { ...zero, image: '0.01' } },
      { id: 'zz/zero', pricing: { ...zero, request: '0', web_search: '0.01' } }, { id: 'openrouter/auto', pricing: { prompt: '-1', completion: '-1' } }
    ] })
    expect(list.filter((m) => m.free).map((m) => m.id)).toEqual(['zz/zero'])
  })

  it('leaves out the batch-only copies, which cannot chat; private and "latest" ones stay', () => {
    const ids = ['deepseek/zz-1', 'deepseek/zz-1:batch', 'deepseek/zz-1:tee', '~deepseek/zz-latest']
    expect(parseOpenRouterModels({ data: ids.map((id) => ({ id, pricing: { prompt: '1', completion: '1' } })) }).map((m) => m.id))
      .toEqual(['deepseek/zz-1', 'deepseek/zz-1:tee', '~deepseek/zz-latest'])
  })

  it('caps the paid ones', () => {
    const data = Array.from({ length: OPENROUTER_PAID_CAP + 50 }, (_, i) => ({ id: `p/m${i}`, name: `M${i}`, pricing: { prompt: '1', completion: '1' }, created: i }))
    expect(parseOpenRouterModels({ data }).length).toBe(OPENROUTER_PAID_CAP)
  })

  it('a garbage answer is an error, not an empty list', () => {
    expect(() => parseOpenRouterModels({ nope: 1 })).toThrow()
  })

  it('a saved key lists a short part of the live models in the picker, free ones marked', () => {
    const models = parseOpenRouterModels(answer)
    const entries = piModels(setup({ openrouter: { models } }))
    expect(entries.map((e) => [e.id, e.label])).toEqual([['openrouter/openai/gpt-5.5', 'OpenAI: GPT-5.5'], ['openrouter/meta/llama-free:free', 'Meta: Llama (Free)']])
    expect(entries.every((e) => e.group === 'OpenRouter' && e.provider === 'openrouter')).toBe(true)
    applyBrainSetup(setup({ openrouter: { models } }))
    expect(MODELS.deepseek.models[1]).toMatchObject({ id: 'openrouter/meta/llama-free:free', group: 'OpenRouter' })
    // The live list REPLACES the built-in short list: none of its ids is shown.
    const builtIn = providerInfo('openrouter')!.models.map((m) => `openrouter/${m.id}`)
    for (const id of builtIn) expect(entries.map((e) => e.id)).not.toContain(id)
  })

  it('no key = no OpenRouter models; a list that did not load falls back to the short built-in list', () => {
    expect(piModels(setup({ keys: [], openrouter: null }))).toEqual([])
    const fallback = piModels(setup({ openrouter: { models: [], error: 'offline' } }))
    expect(fallback.map((e) => e.id)).toContain('openrouter/openai/gpt-6.3-astra')
    expect(fallback.every((e) => e.group === 'OpenRouter')).toBe(true)
  })
})

describe('the short list', () => {
  const short = (rows: [id: string, created: number, tools?: boolean][]) => openRouterShortList(parseOpenRouterModels({
    data: rows.map(([id, created, tools = true]) => ({ id, name: id, created, supported_parameters: tools ? ['tools'] : [], pricing: id.endsWith('free') ? { prompt: '0', completion: '0' } : { prompt: '1', completion: '1' } }))
  })).map((m) => m.id)

  it('per lead maker its newest full model, then a newer small one; the other big makers\' newest; free ones; routers last', () => {
    expect(short([
      ['anthropic/claude-zz', 999], ['openai/gpt-zz', 999], ['openrouter/free', 5], ['openrouter/auto', 5], ['openrouter/fusion', 900],
      ['qwen/qwen9-35b-a3b', 90], ['qwen/qwen9-max', 80], ['minimax/minimax-m9', 70], ['z-ai/glm-9', 60], ['z-ai/glm-9-air', 50],
      ['anthropic/claude-haiku-zz', 1000], ['x-ai/grok-9', 30], ['x-ai/grok-8', 20], ['zz-nobody/big-one', 999],
      ['aa/one:free', 10], ['bb/two:free', 40], ['cc/three:free', 30], ['dd/four:free', 20], ['ee/five-mini:free', 99], ['ff/six:free', 99, false],
      ['moonshotai/kimi-k9', 50], ['deepseek/deepseek-v9-flash-1214', 95], ['deepseek/deepseek-v9-pro', 40], ['deepseek/deepseek-v8', 30]
    ])).toEqual([
      'deepseek/deepseek-v9-pro', 'deepseek/deepseek-v9-flash-1214', 'moonshotai/kimi-k9', 'z-ai/glm-9', 'minimax/minimax-m9',
      'qwen/qwen9-max', 'qwen/qwen9-35b-a3b', 'anthropic/claude-zz', 'openai/gpt-zz', 'x-ai/grok-9',
      'bb/two:free', 'cc/three:free', 'dd/four:free', 'openrouter/auto', 'openrouter/free'
    ])
  })

  it('takes the free copy along, and skips copies, "latest" names and models without tools', () => {
    expect(short([['z-ai/glm-9', 60], ['z-ai/glm-9:free', 60], ['z-ai/glm-9:tee', 60], ['~z-ai/glm-latest', 99], ['z-ai/glm-9.1', 70, false]]))
      .toEqual(['z-ai/glm-9', 'z-ai/glm-9:free'])
    // Out for free only, at first: still the newest.
    expect(short([['z-ai/glm-9', 60], ['z-ai/glm-10:free', 80]])).toEqual(['z-ai/glm-10:free'])
  })

  it('small or special by name or size; a big size and an active-part size are not', () => {
    for (const id of ['glm-9v', 'glm-9-flashx-legal', 'qwen9-27b', 'qwen9-vl-235b-a22b', 'kimi-k9-code', 'glm-9-prime'])
      expect(short([[`z-ai/${id}`, 90], ['z-ai/glm-8', 10]]), id).toEqual(['z-ai/glm-8', `z-ai/${id}`])
    for (const id of ['qwen9-397b-a17b', 'qwen9-2.4t-a95b', 'minimax-m9']) expect(short([[`z-ai/${id}`, 90], ['z-ai/glm-8', 10]]), id).toEqual([`z-ai/${id}`])
  })

  it('works on a list an older Tinihero saved without dates (paid ones stand newest first)', () => {
    const old = ['z-ai/glm-8:free', 'z-ai/glm-9', 'z-ai/glm-8'].map((id) => ({ id, name: id, free: id.endsWith('free'), context: 0 }))
    expect(openRouterShortList(old).map((m) => m.id)).toEqual(['z-ai/glm-9', 'z-ai/glm-8:free'])
  })
})

describe('what a model can do, from OpenRouter\'s own data', () => {
  it('tools, thinking and the longest reply; a model with no parameter list is assumed able', async () => {
    const { parseOpenRouterModels: parse, isChatOnlyModel, openRouterHint, CHAT_ONLY_HINT } = await import('./openrouter')
    const list = parse({
      data: [
        { id: 'a/think:free', name: 'Think', pricing: { prompt: '0', completion: '0' }, supported_parameters: ['tools', 'reasoning'], top_provider: { max_completion_tokens: 65536 } },
        { id: 'a/chat', name: 'Chat', pricing: { prompt: '1', completion: '1' }, supported_parameters: ['temperature'] },
        { id: 'a/old', name: 'Old', pricing: { prompt: '1', completion: '1' } }
      ]
    })
    expect(list.find((m) => m.id === 'a/think:free')).toMatchObject({ tools: true, reasoning: true, maxOutput: 65536 })
    expect(list.find((m) => m.id === 'a/chat')).toMatchObject({ tools: false, reasoning: false })
    expect(list.find((m) => m.id === 'a/old')!.tools).toBeUndefined()
    expect(isChatOnlyModel('openrouter/a/chat', list)).toBe(true)
    expect(isChatOnlyModel('openrouter/a/old', list)).toBe(false)
    expect(isChatOnlyModel('openai/gpt', list)).toBe(false)
    expect(openRouterHint(list.find((m) => m.id === 'a/chat')!, 'Paid')).toBe(CHAT_ONLY_HINT)
  })
})

describe('pictures, from OpenRouter\'s own data', () => {
  it('image in input_modalities = sees pictures; text only or not given = no', async () => {
    const { parseOpenRouterModels: parse } = await import('./openrouter')
    const { piModelSeesImages } = await import('./providers')
    const list = parse({
      data: [
        { id: 'anthropic/claude-opus-5.5', name: 'Claude Opus 5.5', pricing: { prompt: '1', completion: '1' }, architecture: { input_modalities: ['text', 'image', 'file'], output_modalities: ['text'] } },
        { id: 'a/text', name: 'Text', pricing: { prompt: '1', completion: '1' }, architecture: { input_modalities: ['text'], output_modalities: ['text'] } },
        { id: 'a/old', name: 'Old', pricing: { prompt: '1', completion: '1' } }
      ]
    })
    expect(list.find((m) => m.id === 'anthropic/claude-opus-5.5')!.images).toBe(true)
    expect(list.find((m) => m.id === 'a/text')!.images).toBeUndefined()
    expect(list.find((m) => m.id === 'a/old')!.images).toBeUndefined()
    // Which Pi models get computer-use screenshots as pictures.
    expect(piModelSeesImages('openrouter/anthropic/claude-opus-5.5', { openrouter: list })).toBe(true)
    expect(piModelSeesImages('openrouter/a/text', { openrouter: list })).toBe(false)
    expect(piModelSeesImages('openrouter/not/listed', { openrouter: list })).toBe(false)
    expect(piModelSeesImages('openai/gpt-6.2-sol', {})).toBe(true)
    expect(piModelSeesImages('google/gemini-4-neon', {})).toBe(true)
    // Listed before the newest replaced them: saved chats keep their pictures.
    expect(piModelSeesImages('openai/gpt-6.1-sol', {})).toBe(true)
    expect(piModelSeesImages('google/gemini-3.8-flash', {})).toBe(true)
    expect(piModelSeesImages('openai/some-unlisted', {})).toBe(false)
    // From the model facts (Pi's catalog and Helm's corrections), never a list by hand.
    for (const m of ['deepseek/deepseek-flash', 'moonshotai/kimi-k3.1-pro', 'minimax/MiniMax-M4', 'zai/glm-5.4', 'qwen/qwen4-max']) expect(piModelSeesImages(m, {}), m).toBe(true)
    for (const m of ['deepseek/deepseek-v4-pro', 'zai/glm-5.3', 'zai/glm-zz-test']) expect(piModelSeesImages(m, {}), m).toBe(false)
    // A model Helm does not know: what its maker's own list says.
    expect(piModelSeesImages('zai/glm-zz-test', { apiKeys: [{ provider: 'zai', tail: '', models: [{ id: 'glm-zz-test', label: '', hint: '', images: true }] }] })).toBe(true)
    // The private server runs DeepSeek Flash.
    expect(piModelSeesImages('DeepSeek-V4.1-Flash', {})).toBe(true)
    expect(piModelSeesImages(undefined, {})).toBe(false)
    const custom = { baseUrl: 'http://localhost:1234/v1', model: 'qwen-vl' }
    expect(piModelSeesImages('helm-custom/qwen-vl', { custom })).toBe(false)
    expect(piModelSeesImages('helm-custom/qwen-vl', { custom: { ...custom, images: true } })).toBe(true)
    expect(piModelSeesImages('helm-custom/other', { custom: { ...custom, images: true } })).toBe(false)
  })
})
