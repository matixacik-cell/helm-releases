/**
 * File locks for "Work together": two Helms never edit the same file at once.
 *
 * A tiny HTTP endpoint on 127.0.0.1 (random port, random token in the path) that both
 * brains ask right before they edit a file:
 * - Claude: a PreToolUse HTTP hook on Edit/Write/MultiEdit/NotebookEdit, passed with
 *   `--settings` (works in bypassPermissions too: a hook's deny wins over the mode).
 * - Pi: Helm's `helm-locks.js` extension (`tool_call` on edit/write), loaded with `--extension`.
 * The answer is "go on" (Claude: `{}` = no opinion, so "Ask for approval" still asks) or a
 * refusal with one plain line the AI reads ("Parker's Helm is editing app/page.tsx; wait or
 * ask"). An allowed edit inside a shared project is published as this Helm's `editing`.
 *
 * If Helm cannot answer (it quit, a timeout, an unreadable question), the edit is refused:
 * a lock that fails open lets two people overwrite each other. Electron-free.
 */
import { randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'

export type LockDecision = { allow: true } | { allow: false; reason: string }

export interface LockQuery {
  chatId: string
  /** The path the tool was given (absolute for Claude, maybe relative for Pi). */
  path: string
  /** The brain's folder when it said (Claude's hook input has it). */
  cwd?: string
  tool: string
}

export type LockCheck = (q: LockQuery) => LockDecision

/** Claude tools that write a file, and where their path is. */
export const CLAUDE_EDIT_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'] as const

/** Pi's lock URL for one chat (HELM_LOCKS_URL). Claude's hook: claudeLockHooks in engines/claude/launch.ts. */
export function piLockUrl(url: string, chatId: string): string {
  return `${url}/pi/${encodeURIComponent(chatId)}`
}

export const LOCKS_EXTENSION_FILE = 'helm-locks.js'

/** Pi extension (plain JS): ask Helm before edit/write. Only Helm's explicit yes lets the edit through. */
export const LOCKS_EXTENSION_SOURCE = `// Written by Tinihero. Work together: an edit to a file a friend's Tinihero is editing right now is refused.
const URL_ = process.env.HELM_LOCKS_URL;
const NO_ANSWER = { block: true, reason: "Blocked: Tinihero could not check this file's lock." };
export default function (pi) {
  pi.on("tool_call", async (event) => {
    if (event.toolName !== "edit" && event.toolName !== "write") return undefined;
    const input = event.input || {};
    if (typeof input.path !== "string" || !input.path) return undefined;
    if (!URL_) return NO_ANSWER;
    let j;
    try {
      const r = await fetch(URL_, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tool: event.toolName, path: input.path, cwd: process.cwd() }),
        signal: AbortSignal.timeout(15000)
      });
      if (!r.ok) return NO_ANSWER;
      j = await r.json();
    } catch {
      return NO_ANSWER;
    }
    if (j && j.block === false) return undefined;
    if (j && j.block === true) return { block: true, reason: String(j.reason || "Someone else's Tinihero is editing this file; wait or ask.") };
    return NO_ANSWER;
  });
}
`

/** A Write carries the whole file, so a question can be large. */
const MAX_BODY = 64 * 1024 * 1024
const UNREADABLE = "Blocked: Tinihero could not read which file this edit is for."

function claudePath(body: Record<string, unknown>): string {
  const input = (body.tool_input ?? {}) as Record<string, unknown>
  const p = input.file_path ?? input.notebook_path ?? input.path
  return typeof p === 'string' ? p : ''
}

/** The local endpoint. `url` = http://127.0.0.1:<port>/<token> (engines add /claude/<chat> or /pi/<chat>). */
export class LockServer {
  private server: Server | null = null
  private readonly token = randomBytes(18).toString('base64url')
  url = ''

  constructor(private readonly check: LockCheck) {}

  async start(): Promise<string> {
    if (this.server) return this.url
    const server = createServer((req, res) => {
      const parts = (req.url ?? '').split('?')[0]!.split('/').filter(Boolean)
      const [token, engine, chat] = parts
      if (req.method !== 'POST' || token !== this.token || (engine !== 'claude' && engine !== 'pi') || !chat) {
        res.writeHead(404).end()
        return
      }
      let size = 0
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => {
        size += c.length
        if (size <= MAX_BODY) chunks.push(c)
      })
      req.on('end', () => {
        let body: Record<string, unknown> | null = null
        try {
          if (size <= MAX_BODY) {
            const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) body = parsed as Record<string, unknown>
          }
        } catch {
          // handled below: an unreadable question is a no
        }
        let chatId = ''
        try {
          chatId = decodeURIComponent(chat)
        } catch {
          chatId = chat
        }
        let d: LockDecision = { allow: false, reason: UNREADABLE }
        if (body) {
          const path = engine === 'claude' ? claudePath(body) : typeof body.path === 'string' ? body.path : ''
          const tool = engine === 'claude' ? String(body.tool_name ?? '') : String(body.tool ?? '')
          const cwd = typeof body.cwd === 'string' ? body.cwd : undefined
          try {
            d = path ? this.check({ chatId, path, tool, ...(cwd ? { cwd } : {}) }) : { allow: true }
          } catch {
            d = { allow: false, reason: UNREADABLE }
          }
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        if (engine === 'pi') res.end(JSON.stringify(d.allow ? { block: false } : { block: true, reason: d.reason }))
        else res.end(JSON.stringify(d.allow ? {} : { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: d.reason } }))
      })
    })
    this.server = server
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve())
    })
    server.unref()
    const addr = server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0
    this.url = `http://127.0.0.1:${port}/${this.token}`
    return this.url
  }

  stop(): void {
    this.server?.close()
    this.server = null
  }
}
