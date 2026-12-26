// The makers Helm leads with (DeepSeek, Kimi, MiniMax, GLM, Qwen): a pasted key to a first answer, through
// Helm's own guard and the bundled Pi, against a local server that speaks both request formats. No real maker.
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LEAD_MAKERS, makerPlan, type ApiKeyProvider, type KeyConnectionId } from '@shared/api-key-providers'
import { piModelSeesImages, providerInfo } from '@shared/providers'
import { listKeyModels } from './api-key-catalog'
import { createPiEngine } from './engines/pi'
import { buildModelsJson } from './engines/pi/config'
import { keyRelay } from './engines/pi/key-relay'

const secret = 'ZZ-TEST-never-show-7878'
const ADDRESS = {
  deepseek: 'https://api.deepseek.com/chat/completions',
  moonshotai: 'https://api.moonshot.ai/v1/chat/completions',
  minimax: 'https://api.minimax.io/anthropic/v1/messages',
  zai: 'https://api.z.ai/api/paas/v4/chat/completions',
  qwen: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions',
  'moonshotai-plan': 'https://api.kimi.ai/coding/v1/chat/completions',
  'minimax-plan': 'https://api.minimax.io/anthropic/v1/messages',
  'qwen-plan': 'https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1/chat/completions'
} as const
const PLANS = ['moonshotai-plan', 'minimax-plan', 'qwen-plan'] as const
const messages = (maker: string) => maker.startsWith('minimax')

const cleanup: (() => void)[] = []
afterEach(() => { for (const f of cleanup.splice(0).reverse()) f() })

describe('the key guard', () => {
  it.each([...LEAD_MAKERS, ...PLANS])('sends a %s key only to its maker, for one model, in one format', async (provider) => {
    const fake = vi.fn<typeof fetch>().mockImplementation(async () => new Response('data: ' + secret + '\n\n', { headers: { 'content-type': 'text/event-stream' } }))
    const relay = await keyRelay({ provider, model: 'ZZ-TEST', credential: () => secret, fetchImpl: fake })
    cleanup.push(() => relay.close())
    const right = messages(provider) ? '/v1/messages' : '/chat/completions'
    const wrong = messages(provider) ? ['/chat/completions', '/responses', '/messages', '/v1/models'] : ['/v1/messages', '/v1/chat/completions', '/models']
    const post = (path: string, model = 'ZZ-TEST', ticket = relay.ticket) => fetch(relay.baseUrl + path, {
      method: 'POST', body: JSON.stringify({ model }),
      headers: { [messages(provider) ? 'x-api-key' : 'authorization']: (messages(provider) ? '' : 'Bearer ') + ticket, 'anthropic-beta': 'ZZ-TEST-beta', cookie: 'ZZ-TEST' }
    })
    for (const path of wrong) expect((await post(path)).status, path).toBe(403)
    expect((await post(right, 'ZZ-TEST-other')).status).toBe(403)
    expect((await post(right, 'ZZ-TEST', 'ZZ-TEST-ticket')).status).toBe(403)
    expect(fake).not.toHaveBeenCalled()
    expect(await (await post(right)).text()).toBe('data: [hidden]\n\n')
    const [address, init] = fake.mock.calls[0]!
    expect(address).toBe(ADDRESS[provider])
    expect(init?.redirect).toBe('error')
    const headers = init?.headers as Record<string, string>
    expect(headers).toMatchObject(messages(provider) ? { 'x-api-key': secret, 'anthropic-version': '2023-06-01' } : { authorization: 'Bearer ' + secret })
    expect(Object.keys(headers).sort()).toEqual(['accept', 'content-type', ...(messages(provider) ? ['anthropic-version', 'x-api-key'] : ['authorization'])].sort())
    fake.mockRejectedValueOnce(new TypeError('redirect ' + secret))
    const failed = await post(right)
    expect([failed.status, await failed.text()]).toEqual([502, ''])
  })
})

describe('checking a pasted key', () => {
  const list = (body: unknown, status = 200) => vi.fn<typeof fetch>().mockResolvedValue(Response.json(body, { status }))
  const ids = async (provider: ApiKeyProvider, request: typeof fetch) => {
    const result = await listKeyModels(provider, secret, { fetchImpl: request })
    return result.ok ? result.connection.models.map((m) => m.id) : result.detail
  }

  it('Kimi: Tinihero\'s own order first, and what the live list says about a model Tinihero does not know', async () => {
    const result = await listKeyModels('moonshotai', secret, { fetchImpl: list({ data: [
      { id: 'kimi-zz-test', context_length: 2000000, supports_image_in: true, supports_reasoning: true },
      { id: 'kimi-k3', context_length: 1048576, supports_image_in: true, supports_reasoning: true }, { id: 'kimi-k3.1-pro' }
    ] }) })
    expect(result.ok && result.connection.models).toMatchObject([
      { id: 'kimi-k3.1-pro', label: 'Kimi K3.1 Pro' }, { id: 'kimi-k3' }, { id: 'kimi-zz-test', images: true, reasoning: true, contextWindow: 2000000 }
    ])
  })

  it('DeepSeek: a new key starts on V4.1 Flash, whatever order the maker lists them in', async () => {
    const result = await listKeyModels('deepseek', secret, { fetchImpl: list({ data: [{ id: 'deepseek-v4-pro' }, { id: 'deepseek-flash' }] }) })
    expect(result.ok && result.connection.models).toMatchObject([
      { id: 'deepseek-flash', label: 'DeepSeek V4.1 Flash' }, { id: 'deepseek-v4-pro', hint: 'Older, text only' }
    ])
  })

  it('MiniMax: its own models first, then the other maker\'s it also serves', async () => {
    const request = list({ data: [{ id: 'MiniMax-M4', type: 'model' }, { id: 'DeepSeek-Flash', type: 'model' }], has_more: false })
    expect(await ids('minimax', request)).toEqual(['MiniMax-M4', 'DeepSeek-Flash'])
    expect(vi.mocked(request).mock.calls[0]![0]).toBe('https://api.minimax.io/anthropic/v1/models?limit=1000')
  })

  it('Qwen: everything Alibaba lists that is a chat, the ones Tinihero knows first', async () => {
    expect(await ids('qwen', list({ data: ['qwen3.8-flash', 'qwen-image-3', 'deepseek-v4-pro', 'qwen4-max'].map((id) => ({ id })) }))).toEqual(['qwen4-max', 'qwen3.8-flash', 'deepseek-v4-pro'])
  })

  it('GLM: a missing list page is a good key, a refused key is not', async () => {
    const known = providerInfo('zai')!.models.map((m) => m.id)
    expect(await ids('zai', list({}, 404))).toEqual(known)
    expect(await ids('zai', list({ data: [{ id: 'glm-5.3' }, { id: 'glm-zz-test' }] }))).toEqual([...known, 'glm-zz-test'])
    expect(await ids('zai', list({}, 401))).toBe('That key was rejected by GLM (Z.ai).')
    expect(await ids('qwen', list({}, 404))).toContain('couldn’t list its models')
  })
})

it('GLM never uses the monthly plan\'s address, with or without a saved key', () => {
  for (const apiKeys of [[], [{ provider: 'zai' as const, tail: '7878', models: [{ id: 'glm-5.3', label: '', hint: '' }] }]]) {
    const { zai, qwen } = (buildModelsJson('', { gate: false, apiKeys }) as { providers: Record<string, { baseUrl: string }> }).providers
    expect(zai!.baseUrl).toBe('https://api.z.ai/api/paas/v4')
    expect(qwen!.baseUrl).toBe('https://dashscope-intl.aliyuncs.com/compatible-mode/v1')
  }
})

type Body = Record<string, any>
const THOUGHT = 'ZZ-TEST-thought'
const PICTURE = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

/** One turn on the bundled Pi: the "maker" thinks, takes a screenshot, then answers. Returns the requests it got. */
async function turn(provider: KeyConnectionId | 'gate', id: string, effort: string): Promise<{ paths: string[]; agents: unknown[]; bodies: Body[]; images: unknown; events: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'ZZ-TEST-maker-'))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  const shot = join(dir, 'shot.png')
  writeFileSync(shot, Buffer.from(PICTURE, 'base64'))
  const paths: string[] = []
  const agents: unknown[] = []
  const bodies: Body[] = []
  let images: unknown
  const server = createServer(async (req, res) => {
    let text = ''
    for await (const chunk of req) text += chunk
    const body = JSON.parse(text) as Body
    if (req.url === '/v1/computer') {
      images = body.images === true
      return res.end(JSON.stringify({ ok: true, result: { title: 'shot', text: 'ZZ-TEST-window-text', isError: false, ...(body.images ? { image: { path: shot, mime: 'image/png' } } : {}) } }))
    }
    if (req.headers.authorization !== 'Bearer ' + secret && req.headers['x-api-key'] !== secret) return res.writeHead(401).end()
    paths.push(req.url!)
    agents.push(req.headers['user-agent'])
    bodies.push(body)
    const first = bodies.length === 1
    const call = JSON.stringify({ action: 'shot' })
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    if (messages(provider)) {
      const send = (event: Body) => res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
      const block = (index: number, content_block: Body, ...deltas: Body[]) => {
        send({ type: 'content_block_start', index, content_block })
        for (const delta of deltas) send({ type: 'content_block_delta', index, delta })
        send({ type: 'content_block_stop', index })
      }
      send({ type: 'message_start', message: { id: 'ZZ-TEST', type: 'message', role: 'assistant', model: id, content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } })
      if (first) {
        block(0, { type: 'thinking', thinking: '', signature: '' }, { type: 'thinking_delta', thinking: THOUGHT }, { type: 'signature_delta', signature: 'ZZ-TEST-signature' })
        block(1, { type: 'tool_use', id: 'zz1', name: 'mcp__helm_computer__computer', input: {} }, { type: 'input_json_delta', partial_json: call })
      } else block(0, { type: 'text', text: '' }, { type: 'text_delta', text: 'ZZ-TEST-reply' })
      send({ type: 'message_delta', delta: { stop_reason: first ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 2 } })
      send({ type: 'message_stop' })
      return res.end()
    }
    const delta = (d: Body, finish_reason: string | null = null) => res.write('data: ' + JSON.stringify({ id: 'ZZ-TEST', object: 'chat.completion.chunk', model: id, choices: [{ index: 0, delta: d, finish_reason }] }) + '\n\n')
    if (first) {
      delta({ role: 'assistant', reasoning_content: THOUGHT })
      delta({ tool_calls: [{ index: 0, id: 'zz1', type: 'function', function: { name: 'mcp__helm_computer__computer', arguments: call } }] })
      delta({}, 'tool_calls')
    } else delta({ role: 'assistant', content: 'ZZ-TEST-reply' }, 'stop')
    res.end('data: [DONE]\n\n')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  cleanup.push(() => { server.close(); server.closeAllConnections() })
  const local = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const engine = createPiEngine({
    agentDir: join(dir, 'pi'), env: { HOME: dir, PATH: '', ...(provider === 'gate' ? { DEEPSEEK_GATE_URL: local, DEEPSEEK_GATE_TOKEN: secret } : {}) },
    providers: {
      key: (p) => p === provider ? secret : undefined, custom: () => null,
      apiKeys: () => provider === 'gate' ? [] : [{ provider, tail: '7878', models: [{ id, label: id, hint: '' }] }],
      launcher: () => ({
        launcher: { kind: 'node', path: join(process.cwd(), 'node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js') },
        nodePath: process.execPath
      }),
      apiKeyFixtureBase: local, userAgent: 'Tinihero/9.9.9'
    }
  })
  const emit = vi.fn()
  const model = provider === 'gate' ? id : `${provider}/${id}`
  const chat = await engine.startChat({
    chatId: 'ZZ-TEST', model, ...(provider === 'gate' ? {} : { keyModel: model }), projectDir: dir, access: 'full', effort,
    computer: { url: local, token: 'ZZ-TEST', binDir: join(__dirname, 'computer/bin'), nodePath: process.execPath }
  }, emit)
  try { await chat.send({ text: 'ZZ-TEST' }) } finally { await chat.dispose() }
  return { paths, agents, bodies, images, events: JSON.stringify(emit.mock.calls) }
}

describe('a chat on the bundled Pi', () => {
  // Effort asked for, and what the maker must read in the request.
  it.each([
    ['deepseek', 'deepseek-flash', 'max', { thinking: { type: 'enabled' }, reasoning_effort: 'max' }],
    // The private server: DeepSeek Flash's facts, its own simple way to ask for a level.
    ['gate', 'DeepSeek-V4.1-Flash', 'max', { reasoning_effort: 'max' }],
    ['deepseek', 'deepseek-v4-pro', 'high', { thinking: { type: 'enabled' }, reasoning_effort: 'high' }],
    ['moonshotai', 'kimi-k3.1-pro', 'max', { reasoning_effort: 'max' }],
    ['minimax', 'MiniMax-M4', 'xhigh', { thinking: { type: 'adaptive' }, output_config: { effort: 'xhigh' } }],
    // "Off" is not a level GLM has: Pi would tell it to stop thinking, which GLM-5.3 and 5.4 refuse (Pi issue 8706).
    ['zai', 'glm-5.4', 'off', { thinking: { type: 'enabled', clear_thinking: false }, reasoning_effort: 'low' }],
    ['zai', 'glm-5.3', 'max', { thinking: { type: 'enabled', clear_thinking: false }, reasoning_effort: 'max' }],
    ['qwen', 'qwen4-max', 'xhigh', { enable_thinking: true, reasoning_effort: 'xhigh' }],
    ['qwen', 'qwen3.8-flash', 'off', { enable_thinking: false }],
    ['moonshotai-plan', 'k3.1-pro', 'max', { reasoning_effort: 'max' }],
    ['moonshotai-plan', 'k3.2-flash', 'low', { reasoning_effort: 'low' }],
    ['minimax-plan', 'MiniMax-M4', 'high', { thinking: { type: 'adaptive' }, output_config: { effort: 'high' } }],
    ['qwen-plan', 'qwen4-max', 'xhigh', { enable_thinking: true, reasoning_effort: 'xhigh' }]
  ] as const)('%s/%s on %s: thinks as asked, gets its thinking back, and a screenshot in the form it can read', async (provider, id, effort, asked) => {
    const { paths, agents, bodies, images, events } = await turn(provider, id, effort)
    const sees = piModelSeesImages(provider === 'gate' ? id : `${provider}/${id}`, {})
    expect(events).toContain('ZZ-TEST-reply')
    expect(events).not.toContain(secret)
    expect(paths).toEqual(Array(2).fill(provider === 'gate' ? '/chat/completions' : new URL(ADDRESS[provider]).pathname))
    // A plan is told who is calling, in this app's own name.
    if (makerPlan(provider)) expect(new Set(agents)).toEqual(new Set(['Tinihero/9.9.9']))
    for (const body of bodies) expect(body).toMatchObject({ model: id, ...asked })
    // The maker's earlier thinking goes back with the tool result.
    const answer = bodies[1]!.messages.find((m: Body) => m.role === 'assistant')
    if (messages(provider)) expect(answer.content[0]).toEqual({ type: 'thinking', thinking: THOUGHT, signature: 'ZZ-TEST-signature' })
    else expect(answer.reasoning_content).toBe(THOUGHT)
    // The screenshot: a picture for a model that sees, the window's words for one that does not.
    const sent = JSON.stringify(bodies[1]!.messages)
    expect(images).toBe(sees)
    expect(sent).toContain('ZZ-TEST-window-text')
    expect(sent.includes(PICTURE)).toBe(sees)
    expect(id === 'deepseek-v4-pro' || id === 'glm-5.3').toBe(!sees)
  }, 60_000)
})
