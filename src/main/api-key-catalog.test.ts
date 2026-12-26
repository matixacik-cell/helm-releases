import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { detectApiKeyProvider } from '@shared/api-key-providers'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { ApiKeyStore, encryptedKeyStorage } from './api-key-store'
import { listKeyModels } from './api-key-catalog'
import { Brains } from './brains'
import { buildModelsJson } from './engines/pi/config'

const DEEPSEEK_KEY = 'sk-fake-deepseek-1a2b'

function fakeCrypto() {
  const key = randomBytes(32)
  const iv = randomBytes(16)
  return {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => {
      const cipher = createCipheriv('aes-256-ctr', key, iv)
      return Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
    },
    decryptString: (data: Buffer) => {
      const cipher = createDecipheriv('aes-256-ctr', key, iv)
      return Buffer.concat([cipher.update(data), cipher.final()]).toString('utf8')
    }
  }
}

describe('Paste an API key', () => {
  it('only recognizes distinct prefixes', () => {
    expect(detectApiKeyProvider(DEEPSEEK_KEY)).toBeUndefined()
    expect(detectApiKeyProvider('sk-fake-openai')).toBeUndefined()
    for (const [prefix, provider] of Object.entries({
      'sk-ant-': 'anthropic', 'sk-proj-': 'openai', 'sk-svcacct-': 'openai', AIza: 'google', 'xai-': 'xai',
      'sk-or-': 'openrouter', gsk_: 'groq', fw_: 'fireworks', 'pplx-': 'perplexity', 'csk-': 'cerebras'
    })) expect(detectApiKeyProvider(`${prefix}fake`)).toBe(provider)
  })

  it('queries only the chosen provider and never follows a redirect', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 302, headers: { location: 'https://other.invalid/models' } }))
    expect((await listKeyModels('deepseek', 'sk-proj-fake', { fetchImpl: request })).ok).toBe(false)
    expect(request).not.toHaveBeenCalled()
    expect((await listKeyModels('deepseek', DEEPSEEK_KEY, { fetchImpl: request })).ok).toBe(false)
    expect(request).toHaveBeenCalledExactlyOnceWith('https://api.deepseek.com/models', expect.objectContaining({
      headers: { accept: 'application/json', authorization: `Bearer ${DEEPSEEK_KEY}` }, redirect: 'error'
    }))
  })

  it('stores the verified key and model list together and preserves them after a rejected replacement', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'helm-paste-key-'))
    try {
      const envFile = join(dir, '.env')
      const vaultFile = join(dir, 'api-keys.enc')
      const crypto = fakeCrypto()
      writeFileSync(envFile, 'DEEPSEEK_API_KEY=sk-fake-legacy\n')
      const fetchImpl = vi.fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json({ data: [
          { id: 'deepseek-v4-pro' }, { id: 'deepseek-r1' }, { id: 'deepseek-v3.2' },
          { id: 'fake-image', output_modalities: ['image'] }, { id: DEEPSEEK_KEY },
          { id: 'fake-echo', name: DEEPSEEK_KEY }
        ] }))
        .mockResolvedValueOnce(new Response(null, { status: 401 }))
      const open = () => new Brains({ envFiles: () => [envFile], writeFile: envFile, settings: () => DEFAULT_SETTINGS,
        nodePath: '', env: {}, apiKeyStore: new ApiKeyStore(encryptedKeyStorage(vaultFile, crypto)), fetchImpl })
      const brains = open()
      expect(brains.key('deepseek')).toBe('sk-fake-legacy')
      expect((await brains.connectApiKey('deepseek', DEEPSEEK_KEY)).ok).toBe(true)
      expect(readFileSync(vaultFile).includes(DEEPSEEK_KEY)).toBe(false)
      expect(readFileSync(envFile, 'utf8')).not.toContain(DEEPSEEK_KEY)
      expect(open().key('deepseek')).toBe(DEEPSEEK_KEY)
      const views = open().apiKeyConnections()
      expect(views[0]).toMatchObject({ provider: 'deepseek', tail: '1a2b', models: [
        { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro' }, { id: 'deepseek-r1', label: 'DeepSeek R1' },
        { id: 'deepseek-v3.2', label: 'DeepSeek V3.2' }, { id: 'fake-echo', label: 'Fake Echo' }
      ] })
      expect(JSON.stringify(views)).not.toContain(DEEPSEEK_KEY)
      expect(await brains.connectApiKey('deepseek', 'sk-fake-rejected')).toEqual({ ok: false, detail: 'That key was rejected by DeepSeek.' })
      expect(open().key('deepseek')).toBe(DEEPSEEK_KEY)
      expect(fetchImpl).toHaveBeenCalledTimes(2)
      const models = buildModelsJson('', { gate: false, apiKeys: views }) as { providers: Record<string, { apiKey: string; models: { id: string }[] }> }
      expect(models.providers.deepseek).toMatchObject({ apiKey: '$DEEPSEEK_API_KEY', models: [
        { id: 'deepseek-r1' }, { id: 'deepseek-v3.2' }, { id: 'fake-echo' }
      ] })
      expect(JSON.stringify(models)).not.toContain(DEEPSEEK_KEY)
      await brains.removeApiKey('deepseek')
      expect(open().key('deepseek')).toBeUndefined()
      expect(open().apiKeyConnections()).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('drops what cannot chat from a list an older Tinihero saved', () => {
    const models = [{ id: 'zz-test/chat:batch', label: 'Chat (batch)', hint: '' }, { id: 'google/lyria-4', label: 'Lyria 4', hint: '' }, { id: 'zz-test/chat:free', label: 'Chat', hint: '' }]
    const store = new ApiKeyStore({ available: () => true, write: vi.fn(), read: () => ({
      custom: { key: 'ZZ-TEST-custom', baseUrl: 'http://127.0.0.1:9' }, openai: null,
      openrouter: { key: 'sk-or-ZZ-TEST', connection: { provider: 'openrouter', tail: 'TEST', models }, openrouter: models.map((m) => ({ id: m.id, name: m.label, free: true, context: 0 })) }
    }) })
    expect(store.connections()[0]!.models.map((m) => m.id)).toEqual(['zz-test/chat:free'])
    expect(store.get('openrouter')!.openrouter!.map((m) => m.id)).toEqual(['zz-test/chat:free'])
    expect(store.custom()?.key).toBe('ZZ-TEST-custom')
    expect(store.get('openai')).toBeNull()
  })

  const listed = async (provider: Parameters<typeof listKeyModels>[0], data: object[]) => {
    const result = await listKeyModels(provider, 'ZZ-TEST-key', { fetchImpl: async () => Response.json(provider === 'google' ? { models: data } : { data }) })
    return result.ok ? result.connection.models.map((m) => m.id) : result.detail
  }

  it('leaves out what is not a chat, cannot use tools or is gone, and nothing else', async () => {
    // As the makers\' own lists look: most say nothing but the name.
    expect(await listed('openai', ['gpt-6.2-sol', 'sora-2', 'gpt-image-3', 'gpt-realtime-2', 'gpt-audio', 'whisper-1', 'tts-1-hd', 'text-embedding-3-large', 'omni-moderation-latest', 'gpt-4o-search-preview',
      'o3-deep-research', 'gpt-5-chat-latest', 'davinci-002', 'gpt-5.6-cyber', 'gpt-zz-test'].map((id) => ({ id })))).toEqual(['gpt-6.2-sol', 'gpt-zz-test'])
    expect(await listed('mistral', [
      { id: 'mistral-large-4', name: 'mistral-large-4', type: 'base', capabilities: { completion_chat: true, function_calling: true, vision: true } },
      { id: 'mistral-ocr-3', type: 'base', capabilities: { completion_chat: false } }, { id: 'zz-no-tools', type: 'base', capabilities: { completion_chat: true, function_calling: false } },
      { id: 'zz-gone', type: 'base', deprecation: '2026-01-01T00:00:00Z' }, { id: 'zz-later', type: 'base', deprecation: '2999-01-01T00:00:00Z' }
    ])).toEqual(['mistral-large-4', 'zz-later'])
    expect(await listed('fireworks', [{ id: 'accounts/fireworks/models/zz-one', supports_chat: true, supports_tools: true }, { id: 'accounts/fireworks/models/zz-two', supports_chat: true, supports_tools: false }]))
      .toEqual(['accounts/fireworks/models/zz-one'])
    expect(await listed('groq', [{ id: 'openai/gpt-oss-120b', active: true }, { id: 'zz-off', active: false }, { id: 'openai/gpt-oss-safeguard-20b' }])).toEqual(['openai/gpt-oss-120b'])
    expect(await listed('xai', [{ id: 'grok-4.7' }, { id: 'grok-4.20-multi-agent-0309' }, { id: 'grok-imagine-video-2' }])).toEqual(['grok-4.7'])
    expect(await listed('google', [{ name: 'models/gemini-4-neon', displayName: 'Gemini 4 Neon', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-3.8-flash-image', supportedGenerationMethods: ['generateContent'] }, { name: 'models/zz-embed', supportedGenerationMethods: ['embedContent'] }])).toEqual(['gemini-4-neon'])
  })

  it('puts a model that came out since this version right after the best one, and dated copies last', async () => {
    expect(await listed('openai', [
      { id: 'gpt-6-luna', created: 100 }, { id: 'gpt-6.2-sol', created: 200 }, { id: 'gpt-6.3-astra-2026-12-11', created: 250 }, { id: 'zz-old', created: 50 }, { id: 'gpt-9', created: 300 }, { id: 'gpt-6.3-astra', created: 250 }
    ])).toEqual(['gpt-6.3-astra', 'gpt-9', 'gpt-6.2-sol', 'gpt-6-luna', 'zz-old', 'gpt-6.3-astra-2026-12-11'])
  })

  it('shows a maker\'s own name for a model, never an id in its place', async () => {
    const result = await listKeyModels('mistral', 'ZZ-TEST-key', { fetchImpl: async () => Response.json({ data: [{ id: 'zz-model-3', name: 'zz-model-latest' }, { id: 'zz-other', name: 'The ZZ Model' }] }) })
    expect(result.ok && result.connection.models.map((m) => m.label)).toEqual(['Zz Model 3', 'The ZZ Model'])
  })

  it('a new model of any maker shows up by itself at the next start; a plan keeps to what it includes', async () => {
    let saved: object = {}
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ data: [{ id: 'grok-4.7' }] }))
    const open = () => new Brains({ envFiles: () => [], writeFile: '', settings: () => DEFAULT_SETTINGS, nodePath: '', env: {}, fetchImpl,
      apiKeyStore: new ApiKeyStore({ available: () => true, read: () => saved, write: (data) => { saved = data } }) })
    const first = open()
    expect((await first.connectApiKey('xai', 'xai-ZZ-TEST')).ok).toBe(true)
    expect(await first.refreshModels()).toBe(false)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    fetchImpl.mockResolvedValueOnce(Response.json({ data: [{ id: 'grok-4.7' }, { id: 'grok-9' }] }))
    const second = open()
    expect(await second.refreshModels()).toBe(true)
    expect(second.apiKeyConnections()).toMatchObject([{ provider: 'xai', tail: 'TEST', models: [{ id: 'grok-4.7' }, { id: 'grok-9' }] }])
    expect(second.key('xai')).toBe('xai-ZZ-TEST')
    expect(await listed('minimax-plan', [{ id: 'MiniMax-M4' }, { id: 'MiniMax-M4-Highspeed' }])).toEqual(['MiniMax-M4'])
  })

  it('reads the saved OpenRouter key\'s list again once per start, and keeps the old one when that fails', async () => {
    const answer = (...ids: string[]) => Response.json({ data: ids.map((id) => ({ id, name: id, pricing: { prompt: '1', completion: '1' } })) })
    let saved: object = {}
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(answer('zz-test/one'))
    const open = () => new Brains({ envFiles: () => [], writeFile: '', settings: () => DEFAULT_SETTINGS, nodePath: '', env: {}, fetchImpl,
      apiKeyStore: new ApiKeyStore({ available: () => true, read: () => saved, write: (data) => { saved = data } }) })
    const ids = (b: Brains) => b.secureOpenRouterModels()?.map((m) => m.id)
    const first = open()
    expect((await first.connectApiKey('openrouter', 'sk-or-ZZ-TEST-1')).ok).toBe(true)
    // Just read: not again.
    expect(await first.refreshModels()).toBe(false)
    expect(fetchImpl).toHaveBeenCalledTimes(1)

    fetchImpl.mockResolvedValueOnce(answer('zz-test/one', 'zz-test/two'))
    const second = open()
    expect(await second.refreshModels()).toBe(true)
    expect(ids(second)).toEqual(['zz-test/one', 'zz-test/two'])
    expect(second.key('openrouter')).toBe('sk-or-ZZ-TEST-1')
    expect(await second.refreshModels()).toBe(false)
    expect(fetchImpl).toHaveBeenCalledTimes(2)

    fetchImpl.mockResolvedValueOnce(new Response(null, { status: 500 }))
    const third = open()
    expect(await third.refreshModels()).toBe(false)
    expect(ids(third)).toEqual(['zz-test/one', 'zz-test/two'])

    // Removed while OpenRouter answers: it stays removed.
    let release!: (r: Response) => void
    fetchImpl.mockReturnValueOnce(new Promise((r) => { release = r }))
    const fourth = open()
    const reading = fourth.refreshModels()
    await fourth.removeApiKey('openrouter')
    release(answer('zz-test/three'))
    expect(await reading).toBe(false)
    expect(fourth.key('openrouter')).toBeUndefined()
  })

  it('does no network or disk work when secure storage is unavailable', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    const write = vi.fn()
    const brains = new Brains({ envFiles: () => [], writeFile: '', settings: () => DEFAULT_SETTINGS, nodePath: '', env: {},
      apiKeyStore: new ApiKeyStore({ available: () => false, read: () => ({}), write }), fetchImpl })
    const result = await brains.connectApiKey('deepseek', DEEPSEEK_KEY)
    expect(result.ok).toBe(false)
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
  })
})
