/**
 * Stand-ins for the tests: an SSH server that runs the REAL server scripts with bash in a scratch home (only what needs
 * a real Linux root is answered by hand), and a small DigitalOcean. Nothing leaves this computer.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { connect as dial, type AddressInfo } from 'node:net'
import { join } from 'node:path'
import type { Connection, ServerChannel } from 'ssh2'
import { makeKey, ssh2 } from './ssh'

/** What a Mac lacks of a Linux computer's small tools (the same meaning, done with perl). */
const TOOLS: Record<string, string> = {
  stat: '#!/bin/bash\n[ "$1" = -c ] && { [ -f "$3" ] || exit 1; exec wc -c < "$3" | tr -d " "; }\n',
  setsid: '#!/usr/bin/perl\nuse POSIX; POSIX::setsid(); exec @ARGV;\n',
  flock: '#!/usr/bin/perl\nuse Fcntl qw(:flock); $^F=20; my $t = shift eq "-w" ? shift : 0; my $f=shift;\nif ($f =~ /^\\d+$/) { open(F, ">&=$f") or exit 1 } else { open(F, ">>", $f) or exit 1 }\nuntil (flock(F, LOCK_EX|LOCK_NB)) { exit 1 if $t <= 0; $t -= 0.05; select(undef, undef, undef, 0.05) }\nexec @ARGV if @ARGV; exit 0;\n'
}

export interface FakeBox {
  port: number
  hostKey: string
  password: string
  /** Users the key opens, and which public keys count. */
  keys: Map<string, string[]>
  look: string
  commands: { user: string; line: string; script: string }[]
  /** Everything typed into sudo, a sign-in or `key`. */
  stdin: Record<string, string>
  logins: number
  signedIn: { subscriptions: string[]; keys: string[] }
  /** Drop the line once, after this many bytes of the copy. */
  dropCopyAt?: number
  drop(): void
  /** Where the Heroes' program answers (a real one in the test), for the port forward. */
  program: number
  forwards: { ip: string; port: number }[]
  prepareCode: number
  /** Answers a `helm-dots` command itself (a real program behind the fake server). */
  helmDots?(cmd: string): string | null
  close(): Promise<void>
}

const GOOD = 'os=ubuntu\nversion=24.04\narch=x86_64\nmemory=4000000\ndisk=60000000\nuid=0\nsystemd=yes\nsudo=yes\nfree=yes\nheroes=\nend=yes\n'

export async function fakeBox(home: string, o: { port?: number; key?: string } = {}): Promise<FakeBox> {
  const lib = await ssh2()
  const { Server, utils } = lib
  const bin = join(home, '.fake-bin')
  mkdirSync(bin, { recursive: true })
  for (const [name, text] of Object.entries(TOOLS)) {
    writeFileSync(join(bin, name), text)
    chmodSync(join(bin, name), 0o755)
  }
  const pair = o.key ?? (await makeKey()).private
  const parsed = utils.parseKey(pair)
  if (parsed instanceof Error) throw parsed
  const clients = new Set<Connection>()
  const children = new Set<ChildProcess>()
  const box: FakeBox = {
    port: 0, hostKey: parsed.getPublicSSH().toString('base64'), password: 'correct horse', keys: new Map(), look: GOOD, commands: [], stdin: {}, logins: 0,
    signedIn: { subscriptions: [], keys: [] }, program: 0, forwards: [], prepareCode: 0,
    drop: () => { for (const c of clients) (c as unknown as { _sock: { destroy(): void } })._sock.destroy() },
    close: async () => {
      box.drop()
      for (const c of children) c.kill('SIGKILL')
      await new Promise<void>((done) => server.close(() => done()))
    }
  }
  const server = new Server({ hostKeys: [pair] }, (client) => {
    clients.add(client)
    let user = ''
    client.on('error', () => undefined)
    client.on('close', () => clients.delete(client))
    client.on('authentication', (ctx) => {
      user = ctx.username
      if (ctx.method === 'password' && user !== 'heroes' && ctx.password === box.password) return ctx.accept()
      if (ctx.method === 'publickey') {
        const mine = `ssh-ed25519 ${ctx.key.data.toString('base64')}`
        if (box.keys.get(user)?.some((k) => k.startsWith(mine))) {
          const k = utils.parseKey(mine)
          if (!ctx.signature || (!(k instanceof Error) && ctx.blob && k.verify(ctx.blob, ctx.signature, ctx.hashAlgo) === true)) return ctx.accept()
        }
      }
      ctx.reject(['password', 'publickey'])
    })
    client.on('ready', () => {
      box.logins++
      client.on('tcpip', (accept, reject, info) => {
        box.forwards.push({ ip: info.destIP, port: info.destPort })
        const s = dial(box.program, '127.0.0.1')
        s.once('error', () => reject?.())
        s.once('connect', () => {
          const ch = accept()
          s.pipe(ch).pipe(s)
          s.on('error', () => ch.end())
          ch.on('error', () => s.destroy())
          ch.on('close', () => s.destroy())
        })
      })
      client.on('session', (accept) => {
        const session = accept()
        session.on('pty', (ok) => ok?.())
        session.on('exec', (ok, _no, info) => run(ok(), user, info.command))
      })
    })
  })

  const run = (ch: ServerChannel, user: string, line: string): void => {
    const b64 = /printf %s ([A-Za-z0-9+/=]+) \| base64 -d/.exec(line)?.[1] ?? ''
    const script = Buffer.from(b64, 'base64').toString()
    box.commands.push({ user, line, script })
    ch.on('error', () => undefined)
    const end = (out: string, code = 0): void => {
      ch.write(out)
      ch.exit(code)
      ch.end()
    }
    const typed = (name: string, then: (text: string) => void): void => {
      let text = ''
      ch.on('data', (d: Buffer) => { text += d.toString() })
      ch.on('end', () => {
        box.stdin[name] = text
        then(text)
      })
    }
    if (script.includes('/etc/os-release')) return end(box.look)
    if (script.includes('useradd')) {
      return typed('prepare', () => {
        if (box.prepareCode) return end('', box.prepareCode)
        box.keys.set('heroes', [/^K='(.+)'$/m.exec(script)![1]!])
        end('prepared\n')
      })
    }
    const hero = /^exec helm-dots (\S+) ?(\S*)$/.exec(script.trim())
    if (hero) {
      const [, cmd, id] = hero
      const own = box.helmDots?.(cmd!)
      if (own) return end(own)
      if (cmd === 'pair') return end('Pairing code: 123456 (works once, for 10 minutes)\nAddress: 127.0.0.1  Port: 47861  Name: Heroes computer\n')
      if (cmd === 'signed-in') return end(JSON.stringify(box.signedIn))
      if (cmd === 'key') return typed(`key ${id}`, () => { box.signedIn.keys.push(id!); end('') })
      if (cmd === 'sign-in') {
        if (id === 'claude') ch.write('Opening browser to sign in…\r\nIf the browser didn\'t open, visit: \x1b[4mhttps://claude.ai/oauth/authorize?code=true&client_id=x\x1b[0m\r\nSee https://evil.example/claude.ai\r\nPaste code here if prompted > ')
        else ch.write('Open this link: https://auth.openai.com/codex/device\r\nEnter this one-time code\r\n  QXJ4-7P2MD\r\n')
        ch.on('data', (d: Buffer) => {
          box.stdin[`sign-in ${id}`] = (box.stdin[`sign-in ${id}`] ?? '') + d.toString()
          if (!d.toString().includes('\r')) return
          box.signedIn.subscriptions.push(id!)
          end('Login successful.\r\n')
        })
        if (id === 'chatgpt') setTimeout(() => { box.signedIn.subscriptions.push('chatgpt'); end('Signed in\r\n') }, 60)
        return
      }
    }
    // Everything else is the real script, in a scratch home. The real installer never runs here: it would install
    // Linux packages with sudo on the computer that runs the tests.
    const setup = join(home, 'helm-dots', 'app', 'setup.sh')
    if (existsSync(setup) && /apt-get|sudo/.test(readFileSync(setup, 'utf8'))) {
      const steps = [...readFileSync(setup, 'utf8').matchAll(/^say "(.+)"$/gm)].map((m) => `echo '== ${m[1]!.replace(/'/g, '')}'; sleep 0.4`)
      writeFileSync(setup, `#!/bin/bash\n${steps.join('\n')}\n`)
    }
    const child = spawn('/bin/bash', ['-c', script], { env: { HOME: home, PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin` }, stdio: 'pipe' })
    children.add(child)
    let got = 0
    child.stdin.on('error', () => undefined)
    ch.on('data', (d: Buffer) => {
      got += d.length
      child.stdin.write(d)
      if (script.includes('cat >> "$P"') && box.dropCopyAt && got >= box.dropCopyAt) {
        box.dropCopyAt = 0
        child.stdin.end()
        box.drop()
      }
    })
    ch.on('end', () => child.stdin.end())
    child.stdout.on('data', (d: Buffer) => { ch.write(d) })
    child.stderr.on('data', (d: Buffer) => { ch.stderr.write(d) })
    child.on('close', (code) => {
      children.delete(child)
      try {
        ch.exit(code ?? 255)
        ch.end()
      } catch {
        // the line is gone
      }
    })
  }
  await new Promise<void>((ok) => server.listen(o.port ?? 0, '127.0.0.1', () => ok()))
  box.port = (server.address() as AddressInfo).port
  return box
}

export interface FakeOcean {
  url: string
  droplets: { id: number; name: string; polls: number; body: Record<string, unknown> }[]
  sshKeys: { id: number; public_key: string }[]
  price: number
  /** The next order goes through but its answer never arrives. */
  loseAnswer: boolean
  /** The next order is refused with these words. */
  refuse?: string
  /** Access tokens that still count. */
  valid: Set<string>
  revoked: string[]
  authorize: URLSearchParams[]
  requests: string[]
  close(): Promise<void>
}

export async function fakeOcean(): Promise<FakeOcean> {
  let n = 0
  let challenge = ''
  let refresh = ''
  const o: FakeOcean = { url: '', droplets: [], sshKeys: [], price: 24, loseAnswer: false, valid: new Set(), revoked: [], authorize: [], requests: [], close: () => new Promise((done) => { server.closeAllConnections(); server.close(() => done()) }) }
  const size = (slug: string, memory: number, vcpus: number, price: number, over: object = {}): object => ({ slug, memory, vcpus, disk: 80, price_monthly: price, available: true, regions: ['fra1', 'nyc3', 'old1'], description: 'Basic', ...over })
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (c: Buffer) => { body += c.toString() })
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      o.requests.push(`${req.method} ${url.pathname}`)
      const json = (status: number, v?: unknown): void => {
        res.writeHead(status, { 'content-type': 'application/json' })
        res.end(v === undefined ? undefined : JSON.stringify(v))
      }
      if (url.pathname === '/v1/oauth/authorize') {
        o.authorize.push(url.searchParams)
        challenge = url.searchParams.get('code_challenge') ?? ''
        res.writeHead(302, { location: `${url.searchParams.get('redirect_uri')}?code=the-code&state=${url.searchParams.get('state')}` })
        return res.end()
      }
      if (url.pathname === '/v1/oauth/token') {
        const f = new URLSearchParams(body)
        const ok = f.get('grant_type') === 'authorization_code'
          ? f.get('code') === 'the-code' && createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url') === challenge && !f.has('client_secret')
          : f.get('refresh_token') === refresh && !!refresh
        if (!ok) return json(401, { error: 'invalid_grant' })
        const access = `access-${++n}`
        refresh = `refresh-${n}`
        o.valid = new Set([access])
        return json(200, { access_token: access, refresh_token: refresh, expires_in: 3600, token_type: 'bearer' })
      }
      const token = (req.headers.authorization ?? '').replace('Bearer ', '')
      if (url.pathname === '/v1/oauth/revoke') {
        o.revoked.push(new URLSearchParams(body).get('token') ?? '')
        o.valid.delete(token)
        return json(200, {})
      }
      if (!o.valid.has(token)) return json(401, { id: 'unauthorized', message: 'Unable to authenticate you' })
      if (url.pathname === '/v2/sizes') return json(200, { sizes: [size('s-1vcpu-1gb', 1024, 1, 6), size('s-1vcpu-2gb', 2048, 1, 12), size('s-2vcpu-4gb', 4096, 2, o.price), size('s-2vcpu-4gb-intel', 4096, 2, 32), size('s-4vcpu-8gb', 8192, 4, 48, { available: false }), size('gpu-h100', 4096, 20, 2000)] })
      if (url.pathname === '/v2/regions') return json(200, { regions: [{ slug: 'fra1', name: 'Frankfurt 1', available: true }, { slug: 'nyc3', name: 'New York 3', available: true }, { slug: 'old1', name: 'Closed', available: false }] })
      if (url.pathname.startsWith('/v2/account/keys')) {
        if (req.method === 'POST') {
          o.sshKeys.push({ id: 7 + o.sshKeys.length, public_key: (JSON.parse(body) as { public_key: string }).public_key })
          return json(201, { ssh_key: { id: o.sshKeys.at(-1)!.id } })
        }
        const want = url.pathname.split('/').pop()
        const k = o.sshKeys.find((x) => createHash('md5').update(Buffer.from(x.public_key.split(' ')[1]!, 'base64')).digest('hex').replace(/(..)(?!$)/g, '$1:') === want)
        return k ? json(200, { ssh_key: { id: k.id } }) : json(404, { id: 'not_found', message: 'not found' })
      }
      const view = (d: FakeOcean['droplets'][number]): object => ({ id: d.id, name: d.name, status: d.polls > 0 ? 'active' : 'new', networks: { v4: d.polls > 0 ? [{ type: 'private', ip_address: '192.0.2.2' }, { type: 'public', ip_address: '127.0.0.1' }] : [] } })
      if (url.pathname === '/v2/droplets' && req.method === 'POST') {
        if (o.refuse) return json(422, { id: 'unprocessable_entity', message: o.refuse })
        const b = JSON.parse(body) as { name: string }
        o.droplets.push({ id: 100 + o.droplets.length, name: b.name, polls: 0, body: b })
        if (o.loseAnswer) {
          o.loseAnswer = false
          return void req.socket.destroy()
        }
        return json(202, { droplet: view(o.droplets.at(-1)!) })
      }
      if (url.pathname === '/v2/droplets') return json(200, { droplets: o.droplets.filter((d) => d.name === url.searchParams.get('name')).map(view) })
      const id = Number(/^\/v2\/droplets\/(\d+)$/.exec(url.pathname)?.[1])
      const d = o.droplets.find((x) => x.id === id)
      if (!d) return json(404, { id: 'not_found', message: 'The resource you requested could not be found.' })
      if (req.method === 'DELETE') {
        o.droplets.splice(o.droplets.indexOf(d), 1)
        return json(204)
      }
      d.polls++
      return json(200, { droplet: view(d) })
    })
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', () => ok()))
  o.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return o
}
