/**
 * The process table and tree stop through `helm-tools procs-server`: one long-lived helper, so
 * nothing new starts on every poll. Every answer can be null, which means "use the old way": the
 * binary is not there, it died, or it did not answer in time. Electron-free.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { LineAccumulator } from '../line-accumulator'
import type { ProcRow } from './processes'

type Reply = Record<string, unknown>
type Spawn = (exe: string, args: string[], options: { windowsHide: boolean; stdio: 'pipe' }) => ChildProcessWithoutNullStreams

const RETRY_AFTER_MS = 30_000

export class NativeProcs {
  private child: ChildProcessWithoutNullStreams | null = null
  private lines = new LineAccumulator()
  private readonly pending = new Map<number, { resolve: (r: Reply | null) => void; timer: ReturnType<typeof setTimeout> }>()
  private seq = 0
  private retryAt = 0

  constructor(
    private readonly exe: () => string | undefined,
    private readonly start: Spawn = spawn,
    private readonly timeoutMs = 5_000,
    private readonly now: () => number = Date.now
  ) {}

  private ensure(): ChildProcessWithoutNullStreams | null {
    if (this.child) return this.child
    const exe = this.exe()
    if (!exe || this.now() < this.retryAt) return null
    let child: ChildProcessWithoutNullStreams
    try {
      child = this.start(exe, ['procs-server'], { windowsHide: true, stdio: 'pipe' })
    } catch {
      this.retryAt = this.now() + RETRY_AFTER_MS
      return null
    }
    this.child = child
    this.lines = new LineAccumulator()
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => this.onData(chunk))
    child.stdin.on('error', () => this.fail(child))
    child.stderr.on('data', () => undefined)
    child.on('error', () => this.fail(child))
    child.on('exit', () => this.fail(child))
    return child
  }

  private onData(chunk: string): void {
    for (const line of this.lines.push(chunk)) {
      let reply: Reply
      try {
        reply = JSON.parse(line) as Reply
      } catch {
        continue
      }
      const waiting = typeof reply.id === 'number' ? this.pending.get(reply.id) : undefined
      if (!waiting) continue
      this.pending.delete(reply.id as number)
      clearTimeout(waiting.timer)
      waiting.resolve(reply)
    }
  }

  /** It is gone or stuck: everyone waiting uses the old way, and it gets another try later. */
  private fail(child: ChildProcessWithoutNullStreams): void {
    if (this.child !== child) return
    this.child = null
    this.retryAt = this.now() + RETRY_AFTER_MS
    try {
      child.kill()
    } catch {
      // already gone
    }
    for (const { resolve, timer } of this.pending.values()) {
      clearTimeout(timer)
      resolve(null)
    }
    this.pending.clear()
  }

  private ask(request: Reply): Promise<Reply | null> {
    const child = this.ensure()
    if (!child) return Promise.resolve(null)
    const id = ++this.seq
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.fail(child), this.timeoutMs)
      this.pending.set(id, { resolve, timer })
      child.stdin.write(`${JSON.stringify({ ...request, id })}\n`)
    })
  }

  /** The process table, or null to use the old way. */
  async table(): Promise<ProcRow[] | null> {
    const reply = await this.ask({ op: 'table' })
    return Array.isArray(reply?.rows) ? (reply.rows as ProcRow[]) : null
  }

  /** Stops `pid` and what it started if it is a direct child of `root`; null to use the old way. */
  async killTree(root: number, pid: number): Promise<boolean | null> {
    const reply = await this.ask({ op: 'kill_tree', root, pid })
    return typeof reply?.killed === 'boolean' ? reply.killed : null
  }

  /** Quit. Closing stdin ends the helper. */
  stop(): void {
    const child = this.child
    this.child = null
    this.retryAt = Number.MAX_SAFE_INTEGER
    child?.stdin.end()
    for (const { resolve, timer } of this.pending.values()) {
      clearTimeout(timer)
      resolve(null)
    }
    this.pending.clear()
  }
}
