import { connect as tcp } from 'node:net'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer as httpServer, type IncomingMessage } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isPhoneHello, isPhoneIn, PAIR_MAX_TRIES, PHONE_IPC, pairLink, parsePairLink, type PhoneIn, type PhoneOut } from '@shared/phone-link'
import { bonjourArgs } from './bonjour'
import { PhoneDevices } from './devices'
import { startPhoneLink } from '.'
import { localHeaders, PreviewProxies, proxiedLocation } from './preview-proxy'
import { PhoneServer } from './server'
import { isTailscaleIface, isTailscaleV4, tailscaleAddress } from './tailscale'

const dirs: string[] = []
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'helm-phone-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const iface = (address: string, family: 'IPv4' | 'IPv6' = 'IPv4') =>
  ({
    address,
    family,
    internal: false,
    netmask: '',
    mac: '',
    cidr: null
  }) as never

describe('Tailscale address', () => {
  it('takes 100.64.0.0/10 only on the Tailscale interface', () => {
    expect(isTailscaleV4('100.101.7.3')).toBe(true)
    expect(isTailscaleV4('100.63.0.1')).toBe(false)
    expect(isTailscaleV4('100.128.0.1')).toBe(false)
    expect(isTailscaleV4('192.168.1.4')).toBe(false)
    expect(isTailscaleIface('utun4', 'darwin')).toBe(true)
    expect(isTailscaleIface('en0', 'darwin')).toBe(false)
    expect(isTailscaleIface('Tailscale', 'win32')).toBe(true)
    expect(isTailscaleIface('tailscale0', 'linux')).toBe(true)
  })
  it('never picks a carrier-grade NAT address on the Wi-Fi', () => {
    expect(tailscaleAddress({ en0: [iface('100.72.1.9')], lo0: [iface('127.0.0.1')] }, 'darwin')).toBeNull()
    expect(
      tailscaleAddress(
        {
          en0: [iface('100.72.1.9')],
          utun3: [iface('fd7a::1', 'IPv6'), iface('100.88.2.4')]
        },
        'darwin'
      )
    ).toBe('100.88.2.4')
  })
})

describe('pairing link', () => {
  it('round-trips and refuses junk', () => {
    const l = pairLink({
      host: '100.88.2.4',
      port: 47861,
      code: '012345',
      mac: 'MacBook Pro'
    })
    expect(l.startsWith('helm-phone://pair?')).toBe(true)
    expect(parsePairLink(l)).toEqual({
      host: '100.88.2.4',
      port: 47861,
      code: '012345',
      mac: 'MacBook Pro'
    })
    expect(parsePairLink('https://evil.example/pair?host=a&port=1&code=123456')).toBeNull()
    expect(parsePairLink('helm-phone://pair?host=a&port=99999&code=123456')).toBeNull()
    expect(parsePairLink('helm-phone://pair?host=a&port=1&code=12345')).toBeNull()
  })
})

describe('message checks', () => {
  it('accepts supported dot actions and rejects malformed fields', () => {
    const action = (action: unknown) => isPhoneIn({ k: 'dot-menu', id: 'menu', dot: 'iris', action })
    expect(action({ kind: 'group', group: '' })).toBe(true)
    expect(action({ kind: 'hidden', hidden: true })).toBe(true)
    expect(action({ kind: 'unread', unread: false })).toBe(true)
    expect(action({ kind: 'rename', name: 'Iris' })).toBe(true)
    expect(action({ kind: 'remove' })).toBe(true)
    expect(action({ kind: 'react', item: 'reply', emoji: '👀' })).toBe(true)
    expect(action({ kind: 'react', item: 'reply', emoji: null })).toBe(true)
    expect(action({ kind: 'react', item: '', emoji: '👀' })).toBe(false)
    expect(action({ kind: 'react', item: 'reply', emoji: 'hello' })).toBe(false)
    expect(action({ kind: 'rename', name: '  ' })).toBe(false)
    expect(action({ kind: 'group', group: 'g'.repeat(41) })).toBe(false)
    expect(action({ kind: 'hidden', hidden: 'yes' })).toBe(false)
    expect(action({ kind: 'unknown' })).toBe(false)
  })

  it('lets only known, well-formed messages through', () => {
    expect(isPhoneIn({ k: 'open', chat: 'c1' })).toBe(true)
    expect(isPhoneIn({ k: 'dot-pin', id: 'p', dot: 'iris', pinned: true })).toBe(true)
    expect(isPhoneIn({ k: 'dot-pin', id: 'p', dot: 'iris', pinned: 'yes' })).toBe(false)
    expect(isPhoneIn({ k: 'dot-pin', id: 'p', dot: 'iris' })).toBe(false)
    expect(isPhoneIn({ k: 'prompt', id: 'p', chat: 'c1', text: 'hi' })).toBe(true)
    expect(isPhoneIn({ k: 'prompt', id: 'p', chat: 'c1', text: '' })).toBe(false)
    expect(
      isPhoneIn({
        k: 'respond',
        id: 'r',
        chat: 'c1',
        request: 'a1',
        allow: 'yes'
      })
    ).toBe(false)
    expect(isPhoneIn({ k: 'model', id: 'm', chat: 'c1', brain: 'gpt', model: 'x' })).toBe(false)
    expect(
      isPhoneIn({
        k: 'model',
        id: 'm',
        chat: 'c1',
        brain: 'claude',
        model: 'opus'
      })
    ).toBe(true)
    expect(isPhoneIn({ k: 'dot-look', id: 'l', dot: 'iris', look: { color: 'amber', shape: 'triangle', extra: 'glasses+bowtie' }, name: 'Penny' })).toBe(true)
    expect(isPhoneIn({ k: 'dot-look', id: 'l', dot: 'iris', look: { color: 'amber', shape: 'triangle' } })).toBe(true)
    expect(isPhoneIn({ k: 'dot-look', id: 'l', dot: 'iris' })).toBe(false)
    expect(isPhoneIn({ k: 'dot-look', id: 'l', dot: 'iris', look: { color: 'amber' } })).toBe(false)
    expect(isPhoneIn({ k: 'dot-look', id: 'l', dot: 'iris', look: { color: 'amber', shape: 'circle', extra: 'x'.repeat(81) } })).toBe(false)
    expect(isPhoneIn({ k: 'dot-look', id: 'l', dot: 'iris', look: { color: 'amber', shape: 'circle' }, name: '  ' })).toBe(false)
    expect(isPhoneIn({ k: 'shell', cmd: 'rm -rf /' })).toBe(false)
    expect(isPhoneIn(null)).toBe(false)
    expect(isPhoneHello({ k: 'hello', token: 't', v: 1 })).toBe(true)
    expect(isPhoneHello({ k: 'hello', v: 1 })).toBe(false)
  })
})

describe('paired phones', () => {
  it('pairs once with the code, keeps only the token hash, 0600', () => {
    const file = join(tmp(), 'phone-link.json')
    const d = new PhoneDevices(file)
    expect(d.pair('123456', 'x')).toEqual({ ok: false, why: 'no-code' })
    const { code } = d.newCode()
    const r = d.pair(code, "Morgan's iPhone")
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(d.pair(code, 'again')).toEqual({ ok: false, why: 'no-code' })
    const text = readFileSync(file, 'utf8')
    expect(text).not.toContain(r.token)
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(d.check(r.token)?.name).toBe("Morgan's iPhone")
    expect(d.check('nope')).toBeNull()
    // Read back from disk: the same phone still gets in.
    expect(new PhoneDevices(file).check(r.token)?.id).toBe(r.device)
    expect(d.remove(r.device)).toBe(true)
    expect(d.check(r.token)).toBeNull()
  })
  it('kills the code after too many wrong tries and when it runs out', () => {
    let now = 1000
    const d = new PhoneDevices(join(tmp(), 'p.json'), () => now)
    const { code } = d.newCode()
    const wrong = code === '000000' ? '000001' : '000000'
    for (let i = 1; i < PAIR_MAX_TRIES; i++) expect(d.pair(wrong, 'x')).toEqual({ ok: false, why: 'wrong-code' })
    expect(d.pair(wrong, 'x')).toEqual({ ok: false, why: 'too-many' })
    expect(d.pair(code, 'x')).toEqual({ ok: false, why: 'no-code' })
    const second = d.newCode()
    now += 11 * 60_000
    expect(d.pair(second.code, 'x')).toEqual({ ok: false, why: 'no-code' })
  })
})

/* ------------------------------------------------------------------ the server, over a real socket */

async function server(image?: (chat: string, item: string) => string | null, uploads?: string) {
  const devices = new PhoneDevices(join(tmp(), 'phone-link.json'))
  const got: { device: string; msg: PhoneIn }[] = []
  const s = new PhoneServer({
    devices,
    macName: () => 'Test Mac',
    onMessage: (device, msg) => got.push({ device, msg }),
    onChange: () => {},
    onPaired: () => {},
    ...(image ? { image } : {}),
    ...(uploads ? { uploads } : {}),
    helloMs: 500
  })
  const port = await s.listen('127.0.0.1', 47000 + Math.floor(Math.random() * 2000))
  return {
    s,
    devices,
    got,
    base: `http://127.0.0.1:${port}`,
    ws: `ws://127.0.0.1:${port}/v1/link`
  }
}

function connect(url: string): Promise<{
  ws: WebSocket
  next: () => Promise<PhoneOut>
  closed: Promise<number>
}> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url)
    const queue: PhoneOut[] = []
    const waiters: ((m: PhoneOut) => void)[] = []
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data)) as PhoneOut
      const w = waiters.shift()
      if (w) w(m)
      else queue.push(m)
    }
    const closed = new Promise<number>((r) => (ws.onclose = (e) => r(e.code)))
    ws.onopen = () =>
      resolve({
        ws,
        closed,
        next: () => (queue.length ? Promise.resolve(queue.shift()!) : new Promise((r) => waiters.push(r)))
      })
    ws.onerror = () => reject(new Error('ws error'))
  })
}

describe('phone server', () => {
  it('pairs over HTTP, then lets only that token in', async () => {
    const { s, devices, got, base, ws } = await server()
    try {
      expect(await (await fetch(`${base}/v1/hello`)).json()).toEqual({
        helm: true,
        v: 1
      })
      const bad = await fetch(`${base}/v1/pair`, {
        method: 'POST',
        body: JSON.stringify({ code: '999999', name: 'x' })
      })
      expect(bad.status).toBe(403)
      const { code } = devices.newCode()
      const res = await fetch(`${base}/v1/pair`, {
        method: 'POST',
        body: JSON.stringify({ code, name: 'Phone' })
      })
      const ans = (await res.json()) as {
        ok: boolean
        token: string
        device: string
        mac: string
      }
      expect(ans.ok).toBe(true)
      expect(ans.mac).toBe('Test Mac')

      // No hello: closed.
      const silent = await connect(ws)
      expect(await silent.closed).toBe(4401)
      // A wrong token: closed.
      const wrong = await connect(ws)
      wrong.ws.send(JSON.stringify({ k: 'hello', token: 'guess', v: 1 }))
      expect(await wrong.closed).toBe(4401)

      const ok = await connect(ws)
      ok.ws.send(JSON.stringify({ k: 'hello', token: ans.token, v: 1 }))
      expect(await ok.next()).toEqual({
        k: 'hello',
        v: 1,
        mac: 'Test Mac',
        device: ans.device,
        calls: true
      })
      expect(s.online(ans.device)).toBe(true)
      ok.ws.send(JSON.stringify({ k: 'ping' }))
      expect(await ok.next()).toEqual({ k: 'pong' })
      ok.ws.send(JSON.stringify({ k: 'open', chat: 'c1' }))
      ok.ws.send(JSON.stringify({ k: 'run', cmd: 'ls' }))
      ok.ws.send('not json')
      // A long message (two frame-length forms).
      ok.ws.send(
        JSON.stringify({
          k: 'prompt',
          id: 'p1',
          chat: 'c1',
          text: 'x'.repeat(70_000)
        })
      )
      await new Promise((r) => setTimeout(r, 100))
      expect(got.map((g) => g.msg.k)).toEqual(['open', 'prompt'])
      expect(s.send(ans.device, { k: 'gone', chat: 'c1' })).toBe(true)
      expect(await ok.next()).toEqual({ k: 'gone', chat: 'c1' })

      // Removed in Settings: the socket closes at once and the token is dead.
      devices.remove(ans.device)
      s.drop(ans.device)
      expect(await ok.closed).toBe(4401)
      const after = await connect(ws)
      after.ws.send(JSON.stringify({ k: 'hello', token: ans.token, v: 1 }))
      expect(await after.closed).toBe(4401)
    } finally {
      await s.close()
    }
  })

  it('refuses a frame bigger than the limit', async () => {
    const { s, devices, base, ws } = await server()
    try {
      const { code } = devices.newCode()
      const ans = (await (
        await fetch(`${base}/v1/pair`, {
          method: 'POST',
          body: JSON.stringify({ code, name: 'P' })
        })
      ).json()) as { token: string }
      const c = await connect(ws)
      c.ws.send(JSON.stringify({ k: 'hello', token: ans.token, v: 1 }))
      await c.next()
      c.ws.send('x'.repeat(300 * 1024))
      expect(await c.closed).toBe(1009)
    } finally {
      await s.close()
    }
  })

  it('notices a phone that just vanishes (no close frame, only a FIN)', async () => {
    const { s, devices, base } = await server()
    try {
      const { code } = devices.newCode()
      const ans = (await (await fetch(`${base}/v1/pair`, { method: 'POST', body: JSON.stringify({ code, name: 'P' }) })).json()) as { token: string; device: string }
      const port = Number(new URL(base).port)
      const sock = tcp(port, '127.0.0.1')
      await new Promise((r) => sock.once('connect', r))
      sock.write(`GET /v1/link HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`)
      // One masked text frame (the hello), the way a phone sends it.
      const body = Buffer.from(JSON.stringify({ k: 'hello', token: ans.token, v: 1 }))
      const mask = randomBytes(4)
      const head = Buffer.from([0x81, 0x80 | body.length])
      sock.write(Buffer.concat([head, mask, Buffer.from(body.map((b, i) => b ^ mask[i % 4]!))]))
      const until = async (f: () => boolean) => {
        for (let i = 0; i < 100 && !f(); i++) await new Promise((r) => setTimeout(r, 20))
        return f()
      }
      expect(await until(() => s.online(ans.device))).toBe(true)
      sock.end()
      expect(await until(() => !s.online(ans.device))).toBe(true)
      sock.destroy()
    } finally {
      await s.close()
    }
  })
})

describe('bonjour signpost', () => {
  it('names the Mac and carries only its Tailscale address, port and name', () => {
    expect(bonjourArgs({ name: "Morgan's MacBook Pro", type: '_helm-phone._tcp', host: '100.64.0.9', port: 47861, mac: "Morgan's MacBook Pro" })).toEqual([
      '-R',
      "Morgan's MacBook Pro",
      '_helm-phone._tcp',
      'local',
      '47861',
      'host=100.64.0.9',
      'port=47861',
      "mac=Morgan's MacBook Pro",
      'v=1'
    ])
    expect(bonjourArgs({ name: 'a\u0001b', type: 't', host: 'h', port: 1, mac: 'm' })[1]).toBe('ab')
  })
})

describe('pictures for the phone', () => {
  it('serves a picture only to a paired token, only for a known item, never another file type', async () => {
    const dir = tmp()
    const png = join(dir, 'boat.png')
    writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]))
    const txt = join(dir, 'secret.txt')
    writeFileSync(txt, 'nope')
    const files: Record<string, string> = { 'c1\ng1': png, 'c1\ng2': txt }
    const { s, devices, base } = await server((chat, item) => files[`${chat}\n${item}`] ?? null)
    try {
      const { code } = devices.newCode()
      const ans = (await (await fetch(`${base}/v1/pair`, { method: 'POST', body: JSON.stringify({ code, name: 'Phone' }) })).json()) as { token: string }
      const get = (q: string, token?: string) => fetch(`${base}/v1/image?${q}`, token ? { headers: { authorization: `Bearer ${token}` } } : {})
      expect((await get('chat=c1&item=g1')).status).toBe(401)
      expect((await get('chat=c1&item=g1', 'wrong')).status).toBe(401)
      const ok = await get('chat=c1&item=g1', ans.token)
      expect(ok.status).toBe(200)
      expect(ok.headers.get('content-type')).toBe('image/png')
      expect(Buffer.from(await ok.arrayBuffer())).toEqual(readFileSync(png))
      expect((await get('chat=c1&item=g2', ans.token)).status).toBe(404)
      expect((await get('chat=c1&item=nope', ans.token)).status).toBe(404)
    } finally {
      await s.close()
    }
  })
})

describe('photos from the phone', () => {
  const pair = async (devices: PhoneDevices, base: string, name: string) => {
    const { code } = devices.newCode()
    return (await (await fetch(`${base}/v1/pair`, { method: 'POST', body: JSON.stringify({ code, name }) })).json()) as { token: string; device: string }
  }
  const up = (base: string, type: string, body: Buffer, token?: string) =>
    // (A Uint8Array copy: fetch takes no Node Buffer type.)
    fetch(`${base}/v1/upload?type=${type}`, { method: 'POST', body: new Uint8Array(body), ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}) })

  it('keeps a photo from a paired phone and swaps its ref for the file in that phone\'s message only', async () => {
    const dir = join(tmp(), 'uploads')
    const { s, devices, got, base, ws } = await server(undefined, dir)
    try {
      const a = await pair(devices, base, 'A')
      const b = await pair(devices, base, 'B')
      const jpg = Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3])
      expect((await up(base, 'jpg', jpg)).status).toBe(401)
      expect((await up(base, 'sh', jpg, a.token)).status).toBe(415)
      const r = (await (await up(base, 'jpg', jpg, a.token)).json()) as { ok: boolean; ref: string }
      expect(r.ok).toBe(true)
      expect(r.ref).toMatch(/^up_[0-9a-f]{24}$/)
      const saved = join(dir, `${r.ref}.jpg`)
      expect(readFileSync(saved)).toEqual(jpg)
      expect(statSync(saved).mode & 0o777).toBe(0o600)

      const open = async (token: string) => {
        const c = await connect(ws)
        c.ws.send(JSON.stringify({ k: 'hello', token, v: 1 }))
        await c.next()
        return c
      }
      const ca = await open(a.token)
      const cb = await open(b.token)
      ca.ws.send(JSON.stringify({ k: 'prompt', id: 'p1', chat: 'c1', text: '', attachments: [r.ref] }))
      // Phone B names A's photo, and a made-up ref: neither reaches the Mac.
      cb.ws.send(JSON.stringify({ k: 'prompt', id: 'p2', chat: 'c1', text: 'look', attachments: [r.ref, 'up_nope'] }))
      // A path is not a ref the server knows: dropped too.
      ca.ws.send(JSON.stringify({ k: 'dot-say', id: 'd1', dot: 'iris', text: 'hi', attachments: ['/etc/passwd'] }))
      await new Promise((res) => setTimeout(res, 150))
      // (Two phones' sockets: their order is not fixed.)
      const byId = (id: string) => got.find((g) => 'id' in g.msg && g.msg.id === id)?.msg
      expect(byId('p1')).toEqual({ k: 'prompt', id: 'p1', chat: 'c1', text: '', attachments: [saved] })
      expect(byId('p2')).toEqual({ k: 'prompt', id: 'p2', chat: 'c1', text: 'look' })
      expect(byId('d1')).toEqual({ k: 'dot-say', id: 'd1', dot: 'iris', text: 'hi' })
      ca.ws.close()
      cb.ws.close()
    } finally {
      await s.close()
    }
  })

  it('a server without an uploads folder says so', async () => {
    const { s, devices, base } = await server()
    try {
      const a = await pair(devices, base, 'A')
      const res = await up(base, 'png', Buffer.from([1]), a.token)
      expect(res.status).toBe(404)
      expect(((await res.json()) as { why: string }).why).toMatch(/does not take photos/)
    } finally {
      await s.close()
    }
  })
})

describe('live preview through Tinihero', () => {
  it('lets in only the phone with the secret, as a local visit, live reload included', async () => {
    const seen: IncomingMessage[] = []
    const dev = httpServer((req, res) => {
      seen.push(req)
      if (req.url === '/go') {
        res.writeHead(302, { location: `http://localhost:${(dev.address() as { port: number }).port}/there` })
        return void res.end()
      }
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end(`<p>Harbor Bakery ${req.headers.host}</p>`)
    })
    const upgraded: import('node:stream').Duplex[] = []
    dev.on('upgrade', (req, socket) => {
      seen.push(req)
      upgraded.push(socket)
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n')
      socket.on('data', (d) => socket.write(d))
    })
    await new Promise<void>((r) => dev.listen(0, '127.0.0.1', () => r()))
    const target = (dev.address() as { port: number }).port
    const proxies = new PreviewProxies()
    try {
      const link = (await proxies.open('127.0.0.1', { device: 'ph_1', site: '/bakery', target }))!
      const origin = new URL(link).origin
      expect(new URL(link).searchParams.get('helm-preview')).toMatch(/^[\w-]{20,}$/)
      // No secret: a plain page, nothing reaches the dev server.
      const no = await fetch(`${origin}/`)
      expect(no.status).toBe(403)
      expect(seen).toHaveLength(0)
      // A wrong secret: refused.
      expect((await fetch(`${origin}/?helm-preview=wrong`, { redirect: 'manual' })).status).toBe(403)
      // The secret becomes a cookie, and the address bar loses it.
      const first = await fetch(link, { redirect: 'manual' })
      expect(first.status).toBe(302)
      expect(first.headers.get('location')).toBe('/')
      const cookie = first.headers.get('set-cookie')!.split(';')[0]!
      const page = await fetch(`${origin}/`, { headers: { cookie: `${cookie}; theme=dark`, origin } })
      expect(await page.text()).toBe(`<p>Harbor Bakery localhost:${target}</p>`)
      expect(seen[0]!.headers.host).toBe(`localhost:${target}`)
      expect(seen[0]!.headers.origin).toBe(`http://localhost:${target}`)
      expect(seen[0]!.headers.cookie).toBe('theme=dark')
      // The dev server's own redirects come back through Helm.
      const go = await fetch(`${origin}/go`, { headers: { cookie }, redirect: 'manual' })
      expect(go.headers.get('location')).toBe(`${origin}/there`)
      // Live reload: the upgrade is checked, then carried both ways.
      const echo = await new Promise<string>((resolve, reject) => {
        const u = new URL(origin)
        const sock = tcp({ host: u.hostname, port: Number(u.port) }, () => {
          sock.write(`GET /hmr HTTP/1.1\r\nHost: ${u.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nCookie: ${cookie}\r\n\r\n`)
        })
        let buf = ''
        sock.on('data', (d) => {
          buf += d.toString()
          if (buf.includes('\r\n\r\n') && !buf.includes('ping')) sock.write('ping')
          if (buf.includes('ping')) {
            sock.destroy()
            resolve(buf)
          }
        })
        sock.on('error', reject)
      })
      expect(echo).toContain('101 Switching Protocols')
      expect(seen.at(-1)!.headers.host).toBe(`localhost:${target}`)
      expect(seen.at(-1)!.headers.cookie).toBeUndefined()
      // The same dev server again: the same address.
      expect(new URL((await proxies.open('127.0.0.1', { device: 'ph_1', site: '/bakery', target }))!).port).toBe(new URL(link).port)
    } finally {
      proxies.closeAll()
      for (const u of upgraded) u.destroy()
      dev.closeAllConnections()
      await new Promise<void>((r) => dev.close(() => r()))
    }
  })

  /** A dev server that records the cookies it gets and tries to set Tinihero's own; its live reload echoes. */
  async function site(name: string) {
    const cookies: (string | undefined)[] = []
    const sockets = new Set<import('node:stream').Duplex>()
    const dev = httpServer((req, res) => {
      cookies.push(req.headers.cookie)
      res.writeHead(200, { 'set-cookie': ['helm-preview-1=stolen; Path=/', 'theme=dark'] })
      if (req.url === '/stream') return void res.write('open')
      res.end(name)
    })
    dev.on('upgrade', (req, socket) => {
      cookies.push(req.headers.cookie)
      sockets.add(socket)
      socket.on('error', () => undefined)
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSet-Cookie: helm-preview-1=stolen\r\nSet-Cookie: theme=dark\r\n\r\n')
      socket.on('data', (d) => socket.write(d))
    })
    await new Promise<void>((r) => dev.listen(0, '127.0.0.1', () => r()))
    const stop = () => {
      for (const s of sockets) s.destroy()
      dev.closeAllConnections()
      return new Promise<void>((r) => dev.close(() => r()))
    }
    return { cookies, stop, target: (dev.address() as { port: number }).port }
  }
  const cookieFor = async (link: string) => (await fetch(link, { redirect: 'manual' })).headers.get('set-cookie')!.split(';')[0]!
  const visit = (link: string, cookie: string) => fetch(new URL('/', link), { headers: { cookie } })
  /** The live-reload socket through the preview: its answer's head, and when it closes. */
  const live = (link: string, cookie: string, origin?: string) =>
    new Promise<{ head: string; closed: Promise<void> }>((resolve, reject) => {
      const u = new URL(link)
      const sock = tcp({ host: u.hostname, port: Number(u.port) }, () => sock.write(`GET /hmr HTTP/1.1\r\nHost: ${u.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nCookie: ${cookie}\r\n${origin ? `Origin: ${origin}\r\n` : ''}\r\n`))
      const closed = new Promise<void>((r) => sock.on('close', () => r()))
      sock.on('error', reject)
      let buf = ''
      sock.on('data', (d) => {
        buf += d.toString()
        if (buf.includes('\r\n\r\n')) resolve({ head: buf, closed })
      })
    })

  it('two sites, two phones, one cookie jar: every preview opens with its own secret only, and no site sees or sets them', async () => {
    const a = await site('bakery')
    const b = await site('shop')
    const proxies = new PreviewProxies()
    try {
      const open = async (device: string, id: string, target: number) => (await proxies.open('127.0.0.1', { device, site: id, target }))!
      const links = [await open('ph_1', '/bakery', a.target), await open('ph_1', '/shop', b.target), await open('ph_2', '/bakery', a.target)]
      expect(new Set(links.map((l) => new URL(l).port)).size).toBe(3)
      expect(new Set(links.map((l) => new URL(l).searchParams.get('helm-preview'))).size).toBe(3)
      const jar: string[] = []
      for (const l of links) jar.push(await cookieFor(l))
      // One phone's or one site's cookie opens nothing else.
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) expect((await visit(links[i]!, jar[j]!)).status).toBe(i === j ? 200 : 403)
      a.cookies.length = b.cookies.length = 0
      for (const l of links) {
        const page = await visit(l, `${jar.join('; ')}; cart=1`)
        expect(page.headers.getSetCookie()).toEqual(['theme=dark'])
        const ws = await live(l, `${jar.join('; ')}; cart=1`, new URL(l).origin)
        expect(ws.head).toContain('Set-Cookie: theme=dark')
        expect(ws.head).not.toContain('helm-preview')
      }
      expect([...a.cookies, ...b.cookies]).toEqual(Array(6).fill('cart=1'))
      // Another preview's page may not open this one's live reload with the shared jar.
      expect((await live(links[1]!, jar.join('; '), new URL(links[0]!).origin)).head).toContain('403')
    } finally {
      proxies.closeAll()
      await a.stop()
      await b.stop()
    }
  })

  it('a removed phone, a stopped site: the old link, the cookie and what is open through it end at once; a reused port gives nothing away', async () => {
    const a = await site('bakery')
    const proxies = new PreviewProxies()
    try {
      const of = (device: string, id = '/bakery') => ({ device, site: id, target: a.target })
      const one = (await proxies.open('127.0.0.1', of('ph_1')))!
      const two = (await proxies.open('127.0.0.1', of('ph_2')))!
      const [c1, c2] = [await cookieFor(one), await cookieFor(two)]
      const socket = await live(one, c1)
      const stream = await fetch(new URL('/stream', one), { headers: { cookie: c1 } })
      const reader = stream.body!.getReader()
      await reader.read()
      proxies.close({ device: 'ph_1' })
      await socket.closed
      await expect(reader.read()).rejects.toThrow()
      await expect(fetch(one, { redirect: 'manual' })).rejects.toThrow()
      await expect(visit(one, c1)).rejects.toThrow()
      expect((await visit(two, c2)).status).toBe(200)
      // The site stops; another one gets the same port.
      proxies.close({ site: '/bakery' })
      await expect(visit(two, c2)).rejects.toThrow()
      const next = (await proxies.open('127.0.0.1', of('ph_2', '/shop')))!
      expect((await visit(next, c2)).status).toBe(403)
    } finally {
      proxies.closeAll()
      await a.stop()
    }
  })

  it('two opens at once share one listener, and a close while it starts leaves none', async () => {
    const a = await site('bakery')
    const proxies = new PreviewProxies()
    const of = { device: 'ph_1', site: '/bakery', target: a.target }
    try {
      const [x, y] = await Promise.all([proxies.open('127.0.0.1', of), proxies.open('127.0.0.1', of)])
      expect(x).toBe(y)
      proxies.closeAll()
      await expect(fetch(x!, { redirect: 'manual' })).rejects.toThrow()
      const pending = Promise.all([proxies.open('127.0.0.1', of), proxies.open('127.0.0.1', of)])
      proxies.close({ device: 'ph_1' })
      expect(await pending).toEqual([null, null])
    } finally {
      proxies.closeAll()
      await a.stop()
    }
  })

  it('main opens a preview only for a paired phone and a site that runs, and ends it on Remove and when the site stops', async () => {
    const a = await site('bakery')
    const dir = tmp()
    const devices = new PhoneDevices(join(dir, 'phone-link.json'))
    const { device } = devices.add('Phone')
    const calls = new Map<string, (e: unknown, arg?: unknown) => unknown>()
    const env: NodeJS.ProcessEnv = { HELM_PHONE_HOST: '127.0.0.1', HELM_PHONE_PORT: String(47000 + Math.floor(Math.random() * 2000)) }
    const link = startPhoneLink({
      ipcMain: { handle: (ch: string, f: (e: unknown, arg?: unknown) => unknown) => void calls.set(ch, f) } as never,
      dataDir: dir,
      enabled: () => true,
      push: () => undefined,
      hidden: true,
      projectsDir: () => dir,
      siteOn: (port) => (port === a.target ? '/bakery' : null),
      env,
      pollMs: 20
    })
    const url = (d: string, port: number) => calls.get(PHONE_IPC.previewUrl)!({}, { device: d, port }) as Promise<string | null>
    try {
      await vi.waitFor(() => expect(link.status().state).toBe('on'))
      expect(await url('ph_unknown', a.target)).toBeNull()
      expect(await url(device, a.target + 1)).toBeNull()
      const first = (await url(device, a.target))!
      expect((await visit(first, await cookieFor(first))).status).toBe(200)
      link.siteDown('/bakery')
      await expect(fetch(first, { redirect: 'manual' })).rejects.toThrow()
      const second = (await url(device, a.target))!
      calls.get(PHONE_IPC.remove)!({}, device)
      await expect(fetch(second, { redirect: 'manual' })).rejects.toThrow()
      expect(await url(device, a.target)).toBeNull()
    } finally {
      await link.stop()
      await a.stop()
    }
  })

  it('says plainly when the dev server is gone', async () => {
    const proxies = new PreviewProxies()
    try {
      const link = (await proxies.open('127.0.0.1', { device: 'ph_1', site: '/gone', target: 1 }))!
      const first = await fetch(link, { redirect: 'manual' })
      const cookie = first.headers.get('set-cookie')!.split(';')[0]!
      const r = await fetch(new URL(link).origin + '/', { headers: { cookie } })
      expect(r.status).toBe(502)
      expect(await r.text()).toContain('The site is not answering')
    } finally {
      proxies.closeAll()
    }
  })

  it("rewrites only the dev server's own address", () => {
    expect(proxiedLocation('http://localhost:5173/a?b', 5173, 'http://100.1.2.3:50000')).toBe('http://100.1.2.3:50000/a?b')
    expect(proxiedLocation('http://127.0.0.1:5173', 5173, 'http://100.1.2.3:50000')).toBe('http://100.1.2.3:50000')
    expect(proxiedLocation('https://accounts.example.com/login', 5173, 'http://100.1.2.3:50000')).toBe('https://accounts.example.com/login')
    expect(localHeaders({ host: '100.1.2.3:50000', cookie: 'helm-preview-50000=s' }, 5173, 'http://100.1.2.3:50000')).toEqual({ host: 'localhost:5173' })
  })
})
