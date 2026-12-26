/**
 * Helm's own connectors (Skills > MCP: Browse and Add custom), kept apart from Claude Code's
 * config, which Helm never writes. In `<userData>/connectors/` (folder 0700):
 *
 *   servers.json   the definitions, with NAMES of private values only (0600)
 *   secrets.enc    the values: keys, pasted tokens, sign-in tokens, in the same encrypted storage as the
 *                  provider keys (`.vault` on the Mac). A locked storage refuses a save, never plain text.
 *
 * An older version's secrets.json / secrets.bin moves there once, at start (`open`). The dots runner (a Linux
 * server without that storage) passes no vault and keeps its own 0600 secrets.json.
 * Nothing here logs, and nothing here returns a value to the renderer.
 */
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { MarketAuth } from '@shared/mcp-market'
import type { KeyStorage } from '../api-key-store'

export interface StoredServer {
  name: string
  title: string
  marketId: string | null
  version: string | null
  transport: 'stdio' | 'http'
  /** stdio */
  command?: string
  args?: string[]
  /** Env names whose values are in secrets (`env`). */
  envNames?: string[]
  /** http */
  url?: string
  /** Header names whose values are in secrets (`headers`). */
  headerNames?: string[]
  auth: Exclude<MarketAuth, 'auto'>
  /** For the card's "missing program" line. */
  runner?: 'npx' | 'uvx' | 'docker'
  addedAt: number
}

export interface OAuthTokens {
  clientId: string
  clientSecret?: string
  accessToken: string
  refreshToken?: string
  /** ms since epoch; absent = no expiry given. */
  expiresAt?: number
  tokenEndpoint: string
  resource: string
  issuer: string
  scope?: string
}

export interface ServerSecrets {
  env?: Record<string, string>
  headers?: Record<string, string>
  oauth?: OAuthTokens
}

export type SecretData = Record<string, ServerSecrets>

/** Where the values are kept on the user's own computer. */
export interface SecretVault {
  /** Opens the encrypted file afresh. */
  open(): Promise<KeyStorage<SecretData>>
  /** Reads what an older version encrypted on Windows. */
  decrypt?(data: Buffer): string
}

export const SECRETS_LOCKED = 'Tinihero couldn’t open secure storage on this computer. Nothing was saved.'

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const stringMap = (v: unknown): Record<string, string> =>
  isObject(v) ? Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === 'string')) : {}

export class HelmConnectorStore {
  private readonly serversFile: string
  /** The runner's file; elsewhere only what an older version left behind. */
  private readonly secretsFile: string
  /** The opened encrypted storage (undefined = locked: nothing can be saved). */
  private storage: KeyStorage<SecretData> | undefined
  /** What this run works with, when there is a vault. */
  private data: SecretData = {}
  private queue: Promise<unknown> = Promise.resolve()

  constructor(
    readonly dir: string,
    private readonly vault: SecretVault | null = null
  ) {
    this.serversFile = join(dir, 'servers.json')
    this.secretsFile = join(dir, vault && process.platform === 'win32' ? 'secrets.bin' : 'secrets.json')
  }

  /**
   * Open the encrypted storage and move an older version's file into it. The old file goes only after a freshly
   * opened storage gave everything back. While the storage is locked the old file keeps working, read-only.
   */
  async open(): Promise<void> {
    if (!this.vault) return
    const old = this.readSecrets()
    const hasOld = !old.unreadable && Object.keys(old.data).length > 0
    this.data = old.data
    try {
      const storage = await this.vault.open()
      const saved = storage.read()
      if (hasOld) {
        const next = { ...old.data, ...saved }
        if (!await storage.available()) return
        await storage.write(next)
        if (JSON.stringify((await this.vault.open()).read()) !== JSON.stringify(next)) return
        this.data = next
      } else this.data = saved
      this.storage = storage
      if (!old.unreadable) rmSync(this.secretsFile, { force: true })
    } catch {
      // Locked: saves are refused, and the next start tries again.
    }
  }

  /** False = a save would be refused now. */
  async canSave(): Promise<boolean> {
    return !this.vault || !!(this.storage && await this.storage.available())
  }

  private ensureDir(): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    chmodSync(this.dir, 0o700)
  }

  /** Write through a temp file, so a crash never leaves half a file. */
  private writePrivate(path: string, data: string | Buffer): void {
    this.ensureDir()
    const tmp = `${path}.${process.pid}.tmp`
    writeFileSync(tmp, data, { mode: 0o600 })
    renameSync(tmp, path)
    chmodSync(path, 0o600)
  }

  servers(): StoredServer[] {
    let json: unknown
    try {
      json = JSON.parse(readFileSync(this.serversFile, 'utf8'))
    } catch {
      return []
    }
    const list = isObject(json) && Array.isArray(json.servers) ? json.servers : []
    return list.filter((s): s is StoredServer => isObject(s) && typeof s.name === 'string' && (s.transport === 'stdio' || s.transport === 'http'))
  }

  server(name: string): StoredServer | undefined {
    return this.servers().find((s) => s.name === name)
  }

  names(): Set<string> {
    return new Set(this.servers().map((s) => s.name))
  }

  saveServer(server: StoredServer): void {
    const rest = this.servers().filter((s) => s.name !== server.name)
    this.writePrivate(this.serversFile, `${JSON.stringify({ servers: [...rest, server] }, null, 1)}\n`)
  }

  async removeServer(name: string): Promise<boolean> {
    const all = this.servers()
    const rest = all.filter((s) => s.name !== name)
    if (rest.length !== all.length) this.writePrivate(this.serversFile, `${JSON.stringify({ servers: rest }, null, 1)}\n`)
    if (this.storage) {
      // If that fails the values stay encrypted, and nothing uses them any more.
      await this.turn(() => this.saveToVault(without(this.data, name))).catch(() => undefined)
    } else {
      // The runner's file, or an old one whose move is still to come: the removed values leave it now.
      const read = this.readSecrets()
      if (!read.unreadable && !read.encrypted && read.data[name]) this.writeSecrets(without(read.data, name))
      this.data = without(this.data, name)
    }
    return rest.length !== all.length
  }

  /** `unreadable` = the file is there but could not be read: never write over it (see updateSecrets). */
  private readSecrets(): { data: SecretData; unreadable: boolean; encrypted?: boolean } {
    let raw: Buffer
    try {
      raw = readFileSync(this.secretsFile)
    } catch (e) {
      return { data: {}, unreadable: (e as NodeJS.ErrnoException).code !== 'ENOENT' }
    }
    // An older Windows version wrote text ('{') when encryption was off.
    const encrypted = !!this.vault?.decrypt && process.platform === 'win32' && raw[0] !== 0x7b
    let json: unknown
    try {
      json = JSON.parse(encrypted ? this.vault!.decrypt!(raw) : raw.toString('utf8'))
    } catch {
      return { data: {}, unreadable: true }
    }
    if (!isObject(json)) return { data: {}, unreadable: true }
    const out: SecretData = {}
    for (const [name, v] of Object.entries(json)) {
      if (!isObject(v)) continue
      const oauth = isObject(v.oauth) && typeof v.oauth.accessToken === 'string' ? (v.oauth as unknown as OAuthTokens) : undefined
      out[name] = { env: stringMap(v.env), headers: stringMap(v.headers), ...(oauth ? { oauth } : {}) }
    }
    return { data: out, unreadable: false, encrypted }
  }

  private writeSecrets(all: SecretData): void {
    this.writePrivate(this.secretsFile, JSON.stringify(all))
  }

  private async saveToVault(next: SecretData): Promise<void> {
    if (!this.storage || !await this.storage.available()) throw Error(SECRETS_LOCKED)
    await this.storage.write(next)
    this.data = next
  }

  /** One change at a time, each on top of the last. */
  private turn<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work)
    this.queue = next.catch(() => undefined)
    return next
  }

  secrets(name: string): ServerSecrets {
    return (this.vault ? this.data : this.readSecrets().data)[name] ?? {}
  }

  /**
   * Merge into one server's secrets. An empty string removes that value. Throws when they cannot be saved.
   * `keep`: this run goes on with the change even then (a renewed sign-in, whose old token is spent).
   */
  updateSecrets(name: string, change: SecretChange, keep = false): Promise<void> {
    return this.turn(async () => {
      if (this.vault) {
        const next = { ...this.data, [name]: merged(this.data[name], change) }
        if (JSON.stringify(next[name]) === JSON.stringify(merged(this.data[name], {}))) return
        try {
          await this.saveToVault(next)
        } catch {
          if (!keep) throw Error(SECRETS_LOCKED)
          this.data = next
        }
        return
      }
      const read = this.readSecrets()
      // A file Helm cannot read is set aside, never overwritten: the other connectors' keys may still be in it.
      if (read.unreadable) {
        try {
          renameSync(this.secretsFile, `${this.secretsFile}.unreadable-${Date.now()}`)
        } catch {
          return
        }
      }
      this.writeSecrets({ ...read.data, [name]: merged(read.data[name], change) })
    })
  }
}

export interface SecretChange {
  env?: Record<string, string>
  headers?: Record<string, string>
  oauth?: OAuthTokens | null
}

const without = (all: SecretData, name: string): SecretData => Object.fromEntries(Object.entries(all).filter(([n]) => n !== name))

function merged(cur: ServerSecrets | undefined, change: SecretChange): ServerSecrets {
  const merge = (a: Record<string, string> | undefined, b: Record<string, string> | undefined) => {
    const out = { ...(a ?? {}) }
    for (const [k, v] of Object.entries(b ?? {})) {
      if (v) out[k] = v
      else delete out[k]
    }
    return out
  }
  const oauth = change.oauth === undefined ? cur?.oauth : (change.oauth ?? undefined)
  return { env: merge(cur?.env, change.env), headers: merge(cur?.headers, change.headers), ...(oauth ? { oauth } : {}) }
}
