/**
 * Test kit: a fake `pi --mode rpc` child process that replays the real probe
 * fixtures (__fixtures__/*.jsonl). Lines like {"_helm_probe_stdin": {...}} in a
 * fixture mark what the probe wrote to stdin; the outputs after a marker are
 * replayed when the engine writes a command of the same type. Responses get the
 * engine's own command id. Commands the fixture lacks (get_state, abort_retry)
 * get a synthetic success response.
 *
 * Output is written in awkward chunks (split mid-line and mid-UTF-8 character)
 * to exercise the line framer.
 */
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PassThrough } from 'node:stream'
import type { ChildProcess } from 'node:child_process'
import type { SpawnFn } from '../chat'

export const FIXTURE_DIR = fileURLToPath(new URL('../__fixtures__/', import.meta.url))

type Json = Record<string, unknown>

export interface Segment {
  stdin: Json
  lines: string[]
}

/** Split a fixture into segments, one per stdin command. */
export function loadSegments(name: string): Segment[] {
  const text = readFileSync(join(FIXTURE_DIR, name), 'utf8')
  const segments: Segment[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    const parsed = JSON.parse(line) as Json
    if (parsed._helm_probe_stdin) {
      segments.push({ stdin: parsed._helm_probe_stdin as Json, lines: [] })
    } else if (segments.length > 0) {
      segments[segments.length - 1]!.lines.push(line)
    }
  }
  return segments
}

/** All non-marker lines of a fixture (for direct mapper replays). */
export function loadEvents(name: string): Json[] {
  return loadSegments(name).flatMap((s) => s.lines.map((l) => JSON.parse(l) as Json))
}

export interface FakePiOptions {
  /** Segments to replay, in order. */
  segments?: Segment[]
  /** Synthetic get_state data when the fixture has none. */
  state?: Json
  /** Called for every command written to stdin; return lines to emit instead of the default behaviour. */
  onCommand?: (cmd: Json, child: FakePiChild) => string[] | undefined | void
  /** Ignore stdin close (forces dispose to escalate to signals). */
  stubborn?: boolean
  /** Chunk seed (deterministic). */
  seed?: number
}

export class FakePiChild extends EventEmitter {
  readonly stdin = new PassThrough()
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly pid = undefined
  readonly commands: Json[] = []
  readonly signals: string[] = []
  exitCode: number | null = null
  killed = false
  exited = false
  private segments: Segment[]
  private buffer = ''
  private rng: number
  private writing: Promise<void> = Promise.resolve()

  constructor(private readonly opts: FakePiOptions) {
    super()
    this.segments = [...(opts.segments ?? [])]
    this.rng = opts.seed ?? 7
    this.stdin.on('data', (chunk: Buffer) => {
      this.buffer += chunk.toString('utf8')
      let nl = this.buffer.indexOf('\n')
      while (nl !== -1) {
        const line = this.buffer.slice(0, nl)
        this.buffer = this.buffer.slice(nl + 1)
        if (line.trim()) this.onCommand(JSON.parse(line) as Json)
        nl = this.buffer.indexOf('\n')
      }
    })
    this.stdin.on('finish', () => {
      if (!this.opts.stubborn) void this.writing.then(() => this.exit(0, null))
    })
  }

  kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    this.signals.push(signal)
    this.killed = true
    void this.writing.then(() => this.exit(null, signal))
    return true
  }

  /** Simulate the process ending. */
  exit(code: number | null, signal: string | null): void {
    if (this.exited) return
    this.exited = true
    this.exitCode = code ?? -1
    this.stdout.end()
    this.stderr.end()
    setImmediate(() => this.emit('exit', code, signal))
  }

  /** Emit raw lines to stdout in awkward chunks. */
  emitLines(lines: string[]): void {
    if (lines.length === 0) return
    const buf = Buffer.from(lines.map((l) => l + '\n').join(''), 'utf8')
    this.writing = this.writing.then(async () => {
      let i = 0
      while (i < buf.length) {
        this.rng = (this.rng * 1103515245 + 12345) % 2147483648
        const size = 1 + (this.rng % 97)
        if (this.exited) return
        this.stdout.write(buf.subarray(i, i + size))
        i += size
        await new Promise((r) => setImmediate(r))
      }
    })
  }

  private onCommand(cmd: Json): void {
    this.commands.push(cmd)
    const custom = this.opts.onCommand?.(cmd, this)
    if (custom) {
      this.emitLines(custom)
      return
    }
    const next = this.segments[0]
    if (next && next.stdin.type === cmd.type) {
      this.segments.shift()
      const fixtureId = next.stdin.id
      const lines = next.lines.map((line) => {
        const parsed = JSON.parse(line) as Json
        if (parsed.type === 'response' && parsed.id === fixtureId) {
          return JSON.stringify({ ...parsed, id: cmd.id })
        }
        return line
      })
      this.emitLines(lines)
      return
    }
    // Synthetic answers for commands the fixture does not cover.
    const data = cmd.type === 'get_state' ? (this.opts.state ?? DEFAULT_STATE) : undefined
    this.emitLines([
      JSON.stringify({ id: cmd.id, type: 'response', command: cmd.type, success: true, ...(data ? { data } : {}) })
    ])
  }
}

export const DEFAULT_STATE: Json = {
  sessionId: 'fake-session',
  sessionFile: '/tmp/helm-fake-pi/fake-session.jsonl',
  model: { id: 'DeepSeek-V4.1-Flash', contextWindow: 1048576 },
  isStreaming: false,
  messageCount: 0
}

export interface SpawnCall {
  command: string
  args: string[]
  cwd: string
  env: Record<string, string>
  child: FakePiChild
}

/** A spawn() replacement. `make` builds the child for the n-th spawn (0-based). */
export function fakeSpawner(make: (n: number) => FakePiOptions): { spawn: SpawnFn; calls: SpawnCall[] } {
  const calls: SpawnCall[] = []
  const spawn: SpawnFn = (command, args, options) => {
    const child = new FakePiChild(make(calls.length))
    calls.push({ command, args, cwd: options.cwd, env: options.env, child })
    return child as unknown as ChildProcess
  }
  return { spawn, calls }
}
