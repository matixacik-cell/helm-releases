/**
 * ChatManager: keeps every open chat, routes IPC requests to the right engine,
 * and forwards every EngineEvent to the renderer through one `send` callback.
 * No Electron imports, so it is unit-tested with the FakeEngine.
 */
import { HelperPilot } from './computer/live/helper-pilot'
import { liveFastModel } from '@shared/live-model'
import { MODELS, effortOption } from '@shared/models'
import { planChatsOnly } from '@shared/api-key-providers'
import { planOf } from '@shared/providers'
import { randomUUID } from 'node:crypto'
import type { BrowserAccess } from '@shared/browser'
import type { BrainId, Engine, EngineChat, EngineEvent, FileChange, GuardAccess, LocksAccess, OneShotRequest, UserMessage } from '@shared/engine'
import type { ReaderRole } from '@shared/engine'
import type { SitesAccess } from '@shared/sites'
import type { StartChatRequest, StartChatResult } from '@shared/ipc'
import type { KnowledgeAccess, KnowledgeCitation } from '@shared/knowledge'

import type { ComputerAccess } from '@shared/computer'
import type { DotMemoryContext } from '@shared/dot-memory'
import { existsSync } from 'node:fs'
import { sameSelection, selectionSize, type ConnectorSelection } from '@shared/connectors'
import { capFileChanges } from '@shared/file-changes'
import type { ConnectorLaunch, StarterSkillsAccess } from '@shared/engine'
import { stallGiveUp, stallRestartNote } from '@shared/waits'
import { TurnTiming } from './turn-timing'
import { TurnWatch, turnLogLine, turnWatchTimings, type TurnWatchTimings } from './turn-watch'
import { documentNote, type DocumentTool } from './documents/engine-glue'
import type { ContextRecovery } from '@shared/context-recovery'
import { ContextAttempt, turnProducedOutput } from './context-attempt'

export type EngineLookup = (brain: BrainId) => Engine

/** A brain started ahead of time and never used is stopped after this long (typing keeps it going). */
export const WARM_IDLE_MS = 3 * 60_000

/** Git save points around each turn (see checkpoints.ts). Missing = no save points (tests, shots). */
export interface TurnSaver<T = unknown> {
  begin(chatId: string, dir: string): Promise<T>
  end(turn: T): Promise<{ turnId: string; files: FileChange[]; saved: boolean; note?: string }>
  /** Files changed so far in a running turn (live status capsule). Optional. */
  peek?(turn: T): Promise<{ files: number; adds: number; dels: number } | null>
}

/** After a tool that can change files ends, wait this long (more tools may follow) before counting. */
export const LIVE_CHANGES_DEBOUNCE_MS = 700

interface DotCapabilities { computer: boolean; terminal: boolean; desktop?: boolean; apps: string[] }

export interface ChatManagerOptions {
  memory?: import('./memory/service').MemoryService
  chatSearch?: () => Pick<import('./chat-search/service').ChatSearch, 'access' | 'reset' | 'sources'> | undefined
  backgroundCompact?: () => boolean
  /** The built-in browser's control API, once it is running (undefined = chats get no browser). */
  browserAccess?: () => BrowserAccess | undefined
  saver?: TurnSaver
  /** Helm's instructions (the user's ~/Helm/instructions.md), read when a chat's brain starts. Missing = the default.
* */
  instructions?: () => string | undefined
  documentTool?: DocumentTool
  /** Helm's built-in skills that are on, read when a chat's brain starts. */
  starterSkills?: () => StarterSkillsAccess | undefined
  /** Sites' control API (undefined = no sites tools). */
  sitesAccess?: () => SitesAccess | undefined
  /**
   * Knowledge bases (knowledge/service.ts). `access` = the tools for a chat (undefined
   * = no base attached: no tools, no note); `key` changes when its bases change (the
   * next send restarts the brain on the same session with the new tools + note);
   * `citations` = the sources the turn used (sent as `knowledge-sources` before turn-done).
   */
  knowledge?: {
    access(chatId: string, dir: string, add: boolean): KnowledgeAccess | undefined
    key(chatId: string, dir: string): string
    citations(chatId: string): KnowledgeCitation[]
  }
  /** Computer use (Mac, Settings on): the `computer` tool for chats. */
  liveChat?: (chatId: string) => boolean
  helperReady?: (model: string, elapsed: number) => void
  computerAccess?: () => ComputerAccess | undefined
  /** Why computer use is off when `computerAccess` gives nothing (said to the AI, never guessed). */
  computerOff?: () => string | undefined
  /** A chat started without computer use: check again in the background (Windows' helper may pass late). */
  computerRecheck?: () => void
  /** Connectors (connectors/service.ts): what a new chat runs with, on either brain. */
  connectors?: {
    selection(dir: string): ConnectorSelection
    launch(selection: ConnectorSelection, dir: string): ConnectorLaunch
  }
  /**
   * Rebuild a Dot's system instructions before each turn. If they change, reopen
   * the engine on the same session with the refreshed brief and tools.
   */
  dots?: {
    isDot(chatId: string): boolean
    launch(chatId: string, brain?: BrainId, capabilities?: DotCapabilities): { id: string; note: string; selection: ConnectorSelection; key: string; setup?: boolean; keyModel?: string; memory?: (message: string) => DotMemoryContext } | undefined
    capabilities?(chatId: string, brain?: BrainId): Promise<DotCapabilities>
    rememberSteer?(chatId: string, text: string): void
    browser?(chatId: string, capabilities: DotCapabilities): BrowserAccess | undefined
  }
  /** Lifecycle hooks. */
  hooks?: ChatHooks
  /** Work together's lock endpoint (undefined = no locks: tests, shots, before it started). */
  locks?: () => LocksAccess | undefined
  /** Real Claude and Pi chats must wait for the guard. Read-only wiki writers, tests and fake engines omit it. */
  guard?: () => Promise<GuardAccess>
  /** How long a brain stays warm after a turn that used the computer (default 5 minutes; tests set it). */
  computerWarmMs?: number
  /**
   * No-folder chats' lazy folders (chat-folders.ts): made right before the AI runs,
   * and after a turn that left the folder empty the engine is parked (session kept)
   * and the folder removed. Missing = folders are left alone (tests, shots).
   */
  /**
   * The silence clock (turn-watch.ts): its timings (default: a quiet model request is cut after
   * 5 minutes; HELM_STALL_MS shortens it in tests), and where each turn's log line goes (C1).
   */
  turnWatch?: { timings?: TurnWatchTimings; log?: (line: string) => void }
  /** Where a typed message's timing rows go (turn-timing.ts). */
  timing?: (line: string) => void
  lazyFolders?: {
    isLazy(dir: string): boolean
    ensure(dir: string): void
    isEmpty(dir: string): boolean
    release(dir: string): boolean
    /** release(), retried while Windows still holds the folder. */
    releaseSoon?(dir: string, free?: () => boolean): Promise<boolean>
  }
}

export interface ChatHooks {
  /** Every engine event, before it is forwarded. */
  observe?(event: EngineEvent): void
  /** Awaited before a turn starts (Work together: never start while its project is mid-sync). */
  beforeTurn?(chatId: string): Promise<void> | void
  onTurnStart?(chatId: string, message: UserMessage): void
  /** After the turn's changes + turn-done were forwarded. */
  onTurnEnd?(chatId: string): Promise<void> | void
  /** Stop was pressed on this chat. */
  onCancel?(chatId: string): Promise<void> | void
  /** This chat was deleted. */
  onDispose?(chatId: string): Promise<void> | void
}

export class ChatManager {
  private readonly chats = new Map<string, EngineChat>()
  private readonly dirs = new Map<string, string>()
  /** Chats whose turn-done is held back until the turn's changes are known. */
  private readonly holding = new Map<string, EngineEvent | null>()
  private readonly contextAttempts = new Map<string, ContextAttempt>()
  /** How each chat was last started (a parked one is started again from it). */
  private readonly requests = new Map<string, { req: StartChatRequest; role?: ReaderRole }>()
  /** Latest engine session id per chat (to resume a parked chat). */
  private readonly sessions = new Map<string, string>()
  /** The running turn's save point per chat (for live change counts). */
  private readonly turns = new Map<string, unknown>()
  /** Kinds of running tools per chat (only edits, writes and commands change files). */
  private readonly toolKinds = new Map<string, Map<string, string>>()
  private readonly liveTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly lastLive = new Map<string, string>()
  /** The knowledge key each running engine was started with. */
  private readonly knowledgeKeys = new Map<string, string>()
  /** Chats whose brain started while memory was off. */
  private readonly withoutMemory = new Set<string>()
  /** The dot key each dot's running brain was started with (its job, its connectors). */
  private readonly dotKeys = new Map<string, string>()
  /** Which connectors each chat runs with: fixed until "Restart chat". */
  private readonly connectorSets = new Map<string, ConnectorSelection>()

  /** The silence clock: every running turn, what it waits on, and when to cut a quiet request. */
  private readonly watch: TurnWatch
  private watchTimer: ReturnType<typeof setInterval> | undefined
  private readonly timing: TurnTiming

  constructor(
    private readonly getEngine: EngineLookup,
    private readonly forward: (event: EngineEvent) => void,
    private readonly options: ChatManagerOptions = {}
  ) {
    const timings = options.turnWatch?.timings ?? turnWatchTimings()
    this.timing = new TurnTiming((line) => options.timing?.(line))
    this.watch = new TurnWatch({
      now: () => Date.now(),
      timings,
      onWaiting: (chatId, wait) => this.forward({ type: 'waiting', chatId, wait }),
      onCut: (chatId, how, quietMs) => void this.unstick(chatId, how, quietMs),
      onTurnEnd: (summary) => {
        const log = this.options.turnWatch?.log
        if (!log) return
        const req = this.requests.get(summary.chatId)?.req
        try {
          log(turnLogLine(summary, { brain: req?.brain, ...(req?.model ? { model: req.model } : {}) }))
        } catch {
          // a log line is never worth breaking a turn
        }
      }
    })
  }

  /** A turn of this chat starts: the clock watches it (its timer runs only while a turn does). */
  private watchTurn(chatId: string): void {
    this.watch.begin(chatId)
    if (this.watchTimer) return
    const every = (this.options.turnWatch?.timings ?? turnWatchTimings()).tickMs
    this.watchTimer = setInterval(() => {
      this.watch.tick()
      if (this.watch.size === 0 && this.watchTimer) {
        clearInterval(this.watchTimer)
        this.watchTimer = undefined
      }
    }, every)
    this.watchTimer.unref?.()
  }

  /** The clock says a model request has been quiet too long: cut it once, then give up honestly. */
  private async unstick(chatId: string, how: 'restart' | 'give-up', quietMs: number): Promise<void> {
    const chat = this.chats.get(chatId)
    if (!chat) return
    const who = this.requests.get(chatId)?.req.brain === 'claude' ? 'Claude' : 'The AI service'
    if (how === 'restart') {
      // A brain that cannot cut a request keeps waiting; the screen already says how long.
      await chat.unstick?.({ note: stallRestartNote(quietMs) })
      return
    }
    const error = stallGiveUp(who, quietMs)
    if (chat.unstick) await chat.unstick({ error })
    else {
      this.forward({ type: 'error', chatId, message: error })
      await this.cancel(chatId)
    }
  }

  // One idle helper alongside the typed chat. It is not the chat's current
  // engine until an actual handover claims it.
  private standby?: {
    id: string; req: StartChatRequest; ready: Promise<void>
    chat?: EngineChat; install?: () => void
  }

  private helperWanted(id: string) {
    return !!this.options.liveChat?.(id)
  }

  private prepareLive(req: StartChatRequest, id: string) {
    if (!this.helperWanted(id) || this.isWorking(id)) return
    const active = this.chats.get(id)
    const current = this.requestOf(id)
    if (active && current?.liveMode === 'fast' && this.sameStart({ ...current, resumeSessionId: active.sessionId ?? current.resumeSessionId }, req)) {
      active.warm?.()
      return
    }
    if (this.standby?.id === id && this.sameStart(this.standby.req, req)) return this.standby.ready
    this.dropStandby()
    if (this.options.lazyFolders?.isLazy(req.projectDir)) this.options.lazyFolders.ensure(req.projectDir)
    const slot: NonNullable<typeof this.standby> = { id, req, ready: Promise.resolve() }
    this.standby = slot
    const started = Date.now()
    slot.ready = this.open(req, undefined, (chat, install) => {
      if (this.standby !== slot || !this.helperWanted(id)) {
        void chat.dispose().catch(() => undefined)
        return
      }
      slot.chat = chat
      slot.install = install
      chat.warm?.()
      if (!chat.warm && req.brain === 'deepseek') this.options.helperReady?.(req.model ?? req.brain, Date.now() - started)
    }).then(() => undefined, () => {
      if (this.standby === slot) this.dropStandby()
    })
    return slot.ready
  }

  private dropStandby() {
    const old = this.standby
    this.standby = undefined
    void old?.chat?.dispose().catch(() => undefined)
  }

  endLive(id: string) {
    if (this.pilot?.id === id) void this.dropPilot()
    if (this.standby?.id === id) this.dropStandby()
    if (this.warmed?.chatId === id && this.warmed.live) void this.coolWarm().catch(() => undefined)
    if (this.isWorking(id)) return
    const dir = this.lazyDirOf(id)
    if (dir && this.options.lazyFolders?.isEmpty(dir)) void this.rest(id, dir).catch(() => undefined)
    else if (this.requestOf(id)?.liveMode) void this.park(id).catch(() => undefined)
  }

  /** The one brain running ahead of its first message (the chat on screen). */
  private warmed: { live: boolean; chatId: string; chat: EngineChat; req: StartChatRequest; instructions: string | undefined; skills: string | undefined; timer: ReturnType<typeof setTimeout>
    /** The connectors that were on when it started, and what this chat ran with before (put back when the brain goes unused). */
    connectors: ConnectorSelection | undefined; before: ConnectorSelection | undefined } | undefined
  /** A warm() still starting: a message that arrives meanwhile waits for it, so one chat never gets two brains. */
  private warmStarting: { chatId: string; done: Promise<void>; close: AbortController } | undefined

  /**
   * Have a brain running before the user presses Enter, so the first message skips the process start: the chat on
   * screen, or on the New Chat screen the chat the user's first message will create (the id is reserved, the chat does
   * not exist yet). Only when that cannot be noticed: a folder that already exists, nothing to cut, and no servers
   * started for a chat the user only looks at: computer use and (on Pi) connectors start once the user types. One chat
   * at a time. Unused, it stops by itself; the chat is as if this never happened.
   */
  async warm(request: StartChatRequest & { composing?: true }): Promise<void> {
    const { composing, ...start } = request
    let req = start
    const chatId = req.chatId
    if (req.liveMode === 'fast' && chatId) {
      if (req.resumeAt || this.options.dots?.isDot(chatId) || this.requests.get(chatId)?.role) return
      return this.prepareLive(req, chatId)
    }
    if (!chatId || this.warmStarting || this.standby?.id === chatId) return
    const same = this.warmed?.chatId === chatId
    if (same && this.warmFits(req)) return this.armWarm()
    if (this.holding.has(chatId) || this.folderHolds.has(chatId)) return
    // A dot's brain carries its own note and connectors: it starts with its first message.
    if (this.options.dots?.isDot(chatId)) return
    // Switching Live on explicitly prepares the selected program and computer
    // connection. Ordinary chat navigation must never start these servers.
    const live = !!this.options.liveChat?.(chatId)
    const active = this.chats.get(chatId)
    if (active && !same) {
      const current = this.requestOf(chatId)
      if (live && current && !this.isWorking(chatId) &&
          this.sameStart({ ...current, resumeSessionId: active.sessionId ?? current.resumeSessionId }, req))
        active.warm?.(true)
      return
    }
    if (!live && (this.warmed?.live && this.options.liveChat?.(this.warmed.chatId))) return
    const lazy = this.options.lazyFolders?.isLazy(req.projectDir)
    if (req.resumeAt || (lazy ? !live && !composing : !existsSync(req.projectDir))) return
    if (this.requests.get(chatId)?.role) return
    if (this.hasConnectors(req) && (live || !composing || req.brain !== 'deepseek')) return
    if (!live && (!this.getEngine(req.brain).warms || (!composing && this.options.computerAccess?.()))) return
    const close = new AbortController()
    const done = this.startWarm(req, chatId, live, close.signal)
    this.warmStarting = { chatId, done, close }
    await done
  }

  private async startWarm(req: StartChatRequest, chatId: string, live: boolean, closed: AbortSignal): Promise<void> {
    try {
      if (this.warmed) await this.coolWarm()
      if (live && !this.options.liveChat?.(chatId)) return
      if (this.options.lazyFolders?.isLazy(req.projectDir)) this.options.lazyFolders.ensure(req.projectDir)
      const connectors = this.options.connectors?.selection(req.projectDir)
      const before = this.connectorSets.get(chatId)
      await this.open(req, undefined, undefined, closed)
      const chat = this.chats.get(chatId)
      if (!chat) return
      chat.warm?.(live)
      this.warmed = { live, chatId, chat, req, instructions: this.options.instructions?.(), skills: this.options.starterSkills?.()?.note, connectors, before, timer: setTimeout(() => this.expireWarm(), WARM_IDLE_MS) }
      this.warmed.timer.unref?.()
      if (live && !this.options.liveChat?.(chatId)) await this.coolWarm()
    } catch {
      // Quiet by design: the first message starts the brain and reports any problem.
    } finally {
      this.warmStarting = undefined
    }
  }

  private expireWarm() {
    if (this.warmed?.live && this.options.liveChat?.(this.warmed.chatId)) this.armWarm()
    else void this.coolWarm()
  }

  private armWarm(): void {
    const w = this.warmed
    if (!w) return
    clearTimeout(w.timer)
    w.timer = setTimeout(() => this.expireWarm(), WARM_IDLE_MS)
    w.timer.unref?.()
  }

  private sameConnectors(started: ConnectorSelection | undefined, req: StartChatRequest): boolean {
    const now = this.options.connectors?.selection(req.projectDir)
    return now && started ? sameSelection(now, started) : now === started
  }

  private hasConnectors(req: StartChatRequest): boolean {
    return !!this.options.connectors && selectionSize(this.options.connectors.selection(req.projectDir)) > 0
  }

  /** The warm brain is used now: it stays, like any running brain. */
  private keepWarm(chatId: string): void {
    if (this.warmed?.chatId !== chatId) return
    clearTimeout(this.warmed.timer)
    this.warmed = undefined
  }

  private putBackConnectors(w: { chatId: string; before: ConnectorSelection | undefined }): void {
    if (w.before) this.connectorSets.set(w.chatId, w.before)
    else this.connectorSets.delete(w.chatId)
  }

  /** A connector, a key or the user's own server changed: a brain waiting for its first message would still hold the old
* one. */
  async forgetStaleWarm(): Promise<void> {
    await this.warmStarting?.done
    const w = this.warmed
    if (w && !w.live && (w.req.keyModel || this.connectorSets.has(w.chatId))) await this.coolWarm()
  }

  /** Stop the unused brain and forget it was ever started. */
  private async coolWarm(): Promise<void> {
    const w = this.warmed
    if (!w) return
    this.warmed = undefined
    clearTimeout(w.timer)
    if (this.chats.get(w.chatId) !== w.chat) return
    this.chats.delete(w.chatId)
    this.dirs.delete(w.chatId)
    this.requests.delete(w.chatId)
    this.knowledgeKeys.delete(w.chatId)
    this.putBackConnectors(w)
    this.withoutComputer.delete(w.chatId)
    await w.chat.dispose().catch(() => undefined)
    const lazy = this.options.lazyFolders
    const dir = w.req.projectDir
    if (lazy?.isLazy(dir) && !this.chats.has(w.chatId) && !this.folderHolds.has(w.chatId) && lazy.isEmpty(dir)) lazy.release(dir)
  }

  /** The warm brain was started exactly as this request asks. */
  private sameStart(a: StartChatRequest, b: StartChatRequest) {
    return (['brain', 'projectDir', 'access', 'model', 'keyModel', 'effort', 'liveMode', 'resumeSessionId', 'resumeAt'] as const).every(k => a[k] === b[k])
  }

  private warmFits(req: StartChatRequest): boolean {
    const w = this.warmed
    if (!w || w.chatId !== req.chatId || this.chats.get(w.chatId) !== w.chat) return false
    const same = this.sameStart(w.req, req)
    return same && w.instructions === this.options.instructions?.() && w.skills === this.options.starterSkills?.()?.note && this.sameConnectors(w.connectors, req)
      && w.live === !!this.options.liveChat?.(w.chatId) && this.withoutComputer.has(w.chatId) === !this.options.computerAccess?.()
  }

  async start(req: StartChatRequest, role?: ReaderRole): Promise<StartChatResult> {
    const chatId = req.chatId ?? randomUUID()
    const warming = this.warmStarting
    if (warming?.chatId === chatId) {
      const reopening = warming.close.signal.aborted
      await warming.done
      if (!reopening && warming.close.signal.aborted) throw new Error('Chat closed')
    }
    const slot = this.standby
    if (!role && slot?.id === chatId && req.liveMode === 'fast' && this.sameStart(slot.req, req)) {
      await slot.ready
      if (slot === this.standby && slot.install && this.helperWanted(chatId)) {
        this.standby = undefined
        this.keepWarm(chatId)
        const old = this.chats.get(chatId)
        slot.install()
        void old?.dispose().catch(() => undefined)
        return { chatId }
      }
    }
    if (!role && this.warmFits(req)) {
      this.keepWarm(chatId)
      this.requests.set(chatId, { req: { ...req, chatId } })
      return { chatId }
    }
    if (this.warmed?.chatId === chatId) this.putBackConnectors(this.warmed)
    this.keepWarm(chatId)
    return this.open({ ...req, chatId }, role)
  }

  private async open(req: StartChatRequest, role?: ReaderRole,
    stage?: (chat: EngineChat, install: () => void) => void, closed?: AbortSignal): Promise<StartChatResult> {
    const chatId = req.chatId ?? randomUUID()
    if (!stage) {
      const existing = this.chats.get(chatId)
      this.chats.delete(chatId)
      if (existing) await existing.dispose()
    }
    // A chat that only reads stays one when it starts again.
    const keptRole = role ?? this.requests.get(chatId)?.role
    const engine = this.getEngine(req.brain)
    // Subscription programs enforce their own command permissions.
    const guard = req.brain !== 'cli' && this.options.guard ? await this.options.guard() : undefined
    const dot = keptRole ? undefined : await this.dotContext(chatId, req.brain)
    closed?.throwIfAborted()
    // Only the Dot itself knows whether its owner let this model bill a key, never the caller.
    if (dot) req = { ...req, keyModel: dot.keyModel === req.model ? dot.keyModel : undefined }
    const browser = dot ? dot.browser : this.options.browserAccess?.()
    const userInstructions = dot ? dot.note : this.options.instructions?.()
    const starterSkills = dot ? undefined : this.options.starterSkills?.()
    const sites = keptRole || dot ? undefined : this.options.sitesAccess?.()
    const kb = keptRole || dot ? undefined : this.options.knowledge
    const knowledge = kb?.access(chatId, req.projectDir, !req.noKnowledgeAdd)
    const locks = this.options.locks?.()
    const wantsMemory = !!this.options.memory && !keptRole && !dot && !guard?.cage
    const memory = wantsMemory ? this.options.memory?.access(chatId) : undefined
    const chatSearch = !dot && !keptRole && !req.noKnowledgeAdd && !guard?.cage
      ? this.options.chatSearch?.()?.access(chatId) : undefined
    const documentTool = !dot && !keptRole && !guard?.cage ? this.options.documentTool : undefined
    const instructions = documentTool ? [userInstructions, documentNote(documentTool)].filter(Boolean).join('\n\n') : userInstructions
    const computer = keptRole || dot ? undefined : this.options.computerAccess?.()
    const computerOff = computer || dot ? undefined : keptRole ? 'this chat only reads' : this.options.computerOff?.()
    if (!keptRole && !dot && !computer) this.options.computerRecheck?.()
    // Both brains: Claude through --mcp-config, Pi through its built-in MCP (engines/pi/mcp.ts).
    if (dot) this.connectorSets.set(chatId, dot.selection)
    const connectors = keptRole || (dot?.browser?.dot && req.brain !== 'deepseek') ? undefined : this.connectorLaunch(chatId, req.projectDir)
    // A scheduled run on Kimi's login: nobody is watching, so its plan may not be used (a plan key is refused in Pi).
    const plan = req.noKnowledgeAdd && req.brain === 'cli' ? planOf(req.model) : undefined
    if (plan) throw new Error(`${planChatsOnly(plan)} Choose another model for this automation.`)
    const { chatId: _id, brain: _b, title: _t, noKnowledgeAdd: _k, ...rest } = req
    const started = Date.now()
    let installed = !stage
    const chat = await engine.startChat(
      {
        ...rest,
        ...(stage ? { helperReady: () => this.options.helperReady?.(req.model ?? req.brain, Date.now() - started) } : {}),
        chatId,
        ...(req.brain === 'cli' && !dot && !keptRole && this.options.backgroundCompact?.() ? { backgroundCompact: true } : {}),
        ...(instructions ? { instructions } : {}),
        ...(starterSkills ? { starterSkills } : {}),
        ...(chatSearch ? { chatSearch } : {}),
        ...(documentTool ? { documentTool } : {}),
        ...(browser ? { browser } : {}),
        ...(sites ? { sites } : {}),
        ...(memory ? { memory: { ...memory, begin: () => this.options.memory!.enter(chatId, true) } } : {}),
        ...(knowledge ? { knowledge } : {}),
        ...(locks ? { locks } : {}),
        ...(guard ? { guard } : {}),
        ...(computer ? { computer } : {}),
        ...(computerOff ? { computerOff } : {}),
        ...(connectors ? { connectors } : {}),
        ...(dot ? { dot: { id: dot.id, ...(dot.setup ? { setup: true } : {}), ...(dot.memory ? { memory: dot.memory } : {}) } } : {}),
        ...(keptRole ? { reader: keptRole } : {})
      },
      (event) => {
        // An unclaimed helper must not replace the typed chat's session or
        // close its turn if the helper exits before receiving a request.
        if (!installed) return
        const context = this.contextAttempts.get(event.chatId)
        if (context?.intercept(event)) return
        if (context?.phase === 'fresh' && !context.sessionReplaced && this.pendingReplacement(context, event)) return
        this.publishEngineEvent(event)
      }
    )
    if (closed?.aborted) {
      await chat.dispose()
      return { chatId }
    }
    const install = () => {
      installed = true
      if (req.resumeSessionId) this.sessions.set(chatId, req.resumeSessionId)
      else this.sessions.delete(chatId)
      this.chats.set(chatId, chat)
      this.dirs.set(chatId, req.projectDir)
      if (kb) this.knowledgeKeys.set(chatId, kb.key(chatId, req.projectDir))
      if (wantsMemory && !memory) this.withoutMemory.add(chatId)
      else this.withoutMemory.delete(chatId)
      if (dot) this.dotKeys.set(chatId, dot.key)
      else this.dotKeys.delete(chatId)
      if (!keptRole && !dot && !computer) this.withoutComputer.add(chatId)
      else this.withoutComputer.delete(chatId)
      this.requests.set(chatId, { req: { ...req, chatId }, ...(keptRole ? { role: keptRole } : {}) })
    }
    if (stage) stage(chat, install)
    else install()
    return { chatId }
  }

  private async dotContext(chatId: string, brain?: BrainId) {
    const source = this.options.dots
    if (!source?.isDot(chatId)) return undefined
    const capabilities = await source.capabilities?.(chatId, brain)
    const current = source.launch(chatId, brain, capabilities)
    return current ? { ...current, browser: capabilities ? source.browser?.(chatId, capabilities) : undefined } : undefined
  }

  private connectorLaunch(chatId: string, dir: string): ConnectorLaunch | undefined {
    // SWAP: when the MCP tab's one "resolved servers for this chat" function is on main (named in
    // docs/HANDOFF-connectors.md), build the launch from it here; until then both brains get today's set.
    const source = this.options.connectors
    if (!source) return undefined
    const selection = this.connectorSets.get(chatId) ?? source.selection(dir)
    this.connectorSets.set(chatId, selection)
    return selectionSize(selection) ? source.launch(selection, dir) : undefined
  }

  /** What this chat started with (null = its brain has not started yet). */
  connectorsOf(chatId: string): ConnectorSelection | null {
    if (this.warmed?.chatId === chatId) return null
    return this.connectorSets.get(chatId) ?? null
  }

  /** "Restart chat": the next message starts the brain on the same conversation with the connectors on now. */
  async restartConnectors(chatId: string): Promise<boolean> {
    if (this.holding.has(chatId) || !this.requests.has(chatId)) return false
    this.connectorSets.delete(chatId)
    await this.park(chatId)
    return true
  }

  /** How a chat was last started (undefined = unknown chat). */
  requestOf(chatId: string): StartChatRequest | undefined {
    return this.requests.get(chatId)?.req
  }

  /** Free a chat's engine process but remember it: the next send resumes the same session. */
  async park(chatId: string): Promise<void> {
    if (this.holding.has(chatId)) return
    const chat = this.chats.get(chatId)
    this.chats.delete(chatId)
    await chat?.dispose()
  }

  /** `sentAt` = when the user pressed Enter (a typed message: its seconds go to the timing log). */
  async send(chatId: string, message: UserMessage, recovery?: ContextRecovery, memory?: 'first' | 'continue', sentAt?: number): Promise<void> {
    const req = this.requests.get(chatId)?.req
    if (sentAt && req) this.timing.begin(chatId, sentAt, req.model ?? req.brain, effortOption(req.brain, req.effort, req.model).id || 'off')
    const free = this.holdFolder(chatId)
    try {
      await this.sendHolding(chatId, message, free, recovery, memory, !!sentAt)
    } finally {
      this.timing.drop(chatId)
      free()
    }
  }

  private async sendHolding(chatId: string, message: UserMessage, free: () => void, recovery?: ContextRecovery, memory?: 'first' | 'continue', typed = false): Promise<void> {
    this.keepWarm(chatId)
    clearTimeout(this.warmTimers.get(chatId))
    this.warmTimers.delete(chatId)
    if (this.lastTalk?.chatId === chatId) this.lastTalk = undefined
    const lazy = this.options.lazyFolders
    const dir = this.dirs.get(chatId) ?? this.requests.get(chatId)?.req.projectDir
    const lazyDir = this.lazyDirOf(chatId)
    if (lazyDir) lazy!.ensure(lazyDir)
    // A knowledge base was attached or detached since the brain started: restart it on
    // the same session so it gets (or loses) the knowledge tools and their note.
    const kb = this.options.knowledge
    if (kb && dir && this.knowledgeKeys.has(chatId) && this.chats.has(chatId) && !this.requests.get(chatId)?.role && this.knowledgeKeys.get(chatId) !== kb.key(chatId, dir)) {
      await this.park(chatId)
    }
    // A dot's job or connectors changed since its brain started (a setup card the user confirmed): same session, new note.
    const dotNow = this.dotKeys.has(chatId) ? await this.dotContext(chatId, this.requests.get(chatId)?.req.brain) : undefined
    if (dotNow && this.dotKeys.get(chatId) !== dotNow.key) await this.park(chatId)
    // Computer use came on since the brain started (switched on in Settings, or Windows' helper passed its check
    // late): restart it on the same session so this message already has the computer tool.
    if (this.withoutComputer.has(chatId) && this.chats.has(chatId) && this.options.computerAccess?.()) await this.park(chatId)
    // Memory was switched on since the brain started: same session, now with its two tools.
    if (memory && this.withoutMemory.has(chatId) && this.chats.has(chatId) && this.options.memory?.access(chatId)) await this.park(chatId)
    this.options.chatSearch?.()?.reset(chatId)
    kb?.citations(chatId)
    await this.revive(chatId)
    const hooks = this.options.hooks
    await hooks?.beforeTurn?.(chatId)
    const chat = this.require(chatId)
    let active = chat
    hooks?.onTurnStart?.(chatId, message)
    this.inFlight++
    this.watchTurn(chatId)
    if (message.plan) this.planTurns.add(chatId)
    else this.planTurns.delete(chatId)
    const personal = memory && !this.dotKeys.has(chatId) && !this.requests.get(chatId)?.role ? this.options.memory : undefined
    try {
      if (personal) {
        const block = await personal.enter(chatId, memory === 'first').catch(() => '')
        if (block) message.memoryBlock = block
      }
      active = await this.runTurn(chat, chatId, message, recovery)
    } finally {
      personal?.leave(chatId)
      this.planTurns.delete(chatId)
      this.inFlight--
      free()
      await hooks?.onTurnEnd?.(chatId)
      const current = this.chats.get(chatId)
      if (this.requests.get(chatId)?.req.liveMode && !this.helperWanted(chatId) && current === active) await this.park(chatId)
      const usedComputer = this.computerTurns.delete(chatId)
      // A talk-only turn: park the brain (its session is kept) and remove the empty folder.
      if (lazyDir && lazy!.isEmpty(lazyDir) && current === active) {
        const rest = () => this.rest(chatId, lazyDir)
        const talk = typed && !this.requests.get(chatId)?.role && !this.dotKeys.has(chatId)
        if (usedComputer || talk || this.options.liveChat?.(chatId)) {
          // Using the Mac leaves the folder empty too, but the next message should not cold-start the brain and its
          // computer connection: it stays warm for a while, then rests like any talk-only chat. A chat the user types
          // in gets the same (a cold start put 0.5 to 1.5 s in front of every next message), one such chat at a time.
          const cool = () => {
            if (this.options.liveChat?.(chatId) && this.chats.get(chatId) === current) {
              const timer = setTimeout(cool, this.options.computerWarmMs ?? 5 * 60_000)
              timer.unref?.()
              this.warmTimers.set(chatId, timer)
              return
            }
            this.warmTimers.delete(chatId)
            if (this.chats.get(chatId) === current && lazy!.isEmpty(lazyDir)) void rest()
          }
          const t = setTimeout(cool, this.options.computerWarmMs ?? 5 * 60_000)
          t.unref?.()
          this.warmTimers.set(chatId, t)
          if (talk && !usedComputer) {
            const before = this.lastTalk
            this.lastTalk = { chatId, cool }
            // No timer = it is in use again (a Compress): that one rests it when it ends.
            if (before && this.warmTimers.has(before.chatId)) {
              clearTimeout(this.warmTimers.get(before.chatId))
              before.cool()
            }
          }
        } else await rest()
      }
    }
  }

  /** A parked chat (a talk-only no-folder chat): start it again on its old session. */
  private async revive(chatId: string): Promise<void> {
    if (this.chats.has(chatId)) return
    const known = this.requests.get(chatId)
    if (!known) return
    const dir = known.req.projectDir
    if (this.options.lazyFolders?.isLazy(dir)) this.options.lazyFolders.ensure(dir)
    const session = this.sessions.get(chatId) ?? known.req.resumeSessionId
    await this.start({ ...known.req, ...(session ? { resumeSessionId: session } : {}) }, known.role)
  }

  /** Turns running right now (any chat). Windows' close button only quits when this is 0. */
  get runningTurns(): number {
    return this.inFlight
  }
  private inFlight = 0
  /** No-folder chats a turn or Compress is using right now: how many are holding the folder. */
  private readonly folderHolds = new Map<string, number>()
  /** Chats whose running turn only plans (plan mode): computer use may look, never act. */
  private readonly planTurns = new Set<string>()
  isWorking(chatId: string): boolean { return this.watch.has(chatId) || this.holding.has(chatId) }

  canDrive(id: string) {
    return !this.isWorking(id) && !this.isPlanning(id) &&
      !this.options.dots?.isDot(id) && !this.requests.get(id)?.role
  }

  /** The chat's running turn is a plan-mode turn. */
  isPlanning(chatId: string): boolean {
    return this.planTurns.has(chatId)
  }
  /** Chats whose running turn used the computer. */
  private readonly computerTurns = new Set<string>()
  /** Chats whose brain started without computer use: the next message checks again. */
  private readonly withoutComputer = new Set<string>()
  /** The one plain chat whose brain waits for the user's next message. */
  private lastTalk: { chatId: string; cool: () => void } | undefined
  /** Chats kept warm after a computer turn or a typed talk-only one: the timer that rests them. */
  private readonly warmTimers = new Map<string, ReturnType<typeof setTimeout>>()

  /** The screen hears now that the turn is over: its timing rows, and what a slow plain answer waited on. */
  private timed(done: Extract<EngineEvent, { type: 'turn-done' }>): EngineEvent {
    const slow = this.timing.end(done.chatId, done.reason)
    return slow ? { ...done, slow } : done
  }

  private publishEngineEvent(event: EngineEvent): void {
    if (event.type === 'session') this.sessions.set(event.chatId, event.sessionId)
    if (event.type === 'message-done') {
      const chatSources = this.options.chatSearch?.()?.sources(event.chatId, event.text)
      if (chatSources?.length) event = { ...event, chatSources }
    }
    this.watch.event(event)
    this.timing.event(event)
    if (event.type === 'turn-done') this.watch.end(event.chatId, event.reason)
    if (event.type === 'activity' && event.activity.kind !== 'thinking' && event.activity.kind !== 'writing') return
    this.options.hooks?.observe?.(event)
    this.watchTools(event)
    if (event.type === 'turn-done' && this.holding.has(event.chatId)) {
      this.holding.set(event.chatId, event)
      return
    }
    if (event.type === 'turn-done') this.forwardCitations(event.chatId)
    this.forward(event.type === 'turn-done' ? this.timed(event) : event)
  }

  private pendingReplacement(attempt: ContextAttempt, event: EngineEvent): boolean {
    // A session ID can arrive as soon as the process starts. Commit it when
    // there is evidence that the new session received the handoff.
    if (event.type === 'session') {
      attempt.freshSession = event
      return true
    }
    if (event.type === 'usage') {
      attempt.freshUsage = event
      return true
    }
    if (event.type === 'turn-mark') {
      attempt.freshMark = event
      return true
    }
    if (attempt.freshSession && (turnProducedOutput(event) || event.type === 'turn-done' && event.reason === 'complete')) {
      attempt.sessionReplaced = true
      this.publishEngineEvent({ ...attempt.freshSession, replacesContext: true })
      if (attempt.freshUsage) this.publishEngineEvent(attempt.freshUsage)
      if (attempt.freshMark) this.publishEngineEvent(attempt.freshMark)
    }
    return false
  }

  private async sendWithContext(chat: EngineChat, chatId: string, message: UserMessage, recovery: ContextRecovery): Promise<EngineChat> {
    const known = this.requests.get(chatId)
    if (!known || known.role || this.sessions.get(chatId) !== recovery.sessionId || this.contextAttempts.has(chatId)) {
      await chat.send(message)
      return chat
    }
    const attempt = new ContextAttempt()
    this.contextAttempts.set(chatId, attempt)
    try {
      const headroom = recovery.headroom
      if (headroom) {
        attempt.phase = 'compact'
        this.watch.freeze(chatId)
        // A Dot keeps its own conversation short on its own model; a chat's key pays only for the user's messages.
        if (headroom.canCompact && (!known.req.keyModel || this.dotKeys.has(chatId))) await chat.compact().catch(() => undefined)
        if (attempt.cancelled || attempt.end?.reason === 'cancelled') {
          this.publishEngineEvent({ type: 'turn-done', chatId, reason: 'cancelled' })
          return chat
        }
        const compacted = attempt.compacted
        if (compacted) this.publishEngineEvent(compacted)
        const remaining = compacted?.tokensAfter
        const used = remaining === undefined ? undefined : remaining + (known.req.brain === 'claude' ? headroom.fixed : 0)
        if (!compacted || (used !== undefined && used > headroom.historyLimit)) {
          return await this.sendFreshContext(chat, chatId, message, recovery, attempt, known)
        }
        attempt.end = undefined
        attempt.phase = 'send'
        this.watchTurn(chatId)
      }
      await chat.send(message)
      if (attempt.end?.reason === 'error' && !attempt.acted && !attempt.cancelled &&
          this.chats.get(chatId) === chat && this.sessions.get(chatId) === recovery.sessionId) {
        return await this.sendFreshContext(chat, chatId, message, recovery, attempt, known)
      } else {
        if (attempt.overflow) this.publishEngineEvent(attempt.overflow)
        if (attempt.end) this.publishEngineEvent(attempt.end)
      }
      return chat
    } finally {
      this.contextAttempts.delete(chatId)
    }
  }

  private async sendFreshContext(chat: EngineChat, chatId: string, message: UserMessage, recovery: ContextRecovery, attempt: ContextAttempt,
    known: { req: StartChatRequest }): Promise<EngineChat> {
    const { resumeSessionId: _old, resumeAt: _cut, ...req } = known.req
    attempt.phase = 'fresh'
    this.watchTurn(chatId)
    let staged: { chat: EngineChat; install: () => void } | undefined
    let oldClosed = false
    const stillCurrent = () => this.chats.get(chatId) === chat && !attempt.cancelled
    try {
      await this.open(req, undefined, (next, install) => { staged = { chat: next, install } })
      if (!staged) throw new Error('Could not open a fresh conversation.')
      if (stillCurrent()) {
        await chat.dispose()
        oldClosed = true
      }
      if (!stillCurrent()) {
        if (oldClosed && this.chats.get(chatId) === chat) this.chats.delete(chatId)
        await staged.chat.dispose()
        this.publishEngineEvent({ type: 'turn-done', chatId, reason: 'cancelled' })
        return chat
      }
      staged.install()
      const { subscriptionContext: _recap, ...input } = message
      await staged.chat.send({ ...input, text: `${recovery.note}\n\n${message.text.slice(recovery.replacePrefix)}` })
      return staged.chat
    } catch {
      if (!attempt.cancelled) this.publishEngineEvent(attempt.overflow ?? { type: 'error', chatId, message: 'Could not open a fresh conversation.' })
      this.publishEngineEvent({ type: 'turn-done', chatId, reason: attempt.cancelled ? 'cancelled' : 'error' })
      if (!staged || this.chats.get(chatId) !== staged.chat) await staged?.chat.dispose().catch(() => undefined)
      return this.chats.get(chatId) ?? chat
    } finally {
      // Keep the old native session if a fresh one could not be opened. Helm
      // retires it only when the replacement has reported its own session ID.
      if (!attempt.sessionReplaced && staged && this.chats.get(chatId) === staged.chat) {
        this.chats.delete(chatId)
        this.requests.set(chatId, known)
        this.sessions.set(chatId, recovery.sessionId)
        await staged.chat.dispose().catch(() => undefined)
      }
    }
  }

  private async runTurn(chat: EngineChat, chatId: string, message: UserMessage, recovery?: ContextRecovery): Promise<EngineChat> {
    const saver = this.options.saver
    const dir = this.dirs.get(chatId)
    if (!saver || !dir || this.holding.has(chatId)) {
      if (recovery) return this.sendWithContext(chat, chatId, message, recovery)
      await chat.send(message)
      return chat
    }
    const turn = await saver.begin(chatId, dir)
    this.holding.set(chatId, null)
    this.turns.set(chatId, turn)
    try {
      if (recovery) return await this.sendWithContext(chat, chatId, message, recovery)
      await chat.send(message)
      return chat
    } finally {
      const held = this.holding.get(chatId) ?? null
      this.holding.delete(chatId)
      this.stopLive(chatId)
      if (held) {
        this.forwardCitations(chatId)
        const r = await saver.end(turn).catch(() => null)
        if (r && (r.files.length > 0 || r.note)) {
          // Thousands of files (an install, a toolchain) stay a count: the screen and the saved chat never carry them all.
          const capped = capFileChanges(r.files)
          this.forward({ type: 'changes', chatId, turnId: r.turnId, saved: r.saved, files: capped.files, ...(r.note ? { note: r.note } : {}), ...(capped.omitted ? { omitted: capped.omitted } : {}) })
        }
        this.forward(held.type === 'turn-done' ? this.timed(held) : held)
      }
    }
  }

  /** The knowledge sources this turn used: chips under the answer. */
  private forwardCitations(chatId: string): void {
    const sources = this.options.knowledge?.citations(chatId) ?? []
    if (sources.length) this.forward({ type: 'knowledge-sources', chatId, sources })
  }

  /**
   * /compact. No save point: it changes no files. Otherwise like a turn: the brain needs its folder, which a no-folder
   * chat only has while it works (a chat reopened after Helm restarted has a running brain and no folder), and an empty
   * chat rests again afterwards.
   */
  async compact(chatId: string): Promise<void> {
    const free = this.holdFolder(chatId)
    try {
      clearTimeout(this.warmTimers.get(chatId))
      this.warmTimers.delete(chatId)
      const lazyDir = this.lazyDirOf(chatId)
      if (lazyDir) this.options.lazyFolders!.ensure(lazyDir)
      this.keepWarm(chatId)
      await this.revive(chatId)
      const chat = this.require(chatId)
      this.inFlight++
      try {
        await chat.compact()
      } finally {
        this.inFlight--
        free()
        if (lazyDir && this.options.lazyFolders!.isEmpty(lazyDir) && this.chats.get(chatId) === chat) await this.rest(chatId, lazyDir)
      }
    } finally {
      free()
    }
  }

  /** A turn or Compress needs this chat's folder until the returned function is called (safe to call twice). */
  private holdFolder(chatId: string): () => void {
    this.folderHolds.set(chatId, (this.folderHolds.get(chatId) ?? 0) + 1)
    let held = true
    return () => {
      if (!held) return
      held = false
      const left = (this.folderHolds.get(chatId) ?? 1) - 1
      if (left > 0) this.folderHolds.set(chatId, left)
      else this.folderHolds.delete(chatId)
    }
  }

  /** The chat's folder when it is a no-folder chat's lazy one. */
  private lazyDirOf(chatId: string): string | undefined {
    const dir = this.dirs.get(chatId) ?? this.requests.get(chatId)?.req.projectDir
    return dir && this.options.lazyFolders?.isLazy(dir) ? dir : undefined
  }

  /**
   * Nothing in the chat's folder: park the brain (its session is kept) and remove the folder. Stopping the brain takes a
   * moment and the screen already says the turn is over, so the next message or Compress can arrive meanwhile: the folder
   * is theirs then (the real CLI quits at once when its folder is gone), and their own end tidies it up.
   */
  private async rest(chatId: string, lazyDir: string): Promise<void> {
    const lazy = this.options.lazyFolders!
    const free = () => !this.folderHolds.has(chatId) && !this.options.liveChat?.(chatId)
    if (!free()) return
    await this.park(chatId)
    if (!free()) return
    if (lazy.releaseSoon) void lazy.releaseSoon(lazyDir, free)
    else lazy.release(lazyDir)
  }

  /** Slip a message into the running turn. false = nothing running (or the brain cannot steer). */
  async steer(chatId: string, steerId: string, message: UserMessage): Promise<boolean> {
    const attempt = this.contextAttempts.get(chatId)
    if (attempt?.phase === 'compact' || attempt?.overflow && attempt.phase !== 'fresh') return false
    const chat = this.chats.get(chatId)
    if (!chat?.steer) return false
    if (attempt) attempt.acted = true
    const accepted = await chat.steer(message, steerId)
    if (accepted) this.options.dots?.rememberSteer?.(chatId, message.text)
    return accepted
  }

  /** Deny every approval the brain itself is waiting on in this chat (the user typed a message instead). How many. */
  async denyPending(chatId: string, reason: string): Promise<number> {
    return (await this.chats.get(chatId)?.denyPending?.(reason)) ?? 0
  }

  /** Count changed files a moment after each edit / write / command of a running turn. */
  private watchTools(event: EngineEvent): void {
    const id = event.chatId
    if (event.type === 'tool-start') {
      let kinds = this.toolKinds.get(id)
      if (!kinds) this.toolKinds.set(id, (kinds = new Map()))
      kinds.set(event.id, event.kind)
      if (event.kind === 'computer') this.computerTurns.add(id)
      return
    }
    if (event.type !== 'tool-end') return
    const kind = this.toolKinds.get(id)?.get(event.id)
    this.toolKinds.get(id)?.delete(event.id)
    const saver = this.options.saver
    if (!saver?.peek || !this.turns.has(id) || !(kind === 'edit' || kind === 'write' || kind === 'bash' || kind === 'other')) return
    clearTimeout(this.liveTimers.get(id))
    this.liveTimers.set(
      id,
      setTimeout(() => {
        this.liveTimers.delete(id)
        const turn = this.turns.get(id)
        if (turn === undefined) return
        void saver.peek!(turn).then((r) => {
          if (!r || this.turns.get(id) !== turn) return
          const key = `${r.files}/${r.adds}/${r.dels}`
          if (this.lastLive.get(id) === key) return
          this.lastLive.set(id, key)
          this.forward({ type: 'changes-live', chatId: id, ...r })
        })
      }, LIVE_CHANGES_DEBOUNCE_MS)
    )
  }

  private stopLive(chatId: string): void {
    clearTimeout(this.liveTimers.get(chatId))
    this.liveTimers.delete(chatId)
    this.turns.delete(chatId)
    this.toolKinds.delete(chatId)
    this.lastLive.delete(chatId)
  }

  async respond(chatId: string, requestId: string, allow: boolean): Promise<void> {
    await this.chats.get(chatId)?.respond(requestId, allow)
  }

  /** The brain process of a chat while it runs (task monitor: its commands). */
  childPid(chatId: string): number | undefined {
    return this.chats.get(chatId)?.childPid?.()
  }

  /** One cheap question to a brain (task monitor recap). Rejects when that brain cannot. */
  private pilot?: { id: string; brain: BrainId; helper: HelperPilot; timer?: NodeJS.Timeout }

  private dropPilot() {
    const old = this.pilot
    this.pilot = undefined
    clearTimeout(old?.timer)
    return old?.helper.close()
  }

  private pilotFor(id: string, brain: BrainId, model: string) {
    // A tool-free pilot can use the smallest Claude. Leave Live's general
    // handover model and the chat's own selection alone.
    const options = MODELS[brain].models
    const fast = brain === 'claude' && options.some(m => m.id === 'haiku') ? 'haiku' : liveFastModel(brain, model)
    // A custom server or a subscription with no fast option can otherwise
    // fall through to the first (often largest) model in the picker.
    const hint = options.find(m => m.id === fast)?.hint ?? ''
    if (/sonnet|opus/i.test(fast) || !/quickest|fastest|\bfast\b|luna|flash|nano|haiku|\bmini\b|terra|neon|instant/i.test(fast + ' ' + hint)) {
      if (this.pilot?.id === id) void this.dropPilot()
      return
    }
    if (!this.pilot || this.pilot.id !== id || this.pilot.brain !== brain || this.pilot.helper.modelId !== fast) {
      void this.dropPilot()
      const start = Date.now()
      const helper = new HelperPilot(this.getEngine(brain), fast, () => this.options.helperReady?.(fast, Date.now() - start))
      this.pilot = { id, brain, helper }
    }
    const current = this.pilot
    const arm = () => {
      clearTimeout(current.timer)
      current.timer = setTimeout(() => {
        if (current !== this.pilot) return
        if (current.helper.busy || this.options.liveChat?.(id)) arm()
        else void this.dropPilot()
      }, this.options.computerWarmMs ?? 300_000)
      current.timer.unref?.()
    }
    arm()
    return current.helper
  }

  backupPilot(id: string) {
    if (!this.helperWanted(id)) return
    if (this.pilot?.id === id) return this.pilotFor(id, this.pilot.brain, this.pilot.helper.modelId)
    const req = this.standby?.id === id ? this.standby.req : this.requestOf(id)
    if (req) return this.pilotFor(id, req.brain, req.model ?? '')
  }

  private readonly thinkers = new Set<HelperPilot>()

  /** The picked model itself, without tools, kept open for one call. The call closes it. */
  thinker(brain: BrainId, model: string) {
    const helper = new HelperPilot(this.getEngine(brain), model)
    this.thinkers.add(helper)
    return {
      say: (text: string, signal: AbortSignal) => helper.say(text, signal),
      close: () => {
        this.thinkers.delete(helper)
        return helper.close()
      }
    }
  }

  async oneShot(brain: BrainId, req: OneShotRequest): Promise<string> {
    const engine = this.getEngine(brain)
    if (!engine.oneShot) throw new Error('This brain cannot write a recap.')
    return engine.oneShot(req)
  }

  async cancel(chatId: string): Promise<void> {
    const attempt = this.contextAttempts.get(chatId)
    if (attempt) attempt.cancelled = true
    // What the turn waited on stays as it was (the note to the AI after a quiet Stop needs it).
    this.watch.freeze(chatId)
    await Promise.all([this.chats.get(chatId)?.cancel(), this.options.hooks?.onCancel?.(chatId)])
  }

  /**
   * /clear: close the brain and forget its conversation, but keep the chat.
   */
  async clear(chatId: string): Promise<void> {
    const attempt = this.contextAttempts.get(chatId)
    if (attempt) attempt.cancelled = true
    const chat = this.chats.get(chatId)
    this.chats.delete(chatId)
    this.sessions.delete(chatId)
    const known = this.requests.get(chatId)
    if (known) {
      const { resumeSessionId: _old, ...req } = known.req
      this.requests.set(chatId, { ...known, req })
    }
    this.stopLive(chatId)
    await Promise.all([chat?.dispose(), this.options.hooks?.onCancel?.(chatId)])
  }

  async dispose(chatId: string): Promise<void> {
    if (this.warmStarting?.chatId === chatId) this.warmStarting.close.abort()
    const attempt = this.contextAttempts.get(chatId)
    if (attempt) attempt.cancelled = true
    if (this.pilot?.id === chatId) void this.dropPilot()
    if (this.standby?.id === chatId) this.dropStandby()
    const chat = this.chats.get(chatId)
    this.chats.delete(chatId)
    this.dirs.delete(chatId)
    this.requests.delete(chatId)
    this.sessions.delete(chatId)
    this.knowledgeKeys.delete(chatId)
    this.withoutMemory.delete(chatId)
    this.connectorSets.delete(chatId)
    this.withoutComputer.delete(chatId)
    this.stopLive(chatId)
    await Promise.all([chat?.dispose(), this.options.hooks?.onDispose?.(chatId)])
  }

  async disposeAll(): Promise<void> {
    this.warmStarting?.close.abort()
    this.dropStandby()
    if (this.watchTimer) clearInterval(this.watchTimer)
    this.watchTimer = undefined
    await this.warmStarting?.done
    await this.coolWarm()
    const all = [...this.chats.values()]
    this.chats.clear()
    await Promise.allSettled([this.dropPilot(), ...[...this.thinkers].map(t => t.close()), ...all.map((c) => c.dispose())])
  }

  get size(): number {
    return this.chats.size
  }

  private require(chatId: string): EngineChat {
    const chat = this.chats.get(chatId)
    if (!chat) throw new Error(`No open chat with id ${chatId}`)
    return chat
  }
}
