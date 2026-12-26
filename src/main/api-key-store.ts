import { existsSync, unlinkSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { EncryptedFile } from './logins/store'
import type { Protector } from './logins/seal'
import { dirname } from 'node:path'
import { connectionId, type ApiKeyConnection, type KeyConnectionId } from '@shared/api-key-providers'
import { isChatModel, type OpenRouterModel } from '@shared/openrouter'

export interface SavedKey {
  key: string
  connection: ApiKeyConnection
  openrouter?: OpenRouterModel[]
}

/** A server's key with the address it was saved for. */
type CustomKey = { key: string; baseUrl: string }
/** `custom` = the user's own server, `gate` = the private gate. */
type ServerId = 'custom' | 'gate'
type KeyData = Partial<Record<KeyConnectionId, SavedKey | null>> & Partial<Record<ServerId, CustomKey | null>>

/** One encrypted file. The connectors keep their logins in the same kind (connectors/store.ts). */
export interface KeyStorage<T extends object = KeyData> {
  available(): boolean | Promise<boolean>
  read(): T
  write(data: T): void | Promise<void>
}

/** The entire record is encrypted. An unavailable or locked vault never falls back to plaintext. */
export function encryptedKeyStorage<T extends object = KeyData>(file: string, crypto: Pick<Electron.SafeStorage, 'isEncryptionAvailable' | 'encryptString' | 'decryptString'> & Partial<Pick<Electron.SafeStorage, 'getSelectedStorageBackend'>>): KeyStorage<T> {
  const available = () => crypto.isEncryptionAvailable() && (process.platform !== 'linux' || crypto.getSelectedStorageBackend?.() !== 'basic_text')
  return {
    available,
    read: () => {
      let ciphertext: Buffer
      try {
        ciphertext = readFileSync(file)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {} as T
        throw error
      }
      if (!available()) throw new Error('Secure storage is unavailable.')
      return JSON.parse(crypto.decryptString(ciphertext)) as T
    },
    write: (data) => {
      if (!available()) throw new Error('Secure storage is unavailable.')
      const ciphertext = crypto.encryptString(JSON.stringify(data))
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
      const temp = `${file}.tmp`
      writeFileSync(temp, ciphertext, { mode: 0o600 })
      renameSync(temp, file)
    }
  }
}

// Separate collection, same authenticated file format and OS protector as Logins.
// Open the previous Electron file once. Never orphan it on an unsuccessful migration.
export async function macKeyStorage<T extends object = KeyData>(file: string, protector: Protector, legacy: KeyStorage<T>): Promise<KeyStorage<T>> {
  const vault = new EncryptedFile<T>(file + '.vault', () => ({}) as T, protector)
  try {
    let data = {} as T
    if (existsSync(file + '.vault')) data = await vault.read()
    else if (existsSync(file)) {
      data = legacy.read()
      await vault.replace(data)
    }
    if (existsSync(file)) unlinkSync(file)
    return { available: () => vault.available(), read: () => data, write: async next => {
      if (!await vault.available()) throw Error()
      await vault.replace(next)
      data = next
    } }
  } catch {
    const locked = () => { throw Error('Secure storage is unavailable.') }
    return { available: () => false, read: locked, write: locked }
  }
}

/** A list saved by an older Helm: what cannot chat (song makers, batch-only copies) leaves it here. */
function chatOnly(data: KeyData): KeyData {
  const chat = (m: { id: string }) => isChatModel(m.id)
  return Object.fromEntries(Object.entries(data).map(([id, saved]) => [id, saved && 'connection' in saved
    ? { ...saved, connection: { ...saved.connection, models: saved.connection.models.filter(chat) }, ...(saved.openrouter ? { openrouter: saved.openrouter.filter(chat) } : {}) }
    : saved])) as KeyData
}

export class ApiKeyStore {
  private data?: KeyData

  constructor(private readonly storage: KeyStorage) {}

  private read(): KeyData {
    return (this.data ??= chatOnly(this.storage.read()))
  }

  available(): boolean | Promise<boolean> {
    return this.storage.available()
  }

  /** null records a removal to keep a legacy key from taking over silently. */
  get(provider: string): SavedKey | null | undefined {
    const id = connectionId(provider)
    if (!id) return undefined
    try { return this.read()[id] } catch { return null }
  }

  server(id: ServerId): CustomKey | null | undefined {
    try { return this.read()[id] } catch { return null }
  }

  custom(): CustomKey | null | undefined {
    return this.server('custom')
  }

  connections(): ApiKeyConnection[] {
    try { return Object.values(this.read()).flatMap((record) => record && 'connection' in record ? [{ ...record.connection, tail: record.key.length > 4 ? record.key.slice(-4) : '' }] : []) } catch { return [] }
  }

  private pending = Promise.resolve()
  set(provider: KeyConnectionId, record: SavedKey | null): Promise<void>
  set(provider: ServerId, record: CustomKey | null): Promise<void>
  set(provider: KeyConnectionId | ServerId, record: SavedKey | CustomKey | null): Promise<void> {
    const change = this.pending.then(async () => {
      const next = { ...this.read(), [provider]: record }
      await this.storage.write(next)
      this.data = next
    })
    this.pending = change.catch(() => undefined)
    return change
  }
}
