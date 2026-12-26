/**
 * Test helpers (not used by the app): replay recorded CLI runs through a fake child process.
 *
 * Fixtures are real `claude` stdout captures from helm-engine-probe. Lines like
 * `{"_helm_probe_stdin": {...}}` mark what the probe wrote to stdin at that moment;
 * they split a fixture into segments, each played when the matching stdin line arrives.
 */
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import type { EngineEvent } from '@shared/engine'
import type { ChildLike, SpawnFn } from './process'

export const FIXTURES = join(__dirname, '__fixtures__')

export interface Segment {
  /** The stdin message type that triggers this segment ('user' or 'control_request'). */
  trigger: string
  lines: string[]
}

export function loadSegments(name: string): Segment[] {
  const text = readFileSync(join(FIXTURES, name), 'utf8')
  const segments: Segment[] = []
  let current: Segment | undefined
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    const parsed = JSON.parse(line) as Record<string, unknown>
    const marker = parsed._helm_probe_stdin as { type?: string } | undefined
    if (marker) {
      if (current) segments.push(current)
      current = { trigger: marker.type ?? 'user', lines: [] }
    } else {
      current ??= { trigger: 'user', lines: [] }
      current.lines.push(line)
    }
  }
  if (current) segments.push(current)
  return segments
}

export function fixtureLines(name: string): unknown[] {
  return loadSegments(name).flatMap((s) => s.lines.map((l) => JSON.parse(l) as unknown))
}

export interface FakeChildOptions {
  segments?: Segment[]
  /** Bytes per stdout chunk (small + odd = lines and UTF-8 characters split across chunks). */
  chunkBytes?: number
  /** Ignore stdin close (to test the SIGTERM/SIGKILL fallback). */
  ignoreStdinClose?: boolean
  /** Ignore SIGTERM (only SIGKILL stops it). */
  ignoreSigterm?: boolean
  /** Do not answer interrupt control requests (to test the cancel timeout). */
  ignoreInterrupt?: boolean
}

export class FakeChild extends EventEmitter implements ChildLike {
  readonly pid = 4242
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly stdin: Writable
  /** Every JSON line written to stdin, parsed. */
  readonly written: Record<string, unknown>[] = []
  readonly signals: NodeJS.Signals[] = []
  exited = false
  stdinClosed = false
  private readonly segments: Segment[]
  private playing: Promise<void> = Promise.resolve()

  constructor(private readonly options: FakeChildOptions = {}) {
    super()
    this.segments = [...(options.segments ?? [])]
    let pending = ''
    this.stdin = new Writable({
      write: (chunk: Buffer, _enc, cb) => {
        pending += chunk.toString('utf8')
        const parts = pending.split('\n')
        pending = parts.pop() ?? ''
        for (const part of parts) if (part.trim()) this.onStdinLine(JSON.parse(part) as Record<string, unknown>)
        cb()
      },
      final: (cb) => {
        this.stdinClosed = true
        if (!this.options.ignoreStdinClose) setImmediate(() => this.exit(0, null))
        cb()
      }
    })
  }

  override on(event: string, listener: (...args: any[]) => void): this {
    return super.on(event, listener)
  }

  /** Resolves when everything queued so far has been written to stdout. */
  drained(): Promise<void> {
    return this.playing
  }

  /** Write raw stdout lines (for hand-made scenarios). */
  play(lines: string[]): Promise<void> {
    this.playing = this.playing.then(() => this.writeChunks(lines.map((l) => `${l}\n`).join('')))
    return this.playing
  }

  exit(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.exited) return
    this.exited = true
    this.emit('exit', code, signal)
    this.stdout.end()
    this.stderr.end()
  }

  kill(signal: NodeJS.Signals): void {
    this.signals.push(signal)
    if (this.exited) return
    if (signal === 'SIGTERM' && this.options.ignoreSigterm) return
    setImmediate(() => this.exit(null, signal))
  }

  private onStdinLine(msg: Record<string, unknown>): void {
    this.written.push(msg)
    if (msg.type === 'control_request' && this.options.ignoreInterrupt) return
    if (msg.type !== 'user' && msg.type !== 'control_request') return
    const next = this.segments[0]
    if (!next || next.trigger !== msg.type) return
    this.segments.shift()
    void this.play(next.lines)
  }

  private async writeChunks(text: string): Promise<void> {
    const bytes = Buffer.from(text, 'utf8')
    const size = this.options.chunkBytes ?? 97
    for (let i = 0; i < bytes.length; i += size) {
      if (this.exited) return
      this.stdout.write(bytes.subarray(i, i + size))
      await new Promise((r) => setImmediate(r))
    }
  }
}

/** A SpawnFn handing out fake children in order, recording each call. */
export function fakeSpawner(children: FakeChild[]) {
  const calls: { command: string; args: string[]; cwd: string; env: Record<string, string> }[] = []
  const queue = [...children]
  const spawn: SpawnFn = (command, args, options) => {
    calls.push({ command, args, ...options })
    const child = queue.shift()
    if (!child) throw new Error('fakeSpawner: no more fake children')
    return child
  }
  return { spawn, calls }
}

/** Collects emitted events and lets a test wait for one. */
export class EventLog {
  readonly events: EngineEvent[] = []
  readonly emit = (e: EngineEvent): void => {
    this.events.push(e)
  }

  of<T extends EngineEvent['type']>(type: T): Extract<EngineEvent, { type: T }>[] {
    return this.events.filter((e): e is Extract<EngineEvent, { type: T }> => e.type === type)
  }

  async waitFor(pred: (e: EngineEvent) => boolean, timeoutMs = 10_000): Promise<EngineEvent> {
    const start = Date.now()
    for (;;) {
      const hit = this.events.find(pred)
      if (hit) return hit
      if (Date.now() - start > timeoutMs) throw new Error('waitFor: timed out')
      await new Promise((r) => setTimeout(r, 2))
    }
  }

  clear(): void {
    this.events.length = 0
  }
}
