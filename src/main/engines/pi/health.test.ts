/**
 * Health check against a local fake gate (no network): 200, 401, refused, timeout.
 */
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { MSG_BAD_KEY, MSG_NO_KEY, MSG_PI_MISSING, MSG_UNREACHABLE } from './errors'
import { checkGateHealth } from './health'
import { createPiEngine } from './index'

const TOKEN = 'health-test-token-0123456789'
const servers: Server[] = []

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((s) => new Promise<void>((r) => {
      s.closeAllConnections()
      s.close(() => r())
    }))
  )
})

async function gate(handler: Parameters<typeof createServer>[1]): Promise<string> {
  const server = createServer(handler)
  servers.push(server)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
}

describe('checkGateHealth', () => {
  it('200 with the right bearer -> online', async () => {
    let seen: { url?: string; auth?: string } = {}
    const url = await gate((req, res) => {
      seen = { url: req.url, auth: req.headers.authorization }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"data":[{"id":"DeepSeek-V4.1-Flash"}]}')
    })
    const h = await checkGateHealth({ gateUrl: `${url}/`, token: TOKEN })
    expect(h).toMatchObject({ ok: true })
    expect(h.detail).toBeUndefined()
    expect(seen).toEqual({ url: '/v1/models', auth: `Bearer ${TOKEN}` })
  })

  it('401 -> offline, key problem (token never in the detail)', async () => {
    const url = await gate((_req, res) => {
      res.writeHead(401)
      res.end('{"error":{"message":"missing or invalid API token"}}')
    })
    const h = await checkGateHealth({ gateUrl: url, token: TOKEN })
    expect(h).toMatchObject({ ok: false, detail: MSG_BAD_KEY })
    expect(JSON.stringify(h)).not.toContain(TOKEN)
  })

  it('other status -> offline with the code', async () => {
    const url = await gate((_req, res) => {
      res.writeHead(503)
      res.end()
    })
    expect(await checkGateHealth({ gateUrl: url, token: TOKEN })).toMatchObject({ ok: false, detail: expect.stringContaining('503') })
  })

  it('connection refused -> offline, fast', async () => {
    const url = await gate(() => {})
    const server = servers.pop()!
    await new Promise<void>((r) => server.close(() => r()))
    const t0 = Date.now()
    const h = await checkGateHealth({ gateUrl: url, token: TOKEN })
    expect(h.ok).toBe(false)
    expect(h.detail).toMatch(/isn't answering/)
    expect(Date.now() - t0).toBeLessThan(1500)
  })

  it('no answer -> times out -> "Is Tailscale on?"', async () => {
    const url = await gate(() => {
      // never respond
    })
    const t0 = Date.now()
    const h = await checkGateHealth({ gateUrl: url, token: TOKEN, timeoutMs: 200 })
    expect(h).toMatchObject({ ok: false, detail: MSG_UNREACHABLE })
    const took = Date.now() - t0
    expect(took).toBeGreaterThanOrEqual(150)
    expect(took).toBeLessThan(1500)
  })

  it('default timeout is 2 s', async () => {
    const url = await gate(() => {})
    const t0 = Date.now()
    const h = await checkGateHealth({ gateUrl: url, token: TOKEN })
    expect(h.detail).toBe(MSG_UNREACHABLE)
    expect(Date.now() - t0).toBeGreaterThanOrEqual(1900)
  }, 5000)

  it('missing token -> offline without calling the gate', async () => {
    let called = false
    const url = await gate((_req, res) => {
      called = true
      res.end()
    })
    expect(await checkGateHealth({ gateUrl: url, token: '  ' })).toMatchObject({ ok: false, detail: MSG_NO_KEY })
    expect(called).toBe(false)
  })
})

describe('engine.health()', () => {
  it('uses the gate URL + token from env', async () => {
    const url = await gate((_req, res) => {
      res.writeHead(200)
      res.end('{}')
    })
    const eng = createPiEngine({
      piBinary: process.execPath,
      env: { DEEPSEEK_GATE_URL: url, DEEPSEEK_GATE_TOKEN: TOKEN }
    })
    expect(await eng.health()).toMatchObject({ ok: true })
  })

  it('reports a missing Pi binary', async () => {
    const eng = createPiEngine({ piBinary: '/nonexistent/pi', env: { DEEPSEEK_GATE_TOKEN: TOKEN } })
    expect(await eng.health()).toMatchObject({ ok: false, detail: MSG_PI_MISSING })
  })
})
