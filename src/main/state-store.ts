/**
 * Where chats live between launches: one SQLite file per profile.
 *
 * They used to be one JSON blob in the window's localStorage. That blob was written whole on the
 * UI thread after every quiet moment of a turn (7 to 19 ms at 2 MB), and the browser caps it at
 * 10 MB, after which nothing is remembered any more. Here the screen sends only the chats that
 * changed, main writes them, and there is no cap. Long Dot timelines are stored in chunks so
 * changing the most recent turn doesn't rewrite their archived turns.
 */
import { closeSync, mkdirSync, openSync } from 'node:fs'
import { dirname } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { StatePatch } from '../shared/ipc'

/** `helpers`: only read (what an older version saved about helpers, lib/old-helpers.ts). */
const META_KEYS = ['projects', 'draft', 'activeProjectId', 'helpers', 'groups', 'pinnedCollapsed', 'recentOrder'] as const
const LEGACY_IMPORTED = 'legacyChatsImported'

function sqlite(): typeof import('node:sqlite') {
  // Behind a function: Node without the module (very old) still loads the file, and the screen falls back.
  return process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite')
}

export class StateStore {
  readonly file: string
  private readonly db: DatabaseSync
  private readonly putChat
  private readonly dropChat
  private readonly putMeta
  private readonly putChunk
  private readonly trimChunks

  constructor(file: string) {
    this.file = file
    mkdirSync(dirname(file), { recursive: true })
    closeSync(openSync(file, 'a', 0o600))
    const { DatabaseSync } = sqlite()
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 10000;')
    this.db.exec('CREATE TABLE IF NOT EXISTS chats (id TEXT PRIMARY KEY, json TEXT NOT NULL, updated INTEGER NOT NULL)')
    this.db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, json TEXT NOT NULL)')
    this.db.exec('CREATE TABLE IF NOT EXISTS chat_timeline (chat_id TEXT REFERENCES chats(id) ON DELETE CASCADE, part INTEGER, json TEXT NOT NULL, PRIMARY KEY (chat_id, part)) WITHOUT ROWID')
    this.putChat = this.db.prepare('INSERT INTO chats (id, json, updated) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json, updated = excluded.updated WHERE chats.json <> excluded.json')
    this.dropChat = this.db.prepare('DELETE FROM chats WHERE id = ?')
    this.putMeta = this.db.prepare('INSERT INTO meta (key, json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json')
    this.putChunk = this.db.prepare('INSERT INTO chat_timeline (chat_id, part, json) VALUES (?, ?, ?) ON CONFLICT(chat_id, part) DO UPDATE SET json = excluded.json WHERE chat_timeline.json <> excluded.json')
    this.trimChunks = this.db.prepare('DELETE FROM chat_timeline WHERE chat_id = ? AND part >= ?')
  }

  /** How many chats are kept (0 = nothing saved here yet: the screen then looks in its old place). */
  count(): number {
    return Number((this.db.prepare('SELECT count(*) AS n FROM chats').get() as { n: number | bigint }).n)
  }

  /**
   * The saved state as one JSON text in the screen's old shape, or null when nothing is here.
   * Built by joining the rows' JSON, never parsed: the screen parses it once.
   */
  load(): string | null {
    return this.transaction(() => this.read(), 'BEGIN')
  }

  private read(): string | null {
    const chats = this.db.prepare('SELECT id, json FROM chats').all() as { id: string; json: string }[]
    const meta = new Map((this.db.prepare('SELECT key, json FROM meta').all() as { key: string; json: string }[]).map((r) => [r.key, r.json]))
    if (chats.length === 0 && meta.size === 0) return null
    const parts = new Map<string, string[]>()
    const chunks = this.db.prepare('SELECT chat_id, json FROM chat_timeline ORDER BY chat_id, part').iterate() as Iterable<{ chat_id: string; json: string }>
    for (const { chat_id, json } of chunks) {
      const list = parts.get(chat_id) ?? []
      list.push(json.slice(1, -1))
      parts.set(chat_id, list)
    }
    const rows = chats.map(({ id, json }) => {
      const list = parts.get(id)
      // The writer puts the empty timeline last in a chunked chat's JSON.
      const chat = list ? `${json.slice(0, -2)}${list.join(',')}]}` : json
      return `${JSON.stringify(id)}:${chat}`
    })
    const fields = [`"chats":{${rows.join(',')}}`]
    for (const key of META_KEYS) {
      const json = meta.get(key)
      if (json !== undefined) fields.push(`"${key}":${json}`)
    }
    return `{${fields.join(',')}}`
  }

  /** One transaction: the changed chats in, the gone ones out, the rest updated. */
  save(patch: StatePatch, now = Date.now()): void {
    const chats = Object.entries(patch.chats ?? {})
    const dots = Object.entries(patch.dotChats ?? {})
    const removed = patch.removed ?? []
    const meta = Object.entries(patch.meta ?? {}).filter(([k]) => (META_KEYS as readonly string[]).includes(k))
    if (!chats.length && !dots.length && !removed.length && !meta.length) return
    this.transaction(() => {
      for (const [id, json] of chats) if (typeof json === 'string') {
        this.putChat.run(id, json, now)
        this.trimChunks.run(id, 0)
      }
      for (const [id, chat] of dots) {
        this.putChat.run(id, chat.head, now)
        chat.parts.forEach((json, i) => this.putChunk.run(id, i, json))
        this.trimChunks.run(id, chat.parts.length)
      }
      for (const id of removed) if (typeof id === 'string') {
        this.trimChunks.run(id, 0)
        this.dropChat.run(id)
      }
      for (const [key, json] of meta) if (typeof json === 'string') this.putMeta.run(key, json)
    })
  }

  /** One-time runner migration. The old file stays as a backup, even after the last chat is removed. */
  importLegacyChats(read: () => Record<string, string>): void {
    this.transaction(() => {
      if (this.db.prepare('SELECT 1 FROM meta WHERE key = ?').get(LEGACY_IMPORTED)) return
      const now = Date.now()
      for (const [id, json] of Object.entries(read())) this.putChat.run(id, json, now)
      this.putMeta.run(LEGACY_IMPORTED, 'true')
    })
  }

  private transaction<T>(work: () => T, begin = 'BEGIN IMMEDIATE'): T {
    this.db.exec(begin)
    try {
      const result = work()
      this.db.exec('COMMIT')
      return result
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  close(): void {
    try {
      this.db.close()
    } catch {
      // already closed
    }
  }
}
