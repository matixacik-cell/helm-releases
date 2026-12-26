/**
 * The automations engine (main process, Electron-free so it is unit-tested).
 *
 * - Keeps the automations + run history (store.ts) and the OS scheduler in step
 *   (os-*.ts: a LaunchAgent / Task Scheduler task per enabled automation).
 * - Triggers come from the OS (Helm started or reached with --run-automation),
 *   from Helm's own minute timer while it runs, and from "Run now". Each slot runs
 *   at most once (`lastSlot`), so these never double up; missed slots run ONCE.
 * - A run is a normal Helm task: the engine runs in main (ChatManager), every event
 *   goes into the run's transcript, and the window shows it as a chat (`adopt`).
 * - At most one run per automation and `maxConcurrent` (3) in all; extra runs queue.
 */
import { DOT_NAME } from '@shared/edition'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import type { EngineEvent, UserMessage } from '@shared/engine'
import type { NotifyRequest, StartChatRequest } from '@shared/ipc'
import {
  AUTOMATIONS_IPC,
  isActive,
  latestSlot,
  nextSlot,
  runPreface,
  specOf,
  validateInput,
  type AdoptRun,
  type Automation,
  type AutomationInput,
  type AutomationRun,
  type AutomationsState,
  type RunChatSeed,
  type RunTrigger,
  type SchedulerStatus,
  type WakeStatus
} from '@shared/automations'
import type { AutomationStore, Transcript } from './store'
import type { OsScheduler, OsEntry } from './os'
import type { WakeControl } from './wake'

/** The bits of ChatManager a run needs. */
export interface RunChats {
  start(req: StartChatRequest): Promise<unknown>
  send(chatId: string, message: UserMessage): Promise<void>
  cancel(chatId: string): Promise<void>
  park(chatId: string): Promise<void>
}

export interface AutomationDeps {
  store: AutomationStore
  chats: RunChats
  /** A no-folder run's chat folder (reserved, made when the AI works). */
  reserveFolder(title: string): string
  /** To the window(s). */
  push(channel: string, payload: unknown): void
  /** Silent notification (the notifier shows it only while Helm is not in front). */
  notify(req: NotifyRequest): void
  /** Settings > Needs you > Notifications (the master switch). */
  notificationsOn(): boolean
  os?: OsScheduler
  wake?: WakeControl
  /**
   * A dot's schedule fired: start its turn in the dot's own chat (dots/service.ts) and resolve when
   * the turn ends. Without it a dot's automation does not run (nothing to run it in).
   */
  runDot?(a: Automation, trigger: RunTrigger): Promise<{ reason: 'complete' | 'cancelled' | 'error'; error?: string; text?: string }>
  platform?: string
  now?: () => number
  maxConcurrent?: number
  /** A run longer than this is stopped (default 60 min). */
  runTimeoutMs?: number
  /** No run is queued or running any more (a headless Helm quits here). */
  onIdle?(): void
  log?(line: string): void
}

const MINUTE = 60_000
/** A slot older than this when it runs is a catch-up (Helm or the computer was off). */
const LATE_MS = 2 * MINUTE

export class AutomationService {
  private readonly store: AutomationStore
  private readonly now: () => number
  private readonly max: number
  private readonly timeoutMs: number
  /** Live transcripts of running runs. */
  private readonly live = new Map<string, Transcript>()
  /** chatId -> runId of active runs. */
  private readonly byChat = new Map<string, string>()
  /** How each active run's turn ended. */
  private readonly ends = new Map<string, { reason?: 'complete' | 'cancelled' | 'error'; error?: string; text?: string; stopped?: boolean }>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private syncTimer: ReturnType<typeof setTimeout> | null = null
  private scheduler: SchedulerStatus
  private wakeTimers: WakeStatus | null = null
  private stopped = false
  /** start() was called (the timer and OS sync run). */
  private running = false

  constructor(private readonly deps: AutomationDeps) {
    this.store = deps.store
    this.now = deps.now ?? Date.now
    this.max = deps.maxConcurrent ?? 3
    this.timeoutMs = deps.runTimeoutMs ?? 60 * MINUTE
    this.scheduler = { kind: deps.os?.kind ?? 'in-app', registered: 0, problems: [], syncedAt: null }
    // Runs that were going when Helm stopped (crash, power cut) did not finish.
    let changed = false
    for (const r of this.store.data.runs) {
      if (isActive(r.status)) {
        r.status = r.status === 'queued' ? 'stopped' : 'failed'
        r.error = r.status === 'stopped' ? 'Tinihero closed before it started.' : 'Tinihero closed during this run.'
        r.endedAt = r.endedAt ?? this.now()
        changed = true
      }
    }
    if (changed) this.store.save()
    this.store.sweepTranscripts()
  }

  /* ---------------------------------------------------------- reading */

  state(): AutomationsState {
    const d = this.store.data
    return {
      automations: d.automations.map((a) => ({ ...a })),
      runs: d.runs.map((r) => ({ ...r })),
      scheduler: { ...this.scheduler },
      wake: this.wakeStatus(),
      platform: this.deps.platform ?? process.platform
    }
  }

  private wakeStatus(): WakeStatus {
    if (this.deps.wake?.kind === 'mac') {
      return { kind: 'mac', enabled: this.store.data.wake.enabled, best: this.deps.wake.best(this.store.data.automations), applied: this.store.data.wake.applied }
    }
    if (this.deps.wake?.kind === 'windows') return this.wakeTimers ?? { kind: 'windows', wakeTimers: 'unknown' }
    return { kind: 'none' }
  }

  get(id: string): Automation | undefined {
    return this.store.data.automations.find((a) => a.id === id)
  }

  /** Runs queued or running right now. */
  get activeRuns(): number {
    return this.store.data.runs.filter((r) => isActive(r.status)).length
  }

  private changed(): void {
    this.store.save()
    if (!this.stopped) this.deps.push(AUTOMATIONS_IPC.changed, this.state())
  }

  /* ---------------------------------------------------------- editing */

  save(raw: unknown): Automation {
    const input: AutomationInput = validateInput(raw)
    const now = this.now()
    const list = this.store.data.automations
    const old = input.id ? list.find((a) => a.id === input.id) : undefined
    const { id: _id, enabled, ...rest } = input
    let a: Automation
    if (old) {
      const scheduleChanged = JSON.stringify(old.schedule) !== JSON.stringify(rest.schedule)
      a = { ...old, ...rest, enabled: enabled ?? old.enabled, updatedAt: now }
      // A new schedule starts from now: nothing "missed" before the edit runs.
      if (scheduleChanged) a.lastSlot = latestSlot(a.schedule, now) ?? now
      list[list.indexOf(old)] = a
    } else {
      a = { id: newId(), ...rest, enabled: enabled ?? true, createdAt: now, updatedAt: now, lastSlot: latestSlot(rest.schedule, now) ?? now }
      list.push(a)
    }
    this.changed()
    this.syncSoon()
    this.arm()
    return { ...a }
  }

  setEnabled(id: string, enabled: boolean): Automation {
    const a = this.require(id)
    a.enabled = enabled
    a.updatedAt = this.now()
    // Turned back on: slots missed while it was off are not owed.
    if (enabled) a.lastSlot = Math.max(a.lastSlot ?? 0, latestSlot(a.schedule, this.now()) ?? 0)
    this.changed()
    this.syncSoon()
    this.arm()
    return { ...a }
  }

  async remove(id: string): Promise<void> {
    const d = this.store.data
    const a = d.automations.find((x) => x.id === id)
    if (!a) return
    for (const r of d.runs) if (r.automationId === id && isActive(r.status)) await this.stopRun(r.id)
    d.automations = d.automations.filter((x) => x.id !== id)
    this.changed()
    this.syncSoon()
    this.arm()
  }

  /* ---------------------------------------------------------- triggers */

  /** "Run now" (also for a paused automation). Already running = that run. */
  runNow(id: string): AutomationRun {
    const a = this.require(id)
    const active = this.store.data.runs.find((r) => r.automationId === id && isActive(r.status))
    if (active) return { ...active }
    return { ...this.enqueue(a, 'manual') }
  }

  /**
   * The OS scheduler (or a second launch) asked for a run. Runs the newest slot
   * if it has not run yet; else nothing. Returns the run, or null when skipped.
   */
  triggerFromOs(id: string, headless = false): AutomationRun | null {
    const a = this.get(id)
    if (!a) {
      this.log(`automation ${id}: unknown (removing its OS entry)`)
      this.syncSoon()
      return null
    }
    if (!a.enabled) {
      this.syncSoon()
      return null
    }
    // A few seconds of slack: the OS fires right at the minute.
    const slot = latestSlot(a.schedule, this.now() + 5_000)
    if (slot === null || slot <= (a.lastSlot ?? -Infinity)) return null
    return this.fireSlot(a, slot, headless)
  }

  /** Helm's own check (every minute while it runs, and once at launch = the catch-up). */
  tick(): void {
    const now = this.now()
    for (const a of this.store.data.automations) {
      if (!a.enabled) continue
      let slot: number | null
      try {
        slot = latestSlot(a.schedule, now)
      } catch {
        continue
      }
      if (slot !== null && slot > (a.lastSlot ?? -Infinity)) this.fireSlot(a, slot, false)
    }
    this.arm()
  }

  private fireSlot(a: Automation, slot: number, headless: boolean): AutomationRun | null {
    a.lastSlot = slot
    const busy = this.store.data.runs.some((r) => r.automationId === a.id && isActive(r.status))
    if (busy) {
      // One run per automation: the slot is spent, the running one carries on.
      this.log(`automation ${a.name}: still running, skipped the ${new Date(slot).toISOString()} run`)
      this.store.save()
      return null
    }
    const trigger: RunTrigger = this.now() - slot > LATE_MS ? 'catch-up' : 'schedule'
    return { ...this.enqueue(a, trigger, slot, headless) }
  }

  private enqueue(a: Automation, trigger: RunTrigger, slot?: number, headless = false): AutomationRun {
    const run: AutomationRun = {
      id: newId(),
      automationId: a.id,
      name: a.name,
      trigger,
      status: 'queued',
      queuedAt: this.now(),
      ...(slot !== undefined ? { slot } : {}),
      ...(headless ? { headless: true } : {})
    }
    this.store.data.runs.unshift(run)
    this.changed()
    this.pump()
    return run
  }

  /** Start queued runs while there is room (oldest first). */
  private pump(): void {
    if (this.stopped) return
    const runs = this.store.data.runs
    let running = runs.filter((r) => r.status === 'running' || r.status === 'needs-you').length
    for (const r of [...runs].reverse()) {
      if (running >= this.max) break
      if (r.status !== 'queued') continue
      running++
      void this.execute(r)
    }
  }

  /* ---------------------------------------------------------- one run */

  private async execute(run: AutomationRun): Promise<void> {
    const a = this.get(run.automationId)
    if (!a) {
      this.finish(run, 'stopped', { error: 'The automation was deleted.' })
      return
    }
    if (a.dot) return this.executeDot(run, a)
    const chatId = `auto_${run.id}`
    run.status = 'running'
    run.startedAt = this.now()
    run.chatId = chatId
    let dir: string
    if (a.workspace) {
      if (!existsSync(a.workspace)) {
        this.finish(run, 'failed', { error: `The folder ${a.workspace} is gone. Edit the automation and pick its folder again.` })
        return
      }
      dir = a.workspace
    } else {
      dir = this.deps.reserveFolder(a.name)
    }
    run.dir = dir
    const seed: RunChatSeed = {
      chatId,
      title: a.name,
      brain: a.brain,
      access: a.access,
      model: a.model,
      effort: a.effort,
      dir,
      prompt: a.prompt,
      createdAt: run.startedAt,
      automation: { id: a.id, runId: run.id, name: a.name }
    }
    const t: Transcript = { seed, events: [] }
    this.live.set(run.id, t)
    this.byChat.set(chatId, run.id)
    this.ends.set(run.id, {})
    this.changed()
    // The window shows it as a task right away; its events follow on the chat channel.
    this.deps.push(AUTOMATIONS_IPC.adopt, { run: { ...run }, seed, events: [] } satisfies AdoptRun)
    let timedOut = false
    let error: string | undefined
    try {
      await this.deps.chats.start({ chatId, brain: a.brain, projectDir: dir, access: a.access, noKnowledgeAdd: true, ...(a.model ? { model: a.model } : {}), ...(a.effort ? { effort: a.effort } : {}) })
      // Stop pressed while the engine was still starting: never send.
      if (this.ends.get(run.id)?.stopped) {
        await this.deps.chats.park(chatId).catch(() => undefined)
        this.finish(run, 'stopped', {})
        return
      }
      const sending = this.deps.chats.send(chatId, { text: `${runPreface(a.name)}\n\n${a.prompt}` })
      let timer: ReturnType<typeof setTimeout> | undefined
      const limit = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), this.timeoutMs)
        timer.unref?.()
      })
      const first = await Promise.race([sending.then(() => 'done' as const), limit])
      clearTimeout(timer)
      if (first === 'timeout') {
        timedOut = true
        await this.deps.chats.cancel(chatId).catch(() => undefined)
        await sending.catch(() => undefined)
      }
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
    }
    const end = this.ends.get(run.id) ?? {}
    await this.deps.chats.park(chatId).catch(() => undefined)
    if (timedOut) this.finish(run, 'failed', { error: `Took longer than ${Math.round(this.timeoutMs / MINUTE)} minutes, so Tinihero stopped it.`, summary: end.text })
    else if (error) this.finish(run, 'failed', { error, summary: end.text })
    else if (end.reason === 'complete') this.finish(run, 'done', { summary: end.text })
    else if (end.reason === 'cancelled' || end.stopped) this.finish(run, 'stopped', { summary: end.text })
    else this.finish(run, 'failed', { error: end.error ?? 'The AI stopped with a problem.', summary: end.text })
  }

  /** A dot's schedule: the turn runs in the dot's own chat (it shows there, never as a new task). */
  private async executeDot(run: AutomationRun, a: Automation): Promise<void> {
    run.status = 'running'
    run.startedAt = this.now()
    this.changed()
    if (!this.deps.runDot) {
      this.finish(run, 'failed', { error: `${DOT_NAME.Dots} are not running in this Tinihero.` })
      return
    }
    try {
      const end = await this.deps.runDot(a, run.trigger)
      if (end.reason === 'complete') this.finish(run, 'done', { summary: end.text })
      else if (end.reason === 'cancelled') this.finish(run, 'stopped', { summary: end.text })
      else this.finish(run, 'failed', { error: end.error ?? 'The AI stopped with a problem.', summary: end.text })
    } catch (err) {
      this.finish(run, 'failed', { error: err instanceof Error ? err.message : String(err) })
    }
  }

  /** Every event the window gets (ChatManager's forward): runs keep theirs. */
  record(e: EngineEvent): void {
    const runId = this.byChat.get(e.chatId)
    if (!runId) return
    this.live.get(runId)?.events.push({ ...e, at: this.now() })
    const run = this.store.data.runs.find((r) => r.id === runId)
    const end = this.ends.get(runId)
    if (!run || !end) return
    if (e.type === 'message-done' && e.text.trim()) end.text = e.text
    else if (e.type === 'error' && !end.error) end.error = e.message
    else if (e.type === 'turn-done') end.reason = e.reason
    else if (e.type === 'approval-request' && run.status === 'running') {
      run.status = 'needs-you'
      this.changed()
      const a = this.get(run.automationId)
      if (a?.notify.needsYou && this.deps.notificationsOn()) this.deps.notify({ chatId: e.chatId, title: run.name, body: `Needs your OK: ${e.title}` })
    } else if (e.type === 'approval-done' && run.status === 'needs-you') {
      run.status = 'running'
      this.changed()
    }
  }

  private finish(run: AutomationRun, status: AutomationRun['status'], o: { error?: string | undefined; summary?: string | undefined }): void {
    run.status = status
    run.endedAt = this.now()
    if (o.error) run.error = o.error.slice(0, 400)
    if (o.summary) run.summary = shorten(o.summary, 280)
    const t = this.live.get(run.id)
    if (t) this.store.writeTranscript(run.id, t)
    this.live.delete(run.id)
    this.ends.delete(run.id)
    if (run.chatId) this.byChat.delete(run.chatId)
    this.changed()
    const a = this.get(run.automationId)
    if (a?.notify.finished && run.chatId && status !== 'stopped' && this.deps.notificationsOn()) {
      const body = status === 'done' ? `Done${run.summary ? ` · ${run.summary}` : ''}` : `Stopped with a problem: ${run.error ?? 'open it to see what happened.'}`
      this.deps.notify({ chatId: run.chatId, title: run.name, body })
    }
    this.pump()
    if (this.activeRuns === 0) this.deps.onIdle?.()
  }

  async stopRun(runId: string): Promise<void> {
    const run = this.store.data.runs.find((r) => r.id === runId)
    if (!run || !isActive(run.status)) return
    if (run.status === 'queued') {
      this.finish(run, 'stopped', {})
      return
    }
    const end = this.ends.get(runId)
    if (end) end.stopped = true
    if (run.chatId) await this.deps.chats.cancel(run.chatId).catch(() => undefined)
  }

  /* ---------------------------------------------------------- the window */

  /** The window is ready: send it every run task it does not have yet (oldest first). */
  hello(known: readonly string[]): void {
    const have = new Set(known)
    const dismissed = new Set(this.store.data.dismissed)
    for (const run of [...this.store.data.runs].reverse()) {
      if (!run.chatId || have.has(run.id) || dismissed.has(run.id)) continue
      const t = this.live.get(run.id) ?? this.store.readTranscript(run.id)
      if (!t) continue
      this.deps.push(AUTOMATIONS_IPC.adopt, { run: { ...run }, seed: t.seed, events: [...t.events] } satisfies AdoptRun)
    }
    this.deps.push(AUTOMATIONS_IPC.changed, this.state())
  }

  /** Its task was deleted: forget the transcript, never adopt it again. */
  dismiss(runId: string): void {
    if (!this.store.data.dismissed.includes(runId)) this.store.data.dismissed.push(runId)
    if (!this.live.has(runId)) this.store.dropTranscript(runId)
    this.store.save()
  }

  /* ---------------------------------------------------------- timer + OS */

  /** Start the minute timer and do the launch catch-up. */
  start(): void {
    this.stopped = false
    this.running = true
    this.tick()
    this.syncSoon(0)
    void this.refreshWake()
  }

  stop(): void {
    this.stopped = true
    this.running = false
    if (this.timer) clearTimeout(this.timer)
    if (this.syncTimer) clearTimeout(this.syncTimer)
    this.timer = null
    this.syncTimer = null
  }

  /** Sleep until the next slot (at most a minute: a sleeping computer or a clock change is noticed). */
  private arm(): void {
    if (!this.running) return
    if (this.timer) clearTimeout(this.timer)
    const now = this.now()
    let next = now + MINUTE
    for (const a of this.store.data.automations) {
      if (!a.enabled) continue
      try {
        const s = nextSlot(a.schedule, now)
        if (s !== null && s < next) next = s
      } catch {
        // a bad schedule never fires
      }
    }
    this.timer = setTimeout(() => this.tick(), Math.max(1_000, next - now + 250))
    this.timer.unref?.()
  }

  private syncSoon(ms = 300): void {
    if (!this.deps.os || !this.running) return
    if (this.syncTimer) clearTimeout(this.syncTimer)
    this.syncTimer = setTimeout(() => void this.syncOs(), ms)
    this.syncTimer.unref?.()
  }

  /** Register every enabled automation with the OS, remove the rest. */
  async syncOs(force = false): Promise<SchedulerStatus> {
    const os = this.deps.os
    if (!os) return this.scheduler
    const entries: OsEntry[] = []
    const problems: string[] = []
    for (const a of this.store.data.automations) {
      // A dot's schedule runs while Helm runs (its turn needs the dot's chat); the VM runner takes it over later.
      if (!a.enabled || a.dot) continue
      try {
        entries.push({ id: a.id, name: a.name, spec: specOf(a.schedule) })
      } catch (e) {
        problems.push(`${a.name}: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
    try {
      const r = await os.sync(entries, { force })
      this.scheduler = { kind: os.kind, registered: r.registered, problems: [...problems, ...r.problems], syncedAt: this.now() }
    } catch (e) {
      this.scheduler = { kind: os.kind, registered: 0, problems: [...problems, e instanceof Error ? e.message : String(e)], syncedAt: this.now() }
    }
    if (this.scheduler.problems.length) this.log(`automations: OS sync problems: ${this.scheduler.problems.join(' | ')}`)
    if (!this.stopped) this.deps.push(AUTOMATIONS_IPC.changed, this.state())
    return this.scheduler
  }

  /** "Repair automations": rewrite every OS entry from scratch and remove orphans. */
  async repair(): Promise<AutomationsState> {
    await this.syncOs(true)
    await this.refreshWake()
    return this.state()
  }

  async refreshWake(): Promise<void> {
    if (this.deps.wake?.kind === 'windows') {
      this.wakeTimers = await this.deps.wake.windowsStatus().catch(() => ({ kind: 'windows' as const, wakeTimers: 'unknown' as const }))
      if (!this.stopped) this.deps.push(AUTOMATIONS_IPC.changed, this.state())
    }
  }

  /** Mac "Wake my Mac for automations": macOS asks for the admin password (Helm never sees it). */
  async setWake(enabled: boolean): Promise<AutomationsState> {
    const w = this.deps.wake
    if (w?.kind !== 'mac') throw new Error('Waking from sleep is set by Windows itself here (see the note).')
    const best = enabled ? w.best(this.store.data.automations) : null
    if (enabled && !best) throw new Error('None of your automations runs at a fixed time yet, so there is no wake time to set.')
    await w.apply(best)
    this.store.data.wake = { enabled, applied: best }
    this.changed()
    return this.state()
  }

  /* ---------------------------------------------------------- bits */

  private require(id: string): Automation {
    const a = this.get(id)
    if (!a) throw new Error('That automation is gone.')
    return a
  }

  private log(line: string): void {
    ;(this.deps.log ?? ((l: string) => process.stdout.write(`helm: ${l}\n`)))(line)
  }
}

const newId = () => randomUUID().replace(/-/g, '').slice(0, 16)

function shorten(s: string, n: number): string {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length > n ? `${one.slice(0, n - 1).trimEnd()}…` : one
}
