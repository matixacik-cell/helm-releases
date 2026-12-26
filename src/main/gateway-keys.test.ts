/** The private gate's key: only the gate itself ever sees it, never a child process, a file or a log. */
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GATE_MODEL_ID } from '@shared/providers'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { ApiKeyStore } from './api-key-store'
import { Brains, privateGateAddress } from './brains'
import { createPiEngine } from './engines/pi'
import { checkGateHealth } from './engines/pi/health'
import { fakeSpawner } from './engines/pi/testing/fake-pi'
import { takeGateKeys } from './env-file'

const KEY = 'ZZ-TEST-gate-key-4242'
const cleanup: (() => void)[] = []
afterEach(() => { for (const f of cleanup.splice(0).reverse()) f() })

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ZZ-TEST-gate-'))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function holding(dir: string, text: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? holding(path, text) : readFileSync(path).includes(text) ? [path] : []
  })
}

/** A stand-in gate that writes down who asked. `status` other than 200 answers with the key in the error. */
async function gate(status = 200) {
  const seen: { url?: string; headers: IncomingHttpHeaders }[] = []
  const server = createServer(async (req, res) => {
    for await (const _ of req) { /* read it */ }
    seen.push({ url: req.url, headers: req.headers })
    res.writeHead(status, { 'content-type': status === 200 ? 'text/event-stream' : 'application/json' })
    res.end(status === 200 ? 'data: {"ok":true}\n\n' : JSON.stringify({ error: { message: `no such key ${KEY}` } }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const close = () => { server.close(); server.closeAllConnections() }
  cleanup.push(close)
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, seen, close }
}

/** Pi's part, for a one-shot: writes down all it was given, asks the server it was told about, answers. */
const PI_STAND_IN = `
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
const models = readFileSync(join(process.env.PI_CODING_AGENT_DIR, 'models.json'), 'utf8')
const shell = spawnSync(process.execPath, ['-e', 'process.stdout.write(JSON.stringify(process.env))'], { encoding: 'utf8' }).stdout
writeFileSync(process.argv[2], JSON.stringify([process.env, process.argv, models, shell]))
const p = JSON.parse(models).providers['helm-deepseek']
const res = await fetch(p.baseUrl + '/chat/completions', { method: 'POST', headers: { authorization: 'Bearer ' + process.env[p.apiKey.slice(1)] }, body: JSON.stringify({ model: p.models[0].id }) })
const text = await res.text()
process.stdout.write(JSON.stringify({ type: 'message_end', message: { role: 'assistant', ...(res.ok ? { content: [{ type: 'text', text: 'ZZ-TEST-recap' }] } : { stopReason: 'error', errorMessage: res.status + ' ' + text }) } }) + '\\n')
`

function engine(dir: string, asked: () => { baseUrl: string; key?: string }) {
  const fake = fakeSpawner(() => ({}))
  const pi = join(dir, 'pi.mjs')
  // Outside `dir`: that one is searched for the key.
  const record = join(scratch(), 'record.json')
  writeFileSync(pi, PI_STAND_IN.replace('process.argv[2]', JSON.stringify(record)))
  const eng = createPiEngine({
    agentDir: join(dir, 'pi'), spawn: fake.spawn, env: { HOME: dir },
    providers: { key: () => undefined, gate: asked, custom: () => null, launcher: () => ({ launcher: { kind: 'node', path: pi }, nodePath: process.execPath }) }
  })
  return { eng, fake, record }
}

const opts = (dir: string) => ({ chatId: 'ZZ-TEST-chat', model: GATE_MODEL_ID, access: 'full' as const, projectDir: dir })
/** One request the way Pi sends it, from exactly what Pi was given. */
const ask = (child: Record<string, string | undefined>, model: string = GATE_MODEL_ID) => {
  const p = JSON.parse(readFileSync(join(child.PI_CODING_AGENT_DIR!, 'models.json'), 'utf8')).providers['helm-deepseek']
  return fetch(p.baseUrl + '/chat/completions', {
    method: 'POST', headers: { authorization: 'Bearer ' + child[p.apiKey.slice(1)], 'X-Session-Id': 'ZZ-TEST-chat' }, body: JSON.stringify({ model })
  })
}

describe('the private gate key', () => {
  it('leaves the environment at start, so no child process inherits it', () => {
    const env: Record<string, string | undefined> = { ...process.env, DEEPSEEK_GATE_TOKEN: KEY, DEEPSEEK_GATE_URL: 'https://gate.test/v1' }
    expect(takeGateKeys(env)).toEqual({ DEEPSEEK_GATE_TOKEN: KEY, DEEPSEEK_GATE_URL: 'https://gate.test/v1' })
    const child = spawnSync(process.execPath, ['-e', 'process.stdout.write(JSON.stringify(process.env))'], { env, encoding: 'utf8' })
    expect(child.stdout).toContain('PATH')
    expect(child.stdout).not.toMatch(/DEEPSEEK_GATE|ZZ-TEST/)
  })

  it.each([200, 401])('a chat: Pi works with a local ticket, only the gate gets the key (it answers %i)', async (status) => {
    const dir = scratch()
    const server = await gate(status)
    const { eng, fake } = engine(dir, () => ({ baseUrl: server.url, key: KEY }))
    const emit = vi.fn()
    const chat = await eng.startChat(opts(dir), emit)
    try {
      const { args, env } = fake.calls[0]!
      const res = await ask(env)
      expect(res.status).toBe(status)
      expect(await res.text()).toContain(status === 200 ? '"ok":true' : 'no such key [hidden]')
      expect((await ask(env, 'ZZ-TEST-other')).status).toBe(403)
      expect(server.seen).toEqual([{ url: '/v1/chat/completions', headers: expect.objectContaining({ authorization: 'Bearer ' + KEY, 'x-session-id': 'ZZ-TEST-chat' }) }])
      expect(JSON.stringify([args, env, emit.mock.calls])).not.toContain(KEY)
      expect(holding(dir, KEY)).toEqual([])
      // Pi still starts on this model and compresses long chats on its own.
      const settings = JSON.parse(readFileSync(join(env.PI_CODING_AGENT_DIR!, 'settings.json'), 'utf8'))
      expect(settings).toMatchObject({ defaultProvider: 'helm-deepseek', defaultModel: GATE_MODEL_ID })
      expect(settings.compaction).toBeUndefined()
    } finally { await chat.dispose() }
    // The ticket ends with the chat.
    expect(readdirSync(join(dir, 'pi', 'keys'))).toEqual([])
  })

  it('a gate that cannot be reached is still a connection error for Pi', async () => {
    const dir = scratch()
    const server = await gate()
    server.close()
    const { eng, fake } = engine(dir, () => ({ baseUrl: server.url, key: KEY }))
    const chat = await eng.startChat(opts(dir), vi.fn())
    try { await expect(ask(fake.calls[0]!.env)).rejects.toThrow() } finally { await chat.dispose() }
  })

  it('a chat opened before a key was saved works once there is one', async () => {
    const dir = scratch()
    const server = await gate()
    let key: string | undefined
    const { eng, fake } = engine(dir, () => ({ baseUrl: server.url, ...(key ? { key } : {}) }))
    const chat = await eng.startChat(opts(dir), vi.fn())
    try {
      expect(fake.calls).toHaveLength(0)
      key = KEY
      const turn = chat.send({ text: 'ZZ-TEST' })
      await vi.waitFor(() => expect(fake.calls).toHaveLength(1))
      expect((await ask(fake.calls[0]!.env)).status).toBe(200)
      expect(JSON.stringify(fake.calls[0]!.env)).not.toContain(KEY)
      fake.calls[0]!.child.emitLines(['{"type":"agent_settled"}'])
      await turn
    } finally { await chat.dispose() }
  })

  it.each([200, 401])('a recap: Pi and its shell get a ticket too (the gate answers %i)', async (status) => {
    const dir = scratch()
    const server = await gate(status)
    const { eng, record } = engine(dir, () => ({ baseUrl: server.url, key: KEY }))
    const said = await eng.oneShot!({ cwd: dir, model: GATE_MODEL_ID, prompt: 'ZZ-TEST' }).catch((e: Error) => e.message)
    expect(said).toContain(status === 200 ? 'ZZ-TEST-recap' : '401')
    expect(said).not.toContain(KEY)
    expect(server.seen.map((r) => r.headers.authorization)).toEqual(['Bearer ' + KEY])
    expect(readFileSync(record, 'utf8')).toContain('helm-deepseek')
    expect(readFileSync(record, 'utf8')).not.toContain(KEY)
    expect(holding(dir, KEY)).toEqual([])
    expect(readdirSync(join(dir, 'pi', 'keys'))).toEqual([])
  })
})

describe('the address a gate key belongs to', () => {
  it('is HTTPS, or plain HTTP on this computer or inside Tailscale', () => {
    for (const ok of ['https://gate.test/v1', 'http://127.0.0.1:8/v1', 'http://localhost:8', 'http://[::1]:8', 'http://100.64.0.1:8000/v1', 'http://100.127.9.9/v1', 'http://example.ts.net/v1', 'http://[fd7a:115c:a1e0::5]/v1']) expect([ok, privateGateAddress(ok)]).toEqual([ok, true])
    for (const no of ['', 'nonsense', 'http://gate.test/v1', 'http://192.0.2.5/v1', 'http://100.63.0.1/v1', 'http://100.128.0.1/v1', 'http://100.64.0.1.evil.test/v1', 'http://evilts.net/v1', 'http://u:p@100.64.0.1/v1', 'https://u:p@gate.test/v1', 'ftp://127.0.0.1/']) expect([no, privateGateAddress(no)]).toEqual([no, false])
  })

  const setup = async (dir: string, url: string, data: object = {}) => {
    let kept = data as ReturnType<ConstructorParameters<typeof ApiKeyStore>[0]['read']>
    const start = async (address: string) => {
      const file = join(dir, '.env')
      const brains = new Brains({ envFiles: () => [file], writeFile: file, settings: () => DEFAULT_SETTINGS, nodePath: '', env: { PATH: '' }, gate: { DEEPSEEK_GATE_URL: address } })
      await brains.installStore(async () => new ApiKeyStore({ available: () => true, read: () => structuredClone(kept), write: (next) => { kept = structuredClone(next) } }))
      return brains
    }
    return { start, brains: await start(url) }
  }

  it('a changed address does not get the old key; one entered in Settings does, with nothing to paste again', async () => {
    const dir = scratch()
    const [first, second] = [await gate(), await gate()]
    const { start, brains } = await setup(dir, first.url)
    await brains.setGateKey(KEY)
    // Changed outside Settings: no request with the key leaves.
    const moved = await start(second.url)
    expect(moved.gate()).toEqual({ baseUrl: second.url, saved: true })
    const { eng } = engine(dir, () => moved.gate())
    expect((await eng.health()).models![GATE_MODEL_ID]!.ok).toBe(false)
    await expect(eng.oneShot!({ cwd: dir, model: GATE_MODEL_ID, prompt: 'ZZ-TEST' })).rejects.toThrow('no API key')
    expect(second.seen).toEqual([])
    // Changed in Settings, while a chat is open: its next request goes to the new gate with the key.
    const { eng: live, fake } = engine(dir, () => brains.gate())
    const chat = await live.startChat(opts(dir), vi.fn())
    try {
      await ask(fake.calls[0]!.env)
      await brains.setGateUrl(second.url)
      await ask(fake.calls[0]!.env)
    } finally { await chat.dispose() }
    expect([first.seen, second.seen].map((s) => s.map((r) => r.headers.authorization))).toEqual([['Bearer ' + KEY], ['Bearer ' + KEY]])
    expect((await start(second.url)).gate().key).toBe(KEY)
  })

  it('plain HTTP to another machine is refused before any request', async () => {
    const dir = scratch()
    const { brains } = await setup(dir, 'http://gate.test/v1', { gate: { key: KEY, baseUrl: 'http://gate.test/v1' } })
    expect(brains.gate()).toEqual({ baseUrl: 'http://gate.test/v1', saved: true })
    await expect(brains.setGateUrl('http://192.0.2.5/v1')).rejects.toThrow('https')
    expect(brains.gate().baseUrl).toBe('http://gate.test/v1')
  })

  it('the check does not follow a redirect to another address', async () => {
    const other = await gate()
    const server = createServer((_req, res) => { res.writeHead(307, { location: other.url + '/models' }).end() })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    cleanup.push(() => { server.close(); server.closeAllConnections() })
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
    expect((await checkGateHealth({ gateUrl: url, token: KEY })).ok).toBe(false)
    expect(other.seen).toEqual([])
  })
})
