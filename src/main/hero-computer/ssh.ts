/**
 * Signing in to the Heroes' own computer (docs/HANDOFF-hero-computer.md). A pure JS ssh client (ssh2, MIT), so no
 * ssh program is needed on Mac or Windows. The address and the user name go to the library as values, never through
 * a shell. The server's host key is always pinned: whoever calls says which one it expects.
 */
import { createHash } from 'node:crypto'
import { isIP } from 'node:net'
import type { Duplex } from 'node:stream'
import type { Client, ClientChannel, ConnectConfig } from 'ssh2'

export interface SshTarget {
  host: string
  port: number
  user: string
}

export type SshProblem =
  /** Not reached, or the line dropped: worth trying again. */
  | 'offline'
  /** It said no to the password or the key. */
  | 'auth'
  /** The host key is not the one we know. Never retried. */
  | 'hostkey'
  /** Port forwarding is switched off there. */
  | 'forward'

export class SshError extends Error {
  constructor(readonly kind: SshProblem, message: string) {
    super(message)
  }
}

/** "203.0.113.7", "box.example.com", "box.example.com:2222", "[2001:db8::1]:22" or "me@box": what people paste. */
export function parseTarget(address: string, user: string): SshTarget {
  let host = address.trim().replace(/^ssh:\/\//i, '').replace(/\/+$/, '')
  let name = user.trim()
  const at = host.lastIndexOf('@')
  if (at >= 0) {
    name = name || host.slice(0, at)
    host = host.slice(at + 1)
  }
  let port = 22
  const bracket = /^\[([^\]]+)\](?::(\d{1,5}))?$/.exec(host)
  const plain = /^([^:]+):(\d{1,5})$/.exec(host)
  if (bracket) [host, port] = [bracket[1]!, Number(bracket[2] ?? 22)]
  else if (plain) [host, port] = [plain[1]!, Number(plain[2])]
  const named = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*\.?$/i.test(host) && host.length <= 253
  if ((!isIP(host) && !named) || port < 1 || port > 65535) throw new Error('That address does not look right. It is a number like 203.0.113.7 or a name like box.example.com.')
  if (!/^[a-z_][a-z0-9_.-]{0,31}$/i.test(name)) throw new Error('That user name does not look right.')
  return { host, port, user: name }
}

/** "SHA256:..." as ssh programs and hosting pages show it. `key` = the raw host key, base64. */
export const fingerprintOf = (key: string): string => `SHA256:${createHash('sha256').update(Buffer.from(key, 'base64')).digest('base64').replace(/=+$/, '')}`

const HOST_KEYS = ['ssh-ed25519', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521', 'rsa-sha2-512', 'rsa-sha2-256'] as const

/** The key's own type is its first field; asking only for that type keeps a server with several keys on the known one. */
function typesOf(key: string): readonly string[] {
  const raw = Buffer.from(key, 'base64')
  const type = raw.subarray(4, 4 + (raw.length >= 4 ? raw.readUInt32BE(0) : 0)).toString('latin1')
  return type === 'ssh-rsa' ? ['rsa-sha2-512', 'rsa-sha2-256'] : HOST_KEYS.filter((t) => t === type)
}

type Ssh2 = typeof import('ssh2')
let lib: Promise<Ssh2> | undefined
/** Loaded on first use: most people never open this screen. */
export const ssh2 = (): Promise<Ssh2> => (lib ??= import('ssh2').then((m) => (m as unknown as { default?: Ssh2 }).default ?? m))

/** Tinihero's own key for this one job. The private half stays in the secure storage of this computer. */
export async function makeKey(): Promise<{ private: string; public: string }> {
  const { utils } = await ssh2()
  // About 1 in 350 of ssh2's new ed25519 keys is broken (it cuts a leading zero byte off), so each one is read back.
  for (;;) {
    const k = utils.generateKeyPairSync('ed25519', { comment: 'tinihero' })
    if (!(utils.parseKey(k.private) instanceof Error) && !(utils.parseKey(k.public) instanceof Error)) return { private: k.private, public: k.public }
  }
}

const READY_MS = 20_000

/** Its host key, without signing in: nothing about the person is sent. */
export async function readHostKey(target: SshTarget, timeoutMs = READY_MS): Promise<string> {
  const { Client } = await ssh2()
  return new Promise((resolve, reject) => {
    const c = new Client()
    let key = ''
    const done = (): void => {
      c.destroy()
      if (key) resolve(key)
      else reject(new SshError('offline', `Tinihero could not reach ${target.host}. Check the address, and that the computer is on.`))
    }
    c.on('error', done)
    c.on('close', done)
    c.connect({
      host: target.host, port: target.port, username: 'tinihero', readyTimeout: timeoutMs,
      algorithms: { serverHostKey: [...HOST_KEYS] },
      hostVerifier: (k: Buffer) => {
        key = k.toString('base64')
        return false
      }
    })
  })
}

export interface ExecResult {
  code: number
  out: string
  err: string
}

export interface ExecOptions {
  /** Written to its stdin, which is then closed. */
  stdin?: string | Buffer
  /** Whole output, capped: a broken server must not fill this computer's memory. */
  timeoutMs?: number
}

const OUT_MAX = 1_000_000

export class SshSession {
  closed = false
  private readonly onClosed = new Set<() => void>()

  constructor(private readonly client: Client, readonly target: SshTarget) {
    client.on('error', () => this.drop())
    client.on('close', () => this.drop())
    // Nothing on the server may open a channel back to this computer (no X11, no agent, no reverse forward).
    client.on('tcp connection', (_info, _accept, reject) => reject?.())
    client.on('x11', (_info, _accept, reject) => reject?.())
  }

  private drop(): void {
    if (this.closed) return
    this.closed = true
    for (const f of this.onClosed) f()
    this.onClosed.clear()
  }

  whenClosed(f: () => void): void {
    if (this.closed) f()
    else this.onClosed.add(f)
  }

  end(): void {
    this.client.end()
    this.client.destroy()
    this.drop()
  }

  /** Open a command's channel. `script` is bash; it travels as base64, so no quoting can break out of it. */
  open(script: string, o: { pty?: boolean; asRoot?: 'root' | 'sudo' | 'sudo-password' } = {}): Promise<ClientChannel> {
    if (this.closed) return Promise.reject(lost())
    const line = commandLine(script, o.asRoot)
    return new Promise((resolve, reject) => {
      const off = (): void => reject(lost())
      this.whenClosed(off)
      try {
        // A very wide terminal: a sign-in link must never be cut over two lines.
        this.client.exec(line, o.pty ? { pty: { cols: 2000, rows: 50, term: 'xterm' } } : {}, (e, ch) => {
          this.onClosed.delete(off)
          if (e) reject(this.closed ? lost() : new SshError('offline', 'The computer did not start the next step. Try again.'))
          else resolve(ch)
        })
      } catch {
        reject(lost())
      }
    })
  }

  async exec(script: string, o: ExecOptions & { asRoot?: 'root' | 'sudo' | 'sudo-password' } = {}): Promise<ExecResult> {
    const ch = await this.open(script, o.asRoot ? { asRoot: o.asRoot } : {})
    return new Promise((resolve, reject) => {
      let out = ''
      let err = ''
      let code: number | null = null
      const timer = setTimeout(() => {
        ch.destroy()
        finish(() => reject(new SshError('offline', 'The computer took too long to answer.')))
      }, o.timeoutMs ?? 60_000)
      const off = (): void => finish(() => reject(lost()))
      const finish = (f: () => void): void => {
        clearTimeout(timer)
        this.onClosed.delete(off)
        f()
      }
      this.whenClosed(off)
      ch.on('data', (d: Buffer) => { if (out.length < OUT_MAX) out += d.toString('utf8') })
      ch.stderr.on('data', (d: Buffer) => { if (err.length < OUT_MAX) err += d.toString('utf8') })
      ch.on('exit', (c: number | null) => { code = c })
      ch.on('error', off)
      // No exit code = the line dropped or it was killed: never taken for a success.
      ch.on('close', () => finish(() => (code === null && this.closed ? reject(lost()) : resolve({ code: code ?? 255, out, err }))))
      ch.end(o.stdin ?? '')
    })
  }

  /** A connection from here to a port that only listens on the server itself. */
  forward(port: number): Promise<Duplex> {
    if (this.closed) return Promise.reject(lost())
    return new Promise((resolve, reject) => {
      const off = (): void => reject(lost())
      this.whenClosed(off)
      try {
        this.client.forwardOut('127.0.0.1', 0, '127.0.0.1', port, (e, ch) => {
          this.onClosed.delete(off)
          if (!e) return resolve(ch)
          const reason = (e as { reason?: number | string }).reason
          // 1 = "administratively prohibited": AllowTcpForwarding no. 2 = nothing listens there (yet).
          reject(reason === 1 || reason === 'ADMINISTRATIVELY_PROHIBITED'
            ? new SshError('forward', 'That computer does not allow Tinihero’s connection: its SSH settings have AllowTcpForwarding switched off.')
            : new SshError('offline', 'The Heroes program there is not answering yet.'))
        })
      } catch {
        reject(lost())
      }
    })
  }
}

const lost = (): SshError => new SshError('offline', 'The connection to the computer dropped.')

/** Exported for the tests: the one line the server's shell sees. Only base64 varies, so nothing can break out. */
export function commandLine(script: string, asRoot?: 'root' | 'sudo' | 'sudo-password'): string {
  const body = `bash -c "$(printf %s ${Buffer.from(script, 'utf8').toString('base64')} | base64 -d)"`
  // -k: sudo always reads the password line, so it can never be left over for the script's own stdin.
  return asRoot === 'sudo' ? `sudo -n ${body}` : asRoot === 'sudo-password' ? `sudo -k -S -p '' ${body}` : body
}

export async function connect(target: SshTarget, auth: { password: string } | { key: string }, hostKey: string, timeoutMs = READY_MS): Promise<SshSession> {
  const { Client } = await ssh2()
  return new Promise((resolve, reject) => {
    const c = new Client()
    let wrongKey = false
    let settled = false
    const fail = (e: SshError): void => {
      if (settled) return
      settled = true
      c.destroy()
      reject(e)
    }
    const config: ConnectConfig = {
      host: target.host, port: target.port, username: target.user, readyTimeout: timeoutMs,
      keepaliveInterval: 15_000, keepaliveCountMax: 3,
      algorithms: { serverHostKey: typesOf(hostKey) as NonNullable<NonNullable<ConnectConfig['algorithms']>['serverHostKey']> },
      hostVerifier: (k: Buffer) => {
        wrongKey = k.toString('base64') !== hostKey
        return !wrongKey
      },
      ...('password' in auth ? { password: auth.password, tryKeyboard: true } : { privateKey: auth.key })
    }
    if ('password' in auth) {
      // Servers that ask instead of taking a password: only a hidden password question gets it, once.
      let given = false
      c.on('keyboard-interactive', (_n, _i, _l, prompts, answer) => {
        answer(prompts.map((p) => {
          const now = !given && !p.echo && /password/i.test(p.prompt)
          given ||= now
          return now ? auth.password : ''
        }))
      })
    }
    c.on('ready', () => {
      if (settled) return
      settled = true
      resolve(new SshSession(c, target))
    })
    c.on('error', (e: Error & { level?: string }) => {
      if (wrongKey || (e.level === 'handshake' && /host key/i.test(e.message))) return fail(new SshError('hostkey', CHANGED))
      if (e.level === 'client-authentication') return fail(new SshError('auth', 'password' in auth ? 'The computer did not accept that user name and password.' : 'The computer does not know Tinihero’s key yet.'))
      fail(new SshError('offline', `Tinihero could not reach ${target.host}. Check that the computer is on and online.`))
    })
    c.on('close', () => fail(new SshError('offline', `Tinihero could not reach ${target.host}. Check that the computer is on and online.`)))
    c.connect(config)
  })
}

export const CHANGED = 'This is not the computer Tinihero knows: its fingerprint changed. Tinihero stopped and sent nothing. If you reinstalled that computer, set it up again. If not, someone may be in between.'
