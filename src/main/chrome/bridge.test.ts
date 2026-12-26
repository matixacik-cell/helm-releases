import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { connect, createServer, type AddressInfo, type Socket } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { ChromeBridge, type ChromeLinkStatus } from './bridge'

const ID = 'penmecbckcpkiaonnhmmjjhclgdajlmk'
const SECRET = 'a'.repeat(64)
const bridges: ChromeBridge[] = []
afterEach(async () => { for (const b of bridges.splice(0)) await b.stop() })

async function bridge() {
  const states: ChromeLinkStatus['state'][] = []
  const b = new ChromeBridge({ extensionId: ID, secret: SECRET, port: 0, onStatus: (s) => states.push(s.state) })
  bridges.push(b)
  const port = await b.start()
  return { b, port, states }
}

/** A stand-in for the extension's service worker. */
function extension(port: number, o: { origin?: string; secret?: string; host?: string } = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/chrome`, { headers: { origin: o.origin ?? `chrome-extension://${ID}`, ...(o.host ? { host: o.host } : {}) } })
  const opened = new Promise<boolean>((resolve) => {
    ws.on('open', () => resolve(true))
    ws.on('unexpected-response', () => resolve(false))
    ws.on('error', () => resolve(false))
  })
  const closed = new Promise<number>((resolve) => ws.on('close', (code) => resolve(code)))
  const hello = async () => {
    if (await opened) ws.send(JSON.stringify({ type: 'hello', secret: o.secret ?? SECRET, version: '0.1.0' }))
  }
  return { ws, opened, closed, hello }
}

const until = async (f: () => boolean) => { for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 10)) }

describe('ChromeBridge', () => {
  it('only Tinihero\'s own extension, with this install\'s secret, connects', async () => {
    const { b, port } = await bridge()
    expect(b.status().state).toBe('waiting')
    // A web page (or another extension) cannot open it: its Origin is not Helm's extension.
    expect(await extension(port, { origin: 'https://evil.example' }).opened).toBe(false)
    expect(await extension(port, { origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop' }).opened).toBe(false)
    // DNS rebinding: a host name that is not 127.0.0.1 / localhost on this port.
    expect(await extension(port, { host: `attacker.test:${port}` }).opened).toBe(false)
    const wrong = extension(port, { secret: 'b'.repeat(64) })
    await wrong.hello()
    expect(await wrong.closed).toBe(4003)
    expect(b.connected).toBe(false)
    const ok = extension(port)
    await ok.hello()
    await until(() => b.connected)
    expect(b.status()).toEqual({ state: 'connected', version: '0.1.0' })
    ok.ws.close()
  })

  it('asks the extension and gets its answers; a failure is a plain error; Stop goes both ways', async () => {
    const { b, port, states } = await bridge()
    const ext = extension(port)
    ext.ws.on('message', (raw) => {
      const m = JSON.parse(String(raw)) as { type: string; id: number; op: string }
      if (m.type !== 'cmd') return
      ext.ws.send(JSON.stringify(m.op === 'tabs' ? { type: 'reply', id: m.id, ok: true, result: [{ tabId: 1 }] } : { type: 'reply', id: m.id, ok: false, error: 'No such tab' }))
    })
    await ext.hello()
    await until(() => b.connected)
    expect(await b.request('tabs')).toEqual([{ tabId: 1 }])
    await expect(b.request('info', { tabId: 9 })).rejects.toThrow('No such tab')
    // The user pressed Stop in Chrome.
    ext.ws.send(JSON.stringify({ type: 'stop' }))
    await until(() => b.isStopped)
    expect(b.status().state).toBe('stopped')
    // Helm's own Resume reaches the extension.
    const told = new Promise<string>((r) => ext.ws.on('message', (raw) => { const m = JSON.parse(String(raw)) as { type: string }; if (m.type === 'resume') r(m.type) }))
    b.setStopped(false)
    expect(await told).toBe('resume')
    expect(states).toContain('stopped')
    ext.ws.close()
  })

  it('Chrome going away fails what was asked, and says so', async () => {
    const { b, port } = await bridge()
    const ext = extension(port)
    await ext.hello()
    await until(() => b.connected)
    const asked = b.request('shot', { tabId: 1 })
    ext.ws.close()
    await expect(asked).rejects.toThrow(/Chrome went away/)
    await until(() => !b.connected)
    await expect(b.request('tabs')).rejects.toThrow('NOT_CONNECTED')
    expect(b.status().state).toBe('waiting')
  })
})

describe('a peer that floods pings and never reads the answers', () => {
  const LIMIT = 32 * 1024 * 1024
  /** Bytes of pings sent until the other side hung up. LIMIT = it kept piling up answers. */
  async function flood(sock: Socket, masked: boolean): Promise<number> {
    sock.pause()
    sock.on('error', () => {})
    const ping = Buffer.concat([Buffer.from(masked ? [0x89, 0xfd, 0, 0, 0, 0] : [0x89, 0x7d]), Buffer.alloc(125)])
    const chunk = Buffer.concat(Array(500).fill(ping))
    let sent = 0
    while (!sock.destroyed && sent < LIMIT) {
      sent += chunk.length
      // A write only calls back with an error once the peer has gone.
      if (await new Promise<boolean>((r) => sock.write(chunk, (e) => r(!!e)))) return sent
    }
    return sent
  }

  it('is cut off by the listener for Chrome', async () => {
    const { port } = await bridge()
    const sock = connect(port, '127.0.0.1')
    sock.write(`GET /chrome HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: chrome-extension://${ID}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${Buffer.alloc(16).toString('base64')}\r\n\r\n`)
    const [head] = await once(sock, 'data') as [Buffer]
    expect(String(head)).toContain('101')
    expect(await flood(sock, true)).toBeLessThan(LIMIT)
    sock.destroy()
  }, 30_000)

  it('is cut off by a connection Tinihero opened (as for live speech)', async () => {
    const peer = new Promise<Socket>((resolve) => {
      server.once('connection', (sock) => sock.once('data', (raw) => {
        const key = /sec-websocket-key: (\S+)/i.exec(String(raw))![1]
        const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
        sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
        resolve(sock)
      }))
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const ws = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`, { perMessageDeflate: false, maxPayload: 256 * 1024 })
    const closed = new Promise<void>((r) => ws.on('close', () => r()))
    ws.on('error', () => {})
    const sock = await peer
    expect(await flood(sock, false)).toBeLessThan(LIMIT)
    await closed
    sock.destroy()
    server.close()
  }, 30_000)
  const server = createServer()
})
