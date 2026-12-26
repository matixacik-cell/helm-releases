/**
 * Main-process side of Profile's token grid: starts the reader thread when the
 * page asks, keeps the latest days in memory, and appends what the engines report
 * to a small ledger (a line per reply: numbers, model, time, never content).
 * No Electron imports, so it is unit-tested with a fake thread.
 */
import { appendFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { TokenActivity, TokenDays, TokenSpend } from '@shared/token-activity'
import type { TokenSources } from './scan'

/** A later open reads new bytes again only after this long. */
export const MIN_SCAN_GAP_MS = 15_000

/** The bits of a worker_threads Worker the service uses. */
export interface ScanThread {
  on(event: 'message', fn: (msg: { type: 'cached' | 'done'; days: TokenDays }) => void): unknown
  on(event: 'error', fn: (err: Error) => void): unknown
  on(event: 'exit', fn: (code: number) => void): unknown
}

export interface TokenActivityOptions {
  cachePath: string
  sources: TokenSources
  startThread: (data: { cachePath: string; sources: TokenSources }) => ScanThread
  onChange: (activity: TokenActivity) => void
  now?: () => number
}

/** Where Claude's history is. Hidden test runs read only a scratch one they name. */
export function claudeHistoryDir(env: Record<string, string | undefined>, offscreen: boolean, home = homedir()): string | null {
  const named = env.HELM_CLAUDE_DIR?.trim()
  if (named) return named
  return offscreen ? null : join(home, '.claude')
}

export class TokenActivityService {
  private days: TokenDays = {}
  private scanning = false
  private lastDone = Number.NEGATIVE_INFINITY
  private ledgerDirMade = false
  private readonly now: () => number

  constructor(private readonly o: TokenActivityOptions) {
    this.now = o.now ?? Date.now
  }

  /** What is known right now (never waits); a read starts behind it if one is due. */
  get(): TokenActivity {
    this.scanIfDue()
    return this.snapshot()
  }

  /** An engine's report of one reply. Never throws into a running chat. */
  record(spend: TokenSpend): void {
    try {
      if (!this.ledgerDirMade) {
        mkdirSync(dirname(this.o.sources.ledgerFile), { recursive: true })
        this.ledgerDirMade = true
      }
      appendFileSync(this.o.sources.ledgerFile, `${JSON.stringify(spend)}\n`)
    } catch {
      // A missed count must never hurt the chat.
    }
  }

  private snapshot(): TokenActivity {
    return { days: this.days, scanning: this.scanning }
  }

  private scanIfDue(): void {
    if (this.scanning || this.now() - this.lastDone < MIN_SCAN_GAP_MS) return
    this.scanning = true
    let finished = false
    const finish = (days?: TokenDays): void => {
      if (finished) return
      finished = true
      if (days) this.days = days
      this.scanning = false
      this.lastDone = this.now()
      this.o.onChange(this.snapshot())
    }
    try {
      const thread = this.o.startThread({ cachePath: this.o.cachePath, sources: this.o.sources })
      thread.on('message', (msg) => {
        if (msg.type === 'done') {
          finish(msg.days)
        } else {
          this.days = msg.days
          this.o.onChange(this.snapshot())
        }
      })
      thread.on('error', () => finish())
      thread.on('exit', () => finish())
    } catch {
      finish()
    }
  }
}
