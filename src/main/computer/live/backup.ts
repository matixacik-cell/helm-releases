import { ReflexUnavailable, type ReflexBrain, type PilotTrace } from './provider'

const FIRST_TOKEN_MS = 800
const WARM_IDLE_MS = 4 * 60_000
const RETRY_MS = [2000, 5000, 15_000, 30_000, 60_000]

// One circuit per gate, shared across chats. A probe carries no user input,
// model history, app name or screen data.
export class GateHealth {
  private timer?: ReturnType<typeof setTimeout>
  private checking?: AbortController
  private warming?: AbortController
  private lastUse = -Infinity
  private misses = 0
  private attempt = 0
  private closed = false
  private outage?: { trace?: PilotTrace; model?: string; start: number }
  get down() { return !!this.outage }

  constructor(private readonly probe: (signal: AbortSignal) => Promise<boolean>) {}

  used() { this.lastUse = Date.now() }

  get idle() {
    return !this.closed && !this.down && !this.warming && Date.now() - this.lastUse >= WARM_IDLE_MS
  }

  // Startup and intent share the same allowance, even if the request fails.
  async warm(foreground: boolean) {
    if (!foreground || !this.idle) return
    this.used()
    const stop = this.warming = new AbortController()
    const timeout = setTimeout(() => stop.abort(), 2000)
    try { await this.probe(stop.signal) } catch { /* never retry a warm-up */ }
    finally { clearTimeout(timeout); this.warming = undefined }
  }

  missed(trace?: PilotTrace) {
    if (++this.misses >= 2) this.failed(trace, 408)
  }

  failed(trace?: PilotTrace, status = 0) {
    if (this.closed || this.down) return
    this.outage = { trace, model: trace?.pilot, start: Date.now() }
    trace?.mark('gate_down', 'pilot', this.outage.start, status)
    this.schedule()
  }

  private schedule() {
    const delay = RETRY_MS[Math.min(this.attempt++, RETRY_MS.length - 1)]!
    this.timer = setTimeout(async () => {
      this.used()
      const check = this.checking = new AbortController()
      const timeout = setTimeout(() => check.abort(), 2000)
      let ok = false
      try { ok = await this.probe(check.signal) } catch { /* still down */ }
      finally { clearTimeout(timeout) }
      if (this.checking !== check || this.closed) return
      this.checking = undefined
      if (ok && !check.signal.aborted) this.success()
      else this.schedule()
    }, delay)
    this.timer.unref?.()
  }

  success() {
    this.misses = 0
    if (!this.outage || this.closed) return
    const { trace, model, start } = this.outage
    this.outage = undefined
    this.attempt = 0
    clearTimeout(this.timer)
    this.checking?.abort()
    this.checking = undefined
    if (trace) {
      const current = trace.pilot
      trace.pilot = model ?? 'unknown'
      trace.mark('gate_back', 'pilot', Date.now(), Date.now() - start)
      trace.pilot = current
    }
  }

  close() {
    this.closed = true
    clearTimeout(this.timer)
    this.checking?.abort()
    this.warming?.abort()
  }
}

// Never splice a half command from two drivers. If an earlier line already
// ran, the session must start a new proposal with the updated completion list.
export class RefreshPilot extends Error {}

// Pull only to the first nonempty token. Neither stream has any way to
// dispatch an action until the winner is handed to the command parser.
function candidate(driver: ReflexBrain, prompt: string, parent: AbortSignal, view?: string) {
  const stop = new AbortController()
  const signal = AbortSignal.any([parent, stop.signal])
  let stream: AsyncIterator<string> | undefined
  const first = (async () => {
    try {
      stream = driver.stream(prompt, signal, view)[Symbol.asyncIterator]()
      while (true) {
        const next = await stream.next()
        signal.throwIfAborted()
        if (next.done) throw new ReflexUnavailable()
        if (next.value) return { driver, token: next.value, stream }
      }
    } catch (error) { return { driver, error } }
  })()
  return { first, cancel() {
    if (stop.signal.aborted) return
    stop.abort()
    void stream?.return?.().catch(() => undefined)
  } }
}

export function resilientPilot(gate: ReflexBrain, backup: ReflexBrain, health: GateHealth, trace?: PilotTrace): ReflexBrain {
  const select = (driver: ReflexBrain) => {
    if (trace) trace.pilot = driver.modelId ?? 'unknown'
  }
  const fail = (error: unknown) => {
    const status = error instanceof ReflexUnavailable ? error.status : 0
    if (status && status < 500 && status !== 408) throw error
    health.failed(trace, status)
  }
  return {
    get modelId() { return (health.down ? backup : gate).modelId },
    reset() { gate.reset?.(); backup.reset?.() },
    async think(prompt, signal) {
      // The speculative planner must never queue the next action behind it.
      if (health.down || !gate.think) return backup.think?.(prompt, signal) ?? ''
      health.used()
      try { return await gate.think(prompt, signal) }
      catch (e) {
        signal.throwIfAborted()
        fail(e)
        return backup.think?.(prompt, signal) ?? ''
      }
    },
    async *stream(prompt, signal, view) {
      signal.throwIfAborted()
      const noteBackup = () => {
        select(backup)
        trace?.mark('backup_request', 'pilot')
      }
      if (health.down) {
        noteBackup()
        yield* backup.stream(prompt, signal, view)
        return
      }
      const startBackup = () => {
        noteBackup()
        select(gate)
        return candidate(backup, prompt, signal, view)
      }
      select(gate)
      health.used()
      const start = Date.now()
      const primary = candidate(gate, prompt, signal, view)
      let spare: ReturnType<typeof candidate> | undefined
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const deadline = new Promise<undefined>(resolve => {
          timer = setTimeout(() => resolve(undefined), FIRST_TOKEN_MS)
        })
        let winner = await Promise.race([primary.first, deadline])
        clearTimeout(timer)
        signal.throwIfAborted()
        const racing = !winner
        if (!winner) {
          const now = Date.now()
          trace?.mark('gate_deadline_408', 'pilot', now, now - start)
          health.missed(trace)
          spare = startBackup()
          winner = await Promise.race([primary.first, spare.first])
          signal.throwIfAborted()
          // An unavailable helper cannot cost us a still viable gate.
          if (winner.driver === backup && !winner.stream) winner = await primary.first
        }
        signal.throwIfAborted()
        if (winner.driver === gate && !winner.stream) {
          fail(winner.error)
          spare ??= startBackup()
          winner = await spare.first
        }
        signal.throwIfAborted()
        if (!winner.stream) throw winner.error
        const fromGate = winner.driver === gate
        if (fromGate) {
          spare?.cancel()
          health.success()
        } else {
          primary.cancel()
          gate.reset?.()
        }
        select(winner.driver)
        if (racing)
          trace?.mark(fromGate ? 'gate_won' : 'backup_won', 'pilot', Date.now(), Date.now() - start)

        yield winner.token
        while (true) {
          signal.throwIfAborted()
          let next
          try { next = await winner.stream.next() }
          catch (error) {
            signal.throwIfAborted()
            if (fromGate) {
              gate.reset?.()
              fail(error)
            }
            throw new RefreshPilot()
          }
          signal.throwIfAborted()
          if (next.done) return
          if (next.value) yield next.value
        }
      } finally {
        clearTimeout(timer)
        primary.cancel()
        spare?.cancel()
      }
    }
  }
}
