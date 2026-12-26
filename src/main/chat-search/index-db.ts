import type { DatabaseSync } from 'node:sqlite'
import { searchableChat, type ChatSource } from '@shared/chat-search'
import { HIDDEN } from '@shared/private-line'

interface Message {
  id: string
  kind: string
  text?: string
  at?: number
  done?: boolean
  goalTurn?: unknown
  trigger?: string
  from?: { name: string }
  liveSpeech?: boolean
}
type SavedChat = Parameters<typeof searchableChat>[0] & {
  title: string
  projectId: string | null
  hiddenThrough?: string
  timeline: Message[]
  createdAt: number
}

function parse(json: string | undefined, id: string): SavedChat | undefined {
  if (!json) return
  try {
    const chat = JSON.parse(json) as SavedChat
    if (chat?.id === id && searchableChat(chat) && typeof chat.title === 'string' && Array.isArray(chat.timeline)) return chat
  } catch { /* An unreadable chat is never searchable. */ }
}

/** Durable work queue. A write invalidates the old passages in the same commit, even across a crash.
 * Only the worker creates the index, parses history and writes passages. */
export function prepareIndex(db: DatabaseSync): void {
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS chat_words USING fts5(body);
    CREATE TABLE IF NOT EXISTS chat_passages (
      id INTEGER PRIMARY KEY, chat TEXT, item TEXT, pos INTEGER, speaker TEXT, at INTEGER,
      UNIQUE(chat, pos)
    );
    CREATE TABLE IF NOT EXISTS chat_headers (chat TEXT PRIMARY KEY, title TEXT, project TEXT);
    CREATE TABLE IF NOT EXISTS chat_pending (seq INTEGER PRIMARY KEY AUTOINCREMENT, chat TEXT UNIQUE);
    -- The outer chats UPSERT can override OR REPLACE in a trigger. Remove the old ticket explicitly.
    CREATE TRIGGER IF NOT EXISTS chat_search_insert AFTER INSERT ON chats BEGIN
      DELETE FROM chat_pending WHERE chat = new.id;
      INSERT INTO chat_pending(chat) VALUES(new.id);
    END;
    CREATE TRIGGER IF NOT EXISTS chat_search_update AFTER UPDATE OF json ON chats BEGIN
      DELETE FROM chat_pending WHERE chat = new.id;
      INSERT INTO chat_pending(chat) VALUES(new.id);
    END;
    CREATE TRIGGER IF NOT EXISTS chat_search_delete AFTER DELETE ON chats BEGIN
      DELETE FROM chat_pending WHERE chat = old.id;
      INSERT INTO chat_pending(chat) VALUES(old.id);
    END;
    INSERT OR IGNORE INTO chat_pending(chat)
      SELECT id FROM chats WHERE id NOT IN (SELECT chat FROM chat_headers) ORDER BY updated ASC;
  `)
}

export function indexBatch(db: DatabaseSync, count = 12): boolean {
  const batch = db.prepare(`SELECT seq, chat, json FROM chat_pending LEFT JOIN chats ON id = chat
    ORDER BY seq DESC LIMIT ?`).all(count) as { seq: number; chat: string; json?: string }[]
  if (!batch.length) return false
  const claim = db.prepare('DELETE FROM chat_pending WHERE seq = ?')
  const header = db.prepare('INSERT OR REPLACE INTO chat_headers VALUES(?, ?, ?)')
  const remove = db.prepare('DELETE FROM chat_passages WHERE chat = ? AND pos >= ? RETURNING id')
  const drop = db.prepare('DELETE FROM chat_words WHERE rowid = ?')
  const existing = db.prepare(`SELECT item, speaker, at, body FROM chat_passages p
    JOIN chat_words w ON w.rowid = p.id WHERE chat = ? ORDER BY pos`)
  const put = db.prepare('INSERT INTO chat_passages(chat, item, pos, speaker, at) VALUES (?, ?, ?, ?, ?)')
  const words = db.prepare('INSERT INTO chat_words(rowid,body) VALUES (?,?)')
  for (const { seq, chat: id, json } of batch) {
    const chat = parse(json, id)
    // Keep an unchanged prefix. A new turn in a long chat only adds its own words.
    const old = existing.all(id)
    let at = typeof chat?.createdAt === 'number' ? chat.createdAt : 0
    const timeline = chat?.timeline ?? []
    const start = chat?.hiddenThrough ? timeline.findIndex(m => m?.id === chat.hiddenThrough) + 1 : 0
    const rows = []
    for (let i = start; i < timeline.length; i++) {
      const m = timeline[i]!
      if (!m || typeof m.id !== 'string' || typeof m.text !== 'string' || !m.text.trim() || m.text === HIDDEN) continue
      if (m.kind === 'user') {
        if (m.goalTurn || m.trigger || m.liveSpeech) continue
        if (Number.isFinite(m.at)) at = m.at!
      } else if (m.kind !== 'text' || !m.done) continue
      rows.push({ item: m.id, speaker: m.kind === 'user' ? (typeof m.from?.name === 'string' ? m.from.name : 'user') : 'assistant', at, body: m.text })
    }
    let keep = 0
    while (keep < old.length && keep < rows.length) {
      const a = old[keep]!, b = rows[keep]!
      if (a.item !== b.item || a.speaker !== b.speaker || a.at !== b.at || a.body !== b.body) break
      keep++
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      // A newer save may have landed during parsing. Leave its work for the next batch.
      if (claim.run(seq).changes) {
        if (json) header.run(id, chat?.title ?? null, typeof chat?.projectId === 'string' ? chat.projectId : null)
        else db.prepare('DELETE FROM chat_headers WHERE chat = ?').run(id)
        for (const row of remove.all(id, keep)) drop.run(row.id!)
        for (let i = keep; i < rows.length; i++) {
          const r = rows[i]!
          words.run(put.run(id, r.item, i, r.speaker, r.at).lastInsertRowid, r.body)
        }
      }
      db.exec('COMMIT')
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }
  return true
}

export interface Hit extends ChatSource {
  title: string
  date: string
  speaker: string
  excerpt: string
}
const norm = (p: string) => p.replace(/[\\/]+$/, '').toLowerCase()

/** Match Together's workspace boundary, including the owner's chats in a private worktree.
 * Watched friends' chats aren't in this database. Never trust a project or chat id from the model. */
function scope(db: DatabaseSync, caller: string, shared: string[]) {
  const row = db.prepare('SELECT json FROM chats WHERE id = ?').get(caller)
  const chat = parse(row?.json as string | undefined, caller)
  if (!chat) throw new Error('Chat search unavailable')
  const projects = JSON.parse(String(db.prepare("SELECT json FROM meta WHERE key = 'projects'").get()?.json ?? '[]')) as { id: string; path: string }[]
  const sharedPaths = new Set(shared.map(norm))
  const ids = projects.filter(p => sharedPaths.has(norm(p.path))).map(p => p.id)
  const project = chat.projectId && ids.includes(chat.projectId) ? chat.projectId : null
  return { caller, project, ids: JSON.stringify(ids) }
}

const allowed = `p.chat <> $caller AND h.title IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM chat_pending WHERE chat = p.chat)
  AND (CASE WHEN $project IS NULL THEN h.project IS NULL OR h.project NOT IN (SELECT value FROM json_each($ids))
            ELSE h.project = $project END)`

export function searchChats(db: DatabaseSync, caller: string, shared: string[], query: string, limit = 5): Hit[] {
  const access = scope(db, caller, shared)
  const terms = query.slice(0, 512).match(/[\p{L}\p{M}\p{N}]+/gu)?.slice(0, 12)
  if (!terms?.length) return []
  const max = Number.isInteger(limit) ? Math.min(10, Math.max(1, limit)) : 5
  const stmt = db.prepare(`SELECT p.chat AS chatId, item AS itemId, h.title, speaker, date(at / 1000, 'unixepoch') AS date,
      highlight(chat_words,0,char(1),char(2)) AS marked
    FROM chat_words JOIN chat_passages p ON p.id = chat_words.rowid JOIN chat_headers h ON h.chat = p.chat
    WHERE chat_words MATCH $query AND ${allowed} ORDER BY rank LIMIT $max`)
  // Phrase matches always win, even if an unrelated passage repeats the separate terms.
  const phrase = '"' + terms.join(' ') + '"'
  const run = (q: string, n: number) => stmt.all({ ...access, query: q, max: n }) as (Omit<Hit, 'match' | 'excerpt'> & { marked: string })[]
  const hits = run(phrase, max)
  if (terms.length > 1 && hits.length < max) hits.push(...run(terms.map(t => '"' + t + '"').join(' AND ') + ' NOT ' + phrase, max - hits.length))
  return hits.map(({ marked, ...hit }) => {
    const start = marked.indexOf('\x01')
    const end = marked.indexOf('\x02', start) - 1
    const text = marked.replace(/[\x01\x02]/g, '')
    const from = Math.max(0, start - 150)
    const excerpt = (from ? '…' : '') + text.slice(from, from + 400) + (text.length > from + 400 ? '…' : '')
    return { ...hit, title: hit.title.slice(0, 180), excerpt, match: [start, end] }
  })
}

export function readPassage(db: DatabaseSync, caller: string, shared: string[], hit: Hit) {
  const access = scope(db, caller, shared)
  const row = db.prepare(`SELECT pos FROM chat_passages p JOIN chat_headers h ON h.chat = p.chat
    WHERE p.chat = $chat AND item = $item AND ${allowed}`).get({ ...access, chat: hit.chatId, item: hit.itemId })
  if (!row) return
  return db.prepare(`SELECT speaker, date(at / 1000, 'unixepoch') AS date, body, pos FROM chat_passages p
    JOIN chat_words w ON w.rowid = p.id WHERE chat = ? AND pos BETWEEN ? AND ? ORDER BY pos`)
    .all(hit.chatId, Number(row.pos) - 2, Number(row.pos) + 2).map(({ speaker, date, body, pos }) => {
      const text = String(body)
      const focus = pos === row.pos
      const start = focus ? Math.max(0, (hit.match?.[0] ?? 0) - 1000) : 0
      return { speaker, date, text: text.slice(start, start + (focus ? 2800 : 800)), focus }
    })
}
