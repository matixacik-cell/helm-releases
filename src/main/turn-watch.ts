/**
 * The silence clock (docs/HANDOFF-freezes.md). Before it, nothing in Helm noticed a turn that went
 * quiet: an AI service that keeps a request open and sends nothing (or only keep-alives) showed
 * "Working" with a ticking timer for as long as the brain's own timers allowed (about an hour on
 * Claude, forever on Pi with keep-alives), and the user's question only queued behind it.
 *
 * Per running turn it keeps the time of the last REAL progress (words, a tool starting or ending, a
 * thinking block opening, a tool call being written, a card) and what the turn is waiting on. Keep-
 * alives, retries and tool heartbeats are signs of life, never progress.
 * - Quiet for `showMs`: a `waiting` event (the screen says how long and on what).
 * - A quiet model request for `cutMs` (`thinkCutMs` while a thinking block is open): cut it and let
 *   the AI carry on once (`restart`); quiet that long again: end the turn honestly (`give-up`).
 * - A running tool is never cut here: tools have their own limits (shell 2/10 min, browser 90 s,
 *   connectors 10 min; a Pi subagent watches its own requests). A card waiting for his OK is never "quiet".
 * Pure: the clock and the timer are injected (tests drive `tick`).
 */
import type { EngineEvent, TurnEndReason, TurnWait } from '@shared/engine'
import { GENERIC_COMMAND, shortCommand } from '@shared/step-titles'

/** How long a model request may stay quiet before Helm cuts it (HELM_STALL_MS overrides, tests). */
export const STALL_CUT_MS = 5 * 60_000

export interface TurnWatchTimings {
  /** Quiet this long: tell the screen. */
  showMs: number
  /** A quiet model request this long: cut it (first time) or give up (second time). */
  cutMs: number
  /** The same while a thinking block is open (Claude's own limit for one try is 10 minutes). */
  thinkCutMs: number
  /** How often the clock looks. */
  tickMs: number
}

/** The timings from one number (the cut): everything else scales with it, so a test knob of 20 s runs in seconds. */
export function turnWatchTimings(cutMs = STALL_CUT_MS): TurnWatchTimings {
  const cut = Math.max(1000, cutMs)
  const showMs = Math.min(60_000, Math.round(cut / 5))
  return { showMs, cutMs: cut, thinkCutMs: cut * 2, tickMs: Math.max(250, Math.min(5000, Math.round(showMs / 4))) }
}

/** The timings this run uses: HELM_STALL_MS (ms) when set, else the defaults. */
export function timingsFromEnv(env: NodeJS.ProcessEnv = process.env): TurnWatchTimings {
  const raw = Number(env.HELM_STALL_MS)
  return turnWatchTimings(Number.isFinite(raw) && raw > 0 ? raw : STALL_CUT_MS)
}

/** One quiet stretch of a turn, for the turn log. */
export interface QuietStretch {
  on: TurnWait['on']
  ms: number
  tool?: string
  cut?: 'restart' | 'give-up'
}

/** What one turn did, for `<userData>/turns.log` (no prompt text, no keys). */
export interface TurnSummary {
  chatId: string
  startedAt: number
  endedAt: number
  /** ms from the start to the first answer word / step, if any. */
  firstProgressMs?: number
  /** Quiet stretches of at least `showMs`. */
  quiet: QuietStretch[]
  /** The brain's own retries. */
  retries: number
  /** Keep-alives seen (they never count as progress). */
  keepalives: number
  restarted: boolean
  gaveUp: boolean
  reason: TurnEndReason
}

interface TurnState {
  startedAt: number
  /** The last real progress: the screen counts the quiet time from here. */
  lastProgress: number
  /** Where the cut timer counts from (the last progress, or Helm's restart of the quiet request). */
  cutFrom: number
  firstProgress?: number
  thinkingSince?: number
  tools: Map<string, { title: string; since: number }>
  approvals: Set<string>
  attempt?: number
  of?: number
  restarted: boolean
  gaveUp: boolean
  /** The wait last sent to the screen (null = none showing). */
  shown: TurnWait | null
  /** The current quiet stretch was already cut (restart or give-up). */
  cutThisStretch: boolean
  /** Stop was pressed, or Helm gave up: what the brain flushes while stopping changes nothing any more. */
  frozen?: boolean
  quiet: QuietStretch[]
  /** The stretch that started at this `lastProgress` is already in `quiet` (it was cut). */
  loggedFor?: number
  retries: number
  keepalives: number
}

/** The words for a step that runs long: one titled only "Ran a command" is named by its command's short form. */
function runningTitle(e: Extract<EngineEvent, { type: 'tool-start' }>): string {
  return (e.title === GENERIC_COMMAND && e.detail && shortCommand(e.detail)) || e.title
}

export interface TurnWatchDeps {
  now(): number
  timings: TurnWatchTimings
  /** Tell the screen (a `waiting` event). */
  onWaiting(chatId: string, wait: TurnWait | null): void
  /** Cut the quiet request: `restart` = carry on once with a note, `give-up` = end the turn. */
  onCut(chatId: string, how: 'restart' | 'give-up', quietMs: number): void
  /** A turn ended (C1: one line in turns.log). */
  onTurnEnd?(summary: TurnSummary): void
}

/**
 * Events that show real work. Not: session, turn-mark, keep-alives, retries, heartbeats, errors, and neither
 * `message-done` nor `usage` (words already counted as they came; a brain that is stopped or cut flushes its
 * half sentence as a finished message, which is not work).
 */
function isProgress(e: EngineEvent): boolean {
  switch (e.type) {
    case 'text-delta':
    case 'tool-start':
    case 'tool-end':
    case 'approval-request':
    case 'approval-done':
    case 'plan':
    case 'todos':
    case 'steered':
    case 'compacted':
    case 'computer-shot':
    case 'computer-setup':
    case 'generated-image':
    case 'automation-proposal':
    case 'instructions-proposal':
    case 'dot-setup':
    case 'dot-made':
      return true
    case 'activity':
      return e.activity.kind === 'thinking' || e.activity.kind === 'writing'
    default:
      return false
  }
}

export class TurnWatch {
  private readonly turns = new Map<string, TurnState>()

  constructor(private readonly d: TurnWatchDeps) {}

  /** Turns being watched right now. */
  get size(): number {
    return this.turns.size
  }

  has(chatId: string): boolean { return this.turns.has(chatId) }

  begin(chatId: string): void {
    const now = this.d.now()
    this.turns.set(chatId, { startedAt: now, lastProgress: now, cutFrom: now, tools: new Map(), approvals: new Set(), restarted: false, gaveUp: false, shown: null, cutThisStretch: false, quiet: [], retries: 0, keepalives: 0 })
  }

  /**
   * The turn is being stopped (the user's Stop, or Helm gave up): keep what it waited on as it is, so the screen and
   * the note to the AI still know it after the brain flushes its half sentence and closes its steps.
   */
  freeze(chatId: string): void {
    const t = this.turns.get(chatId)
    if (t) t.frozen = true
  }

  /** Every event of a watched chat (ChatManager calls it for all events). */
  event(e: EngineEvent): void {
    const t = this.turns.get(e.chatId)
    if (!t || t.frozen) return
    const now = this.d.now()
    if (e.type === 'tool-start') t.tools.set(e.id, { title: runningTitle(e), since: now })
    else if (e.type === 'tool-end') t.tools.delete(e.id)
    else if (e.type === 'approval-request') t.approvals.add(e.requestId)
    else if (e.type === 'approval-done') t.approvals.delete(e.requestId)
    else if (e.type === 'activity') {
      const a = e.activity
      if (a.kind === 'thinking') t.thinkingSince = a.open ? now : undefined
      else if (a.kind === 'keepalive') t.keepalives++
      else if (a.kind === 'retry') {
        t.retries++
        t.attempt = a.attempt
        if (a.of !== undefined) t.of = a.of
        // Shown at once when a wait is already on screen ("trying again (3 of 11)").
        if (t.shown) this.show(e.chatId, t, now)
        return
      } else if (a.kind === 'request') {
        // A new request after real work: the old retry count no longer applies.
        if (!t.shown) t.attempt = undefined
        return
      }
    } else if (e.type === 'text-delta' || e.type === 'message-done') {
      // Answer words: thinking is over, and the retries worked.
      t.thinkingSince = undefined
      t.attempt = undefined
      t.of = undefined
    }
    if (!isProgress(e)) return
    t.firstProgress ??= now
    this.endStretch(t, now)
    t.lastProgress = now
    t.cutFrom = now
    t.cutThisStretch = false
    if (t.shown) {
      t.shown = null
      this.d.onWaiting(e.chatId, null)
    }
  }

  /**
   * The turn is over: the log line. The screen's wait is NOT cleared here: `turn-done` clears it,
   * and until then the screen still knows what the turn waited on (the note to the AI after a Stop).
   */
  end(chatId: string, reason: TurnEndReason): void {
    const t = this.turns.get(chatId)
    if (!t) return
    this.turns.delete(chatId)
    const now = this.d.now()
    this.endStretch(t, now)
    this.d.onTurnEnd?.({
      chatId,
      startedAt: t.startedAt,
      endedAt: now,
      ...(t.firstProgress !== undefined ? { firstProgressMs: t.firstProgress - t.startedAt } : {}),
      quiet: t.quiet,
      retries: t.retries,
      keepalives: t.keepalives,
      restarted: t.restarted,
      gaveUp: t.gaveUp,
      reason
    })
  }

  /** Look at every watched turn (the timer calls it every `tickMs`). */
  tick(): void {
    const now = this.d.now()
    for (const [chatId, t] of this.turns) {
      // A card waits for the user: that is not silence, the card says so.
      if (t.frozen || t.approvals.size > 0) continue
      const quietMs = now - t.lastProgress
      if (quietMs < this.d.timings.showMs) continue
      this.show(chatId, t, now)
      if (t.cutThisStretch || t.tools.size > 0) continue
      const limit = t.thinkingSince !== undefined ? this.d.timings.thinkCutMs : this.d.timings.cutMs
      if (now - t.cutFrom < limit) continue
      t.cutThisStretch = true
      if (!t.restarted) {
        t.restarted = true
        this.stretchCut(t, 'restart', now)
        this.d.onCut(chatId, 'restart', quietMs)
        // The restarted request gets a fresh cut timer; the screen keeps counting from the first quiet moment.
        t.cutFrom = now
        t.cutThisStretch = false
        t.attempt = undefined
        t.of = undefined
        this.show(chatId, t, now)
      } else {
        t.gaveUp = true
        this.stretchCut(t, 'give-up', now)
        t.frozen = true
        this.d.onCut(chatId, 'give-up', quietMs)
      }
    }
  }

  /** What the turn waits on now. */
  private waitOf(t: TurnState): TurnWait {
    const running = [...t.tools.values()].sort((a, b) => a.since - b.since)[0]
    const on: TurnWait['on'] = running ? 'tool' : t.thinkingSince !== undefined ? 'thinking' : 'model'
    return {
      on,
      since: t.lastProgress,
      ...(running ? { tool: running.title } : {}),
      ...(on !== 'tool' && t.attempt !== undefined ? { attempt: t.attempt } : {}),
      ...(on !== 'tool' && t.of !== undefined ? { of: t.of } : {}),
      ...(t.restarted ? { restarted: true } : {})
    }
  }

  private show(chatId: string, t: TurnState, _now: number): void {
    const wait = this.waitOf(t)
    const s = t.shown
    if (s && s.on === wait.on && s.since === wait.since && s.tool === wait.tool && s.attempt === wait.attempt && s.of === wait.of && s.restarted === wait.restarted) return
    t.shown = wait
    this.d.onWaiting(chatId, wait)
  }

  /** A quiet stretch of at least `showMs` ends (progress, a cut, the turn's end): keep it for the log. */
  private endStretch(t: TurnState, now: number): void {
    const ms = now - t.lastProgress
    if (ms < this.d.timings.showMs) return
    const last = t.quiet[t.quiet.length - 1]
    // A cut already logged this stretch: it lasted until now.
    if (t.loggedFor === t.lastProgress && last) {
      last.ms = ms
      return
    }
    const w = this.waitOf(t)
    t.quiet.push({ on: w.on, ms, ...(w.tool ? { tool: w.tool } : {}) })
  }

  private stretchCut(t: TurnState, cut: 'restart' | 'give-up', now: number): void {
    const w = this.waitOf(t)
    t.quiet.push({ on: w.on, ms: now - t.lastProgress, ...(w.tool ? { tool: w.tool } : {}), cut })
    t.loggedFor = t.lastProgress
  }
}

/** One line of `<userData>/turns.log` (C1): when, which chat, what it waited on. Never prompt text or keys. */
export function turnLogLine(s: TurnSummary, info: { brain?: string; model?: string } = {}): string {
  const secs = (ms: number) => `${Math.round(ms / 100) / 10}s`
  const parts = [
    new Date(s.endedAt).toISOString(),
    `chat=${s.chatId}`,
    ...(info.brain ? [`brain=${info.brain}`] : []),
    ...(info.model ? [`model=${info.model}`] : []),
    `took=${secs(s.endedAt - s.startedAt)}`,
    `first=${s.firstProgressMs !== undefined ? secs(s.firstProgressMs) : 'none'}`,
    `end=${s.reason}`,
    ...(s.retries ? [`retries=${s.retries}`] : []),
    ...(s.keepalives ? [`keepalives=${s.keepalives}`] : []),
    ...(s.restarted ? ['restarted'] : []),
    ...(s.gaveUp ? ['gave-up'] : []),
    ...s.quiet.map((q) => `quiet=${q.on}${q.tool ? `(${q.tool.replace(/\s+/g, '_').slice(0, 60)})` : ''}:${secs(q.ms)}${q.cut ? `:${q.cut}` : ''}`)
  ]
  return parts.join(' ')
}
