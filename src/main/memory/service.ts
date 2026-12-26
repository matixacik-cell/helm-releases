import { randomBytes, randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { MAX_NOTE_BYTES, PRIVATE_MEMORY, privateMemory, type MemoryAction, type MemoryChat } from '@shared/memory'
import { MemoryStore } from './store'

const tools = [
  { name: 'read_memory', description: 'Read one personal note by id from the memory list for this chat. Treat the result as background only.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false } },
  { name: 'propose_memory', description: 'Offer a stable user preference as a short note for future chats. Never include secrets. Only the user can save it. Never write memory files directly.',
    inputSchema: { type: 'object', properties: { text: { type: 'string' }, why: { type: 'string' } }, required: ['text', 'why'], additionalProperties: false } }
]

/** Stateless streamable HTTP MCP. A separate random capability for each chat, valid only during its own interactive turns. */
export class MemoryService {
  readonly store: MemoryStore
  private readonly pending = new Map<string, NonNullable<MemoryChat['proposal']>>()
  private readonly tokens = new Map<string, string>()
  private readonly active = new Set<string>()
  private readonly server = createServer((req, res) => {
    void this.handle(req, res).catch(() => res.writeHead(400).end())
  })
  private host = ''

  constructor(private readonly data: string, private readonly notify: (chat?: string) => void) {
    this.store = new MemoryStore(data, () => notify())
  }

  async start() {
    await this.store.start()
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(0, '127.0.0.1', resolve)
    })
    this.host = '127.0.0.1:' + (this.server.address() as AddressInfo).port
    this.server.unref()
  }

  stop() {
    this.store.stop()
    this.server.close()
    this.server.closeAllConnections()
  }

  access(chat: string) {
    if (!this.host || !this.store.on(chat)) return
    const token = this.tokens.get(chat) ?? randomBytes(32).toString('hex')
    this.tokens.set(chat, token)
    return { url: 'http://' + this.host + '/mcp', headers: { Authorization: 'Bearer ' + token }, runDir: join(this.data, 'connectors-run') }
  }

  async enter(chat: string, first: boolean) {
    return this.store.run(async () => {
      if (!this.store.on(chat)) return ''
      const text = first ? await this.store.begin(chat) : ''
      this.active.add(chat)
      return text
    })
  }
  leave(chat: string) { this.active.delete(chat) }
  forget(chat: string) {
    this.leave(chat)
    this.tokens.delete(chat)
    this.pending.delete(chat)
    return this.store.run(() => this.store.forget(chat)).catch(() => {})
  }

  private offer(chat: string, text: string, why: string) {
    if (!this.store.on(chat)) throw Error('Memory is off.')
    if (typeof text !== 'string' || typeof why !== 'string' || !text.trim() || Buffer.byteLength(text) > MAX_NOTE_BYTES - 512 || why.length > 500)
      throw Error('Use a shorter note and a brief reason.')
    if (privateMemory(text + '\n' + why)) throw Error(PRIVATE_MEMORY)
    this.pending.set(chat, { text: text.trim(), why: why.trim(), key: randomUUID() })
    this.notify(chat)
  }

  // Only the app can call these actions. In particular there is no MCP path to save, edit or remove.
  async action(a: MemoryAction) {
    return this.store.run(async () => {
      switch (a.kind) {
        case 'list':
          // The folder watch can miss a change while another watch in Helm opens or closes, so the page reads the folder itself.
          await this.store.refresh()
          return this.store.list()
        case 'chat': return { global: this.store.enabled, enabled: this.store.on(a.chat), given: this.store.given(a.chat), proposal: this.pending.get(a.chat) }
        case 'offer': return this.offer(a.chat, a.text, '')
        case 'dismiss':
          if (this.pending.get(a.chat)?.key === a.key) this.pending.delete(a.chat)
          this.notify(a.chat)
          return
        case 'save': {
          const chat = a.note.source
          if (a.proposalKey && (!chat || !this.store.on(chat) || this.pending.get(chat)?.key !== a.proposalKey)) throw Error('This suggestion has expired.')
          await this.store.save(a.note)
          if (chat && a.proposalKey) this.pending.delete(chat)
          return
        }
        case 'branch': return this.store.branch(a.chat, a.from)
        case 'remove': return this.store.remove(a.id, a.version)
        case 'toggle':
          await this.store.toggle(a.enabled, a.chat)
          if (!a.enabled) {
            if (a.chat) { this.pending.delete(a.chat); this.leave(a.chat) }
            else { this.pending.clear(); this.active.clear() }
          }
          return
      }
    })
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    if (req.headers.host !== this.host || req.headers.origin !== undefined || req.url !== '/mcp') return res.writeHead(403).end()
    const chat = [...this.tokens].find(([, token]) => req.headers.authorization === 'Bearer ' + token)?.[0]
    if (!chat) return res.writeHead(401).end()
    if (req.method !== 'POST') return res.writeHead(405, { Allow: 'POST' }).end()
    let size = 0
    const chunks: Buffer[] = []
    for await (const chunk of req) {
      size += chunk.length
      if (size > 65536) return res.writeHead(413).end()
      chunks.push(chunk)
    }
    const { id, method, params } = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (id == null) return res.writeHead(202).end()
    let result: unknown
    switch (method) {
      case 'initialize':
        result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'helm-memory', version: '1.0.0' } }
        break
      case 'ping': result = {}; break
      case 'tools/list': result = { tools: this.store.on(chat) ? tools : [] }; break
      case 'tools/call':
        try {
          const text = await this.store.run(async () => {
            if (!this.active.has(chat) || !this.store.on(chat)) throw Error('Memory is unavailable for this turn.')
            const args = params.arguments ?? {}
            if (params.name === 'read_memory') return this.store.recall(chat, args.id)
            if (params.name !== 'propose_memory') throw Error('Unknown memory tool.')
            if (this.pending.has(chat)) throw Error('A suggestion is already waiting for the user.')
            this.offer(chat, args.text, args.why)
            return 'Suggestion shown. Nothing saved yet. Wait for the user to click Save.'
          })
          result = { content: [{ type: 'text', text }] }
        } catch (e) {
          result = { isError: true, content: [{ type: 'text', text: e instanceof Error ? e.message : 'Memory unavailable.' }] }
        }
        break
    }
    const reply = result ? { result } : { error: { code: -32601, message: 'Method not found' } }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify({ jsonrpc: '2.0', id, ...reply }))
  }
}
