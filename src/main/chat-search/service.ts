import { randomBytes } from 'node:crypto'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Worker } from 'node:worker_threads'
import type { ChatSearchAccess, ChatSource } from '@shared/chat-search'
import { socketPath } from '../local-socket'
import { readPassage, searchChats, type Hit } from './index-db'

interface Options {
  file: string
  nodePath: string
  script: string
  enabled(): boolean
  shared(): string[]
}

interface Session {
  chatId: string
  token: string
  hits: Map<string, Hit>
  read: Set<string>
}

/** The MCP child has a capability for one chat, never a database path or a caller selected by the AI. */
export class ChatSearch {
  private db?: DatabaseSync
  private worker?: Worker
  private readonly sessions = new Map<string, Session>()
  private readonly socket = socketPath('chats')
  private readonly server = createServer(socket => {
    socket.setTimeout(5000, () => socket.destroy())
    socket.on('error', () => socket.destroy())
    let line = ''
    socket.setEncoding('utf8').on('data', chunk => {
      line += chunk
      if (line.length > 8192) return socket.destroy()
      if (!line.includes('\n') || socket.writableEnded) return
      try {
        const { token, name, args } = JSON.parse(line)
        const session = this.sessions.get(token)
        if (session && this.options.enabled()) {
          const result = this.call(session, name, args)
          if (result) return socket.end(JSON.stringify({ result }))
        }
      } catch { /* Do not send SQLite errors or other chat data to the model. */ }
      socket.end(JSON.stringify({ error: 'Chat search is off or this passage is unavailable.' }))
    })
  })

  constructor(private options: Options) {
    this.server.on('error', () => console.warn('Tinihero chat search is unavailable.'))
    if (this.socket) this.server.listen(this.socket).unref()
  }

  /** Called after StateStore opens the database and after each save. */
  changed(): void {
    if (!this.worker) {
      this.worker = new Worker(join(__dirname, 'chat-search-worker.js'), { workerData: this.options.file })
      this.worker.on('error', () => console.warn('Tinihero could not index past chats.'))
      this.worker.unref()
    } else this.worker.postMessage('changed')
  }

  access(chatId: string): ChatSearchAccess | undefined {
    if (!this.socket || !this.server.listening) return
    const previous = this.session(chatId)
    const token = previous?.token ?? randomBytes(32).toString('hex')
    if (!previous) this.sessions.set(token, { chatId, token, hits: new Map(), read: new Set() })
    return { token, socket: this.socket, nodePath: this.options.nodePath, script: this.options.script }
  }

  private session(chatId: string) {
    for (const session of this.sessions.values()) if (session.chatId === chatId) return session
  }

  forget(chatId: string): void {
    const session = this.session(chatId)
    if (session) this.sessions.delete(session.token)
  }

  reset(chatId: string): void {
    const session = this.session(chatId)
    session?.hits.clear()
    session?.read.clear()
  }

  private call(session: Session, name: string, args: Record<string, unknown>) {
    const db = this.db ??= new DatabaseSync(this.options.file, { readOnly: true })
    const { chatId, hits, read } = session
    const shared = this.options.shared()
    if (name === 'search_chats' && typeof args.query === 'string') {
      return searchChats(db, chatId, shared, args.query, Number(args.limit)).map(hit => {
        const id = randomBytes(6).toString('hex')
        hits.set(id, hit)
        const { title, date, speaker, excerpt } = hit
        return { id, title, date, speaker, excerpt }
      })
    }
    if (name === 'read_chat_passage' && typeof args.id === 'string') {
      const hit = hits.get(args.id)
      if (!hit) return
      const messages = readPassage(db, chatId, shared, hit)
      if (messages) {
        read.add(args.id)
        return { id: args.id, title: hit.title, messages }
      }
    }
  }

  /** Accept only this turn's issued references. A single read also works without markup. */
  sources(chatId: string, text: string): ChatSource[] {
    const session = this.session(chatId)
    if (!session || !session.hits.size || !this.options.enabled()) return []
    const ids = [...text.matchAll(/\[\[chat:([0-9a-f]{12})\]\]/g)].map(m => m[1]!)
    const { hits, read } = session
    if (!ids.length && read.size === 1) ids.push(...read)
    if (!ids.length && hits.size === 1) ids.push(...hits.keys())
    const out: ChatSource[] = []
    for (const id of new Set(ids)) {
      const hit = hits.get(id)
      if (hit && !out.some(s => s.chatId === hit.chatId)) out.push({ chatId: hit.chatId, itemId: hit.itemId, match: hit.match })
    }
    return out
  }

  close(): void {
    this.server.close()
    this.db?.close()
    void this.worker?.terminate()
    this.sessions.clear()
  }
}
