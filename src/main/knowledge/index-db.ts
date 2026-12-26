/**
 * The local full-text index: ONE SQLite file (~/Helm/Knowledge/.index.sqlite)
 * with an FTS5 table, ranked by BM25. SQLite is built into Helm's Electron
 * (node:sqlite), so there is no native module to build for Mac or Windows.
 * The index is a cache: it can be deleted and is rebuilt from the plain files.
 *
 * Semantic search (embeddings) would be a second table next to this one; not
 * built (no paid APIs, and a local model would be a big download).
 *
 * A big import is written by bin/index-worker.mjs on its own thread and its own connection. Writes are
 * one at a time: a small one asked for during an import waits its turn instead of waiting on the disk here.
 */
import { Worker } from 'node:worker_threads'
import type { DatabaseSync } from 'node:sqlite'
import type { Chunk } from './chunk'

type SqliteModule = typeof import('node:sqlite')

function sqlite(): SqliteModule {
  // getBuiltinModule keeps bundlers away from it (it is part of Node/Electron itself).
  return process.getBuiltinModule('node:sqlite') as SqliteModule
}

export interface IndexHit {
  base: string
  source: string
  line: number
  text: string
  rank: number
}

/**
 * Index version: bump to rebuild every index after a change in chunking.
 * 2 = chunk_rows, so a source's chunks are found by rowid. FTS5 has no index on its UNINDEXED
 * columns: `WHERE base = ? AND source = ?` reads the whole table.
 */
export const INDEX_VERSION = 2

const SOURCES_TABLE = 'CREATE TABLE IF NOT EXISTS sources (id INTEGER PRIMARY KEY, base TEXT NOT NULL, source TEXT NOT NULL, stamp TEXT, UNIQUE (base, source))'
const CHUNK_ROWS_TABLE = 'CREATE TABLE IF NOT EXISTS chunk_rows (chunk_rowid INTEGER PRIMARY KEY, source_id INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS chunk_rows_source ON chunk_rows (source_id)'

/** Fewer chunks than this are quicker to write here than to hand over. */
const WORKER_MIN_CHUNKS = 2000
/** An idle writer thread goes away after this long. */
const WORKER_IDLE_MS = 30_000

interface WorkerAnswer {
  id: number
  ok: boolean
  count?: number
  hasText?: boolean
}

export interface IndexFileJob {
  base: string
  source: string
  title: string
  stamp: string
  /** helm-tools and the arguments of its index-file command. */
  exe: string
  args: string[]
}

export class KnowledgeIndex {
  private db: DatabaseSync
  private readonly file: string
  private readonly workerFile: string | undefined
  private worker: Worker | null = null
  private workerBroken = false
  private idleTimer: ReturnType<typeof setTimeout> | undefined
  private nextJob = 1
  private readonly answers = new Map<number, (a: WorkerAnswer | null) => void>()
  /** The writes still to come, in order. */
  private line: Promise<unknown> = Promise.resolve()
  private queued = 0

  constructor(file: string, opts: { workerFile?: string } = {}) {
    const { DatabaseSync } = sqlite()
    this.file = file
    this.workerFile = opts.workerFile
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 30000;')
    this.db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)')
    const v = (this.db.prepare("SELECT value FROM meta WHERE key = 'version'").get() as { value?: string } | undefined)?.value
    if (v === '1') this.migrateFromV1()
    else if (v !== String(INDEX_VERSION)) {
      this.db.exec('DROP TABLE IF EXISTS chunks; DROP TABLE IF EXISTS chunk_rows; DROP TABLE IF EXISTS sources;')
      this.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('version', ?)").run(String(INDEX_VERSION))
    }
    this.db.exec(
      "CREATE VIRTUAL TABLE IF NOT EXISTS chunks USING fts5(title, heading, body, base UNINDEXED, source UNINDEXED, line UNINDEXED, tokenize = 'porter unicode61 remove_diacritics 2')"
    )
    // What is indexed, and from which file state (so a rescan skips unchanged sources).
    this.db.exec(SOURCES_TABLE)
    this.db.exec(CHUNK_ROWS_TABLE)
  }

  /** Adds the chunk map to an existing index. Nothing is re-extracted or re-indexed. */
  private migrateFromV1(): void {
    this.tx(() => {
      this.db.exec('ALTER TABLE sources RENAME TO sources_v1')
      this.db.exec(SOURCES_TABLE)
      this.db.exec('INSERT INTO sources (base, source, stamp) SELECT base, source, stamp FROM sources_v1')
      this.db.exec('DROP TABLE sources_v1')
      this.db.exec(CHUNK_ROWS_TABLE)
      this.db.exec('INSERT INTO chunk_rows (chunk_rowid, source_id) SELECT c.rowid, s.id FROM chunks c JOIN sources s ON s.base = c.base AND s.source = c.source')
      this.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('version', ?)").run(String(INDEX_VERSION))
    })
  }

  private tx(work: () => void): void {
    this.db.exec('BEGIN')
    try {
      work()
      this.db.exec('COMMIT')
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
  }

  private sourceId(base: string, source: string): number | bigint | undefined {
    return (this.db.prepare('SELECT id FROM sources WHERE base = ? AND source = ?').get(base, source) as { id?: number | bigint } | undefined)?.id
  }

  private dropChunks(sourceId: number | bigint): void {
    this.db.prepare('DELETE FROM chunks WHERE rowid IN (SELECT chunk_rowid FROM chunk_rows WHERE source_id = ?)').run(sourceId)
    this.db.prepare('DELETE FROM chunk_rows WHERE source_id = ?').run(sourceId)
  }

  private dropSource(base: string, source: string): void {
    const id = this.sourceId(base, source)
    if (id === undefined) return
    this.dropChunks(id)
    this.db.prepare('DELETE FROM sources WHERE id = ?').run(id)
  }

  /** The stamp a source was indexed with (undefined = not indexed). */
  stamp(base: string, source: string): string | undefined {
    return (this.db.prepare('SELECT stamp FROM sources WHERE base = ? AND source = ?').get(base, source) as { stamp?: string } | undefined)?.stamp
  }

  replace(base: string, source: string, title: string, chunks: readonly Chunk[], stamp: string): void {
    this.tx(() => {
      const { id } = this.db
        .prepare('INSERT INTO sources (base, source, stamp) VALUES (?, ?, ?) ON CONFLICT (base, source) DO UPDATE SET stamp = excluded.stamp RETURNING id')
        .get(base, source, stamp) as { id: number | bigint }
      this.dropChunks(id)
      const ins = this.db.prepare('INSERT INTO chunks (title, heading, body, base, source, line) VALUES (?, ?, ?, ?, ?, ?)')
      const map = this.db.prepare('INSERT INTO chunk_rows (chunk_rowid, source_id) VALUES (?, ?)')
      for (const c of chunks) map.run(ins.run(title, c.heading, c.text, base, source, c.line).lastInsertRowid, id)
    })
  }

  /** In turn, after what is already on its way. */
  private enqueue<T>(work: () => T | Promise<T>): Promise<T> {
    this.queued++
    const run = this.line.then(work, work).finally(() => {
      if (--this.queued === 0) this.armIdle()
    })
    this.line = run.catch(() => undefined)
    return run
  }

  /** Right now when nothing is being written (searches then see it at once); otherwise in turn. */
  private writeSoon(work: () => void): void {
    if (this.queued === 0) work()
    else void this.enqueue(work)
  }

  private armIdle(): void {
    clearTimeout(this.idleTimer)
    if (!this.worker) return
    this.idleTimer = setTimeout(() => this.stopWorker(), WORKER_IDLE_MS)
    this.idleTimer.unref?.()
  }

  private stopWorker(): void {
    clearTimeout(this.idleTimer)
    const w = this.worker
    this.worker = null
    void w?.terminate()
    for (const [id, answer] of this.answers) {
      this.answers.delete(id)
      answer(null)
    }
  }

  private writer(): Worker | null {
    if (this.worker) return this.worker
    if (!this.workerFile || this.workerBroken) return null
    try {
      const w = new Worker(this.workerFile, { workerData: { file: this.file } })
      w.unref()
      w.on('message', (a: WorkerAnswer) => {
        const answer = this.answers.get(a.id)
        this.answers.delete(a.id)
        answer?.(a)
      })
      const fail = () => {
        if (this.worker !== w) return
        this.workerBroken = true
        this.stopWorker()
      }
      w.on('error', fail)
      w.on('exit', fail)
      this.worker = w
      return w
    } catch {
      this.workerBroken = true
      return null
    }
  }

  /** Null = the writer thread could not do it. */
  private ask(job: Record<string, unknown>, transfer?: undefined): Promise<WorkerAnswer | null> {
    void transfer
    const w = this.writer()
    if (!w) return Promise.resolve(null)
    clearTimeout(this.idleTimer)
    const id = this.nextJob++
    return new Promise((resolve) => {
      this.answers.set(id, resolve)
      w.postMessage({ ...job, id })
    })
  }

  /** Is there a writer thread to send work to? */
  get canOffload(): boolean {
    return !!this.workerFile && !this.workerBroken
  }

  /** helm-tools straight into the index, off this thread. Null = do it the other way. */
  indexFile(job: IndexFileJob): Promise<{ count: number; hasText: boolean } | null> {
    return this.enqueue(async () => {
      const a = await this.ask({ ...job })
      return a?.ok ? { count: a.count ?? 0, hasText: !!a.hasText } : null
    })
  }

  /** replace(), off this thread when it is big enough to notice. */
  replaceInTurn(base: string, source: string, title: string, chunks: readonly Chunk[], stamp: string): Promise<void> {
    return this.enqueue(async () => {
      if (chunks.length >= WORKER_MIN_CHUNKS) {
        const a = await this.ask({ base, source, title, stamp, chunks })
        if (a?.ok) return
      }
      this.replace(base, source, title, chunks, stamp)
    })
  }

  removeSource(base: string, source: string): void {
    this.writeSoon(() => this.tx(() => this.dropSource(base, source)))
  }

  removeBase(base: string): void {
    this.writeSoon(() => {
      const rows = this.db.prepare('SELECT source FROM sources WHERE base = ?').all(base) as unknown as { source: string }[]
      this.tx(() => {
        for (const r of rows) this.dropSource(base, r.source)
      })
    })
  }

  /** Drop everything of bases / sources that no longer exist. */
  prune(keep: ReadonlyMap<string, ReadonlySet<string>>): void {
    this.writeSoon(() => {
      const rows = this.db.prepare('SELECT base, source FROM sources').all() as { base: string; source: string }[]
      this.tx(() => {
        for (const r of rows) if (!keep.get(r.base)?.has(r.source)) this.dropSource(r.base, r.source)
      })
    })
  }

  count(base?: string): number {
    const row = (base ? this.db.prepare('SELECT count(*) AS n FROM chunks WHERE base = ?').get(base) : this.db.prepare('SELECT count(*) AS n FROM chunks').get()) as {
      n: number
    }
    return Number(row.n)
  }

  /**
   * Best chunks for a plain-words query, in `bases` (empty = none). Every word
   * is its own term (OR), so BM25 ranks chunks holding more of the rarer words
   * first; titles and headings weigh more than body text.
   */
  search(query: string, bases: readonly string[], limit = 6): IndexHit[] {
    const match = ftsQuery(query)
    if (!match || bases.length === 0) return []
    const marks = bases.map(() => '?').join(',')
    const rows = this.db
      .prepare(
        `SELECT base, source, line, body AS text, bm25(chunks, 4.0, 2.0, 1.0) AS rank FROM chunks WHERE chunks MATCH ? AND base IN (${marks}) ORDER BY rank LIMIT ?`
      )
      .all(match, ...bases, limit) as unknown as IndexHit[]
    return rows.map((r) => ({ ...r, line: Number(r.line), rank: Number(r.rank) }))
  }

  close(): void {
    this.stopWorker()
    try {
      this.db.close()
    } catch {
      // already closed
    }
  }
}

const STOP = new Set(['the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'is', 'are', 'was', 'what', 'how', 'do', 'does', 'it', 'be', 'with', 'about', 'our', 'we', 'i', 'my', 'me', 'you', 'your'])

/** Plain words -> a safe FTS5 query ("refund" OR "policy"). Never passes FTS5 syntax through. */
export function ftsQuery(query: string): string {
  const words = (query.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_'’-]*/gu) ?? []).map((w) => w.replace(/['’]/g, ''))
  const useful = words.filter((w) => !STOP.has(w))
  const terms = [...new Set(useful.length ? useful : words)].slice(0, 24)
  return terms.map((t) => `"${t.replace(/"/g, '')}"`).join(' OR ')
}
