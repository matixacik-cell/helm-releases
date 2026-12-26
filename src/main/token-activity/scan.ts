/**
 * Reads token numbers out of the history files into daily totals (worker thread).
 *
 * Sources, exactly one count per model reply:
 *  - Claude Code's transcripts `<claude dir>/projects/**\/*.jsonl` (subagents too).
 *    Helm's own Claude chats land there as well, so they are never counted again.
 *  - Pi's saved sessions, Helm's `pi-sessions` folder (past DeepSeek and friends).
 *  - Helm's ledger: replies the engines report (Pi live, and the recap calls that
 *    leave no transcript).
 * A reply seen in two places has the same key; `seen` keeps it from counting twice.
 *
 * Incremental: each file remembers how far it was read, so later runs only read
 * new bytes. Files that vanish keep their totals (those tokens were really spent).
 * Only numbers, model names and times are kept, and file paths only as hashes.
 */
import { createHash } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { localDay, piSpendOf, spendTotal, type TokenDays, type TokenSpend } from '@shared/token-activity'

const CACHE_VERSION = 1
/** A single line longer than this is skipped (a usage line is tiny; the user's longest line of all is 6.5 MB). */
const MAX_LINE = 64 * 1024 * 1024
/** Replies whose lines may still be in flight when a run stops at the end of a file. */
const TAIL = 4

export interface TokenSources {
  /** null = do not read Claude's history (tests without a scratch one). */
  claudeDir: string | null
  piSessionsDir: string
  ledgerFile: string
}

interface Tail {
  k: string
  i: number
  w: number
  o: number
  d: string
  m: string
}

interface FileProgress {
  /** Bytes of complete lines already read. */
  o: number
  t?: Tail[]
}

export interface TokenCache {
  days: TokenDays
  files: Record<string, FileProgress>
  seen: Set<number>
}

export interface ScanStats {
  files: number
  filesRead: number
  bytesRead: number
  changed: boolean
}

export const emptyCache = (): TokenCache => ({ days: {}, files: {}, seen: new Set() })

/* ------------------------------------------------------------- parsing */

const USAGE = Buffer.from('"usage"')

type Parser = (line: Buffer) => TokenSpend | null

const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)

function parseJson(line: Buffer): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(line.toString('utf8'))
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** One assistant line of a Claude transcript. The same message spans many lines. */
export const parseClaudeLine: Parser = (line) => {
  if (line.indexOf(USAGE) < 0) return null
  const o = parseJson(line)
  if (o?.type !== 'assistant') return null
  const m = o.message as Record<string, unknown> | undefined
  const u = m?.usage as Record<string, unknown> | undefined
  if (!m || !u || typeof m.id !== 'string' || typeof o.timestamp !== 'string') return null
  const at = Date.parse(o.timestamp)
  if (Number.isNaN(at)) return null
  return { key: `c:${m.id}`, at, model: typeof m.model === 'string' && m.model ? m.model : 'claude', input: n(u.input_tokens), cacheWrite: n(u.cache_creation_input_tokens), output: n(u.output_tokens) }
}

/** One line of a Pi session file. */
export const parsePiLine: Parser = (line) => {
  if (line.indexOf(USAGE) < 0) return null
  const o = parseJson(line)
  return o?.type === 'message' ? piSpendOf(o.message) : null
}

/** One line of Helm's own ledger. */
export const parseLedgerLine: Parser = (line) => {
  const o = parseJson(line)
  if (!o || typeof o.key !== 'string' || typeof o.at !== 'number') return null
  return { key: o.key, at: o.at, model: typeof o.model === 'string' ? o.model : 'unknown', input: n(o.input), cacheWrite: n(o.cacheWrite), output: n(o.output) }
}

/* ------------------------------------------------------------- reading */

/** Calls onLine for each complete line after `from`; returns the offset after the last one. */
function readLines(path: string, from: number, onLine: (line: Buffer) => void): { offset: number; bytes: number } {
  const fd = openSync(path, 'r')
  const buf = Buffer.allocUnsafe(1 << 20)
  let pos = from
  let consumed = from
  let bytes = 0
  let held: Buffer[] = []
  let heldSize = 0
  let skipping = false
  try {
    for (;;) {
      const got = readSync(fd, buf, 0, buf.length, pos)
      if (got === 0) break
      bytes += got
      const chunk = buf.subarray(0, got)
      let start = 0
      for (;;) {
        const nl = chunk.indexOf(10, start)
        if (nl < 0) break
        if (!skipping) {
          const part = chunk.subarray(start, nl)
          onLine(heldSize > 0 ? Buffer.concat([...held, part]) : part)
        }
        held = []
        heldSize = 0
        skipping = false
        start = nl + 1
        consumed = pos + start
      }
      if (start < got && !skipping) {
        heldSize += got - start
        if (heldSize > MAX_LINE) {
          held = []
          heldSize = 0
          skipping = true
        } else {
          held.push(Buffer.from(chunk.subarray(start)))
        }
      }
      pos += got
    }
  } finally {
    closeSync(fd)
  }
  return { offset: consumed, bytes }
}

function listJsonl(root: string, into: string[]): void {
  let entries
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return // No such folder (a friend's new install): nothing to read.
  }
  for (const e of entries) {
    const p = join(root, e.name)
    if (e.isDirectory()) listJsonl(p, into)
    else if (e.isFile() && e.name.endsWith('.jsonl')) into.push(p)
  }
}

const hash = (key: string): number => createHash('sha1').update(key).digest().readUIntBE(0, 6)
const pathKey = (path: string): string => createHash('sha1').update(path).digest('hex').slice(0, 16)

const DUPLICATE: Tail = { k: '', i: 0, w: 0, o: 0, d: '', m: '' }

/** Count one line. The last line of a message has the final numbers, so each field keeps its largest value. */
function ingest(cache: TokenCache, open: Map<string, Tail>, row: TokenSpend): boolean {
  let e = open.get(row.key)
  if (e === DUPLICATE) return false
  if (!e) {
    if (spendTotal(row) <= 0) return false
    const h = hash(row.key)
    if (cache.seen.has(h)) {
      open.set(row.key, DUPLICATE) // Already counted from another file.
      return false
    }
    cache.seen.add(h)
    e = { k: row.key, i: 0, w: 0, o: 0, d: localDay(row.at), m: row.model }
    open.set(row.key, e)
  }
  const before = e.i + e.w + e.o
  e.i = Math.max(e.i, row.input)
  e.w = Math.max(e.w, row.cacheWrite)
  e.o = Math.max(e.o, row.output)
  const add = e.i + e.w + e.o - before
  if (add <= 0) return false
  const day = (cache.days[e.d] ??= {})
  day[e.m] = (day[e.m] ?? 0) + add
  return true
}

/**
 * Bring the cache up to date. Oldest files first, so an original beats the forks
 * copied from it. Synchronous: this runs on a worker thread, never the main one.
 */
export function scanTokens(cache: TokenCache, sources: TokenSources): ScanStats {
  const jobs: { path: string; parser: Parser; mtime: number; size: number }[] = []
  const add = (paths: string[], parser: Parser): void => {
    for (const path of paths) {
      try {
        const st = statSync(path)
        jobs.push({ path, parser, mtime: st.mtimeMs, size: st.size })
      } catch {
        // Gone between listing and reading.
      }
    }
  }
  const claude: string[] = []
  if (sources.claudeDir) listJsonl(join(sources.claudeDir, 'projects'), claude)
  const pi: string[] = []
  listJsonl(sources.piSessionsDir, pi)
  add(claude, parseClaudeLine)
  add(pi, parsePiLine)
  add([sources.ledgerFile], parseLedgerLine)
  jobs.sort((a, b) => a.mtime - b.mtime)

  const stats: ScanStats = { files: jobs.length, filesRead: 0, bytesRead: 0, changed: false }
  for (const job of jobs) {
    const key = pathKey(job.path)
    const had = cache.files[key]
    // A file that shrank was rewritten: read it again, `seen` stops any double count.
    const from = had && had.o <= job.size ? had.o : 0
    if (from === job.size && had) continue
    const open = new Map<string, Tail>()
    if (from > 0) for (const t of had?.t ?? []) open.set(t.k, t)
    try {
      const { offset, bytes } = readLines(job.path, from, (line) => {
        const row = job.parser(line)
        if (row && ingest(cache, open, row)) stats.changed = true
      })
      stats.filesRead++
      stats.bytesRead += bytes
      const tail = [...open.values()].filter((e) => e !== DUPLICATE).slice(-TAIL)
      if (!had || had.o !== offset) stats.changed = true
      cache.files[key] = tail.length > 0 ? { o: offset, t: tail } : { o: offset }
    } catch {
      // Unreadable right now: try again next run.
    }
  }
  return stats
}

/* ------------------------------------------------------------- the cache file */

export function loadCache(path: string): TokenCache {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as { v?: number; days?: TokenDays; files?: Record<string, FileProgress>; seen?: string }
    if (raw.v !== CACHE_VERSION || !raw.days || !raw.files) return emptyCache()
    const bytes = Buffer.from(raw.seen ?? '', 'base64')
    const seen = new Set<number>()
    for (let i = 0; i + 6 <= bytes.length; i += 6) seen.add(bytes.readUIntBE(i, 6))
    return { days: raw.days, files: raw.files, seen }
  } catch {
    return emptyCache()
  }
}

/** One atomic write, so totals, progress and `seen` can never disagree after a crash. */
export function saveCache(path: string, cache: TokenCache): void {
  const seen = Buffer.allocUnsafe(cache.seen.size * 6)
  let i = 0
  for (const h of cache.seen) {
    seen.writeUIntBE(h, i, 6)
    i += 6
  }
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify({ v: CACHE_VERSION, days: cache.days, files: cache.files, seen: seen.toString('base64') }))
  renameSync(tmp, path)
}

/** Only the days the grid can show go to the screen. */
export function recentDays(days: TokenDays, now = Date.now(), keep = 400): TokenDays {
  const cutoff = localDay(now - keep * 86_400_000)
  return Object.fromEntries(Object.entries(days).filter(([d]) => d >= cutoff))
}
