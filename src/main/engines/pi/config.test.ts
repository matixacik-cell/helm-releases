import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { STARTER_NOTE } from '@shared/starter-note'
import { buildModelsJson, buildPiArgs, buildPiEnv, buildSettingsJson, normalizeGateUrl } from './config'
import { PI_CATALOG_ADDITIONS } from './catalog-additions'
import { parseOpenRouterModels } from '@shared/openrouter'
import { PROVIDERS } from '@shared/providers'
import { buildPiSystemPrompt, readProjectClaudeMd } from './context'
import { friendlyPiError, makeScrubber, providerMessages } from './errors'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'helm-pi-cfg-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('config', () => {
  it('the Node stand-in goes LAST on PATH, so a real Node always wins', () => {
    const env = buildPiEnv({ source: { HOME: '/h', USER: 'u' }, agentDir: '/a', token: 't', chatId: 'c', nodeFallback: { binDir: '/app/skills-bin', nodePath: '/app/Helper' } })
    expect(env.PATH!.split(':').at(-1)).toBe('/app/skills-bin')
    expect(env.PATH!.split(':').indexOf('/opt/homebrew/bin')).toBeLessThan(env.PATH!.split(':').indexOf('/app/skills-bin'))
    expect(env.HELM_SKILLS_NODE).toBe('/app/Helper')
  })

  it('without the stand-in nothing changes', () => {
    const env = buildPiEnv({ source: { HOME: '/h', USER: 'u' }, agentDir: '/a', token: 't', chatId: 'c' })
    expect(env.HELM_SKILLS_NODE).toBeUndefined()
  })

  it('models.json matches the verified template (vision on, reasoning compat, env token + header)', () => {
    const m = buildModelsJson('http://gate:9000/v1/') as any
    const p = m.providers['helm-deepseek']
    expect(p).toMatchObject({
      baseUrl: 'http://gate:9000/v1',
      api: 'openai-completions',
      apiKey: '$DEEPSEEK_GATE_TOKEN',
      headers: { 'X-Session-Id': '$HELM_CHAT_ID' },
      compat: { supportsDeveloperRole: false, supportsReasoningEffort: true }
    })
    expect(p.models[0]).toMatchObject({ id: 'DeepSeek-V4.1-Flash', reasoning: true, input: ['text', 'image'], contextWindow: 1048576 })
  })

  it('every model the menu offers is one the bundled Pi can run (its catalog or Tinihero\'s additions)', () => {
    const data = (name: string) => JSON.parse(readFileSync(join(__dirname, '../../../../node_modules/@earendil-works/pi-ai/dist/providers/data', `${name}.json`), 'utf8')) as Record<string, { models?: unknown } | Record<string, unknown>>
    const known = (name: string) =>
      new Set(
        Object.values(data(name)).flatMap((x) => {
          const ms = (x as { models?: unknown }).models ?? x
          return (Array.isArray(ms) ? ms.map((m: { id: string }) => m.id) : Object.keys(ms as object)).map((id) => id.replace(/^chat:/, ''))
        })
      )
    const json = buildModelsJson('', { gate: false }) as { providers: Record<string, { models?: { id: string }[] }> }
    for (const [provider, file] of [['openai', 'openai'], ['google', 'google'], ['deepseek', 'deepseek'], ['moonshotai', 'moonshotai'], ['minimax', 'minimax'], ['zai', 'zai'], ['anthropic', 'anthropic'], ['xai', 'xai'], ['mistral', 'mistral'], ['groq', 'groq'],
      ['together', 'together'], ['fireworks', 'fireworks'], ['cerebras', 'cerebras']] as const) {
      const pi = known(file)
      const added = json.providers[provider]?.models?.map((m) => m.id) ?? []
      for (const m of PROVIDERS.find((p) => p.id === provider)!.models) expect(pi.has(m.id) || added.includes(m.id), `${provider}/${m.id}`).toBe(true)
      // An addition Pi already knows is stale: drop it from catalog-additions.ts.
      for (const id of added) expect(pi.has(id), `${provider}/${id} is in Pi now`).toBe(false)
    }
    // Copied from Pi's own catalog: an api Pi 1.5.1 has, real limits, no address or key of Helm's.
    for (const m of Object.values(PI_CATALOG_ADDITIONS).flat()) {
      expect(['openai-responses', 'google-generative-ai', 'openai-completions', 'anthropic-messages', 'mistral-conversations']).toContain(m.api)
      expect(m.contextWindow).toBeGreaterThan(64_000)
      expect(JSON.stringify(m)).not.toMatch(/apiKey|baseUrl|\$[A-Z_]/)
    }
  })

  it('OpenRouter models: Pi gets the levels the picker offers, and none where there is nothing to pick', () => {
    const model = (id: string, reasoning?: object, params = ['tools', 'reasoning']) => ({ id: `zz/${id}`, pricing: { prompt: '1', completion: '1' }, supported_parameters: params, ...(reasoning ? { reasoning } : {}) })
    const models = parseOpenRouterModels({ data: [
      model('some', { mandatory: false, supported_efforts: ['max', 'high', 'low', 'none'] }), model('always', { mandatory: true }), model('plain', undefined, ['tools'])
    ] })
    const pi = buildModelsJson('', { gate: false, openrouter: { models } }) as { providers: { openrouter: { models: { id: string; thinkingLevelMap?: object }[] } } }
    const map = (id: string) => pi.providers.openrouter.models.find((m) => m.id === `zz/${id}`)!.thinkingLevelMap
    expect(map('some')).toEqual({ off: 'none', minimal: null, low: 'low', medium: null, high: 'high', xhigh: null, max: 'max' })
    expect(Object.values(map('always')!).every((v) => v === null)).toBe(true)
    expect(map('plain')).toBeUndefined()
  })

  it('normalizes the gate URL and falls back to the default gate', () => {
    expect(normalizeGateUrl(undefined)).toBe('')
    expect(normalizeGateUrl('  ')).toBe('')
    expect(normalizeGateUrl('http://x/v1//')).toBe('http://x/v1')
  })

  it('resume uses --session <file>, model override passes --model', () => {
    for (const access of ['ask', 'full'] as const) {
      expect(buildPiArgs({ sessionDir: '/s', access, systemPrompt: '', approvalExtension: '/s/approval.js' }).includes('/s/approval.js')).toBe(access === 'ask')
    }
    const args = buildPiArgs({ sessionDir: '/s', access: 'full', systemPrompt: 'note', sessionFile: '/s/a.jsonl', model: 'm' })
    expect(args.slice(-4)).toEqual(['--append-system-prompt', 'note', '--session', '/s/a.jsonl'])
    expect(args).toContain('--model')
  })

  it('uses the Dot prompt in place of Pi’s coding prompt and loads the DeepSeek extension', () => {
    const args = buildPiArgs({ sessionDir: '/s', access: 'full', systemPrompt: 'Dot instructions', deepSeekDotExtension: '/s/dot.js' })
    expect(args).toContain('--no-skills')
    expect(args.slice(-4)).toEqual(['--extension', '/s/dot.js', '--system-prompt', 'Dot instructions'])
    expect(args).not.toContain('--append-system-prompt')
  })

  it('child env is built from scratch', () => {
    const env = buildPiEnv({
      source: { HOME: '/h', USER: 'u', ANTHROPIC_API_KEY: 'x', ANTHROPIC_AUTH_TOKEN: 'y', CLAUDE_CODE_SSE_PORT: '1', TMPDIR: '/t/' },
      agentDir: '/a',
      token: 'tok',
      chatId: 'c'
    })
    expect(env).toEqual({
      HOME: '/h',
      USER: 'u',
      LOGNAME: 'u',
      PATH: '/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin',
      SHELL: '/bin/zsh',
      LANG: 'en_US.UTF-8',
      PI_CODING_AGENT_DIR: '/a',
      PI_OFFLINE: '1',
      DEEPSEEK_GATE_TOKEN: 'tok',
      HELM_CHAT_ID: 'c',
      TMPDIR: '/t/'
    })
  })
})

describe('Pi 1.x settings', () => {
  it('gives only Dots three attempts with 3s then 6s backoff', () => {
    expect(buildSettingsJson(undefined, { dot: true })).toMatchObject({ retry: { enabled: true, maxRetries: 2, baseDelayMs: 3000 } })
  })

  it('no cache-warming requests of its own (Pi 1.5 default "idle" would spend between turns), nothing else changed', () => {
    const s = buildSettingsJson() as Record<string, unknown>
    expect(s.cacheWarming).toBe('off')
    expect(s).toMatchObject({ defaultProjectTrust: 'never', enableInstallTelemetry: false, quietStartup: true, retry: { enabled: true, maxRetries: 1 } })
  })
})

describe('starter context', () => {
  it('no CLAUDE.md -> just the starter note', () => {
    expect(buildPiSystemPrompt(dir)).toBe(STARTER_NOTE)
  })

  it('inlines whole-line @imports inside the project, leaves others alone', () => {
    mkdirSync(join(dir, 'docs'))
    writeFileSync(join(dir, 'AGENTS.md'), '# Agents\nBe nice.\n')
    writeFileSync(join(dir, 'docs', 'more.md'), 'More rules.')
    writeFileSync(join(dir, 'CLAUDE.md'), 'Intro\n@AGENTS.md\n@docs/more.md\n@../outside.md\nemail me @ home\n')
    const md = readProjectClaudeMd(dir)!
    expect(md).toBe('Intro\n# Agents\nBe nice.\nMore rules.\n@../outside.md\nemail me @ home\n')
    const prompt = buildPiSystemPrompt(dir)
    expect(prompt.startsWith(STARTER_NOTE)).toBe(true)
    expect(prompt).toContain('Be nice.')
  })
})

describe('errors', () => {
  it('scrubs the token and bearer values', () => {
    const scrub = makeScrubber(() => 'abcd1234secret')
    expect(scrub('key abcd1234secret and Bearer xyz.123')).toBe('key [hidden] and Bearer [hidden]')
  })

  it('maps raw Pi errors to plain lines', () => {
    const id = (s: string) => s
    expect(friendlyPiError('Connection error.', id)).toMatch(/Tailscale/)
    expect(friendlyPiError('401: {"code":"invalid_api_key"}', id)).toMatch(/key/)
    expect(friendlyPiError('429: slow down', id)).toMatch(/busy/)
    expect(friendlyPiError('502 Bad Gateway', id)).toMatch(/502/)
    expect(friendlyPiError('something odd', id)).toBe('DeepSeek error: something odd')
  })

  // Real provider answers (OpenRouter, OpenAI), as Pi passes them on.
  const or = (raw: string) => friendlyPiError(raw, (x) => x, providerMessages('OpenRouter'))
  it('the free daily cap is a daily cap, not "try again in a moment"', () => {
    const t = or('429 {"error":{"message":"Rate limit exceeded: free-models-per-day. Add 10 credits to unlock 1000 free model requests per day","code":429}}')
    expect(t).toMatch(/today's free requests on OpenRouter/)
    expect(t).toMatch(/tomorrow/)
    expect(t).not.toMatch(/in a moment/)
    expect(or('429: {"error":{"message":"Rate limit exceeded: limit_rpm/meta/llama"}}')).toBe('OpenRouter is getting too many requests from your key right now. Wait a moment and try again.')
  })
  it('402 out of credits, with or without the max_tokens words', () => {
    const t = 'Your OpenRouter account is out of credit for this reply. Add credit on OpenRouter, or pick a free or cheaper model.'
    expect(or('402 {"error":{"message":"This request requires more credits, or fewer max_tokens. You requested up to 16000 tokens, but can only afford 3021.","code":402}}')).toBe(t)
    expect(or('429 You exceeded your current quota, please check your plan and billing details.')).toBe(t)
  })
  it('403 is an account check, not a wrong key; 401 is the key', () => {
    const t = or('403 {"error":{"message":"Your organization must be verified to stream this model.","code":403}}')
    expect(t).toBe(`OpenRouter won't let your account use this model yet ("Your organization must be verified to stream this model"). Check your account on OpenRouter's website, or pick another model.`)
    expect(t).not.toMatch(/API key/)
    expect(or('403 Forbidden')).toBe("OpenRouter won't let your account use this model yet. Check your account on OpenRouter's website, or pick another model.")
    expect(or('401 {"error":{"message":"User not found.","code":401}}')).toBe('OpenRouter turned down your API key. Check it in Settings > Subscriptions.')
  })
  it('a model with no tool support, a chat too long, a model not found', () => {
    expect(or('404 {"error":{"message":"No endpoints found that support tool use. To learn more about provider routing, visit: https://openrouter.ai/docs/provider-routing","code":404}}')).toBe(
      "This model can't use tools on OpenRouter right now, and Tinihero needs tools to work. Pick another model."
    )
    const long = 'This chat is now too long for this model. Compress it from the context meter, start a new chat, or pick a model that holds more.'
    expect(or("400 {\"error\":{\"message\":\"This endpoint's maximum context length is 131072 tokens. However, you requested about 140000 tokens.\"}}")).toBe(long)
    expect(or('400 {"error":{"code":"context_length_exceeded","message":"Input too long"}}')).toBe(long)
    expect(or('404: {"message":"Not Found","code":404}')).toBe("OpenRouter couldn't find this model. Pick another model.")
    expect(or('404 {"error":{"message":"No endpoints found matching your data policy (Free model publication)"}}')).toBe(
      "Your privacy settings on OpenRouter leave no provider for this model. Change them on OpenRouter's website, or pick another model."
    )
  })
})

