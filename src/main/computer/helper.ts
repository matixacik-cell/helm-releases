/**
 * Talks to the computer helper (Tinihero Computer.app, or the FakeComputer in tests)
 * over JSON lines on stdio. Warmed at launch on Mac, restarted if it dies. `abort()` stops the running batch at once.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { windowsBaseEnv } from '../platform'

export interface HelperCapabilities {
  settle?: 'events'
  user_input?: true
  drag?: true
  watch?: true
  frames?: true
  time?: true
  /** `outline` and `reveal`: a whole window as names, and one of them brought into view. */
  find?: true; /** It can open another section of a window, an app's settings, its search field. */ sections?: true
  /** `tree` can also send the words of the texts it cuts. */
  whole?: true
  /** Clicks by x,y are judged by the window's pixels. */
  pixels?: true
  /** Reads what a key would replace before it goes out, finds a spot again after the page moved, reads typing back. */
  typing?: true
  grab?: true
}

/** Features are independent. In particular a Windows version is not a Mac version number. */
export function helperCapabilities(raw: unknown): HelperCapabilities {
  const c = (raw ?? {}) as Record<string, unknown>
  return {
    ...(c.settle === 'events' ? { settle: 'events' } : {}),
    ...(c.user_input === true ? { user_input: true } : {}),
    ...(c.drag === true ? { drag: true } : {}),
    ...(c.frames === true ? { frames: true } : {}),
    ...(c.watch === true ? { watch: true } : {}),
    ...(c.time === true ? { time: true } : {}),
    ...(c.find === true ? { find: true } : {}),
    ...(c.sections === true ? { sections: true } : {}),
    ...(c.whole === true ? { whole: true } : {}),
    ...(c.pixels === true ? { pixels: true } : {}),
    ...(c.typing === true ? { typing: true } : {}),
    ...(c.grab === true ? { grab: true } : {})
  }
}

export interface HelperEvent {
  time_ms?: number
  event: string
  [k: string]: unknown
}

/** What ComputerService needs from a helper (tests pass an in-process FakeComputer). */
export interface ComputerHelper {
  readonly capabilities?: HelperCapabilities
  call<T = Record<string, unknown>>(cmd: string, args?: Record<string, unknown>, timeoutMs?: number): Promise<T>
  abort(): void
  onEvent(fn: (e: HelperEvent) => void): void
  stop(): Promise<void>
}

/** A helper answer with ok:false. `aborted` = stopped by Esc. */
export class HelperFailure extends Error {
  constructor(
    message: string,
    readonly aborted = false,
    readonly time_ms?: number
  ) {
    super(message)
    this.name = 'HelperFailure'
  }
}

export interface HelperCommand {
  command: string
  args: string[]
  env: Record<string, string>
}

/** Windows: on, unless HELM_COMPUTER_WINDOWS=0 switches it off (a way back if it misbehaves on someone's PC). */
export const windowsComputerOn = (env: NodeJS.ProcessEnv): boolean => env.HELM_COMPUTER_WINDOWS !== '0'

/** Where the helper is: the test knob, the Windows tools, or the verified standalone Mac copy. */
export function helperCommand(o: { env: NodeJS.ProcessEnv; macHelper?: string; nodeRunner: string; helmTools?: string | undefined; platform?: NodeJS.Platform }): HelperCommand | null {
  const base: Record<string, string> = {}
  for (const k of ['HOME', 'USER', 'LOGNAME', 'LANG', 'TMPDIR', 'PATH']) if (o.env[k]) base[k] = o.env[k]!
  const forced = o.env.HELM_COMPUTER_HELPER?.trim()
  if (forced) {
    for (const k of Object.keys(o.env)) if (k.startsWith('HELM_COMPUTER_FAKE_')) base[k] = o.env[k]!
    if (/\.(m?js)$/.test(forced)) return { command: o.nodeRunner, args: [forced], env: { ...base, ELECTRON_RUN_AS_NODE: '1' } }
    return { command: forced, args: [], env: base }
  }
  const platform = o.platform ?? process.platform
  // Windows: helm-tools does it (HELM_COMPUTER_WINDOWS=0 switches it off).
  if (platform === 'win32') return windowsComputerOn(o.env) && o.helmTools ? { command: o.helmTools, args: ['computer'], env: { ...windowsBaseEnv(o.env), ...base } } : null
  const file = o.macHelper
  return platform === 'darwin' && file && existsSync(file) ? { command: file, args: [], env: base } : null
}

interface Pending {
  resolve: (v: Record<string, unknown>) => void
  reject: (e: Error) => void
  timer: ReturnType<typeof setTimeout>
  /** The helper process this call was sent to (a restart leaves an old one exiting while a new one answers). */
  child: ChildProcess
  cmd: string
  args: Record<string, unknown>
  timeoutMs: number
  /** Already sent a second time after the helper quit. */
  retried: boolean
}

/**
 * Calls that only read (or write Helm's own screenshot file): safe to send again when the helper quit
 * before answering. `act` is not: its clicks and typing may already have happened.
 */
const SAFE_TO_REPEAT = new Set(['ping', 'perms', 'apps', 'app', 'windows', 'tree', 'resolve', 'shot'])

/** Why the helper process ended, in plain words. */
export function exitReason(code: number | null, signal: NodeJS.Signals | null): string {
  if (signal) return `it was stopped by the system (${signal})`
  if (code === 0) return 'it closed'
  return `it crashed (exit code ${code ?? 'unknown'})`
}

export const helperQuitMessage = (cmd: string, why: string, retried: boolean): string =>
  cmd === 'act'
    ? `Tinihero Computer (the helper app that clicks and types) quit in the middle of this: ${why}. Some of the steps may already have happened, so Tinihero did not repeat them. Read the app (tree) to see where things stand, then carry on from there.`
    : `Tinihero Computer (the helper app) quit before it answered: ${why}.${retried ? ' Tinihero started it again and it quit a second time.' : ''} Try once more; if it keeps happening, tell the user computer use is not working right now.`

export const helperSlowMessage = (cmd: string, timeoutMs: number): string =>
  `Tinihero Computer did not answer within ${Math.round(timeoutMs / 1000)} s${cmd === 'act' ? ' (the app may be busy or showing a dialog). Some of the steps may already have happened: read the app (tree) before repeating them.' : ' (the app may be busy or not responding). Try again, or use another way to read it.'}`

export class HelperProcess implements ComputerHelper {
  private child: ChildProcess | null = null
  capabilities: HelperCapabilities = {}
  private nextId = 1
  private readonly pending = new Map<number, Pending>()
  private readonly listeners: ((e: HelperEvent) => void)[] = []
  /** Helm is quitting: nothing is started again. */
  private stopping = false

  constructor(private readonly cmd: () => HelperCommand | null) {}

  /** Helm quits: stop the helper and never start it again for a waiting call. */
  async shutdown(): Promise<void> {
    this.stopping = true
    await this.stop()
  }

  private ensure(): ChildProcess {
    if (this.child && this.child.exitCode === null && !this.child.killed) return this.child
    const c = this.cmd()
    if (!c) throw new HelperFailure('NOT_AVAILABLE')
    const child = spawn(c.command, c.args, { env: c.env, stdio: ['pipe', 'pipe', 'pipe'] })
    this.child = child
    this.capabilities = {}
    let buf = ''
    child.stdout!.setEncoding('utf8')
    child.stdout!.on('data', (d: string) => {
      buf += d
      let nl: number
      while ((nl = buf.indexOf('\n')) >= 0) {
        this.onLine(child, buf.slice(0, nl))
        buf = buf.slice(nl + 1)
      }
    })
    child.stderr!.on('data', () => undefined)
    let over = false
    const ended = (why: string, started: boolean): void => {
      if (over) return
      over = true
      if (this.child === child) {
        this.child = null
        this.capabilities = {}
      }
      this.childEnded(child, why, started)
    }
    child.on('error', (err: NodeJS.ErrnoException) => ended(`it could not start${err.code ? ` (${err.code})` : ''}`, false))
    child.on('exit', (code, signal) => ended(exitReason(code, signal), true))
    child.stdin!.on('error', () => undefined)
    return child
  }

  private onLine(child: ChildProcess, line: string): void {
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(line) as Record<string, unknown>
    } catch {
      return
    }
    if (typeof msg.event === 'string') {
      if (child !== this.child) return
      if (msg.event === 'ready') this.capabilities = helperCapabilities(msg.capabilities)
      for (const l of this.listeners) l(msg as HelperEvent)
      return
    }
    const id = typeof msg.id === 'number' ? msg.id : -1
    const p = this.pending.get(id)
    if (!p || p.child !== child) return
    this.pending.delete(id)
    clearTimeout(p.timer)
    if (msg.ok === true) {
      const result = resultOf(msg)
      if (child === this.child && result.capabilities) this.capabilities = helperCapabilities(result.capabilities)
      p.resolve(result)
    } else p.reject(failureOf(msg))
  }

  /**
   * A helper process ended. Only ITS waiting calls are touched: after a restart (Settings does one when a
   * permission was just granted) the old process exits while the new one is already answering, and failing
   * every waiting call told the AI "Tinihero Computer stopped. Try again." for a call that was fine.
   * A call that only reads is sent once more to a fresh helper; the AI hears of it only if that fails too.
   */
  private childEnded(child: ChildProcess, why: string, started: boolean): void {
    for (const [id, p] of [...this.pending]) {
      if (p.child !== child) continue
      this.pending.delete(id)
      clearTimeout(p.timer)
      if (started && !p.retried && !this.stopping && SAFE_TO_REPEAT.has(p.cmd)) {
        try {
          this.send(p.cmd, p.args, p.timeoutMs, p.resolve, p.reject, true)
          continue
        } catch {
          // no helper to start: say why the first one ended
        }
      }
      p.reject(new HelperFailure(helperQuitMessage(p.cmd, why, p.retried)))
    }
  }

  private send(cmd: string, args: Record<string, unknown>, timeoutMs: number, resolve: Pending['resolve'], reject: Pending['reject'], retried: boolean): void {
    const child = this.ensure()
    const id = this.nextId++
    const timer = setTimeout(() => {
      this.pending.delete(id)
      reject(new HelperFailure(helperSlowMessage(cmd, timeoutMs)))
    }, timeoutMs)
    this.pending.set(id, { resolve, reject, timer, child, cmd, args, timeoutMs, retried })
    // Last, so no argument can take the place of the number its answer comes back under.
    child.stdin!.write(`${JSON.stringify({ ...args, id, cmd })}\n`)
  }

  call<T = Record<string, unknown>>(cmd: string, args: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      try {
        this.send(cmd, args, timeoutMs, resolve as Pending['resolve'], reject, false)
      } catch (err) {
        reject(err)
      }
    })
  }

  abort(): void {
    if (!this.child || this.child.exitCode !== null) return
    this.child.stdin!.write(`${JSON.stringify({ id: this.nextId++, cmd: 'abort' })}\n`)
  }

  onEvent(fn: (e: HelperEvent) => void): void {
    this.listeners.push(fn)
  }

  async stop(): Promise<void> {
    const c = this.child
    this.child = null
    this.capabilities = {}
    if (!c || c.exitCode !== null) return
    c.stdin!.end()
    await new Promise<void>((resolve) => {
      const t = setTimeout(() => {
        c.kill('SIGKILL')
        resolve()
      }, 1500)
      c.once('exit', () => {
        clearTimeout(t)
        resolve()
      })
    })
  }
}

/**
 * The native helpers' own sentences, with the app's name as people know it. The helper is signed and never rebuilt for
 * a wording change, so its messages still say Helm.
 */
const readable = (text: string): string => text.replace(/\bHelm\b/g, 'Tinihero')

function resultOf(msg: Record<string, unknown>): Record<string, unknown> {
  const result = (msg.result as Record<string, unknown>) ?? {}
  const failed = result.failed as { error?: unknown; there?: unknown } | undefined
  return {
    ...result,
    ...(typeof failed?.error === 'string'
      ? { failed: { ...failed, error: readable(failed.error), ...(failed.there === 'a number Helm does not repeat' ? { there: readable(failed.there) } : {}) } }
      : {}),
    ...(typeof msg.ms === 'number' ? { _ms: msg.ms } : {}),
    ...(typeof msg.time_ms === 'number' ? { time_ms: msg.time_ms } : {})
  }
}

function failureOf(msg: Record<string, unknown>): HelperFailure {
  return new HelperFailure(readable(String(msg.error ?? 'Tinihero Computer failed.')), msg.aborted === true, typeof msg.time_ms === 'number' ? msg.time_ms : undefined)
}

/** In-process adapter for a FakeComputer (unit tests): the same answers, no child process. */
export class InProcessHelper implements ComputerHelper {
  private readonly listeners: ((e: HelperEvent) => void)[] = []
  capabilities: HelperCapabilities = {}
  private n = 1
  constructor(private readonly fake: { handle(req: Record<string, unknown>, gen?: number): Promise<Record<string, unknown>>; abortGen: number; onEvent: (e: object) => void }) {
    fake.onEvent = (e) => {
      for (const l of this.listeners) l(e as HelperEvent)
    }
  }
  async call<T = Record<string, unknown>>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
    const r = await this.fake.handle({ ...args, id: this.n++, cmd }, this.fake.abortGen)
    if (!r.ok) throw failureOf(r)
    const result = resultOf(r)
    if (result.capabilities) this.capabilities = helperCapabilities(result.capabilities)
    return result as T
  }
  abort(): void {
    void this.fake.handle({ id: this.n++, cmd: 'abort' })
  }
  onEvent(fn: (e: HelperEvent) => void): void {
    this.listeners.push(fn)
  }
  async stop(): Promise<void> {}
}
