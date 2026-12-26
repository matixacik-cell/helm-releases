import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { API_KEY_PROVIDERS } from '@shared/api-key-providers'
import { ApiKeyStore, macKeyStorage } from './api-key-store'
import { Brains } from './brains'
import { createPiEngine } from './engines/pi'
import { fakeSpawner } from './engines/pi/testing/fake-pi'
import { keyRelay } from './engines/pi/key-relay'

const secret = 'sk-proj-ZZ-TEST-never-show-7878'
const model = 'openai/ZZ-TEST-chat'
const dirs: string[] = []
function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'ZZ-TEST-keys-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('personal keys', () => {
  it('only exposes masked page responses and no secret in logs, files, Pi or provider errors', async () => {
    const dir = scratch()
    const file = join(dir, 'api-keys.enc')
    const env = join(dir, '.env')
    const wrapped: Buffer[] = []
    const protector = {
      available: async () => true,
      wrap: async (bytes: Buffer) => Buffer.from(String(wrapped.push(bytes) - 1)),
      unwrap: async (id: Buffer) => wrapped[Number(id.toString())]!
    }
    const legacy = { available: () => true, read: () => ({}), write: () => {} }
    const calls: string[] = []
    const server = createServer((req, res) => {
      calls.push(req.method + ' ' + req.url)
      if (req.headers.authorization !== 'Bearer ' + secret) return res.writeHead(401).end(secret)
      if (req.method === 'GET') return res.end(JSON.stringify({ data: [
        { id: 'ZZ-TEST-chat', display_name: secret }, { id: secret }
      ] }))
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write('data: ' + secret.slice(0, 9))
      res.end(secret.slice(9) + '\n\n')
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const local = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
    const logs: unknown[] = []
    for (const name of ['debug', 'log', 'info', 'warn', 'error'] as const) {
      vi.spyOn(console, name).mockImplementation((...line) => { logs.push(line) })
    }
    for (const stream of [process.stdout, process.stderr]) vi.spyOn(stream, 'write').mockImplementation(line => { logs.push(String(line)); return true })
    try {
      const open = async () => {
        const brains = new Brains({
          envFiles: () => [env], writeFile: env, settings: () => DEFAULT_SETTINGS,
          nodePath: '', env: { HOME: dir, PATH: '' },
          fetchImpl: (input, init) => fetch(local + new URL(String(input)).pathname, init)
        })
        await brains.installStore(async () => new ApiKeyStore(await macKeyStorage(file, protector, legacy)))
        return brains
      }
      const first = await open()
      const saved = await first.connectApiKey('openai', secret)
      expect(saved).toMatchObject({ ok: true, connection: { tail: '7878' } })
      const brains = await open()
      const checked = await brains.test('openai')
      expect(checked.ok).toBe(true)
      const rejected = await brains.connectApiKey('openai', 'sk-proj-ZZ-TEST-denied')
      expect(rejected.ok).toBe(false)
      expect(calls).toEqual(Array(3).fill('GET /v1/models'))
      const setup = await brains.setup()
      expect(setup.keyTails).toEqual({ openai: '7878' })
      expect(JSON.stringify([saved, checked, rejected, setup])).not.toContain(secret)
      expect(existsSync(env)).toBe(false)
      expect(readFileSync(file + '.vault').includes(secret)).toBe(false)
      const fake = fakeSpawner(() => ({}))
      const engine = createPiEngine({
        agentDir: join(dir, 'pi'), spawn: fake.spawn, env: { HOME: dir },
        providers: {
          key: id => brains.key(id), custom: () => null, apiKeys: () => brains.apiKeyConnections(),
          launcher: () => ({ launcher: { kind: 'node', path: '/ZZ-TEST/pi.js' }, nodePath: '/ZZ-TEST/node' }),
          apiKeyFixtureBase: local
        }
      })
      const opts = { chatId: 'ZZ-TEST-chat', model, access: 'full' as const, projectDir: dir }
      const emit = vi.fn()
      await expect(engine.startChat(opts, emit)).rejects.toThrow('Pick')
      await expect(engine.startChat({ ...opts, keyModel: model, liveMode: 'fast' }, emit)).rejects.toThrow('Pick')
      await expect(engine.startChat({ ...opts, keyModel: model, pilotOnly: true }, emit)).rejects.toThrow('Pick')
      await expect(engine.oneShot!({ cwd: dir, model, prompt: 'ZZ-TEST-title', purpose: 'title' })).rejects.toThrow('Background')
      await expect(engine.oneShot!({ cwd: dir, model, prompt: 'ZZ-TEST-summary' })).rejects.toThrow('Background')
      expect(fake.calls).toHaveLength(0)
      const chat = await engine.startChat({ ...opts, keyModel: model }, emit)
      try {
        const { args, env: child } = fake.calls[0]!
        const config = readFileSync(join(child.PI_CODING_AGENT_DIR!, 'models.json'), 'utf8')
        expect(JSON.stringify([child, args, config])).not.toContain(secret)
        const endpoint = JSON.parse(config).providers.openai.baseUrl + '/responses'
        expect(endpoint).toMatch(/^http:\/\/127\.0\.0\.1:/)
        const post = (id: string) => fetch(endpoint, { method: 'POST', headers: { authorization: 'Bearer ' + child.OPENAI_API_KEY }, body: JSON.stringify({ model: id }) })
        expect((await post('ZZ-TEST-chat')).status).toBe(403)
        const turn = chat.send({ text: 'ZZ-TEST' })
        expect((await post('ZZ-TEST-other')).status).toBe(403)
        expect(await (await post('ZZ-TEST-chat')).text()).toBe('data: [hidden]\n\n')
        await brains.removeApiKey('openai')
        expect((await post('ZZ-TEST-chat')).status).toBe(403)
        fake.calls[0]!.child.emitLines(['{"type":"agent_settled"}'])
        await turn
        expect(calls.filter(s => s.startsWith('POST'))).toEqual(['POST /v1/responses'])
        expect((await open()).key('openai')).toBeUndefined()
        expect(JSON.stringify([emit.mock.calls, logs])).not.toContain(secret)
      } finally { await chat.dispose() }
    } finally {
      server.close()
      server.closeAllConnections()
    }
  })

  it('routes a bundled Pi chat through main to a local provider', async () => {
    const dir = scratch()
    const id = 'ZZ-TEST-chat'
    const model = 'deepseek/' + id
    const requests: string[] = []
    const server = createServer(async (req, res) => {
      let body = ''
      for await (const chunk of req) body += chunk
      if (req.headers.authorization !== 'Bearer ' + secret) return res.writeHead(401).end()
      requests.push(req.url + ' ' + JSON.parse(body).model)
      const delta = { role: 'assistant', content: 'ZZ-TEST-reply' }
      const chunk = { id: 'ZZ-TEST-id', model: id, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: 'stop' }] }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n')
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const engine = createPiEngine({
      agentDir: join(dir, 'pi'), env: { HOME: dir, PATH: '' },
      providers: {
        key: p => p === 'deepseek' ? secret : undefined, custom: () => null,
        apiKeys: () => [{ provider: 'deepseek', tail: '7878', models: [{ id, label: id, hint: '' }] }],
        launcher: () => ({
          launcher: { kind: 'node', path: join(process.cwd(), 'node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js') },
          nodePath: process.execPath
        }),
        apiKeyFixtureBase: 'http://127.0.0.1:' + (server.address() as AddressInfo).port
      }
    })
    const emit = vi.fn()
    try {
      const chat = await engine.startChat({ chatId: 'ZZ-TEST', model, keyModel: model, projectDir: dir, access: 'full' }, emit)
      try {
        await chat.send({ text: 'ZZ-TEST' })
        expect(JSON.stringify(emit.mock.calls)).not.toContain(secret)
        expect(JSON.stringify(emit.mock.calls)).toContain('ZZ-TEST-reply')
        expect(requests).toEqual(['/chat/completions ZZ-TEST-chat'])
      } finally { await chat.dispose() }
    } finally {
      server.close()
      server.closeAllConnections()
    }
  }, 30_000)

  it('keeps the previous encrypted file if migration fails', async () => {
    const file = join(scratch(), 'api-keys.enc')
    writeFileSync(file, 'ZZ-TEST-ciphertext')
    const storage = await macKeyStorage(file, {
      available: async () => false, wrap: async () => { throw Error() }, unwrap: async () => { throw Error() }
    }, { available: () => true, read: () => ({}), write: () => {} })
    expect(storage.available()).toBe(false)
    expect(readFileSync(file, 'utf8')).toBe('ZZ-TEST-ciphertext')
  })

  it.each(API_KEY_PROVIDERS)('Check for $label only reads models using the provider header', async ({ id }) => {
    const key = 'ZZ-TEST-fake-' + id
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      data: [{ id: 'ZZ-TEST/model' }, { id: 'MiniMax-M4' }, { id: 'qwen4-max' }], models: [{ name: 'models/ZZ-TEST', supportedGenerationMethods: ['generateContent'] }]
    }))
    const brains = new Brains({ envFiles: () => [], writeFile: '', settings: () => DEFAULT_SETTINGS, env: {}, nodePath: '', fetchImpl })
    expect((await brains.test(id, key)).ok).toBe(true)
    const [url, init] = fetchImpl.mock.calls[0]!
    expect(String(url)).toContain('/models')
    expect(String(url)).not.toContain(key)
    expect(init?.method ?? 'GET').toBe('GET')
    expect(init?.redirect).toBe('error')
    expect(init?.headers).toMatchObject(id === 'anthropic' || id === 'minimax' ? { 'x-api-key': key } : id === 'google' ? { 'x-goog-api-key': key } : { authorization: 'Bearer ' + key })
  })

  it.each([
    ['anthropic', '/v1/messages', 'https://api.anthropic.com/v1/messages', 'x-api-key'],
    ['google', '/v1beta/models/ZZ-TEST:streamGenerateContent?alt=sse', 'https://generativelanguage.googleapis.com/v1beta/models/ZZ-TEST:streamGenerateContent?alt=sse', 'x-goog-api-key'],
    ['openrouter', '/chat/completions', 'https://openrouter.ai/api/v1/chat/completions', 'authorization']
  ] as const)('sends only the chosen %s model to its fixed address', async (provider, path, endpoint, header) => {
    const fake = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ reply: 'ZZ-TEST' }))
    const relay = await keyRelay({ provider, model: 'ZZ-TEST', credential: () => secret, fetchImpl: fake })
    const auth = (value: string) => header === 'authorization' ? 'Bearer ' + value : value
    try {
      const post = (name: string) => fetch(relay.baseUrl + path.replace('ZZ-TEST', name), {
        method: 'POST', headers: { [header]: auth(relay.ticket), cookie: 'ZZ-TEST-cookie' },
        body: JSON.stringify({ model: name })
      })
      expect((await post('ZZ-TEST-other')).status).toBe(403)
      expect((await post('ZZ-TEST')).status).toBe(200)
      expect(fake).toHaveBeenCalledTimes(1)
      const [address, init] = fake.mock.calls[0]!
      expect(address).toBe(endpoint)
      expect(init?.headers).toMatchObject({ [header]: auth(secret) })
      expect(init?.headers).not.toHaveProperty('cookie')
      expect(init?.redirect).toBe('error')
    } finally { relay.close() }
  })

  it('says when the request leaves, with the thinking level in it, and when real data starts (not a keep-alive)', async () => {
    let send!: (text: string) => void
    const body = new ReadableStream<Uint8Array>({ start: (c) => { send = (t) => c.enqueue(new TextEncoder().encode(t)) } })
    const fake = vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { headers: { 'content-type': 'text/event-stream' } }))
    const seen: string[] = []
    const relay = await keyRelay({ provider: 'openrouter', model: 'ZZ-TEST', credential: () => secret, fetchImpl: fake, onRequest: (l) => seen.push('left ' + l), onFirstData: () => seen.push('data') })
    try {
      send(': OPENROUTER PROCESSING\n\n')
      const res = await fetch(relay.baseUrl + '/chat/completions', {
        method: 'POST', headers: { authorization: 'Bearer ' + relay.ticket }, body: JSON.stringify({ model: 'ZZ-TEST', reasoning: { effort: 'medium' } })
      })
      const reader = res.body!.getReader()
      await reader.read()
      expect(seen).toEqual(['left medium'])
      send('data: {}\n\n')
      await reader.read()
      send('data: {}\n\n')
      await reader.read()
      expect(seen).toEqual(['left medium', 'data'])
      await reader.cancel()
    } finally { relay.close() }
  })

  it('does not pass through provider error text or follow redirects', async () => {
    const fake = vi.fn<typeof fetch>().mockResolvedValue(new Response(secret, { status: 401 }))
    const relay = await keyRelay({ provider: 'anthropic', model: 'ZZ-TEST', credential: () => secret, fetchImpl: fake })
    try {
      const res = await fetch(relay.baseUrl + '/v1/messages', {
        method: 'POST', headers: { 'x-api-key': relay.ticket }, body: JSON.stringify({ model: 'ZZ-TEST' })
      })
      expect(res.status).toBe(401)
      expect(await res.text()).not.toContain(secret)
      expect(fake).toHaveBeenCalledWith('https://api.anthropic.com/v1/messages', expect.objectContaining({ redirect: 'error' }))
    } finally { relay.close() }
  })
})
