/**
 * Proving helm-tools runs on this computer, with second chances.
 * On Windows, computer use has no TypeScript fallback: until helm-tools has answered once, it stays off. A school PC's
 * antivirus scans (or blocks) a new unsigned program the first time it runs, so one 10 s try at startup was not enough.
 * Here: 30 s on Windows, 2 tries; again when a chat starts while it is unproven, and on Settings' Try again. Every try
 * is a line in <userData>/native-tools.log (exit code, stderr, time-out). Electron-free.
 */
import { appendFileSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { checkHelmTools, describeVerify, type VerifyResult } from './native-tools'

/**
 * none = not checked yet; checking = a check is running; ok = proven (stays so);
 * failed = the program is there but did not answer; missing = no program found.
 */
export type HelmToolsState = 'none' | 'checking' | 'ok' | 'failed' | 'missing'

export type CheckReason = 'startup' | 'chat' | 'retry'

export interface HelmToolsCheckOptions {
  /** Where the program is now (antivirus may remove or restore it, so asked on every check). */
  find: () => string | undefined
  /** Proven: hand it out (setHelmTools + linkNativeTools). Called once. */
  onProven: (exe: string) => void
  /** The state changed (Settings > Computer use shows it). */
  onChange?: (state: HelmToolsState) => void
  verify?: (exe: string, timeoutMs: number) => Promise<VerifyResult>
  platform?: NodeJS.Platform
  logFile?: string
  /** Per try. Default 30 s on Windows, 10 s elsewhere. */
  timeoutMs?: number
  tries?: number
  /** A chat start checks again at most this often (ms). Default 20 s. */
  chatEveryMs?: number
  now?: () => number
}

/** The log keeps its newest part. */
const LOG_MAX = 256 * 1024

export class HelmToolsCheck {
  private current: HelmToolsState = 'none'
  private running: Promise<HelmToolsState> | null = null
  private lastChatCheck = -Infinity
  private lastResult: VerifyResult | null = null

  constructor(private readonly o: HelmToolsCheckOptions) {}

  state(): HelmToolsState {
    return this.current
  }

  /** The last try's result (null = none yet). */
  last(): VerifyResult | null {
    return this.lastResult
  }

  /** Check now (a running check is joined, a proven program is never checked again). */
  check(why: CheckReason): Promise<HelmToolsState> {
    if (this.current === 'ok') return Promise.resolve('ok')
    if (this.running) return this.running
    this.running = this.run(why).finally(() => {
      this.running = null
    })
    return this.running
  }

  /** A chat started without it: check again in the background (not on every chat: at most every 20 s). */
  recheck(): void {
    if (this.current !== 'failed' && this.current !== 'missing') return
    const now = (this.o.now ?? Date.now)()
    if (now - this.lastChatCheck < (this.o.chatEveryMs ?? 20_000)) return
    this.lastChatCheck = now
    void this.check('chat')
  }

  private set(state: HelmToolsState): void {
    if (state === this.current) return
    this.current = state
    try {
      this.o.onChange?.(state)
    } catch {
      // Telling the window must never stop the check.
    }
  }

  private async run(why: CheckReason): Promise<HelmToolsState> {
    const exe = this.o.find()
    if (!exe) {
      this.log(`${why}: the native tools were not found (antivirus may have removed them)`)
      this.set('missing')
      return 'missing'
    }
    this.set('checking')
    const win = (this.o.platform ?? process.platform) === 'win32'
    const timeoutMs = this.o.timeoutMs ?? (win ? 30_000 : 10_000)
    const tries = Math.max(1, this.o.tries ?? 2)
    const verify = this.o.verify ?? checkHelmTools
    for (let n = 1; n <= tries; n++) {
      const r = await verify(exe, timeoutMs).catch((err): VerifyResult => ({ ok: false, ms: 0, code: null, signal: null, timedOut: false, stdout: '', stderr: '', error: String(err) }))
      this.lastResult = r
      this.log(`${why} try ${n}/${tries}: ${exe} -> ${describeVerify(r)}`)
      if (r.ok) {
        this.o.onProven(exe)
        this.set('ok')
        return 'ok'
      }
    }
    this.set('failed')
    return 'failed'
  }

  private log(line: string): void {
    const file = this.o.logFile
    if (!file) return
    try {
      const size = statSync(file, { throwIfNoEntry: false })?.size ?? 0
      if (size > LOG_MAX) writeFileSync(file, readFileSync(file, 'utf8').slice(-LOG_MAX / 2))
      appendFileSync(file, `${new Date((this.o.now ?? Date.now)()).toISOString()} ${line}\n`)
    } catch {
      // A log that cannot be written must never stop the check.
    }
  }
}
