import { request } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { BadCommandError, type Command } from './commands'
import { ControlServer, type BrowserCommandRunner } from './control-server'

class FakeRunner implements BrowserCommandRunner {
  calls: { chatId: string | null; command: Command }[] = []
  async run(chatId: string | null, command: Command): Promise<unknown> {
    this.calls.push({ chatId, command })
    if (command.name === 'click' && 'ref' in command.target && command.target.ref === 'e404') {
      throw new BadCommandError('No element "e404" on the page now.')
    }
    if (command.name === 'reload') throw new Error('boom')
    return { echoed: command.name }
  }
}

interface Reply {
  status: number
  body: { ok: boolean; result?: unknown; error?: string }
}

function call(port: number, opts: { path?: string; method?: string; headers?: Record<string, string>; body?: string }): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, path: opts.path ?? '/v1/command', method: opts.method ?? 'POST', headers: opts.headers },
      (res) => {
        let data = ''
        res.on('data', (c) => (data += c))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(data || '{}') }))
      }
    )
    req.on('error', reject)
    if (opts.body !== undefined) req.write(opts.body)
    req.end()
  })
}

let server: ControlServer | null = null
afterEach(async () => {
  await server?.stop()
  server = null
})

async function start(): Promise<{ port: number; token: string; runner: FakeRunner }> {
  const runner = new FakeRunner()
  server = new ControlServer(runner)
  const info = await server.start()
  return { port: info.port, token: info.token, runner }
}

const json = (token: string) => ({ authorization: `Bearer ${token}`, 'content-type': 'application/json' })

describe('ControlServer', () => {
  it('listens on 127.0.0.1 with a long random token', async () => {
    const { token } = await start()
    expect(server!.address!.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    expect(token).toMatch(/^[0-9a-f]{64}$/)
    expect(new ControlServer(new FakeRunner()).token).not.toBe(token)
  })

  it('runs a valid command for the given chat', async () => {
    const { port, token, runner } = await start()
    const r = await call(port, { headers: json(token), body: JSON.stringify({ chat: 'chat-1', command: 'click', args: { ref: 'e3' } }) })
    expect(r).toEqual({ status: 200, body: { ok: true, result: { echoed: 'click' } } })
    expect(runner.calls).toEqual([{ chatId: 'chat-1', command: { name: 'click', target: { ref: 'e3' } } }])
  })

  it('passes a null chat when none is given', async () => {
    const { port, token, runner } = await start()
    await call(port, { headers: json(token), body: JSON.stringify({ command: 'snapshot' }) })
    expect(runner.calls[0]?.chatId).toBeNull()
  })

  it('requires the token', async () => {
    const { port, token, runner } = await start()
    const body = JSON.stringify({ command: 'snapshot' })
    expect((await call(port, { body })).status).toBe(401)
    expect((await call(port, { headers: { authorization: 'Bearer nope' }, body })).status).toBe(401)
    expect((await call(port, { headers: { authorization: `Bearer ${token}x` }, body })).status).toBe(401)
    expect((await call(port, { headers: { authorization: token }, body })).status).toBe(401)
    expect((await call(port, { path: '/v1/health', method: 'GET' })).status).toBe(401)
    expect(runner.calls).toHaveLength(0)
  })

  it('refuses requests coming from a web page (Origin) or a foreign Host', async () => {
    const { port, token, runner } = await start()
    const body = JSON.stringify({ command: 'snapshot' })
    expect((await call(port, { headers: { ...json(token), origin: 'http://evil.example' }, body })).status).toBe(403)
    expect((await call(port, { headers: { ...json(token), host: `evil.example:${port}` }, body })).status).toBe(403)
    expect((await call(port, { headers: { ...json(token), host: `localhost:${port}` }, body })).status).toBe(200)
    expect(runner.calls).toHaveLength(1)
  })

  it('rejects bad commands and arguments with 400 before running anything', async () => {
    const { port, token, runner } = await start()
    const cases = [
      { command: 'rm_rf' },
      { command: 'click', args: {} },
      { command: 'navigate', args: { url: 7 } },
      { command: 'snapshot', chat: '../../etc' },
      { command: 'snapshot', chat: 5 }
    ]
    for (const c of cases) {
      const r = await call(port, { headers: json(token), body: JSON.stringify(c) })
      expect(r.status).toBe(400)
      expect(r.body.ok).toBe(false)
      expect(r.body.error).toBeTruthy()
    }
    expect((await call(port, { headers: json(token), body: 'not json' })).status).toBe(400)
    expect((await call(port, { headers: json(token), body: '[1,2]' })).status).toBe(400)
    expect(runner.calls).toHaveLength(0)
  })

  it('maps runner errors: page problems 400, crashes 500', async () => {
    const { port, token } = await start()
    const notFound = await call(port, { headers: json(token), body: JSON.stringify({ command: 'click', args: { ref: 'e404' } }) })
    expect(notFound.status).toBe(400)
    expect(notFound.body.error).toMatch(/No element "e404"/)
    const crash = await call(port, { headers: json(token), body: JSON.stringify({ command: 'reload' }) })
    expect(crash.status).toBe(500)
    expect(crash.body.error).toBe('boom')
  })

  it('health, unknown paths, wrong methods and huge bodies', async () => {
    const { port, token } = await start()
    expect(await call(port, { path: '/v1/health', method: 'GET', headers: json(token) })).toEqual({ status: 200, body: { ok: true } })
    expect((await call(port, { path: '/nope', method: 'GET', headers: json(token) })).status).toBe(404)
    expect((await call(port, { method: 'GET', headers: json(token) })).status).toBe(405)
    const huge = JSON.stringify({ command: 'navigate', args: { url: 'x'.repeat(300 * 1024) } })
    const r = await call(port, { headers: json(token), body: huge }).catch(() => ({ status: 413, body: { ok: false } }))
    expect(r.status).toBe(413)
  })
})

it('refuses another Dot’s chat id before the command touches its browser', async () => {
  const calls: (string | null)[] = []
  const scoped = new ControlServer({ run: async (id) => { calls.push(id); return true } }, { scoped: true, socket: false })
  const { url } = await scoped.start()
  try {
    const send = (chat: string, token: string) => fetch(`${url}/v1/command`, {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ chat, command: 'snapshot' })
    })
    expect((await send('dot_other', scoped.tokenFor('dot_beacon'))).status).toBe(401)
    expect((await send('dot_beacon', scoped.tokenFor('dot_beacon'))).status).toBe(200)
    expect(calls).toEqual(['dot_beacon'])
  } finally {
    await scoped.stop()
  }
})
