/**
 * A tiny JSON-RPC 2.0 client over a child's stdin/stdout, one JSON object per line
 * (what `codex app-server` speaks). Requests get answers by id; the child's own
 * requests (approvals) go to `onRequest`; everything else to `onNotification`.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { killTree, spawnGroupOptions } from '../platform'
import { ProgramMissingError, isSpawnMissing } from '../engines/program-wait'

export interface RpcOptions {
  command: string
  args: string[]
  env: Record<string, string>
  cwd?: string
  onNotification?: (method: string, params: Record<string, unknown>) => void
  /** A request from the child: return the result (or throw to answer with an error). */
  onRequest?: (method: string, params: Record<string, unknown>, id: string | number) => Promise<unknown> | unknown
  /** The child went away (code null = killed). `missing` = it never started: its file was not there (spawn ENOENT). */
  onExit?: (code: number | null, stderrTail: string, missing: boolean) => void
  /** Each piece of the child's stderr as it arrives (a sign-in link it printed). */
  onStderr?: (text: string) => void
  /** Swap the spawner (tests). */
  spawnImpl?: typeof spawn
  /** Put `"jsonrpc": "2.0"` on every message (ACP needs it; Codex's app-server leaves it out). */
  jsonrpc?: boolean
}

export class RpcError extends Error {
  constructor(
    message: string,
    readonly code?: number,
    readonly data?: unknown
  ) {
    super(message)
    this.name = 'RpcError'
  }
}

export class RpcChild {
  private readonly child: ChildProcessWithoutNullStreams
  private nextId = 1
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  private buf = ''
  private stderr = ''
  private closed = false
  /** The program's file was not there when it was started (an update swapping it, or not installed). */
  private missing = false
  readonly exited: Promise<void>

  constructor(private readonly o: RpcOptions) {
    this.child = (o.spawnImpl ?? spawn)(o.command, o.args, {
      env: o.env,
      ...(o.cwd ? { cwd: o.cwd } : {}),
      stdio: ['pipe', 'pipe', 'pipe'],
      ...spawnGroupOptions()
    }) as ChildProcessWithoutNullStreams
    this.child.stdout.setEncoding('utf8')
    this.child.stdout.on('data', (d: string) => this.read(d))
    this.child.stderr.setEncoding('utf8')
    this.child.stderr.on('data', (d: string) => {
      this.stderr = (this.stderr + d).slice(-4000)
      this.o.onStderr?.(d)
    })
    this.child.stdin.on('error', () => {})
    let markExited!: () => void
    this.exited = new Promise((resolve) => { markExited = resolve })
    const gone = (code: number | null) => {
      if (this.closed) return
      this.closed = true
      markExited()
      for (const p of this.pending.values()) p.reject(this.missing ? new ProgramMissingError('The program was not there.') : new RpcError(this.exitLine(code)))
      this.pending.clear()
      this.o.onExit?.(code, this.stderr, this.missing)
    }
    this.child.on('error', (e) => {
      if (isSpawnMissing(e)) this.missing = true
      gone(null)
    })
    this.child.on('exit', (code) => gone(code))
  }

  get pid(): number | undefined {
    return this.child.pid
  }

  get alive(): boolean {
    return !this.closed
  }

  get stderrTail(): string {
    return this.stderr
  }

  private exitLine(code: number | null): string {
    const last = this.stderr.trim().split(/\r?\n/).filter(Boolean).at(-1)
    return last ? `The program stopped: ${last.slice(0, 200)}` : `The program stopped${code !== null ? ` (exit ${code})` : ''}.`
  }

  private read(chunk: string): void {
    this.buf += chunk
    let i: number
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim()
      this.buf = this.buf.slice(i + 1)
      if (line) this.handle(line)
    }
  }

  private handle(line: string): void {
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(line) as Record<string, unknown>
    } catch {
      return
    }
    const method = typeof msg.method === 'string' ? msg.method : undefined
    const id = msg.id as string | number | undefined
    if (method && id !== undefined && id !== null) {
      void this.answer(method, (msg.params ?? {}) as Record<string, unknown>, id)
      return
    }
    if (method) {
      this.o.onNotification?.(method, (msg.params ?? {}) as Record<string, unknown>)
      return
    }
    if (typeof id === 'number') {
      const p = this.pending.get(id)
      if (!p) return
      this.pending.delete(id)
      const err = msg.error as { message?: unknown; code?: unknown; data?: unknown } | undefined
      if (err) p.reject(new RpcError(typeof err.message === 'string' ? err.message : 'The program answered with an error.', typeof err.code === 'number' ? err.code : undefined, err.data))
      else p.resolve(msg.result)
    }
  }

  private async answer(method: string, params: Record<string, unknown>, id: string | number): Promise<void> {
    try {
      const result = this.o.onRequest ? await this.o.onRequest(method, params, id) : undefined
      if (result === undefined && !this.o.onRequest) throw new Error(`Tinihero does not answer ${method}.`)
      this.write({ id, result: result ?? null })
    } catch (e) {
      this.write({ id, error: { code: -32000, message: e instanceof Error ? e.message : String(e) } })
    }
  }

  private write(obj: Record<string, unknown>): void {
    if (this.closed) return
    try {
      this.child.stdin.write(JSON.stringify(this.o.jsonrpc ? { jsonrpc: '2.0', ...obj } : obj) + '\n')
    } catch {
      // the exit handler reports it
    }
  }

  request<T = unknown>(method: string, params: unknown, timeoutMs = 0): Promise<T> {
    if (this.closed) return Promise.reject(new RpcError(this.exitLine(null)))
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined
      this.pending.set(id, {
        resolve: (v) => {
          if (timer) clearTimeout(timer)
          resolve(v as T)
        },
        reject: (e) => {
          if (timer) clearTimeout(timer)
          reject(e)
        }
      })
      if (timeoutMs > 0)
        timer = setTimeout(() => {
          if (!this.pending.delete(id)) return
          reject(new RpcError('The program did not answer in time.'))
        }, timeoutMs)
      this.write({ id, method, params })
    })
  }

  notify(method: string, params?: unknown): void {
    this.write(params === undefined ? { method } : { method, params })
  }

  /** Stop the child and everything it started. */
  kill(): void {
    if (this.closed) return
    killTree(this.child.pid, 'SIGTERM', () => this.child.kill('SIGTERM'))
    const pid = this.child.pid
    setTimeout(() => {
      if (!this.closed) killTree(pid, 'SIGKILL', () => this.child.kill('SIGKILL'))
    }, 2000).unref?.()
  }
}
