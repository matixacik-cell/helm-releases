/**
 * Helm's window, without a window: the dot runner's chats. The SAME app state and reducer the
 * window uses (renderer/src/state/store.ts, a plain reducer) and the same event folding
 * (lib/timeline.ts), driven the way the window's controller drives them: a message becomes a
 * user item, the brain is (re)started when its AI or access changed, engine events fold into the
 * timeline, queued messages go out when a turn ends, and a waiting card is answered.
 *
 * Only what dots need: no projects, no copies, no goals, no quotes.
 */
import { dotCallEngineText, readDotCall } from '@shared/dot-call'
import { readFileSync } from 'node:fs'
import { ANSWERED_BY_MESSAGE, BRAINS, type AccessMode, type BrainId, type EngineEvent, type UserMessage } from '@shared/engine'
import type { StartChatRequest } from '@shared/ipc'
import { dotIdOfChat, DOT_CHAT_PREFIX, type DotSource } from '@shared/dots'
import { LONG_DOT_TIMELINE, packDotChat, type SavedDotChat } from '@shared/saved-timeline'
import { DOT_NAME } from '@shared/edition'
import { StateStore } from '../main/state-store'
import { INITIAL_STATE, choiceOf, reducer, type Action, type AppState } from '../renderer/src/state/store'
import { applyEvent, waitingApproval } from '../renderer/src/lib/timeline'
import { dotCompactDue } from '../renderer/src/lib/auto-compact'
import { capChanges, savedChat } from '../renderer/src/lib/saved-chat'
import { chatKey, freshHandoff, handoffNote, resumableSession } from '../renderer/src/lib/handoff'
import type { Chat } from '../renderer/src/types'

/** The bits of ChatManager the runner drives. */
export interface RunnerChats {
  start(req: StartChatRequest): Promise<unknown>
  send(chatId: string, message: UserMessage): Promise<void>
  steer(chatId: string, steerId: string, message: UserMessage): Promise<boolean>
  respond(chatId: string, requestId: string, allow: boolean): Promise<void>
  denyPending(chatId: string, reason: string): Promise<number>
  cancel(chatId: string): Promise<void>
  /** The brain's own compaction (a summary + the newest turns), as the window's Compress. */
  compact?(chatId: string): Promise<void>
}

export interface HeadlessOptions {
  chats: RunnerChats
  /** The old JSON path. Chats are now saved to the neighboring .sqlite file. */
  file: string
  /** A card that is not the brain's own (the shell guard's asks): true = it was one of those. */
  respondOwn?(chatId: string, requestId: string, allow: boolean): boolean
  /** A message answered every waiting own card (Deny with the "answered by message" reason). */
  denyOwn?(chatId: string): void
  /** Something changed (the phones and desktops get it). */
  changed(): void
  log?(line: string): void
  saveMs?: number
}

export interface SendOpts {
  /** A turn the user did not type (a schedule, a watcher, the user's setup answers): a divider with these words. */
  trigger?: string
  /** Make the chat first if it is not there. */
  create?: Chat
  /** Another dot (or a group) started this turn: kept for the group's thread. */
  dotSource?: DotSource
}

const brainLabel = (b: BrainId) => BRAINS.find((x) => x.id === b)?.label ?? b
const why = (err: unknown) => (err instanceof Error ? err.message : String(err))

/** A saved chat as it comes back after a restart (the window's loadState rules). */
export function restoreChat(c: Chat): Chat {
  const { engine: _engine, compacting: _compacting, quietCompact: _quiet, live: _live, turnTokens: _tokens, waiting: _waiting, activity: _activity, ...rest } = c
  const trimmed = capChanges(rest)
  return c.running ? applyEvent({ ...trimmed, running: true }, { type: 'turn-done', chatId: c.id, reason: 'cancelled' }) : trimmed
}

export class HeadlessHelm {
  state: AppState
  private readonly storage: StateStore
  private saved: Record<string, Chat>
  private saveTimer: ReturnType<typeof setTimeout> | null = null
  /** Chats a send is starting right now (their user item is in, the brain not started yet). */
  private readonly starting = new Set<string>()
  private readonly opening = new Map<string, { stopped: boolean }>()
  private readonly autoSending = new Set<string>()
  private stopped = false

  constructor(private readonly o: HeadlessOptions) {
    this.storage = new StateStore(`${o.file.replace(/\.json$/, '')}.sqlite`)
    try {
      this.storage.importLegacyChats(() => {
        let json: string
        try {
          json = readFileSync(o.file, 'utf8')
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {}
          throw e
        }
        try {
          const saved = JSON.parse(json) as Partial<AppState>
          return Object.fromEntries(Object.values(saved.chats ?? {}).map((c) => [c.id, JSON.stringify(c)]))
        } catch (e) {
          o.log?.(`Legacy ${DOT_NAME.Dot} chats could not be read. The JSON backup is still at ${o.file}: ${why(e)}`)
          return {}
        }
      })
      const saved = JSON.parse(this.storage.load() ?? '{}') as Partial<AppState>
      const chats = Object.fromEntries(Object.values(saved.chats ?? {}).map((c) => [c.id, restoreChat(c)]))
      this.state = { ...INITIAL_STATE, chats }
      this.saved = chats
    } catch (e) {
      this.storage.close()
      throw new Error(`Could not load ${DOT_NAME.Dot} chats: ${why(e)}`, { cause: e })
    }
  }

  /* ------------------------------------------------------------------ state */

  saveNow(): void {
    if (this.stopped) return
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = null
    const current = this.state.chats
    if (current === this.saved) return
    try {
      const chats: Record<string, string> = {}
      const dotChats: Record<string, SavedDotChat> = {}
      for (const [id, chat] of Object.entries(current)) {
        if (chat.remote || chat === this.saved[id]) continue
        const saved = savedChat(chat)
        if (id.startsWith(DOT_CHAT_PREFIX) && saved.timeline.length >= LONG_DOT_TIMELINE) dotChats[id] = packDotChat(saved)
        else chats[id] = JSON.stringify(saved)
      }
      const removed = Object.keys(this.saved).filter((id) => !current[id] || current[id]?.remote)
      this.storage.save({ chats, dotChats, removed })
      this.saved = current
    } catch (e) {
      this.o.log?.(`chats could not be saved: ${why(e)}`)
    }
  }

  private scheduleSave(): void {
    if (this.saveTimer || this.stopped) return
    this.saveTimer = setTimeout(() => this.saveNow(), this.o.saveMs ?? 400)
    this.saveTimer.unref?.()
  }

  dispatch(action: Action): void {
    const prev = this.state
    const next = reducer(prev, action)
    if (next === prev) return
    this.state = next
    this.scheduleSave()
    this.o.changed()
    // Before a queued message goes out: a dot whose turn just ended may compact first (it holds the queue).
    this.compactDots(prev)
    this.drainQueues()
  }

  /**
   * A dot's turn ended at half its model's window or more: compact in the background, nothing shown (the window's
   * rule for dots, lib/auto-compact.ts dotCompactDue). Never mid-turn, never after the user's Stop.
   */
  private compactDots(prev: AppState): void {
    const compact = this.o.chats.compact
    if (!compact) return
    for (const c of Object.values(this.state.chats)) {
      const was = prev.chats[c.id]
      if (!was?.running || was.compacting || c.running) continue
      if (c.timeline.at(-1)?.kind === 'stopped' || !dotCompactDue(c)) continue
      this.dispatch({ type: 'chat/compact-start', id: c.id, auto: true, quiet: true })
      void (async () => {
        try {
          await this.ensureEngine(c)
          await compact(c.id)
        } catch (e) {
          this.o.log?.(`quiet compact failed: ${why(e)}`)
          if (this.state.chats[c.id]?.compacting) this.dispatch({ type: 'chat/compact-quiet-failed', id: c.id })
        }
      })()
    }
  }

  chat(id: string): Chat | undefined {
    return this.state.chats[id]
  }

  dotChats(): Chat[] {
    return Object.values(this.state.chats).filter((c) => c.id.startsWith(DOT_CHAT_PREFIX))
  }

  stop(): void {
    if (this.stopped) return
    this.saveNow()
    this.stopped = true
    this.storage.close()
  }

  /* ------------------------------------------------------------------ engine events */

  onEvent(event: EngineEvent): void {
    this.dispatch({ type: 'chat/engine-event', event })
  }

  /** The window's queue rule: when a turn ends, the oldest waiting message goes out by itself (not after Stop). */
  private drainQueues(): void {
    for (const c of Object.values(this.state.chats)) {
      if (c.running) {
        this.autoSending.delete(c.id)
        continue
      }
      const next = c.queue?.[0]
      if (!next || c.queuePaused || this.autoSending.has(c.id) || this.starting.has(c.id)) continue
      this.autoSending.add(c.id)
      // After this dispatch returns (never re-entering it).
      queueMicrotask(() => {
        const chat = this.state.chats[c.id]
        if (!chat || chat.running || chat.queuePaused || chat.queue?.[0]?.id !== next.id) {
          this.autoSending.delete(c.id)
          this.drainQueues()
          return
        }
        this.dispatch({ type: 'queue/remove', id: c.id, itemId: next.id })
        void this.send(c.id, next.text)
      })
    }
  }

  /* ------------------------------------------------------------------ what the user (or a trigger) does */

  /** A brain with this chat's current AI and access (a change restarts it on the same conversation). */
  private async ensureEngine(chat: Chat, call = false): Promise<void> {
    const now = this.state.chats[chat.id] ?? chat
    const dir = now.dir
    if (!dir) throw new Error('This chat has no folder.')
    const { model, effort } = choiceOf(this.state, now)
    const session = resumableSession(now, model)
    const e = now.engine
    const access = call ? 'ask' : now.access
    if (!e || e.brain !== now.brain || e.access !== access || e.model !== model || e.effort !== effort || now.restart) {
      await this.o.chats.start({
        chatId: now.id,
        brain: now.brain,
        projectDir: dir,
        access,
        model,
        effort,
        title: now.title,
        ...(session ? { resumeSessionId: session } : {}),
        ...(now.restart && session ? { resumeAt: now.restart } : {})
      })
      this.dispatch({ type: 'chat/engine-started', id: now.id, brain: now.brain, access, model, effort })
    }
  }

  /** A message: sent now, or queued while the chat works (the window's Enter). */
  say(chatId: string, text: string, opts: SendOpts = {}): void {
    const chat = this.state.chats[chatId]
    if (chat && (chat.running || this.starting.has(chatId))) {
      // A question is waiting: the message is the user's answer (like typing it in the window).
      if (waitingApproval(chat) && !opts.trigger) return void this.steer(chatId, text)
      const id = `q_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
      return this.dispatch({ type: 'queue/add', id: chatId, item: { id, text, at: Date.now() } })
    }
    void this.send(chatId, text, opts)
  }

  queueItem(chatId: string, itemId: string, action: 'send' | 'remove'): void {
    const item = this.state.chats[chatId]?.queue?.find((q) => q.id === itemId)
    if (!item) return
    this.dispatch({ type: 'queue/remove', id: chatId, itemId })
    if (action === 'send') {
      if (this.state.chats[chatId]?.running) void this.steer(chatId, item.text)
      else this.say(chatId, item.text)
    }
  }

  async send(chatId: string, text: string, opts: SendOpts = {}): Promise<void> {
    let chat = this.state.chats[chatId]
    if (!chat && opts.create?.id === chatId) {
      chat = opts.create
      this.dispatch({ type: 'chat/create', chat, quiet: true })
    }
    if (!chat || chat.running || this.starting.has(chatId)) return
    this.starting.add(chatId)
    const opening = { stopped: false }
    this.opening.set(chatId, opening)
    const model = choiceOf(this.state, chat).model
    const recap = handoffNote(chat, chatKey(chat, model), resumableSession(chat, model))
    // Used only when the AI cannot open its earlier conversation (controller.tsx sends the same).
    const context = freshHandoff(chat)
    this.dispatch({ type: 'chat/user-message', id: chatId, text, ...(opts.trigger ? { trigger: opts.trigger } : {}), ...(opts.dotSource ? { dotSource: opts.dotSource } : {}) })
    try {
      const call = !!readDotCall(text)
      await this.ensureEngine(chat, call)
      this.opening.delete(chatId)
      if (opening.stopped) return
      const note = this.state.chats[chatId]?.pendingNote
      if (note) this.dispatch({ type: 'chat/note-sent', id: chatId })
      const said = [recap, note, call ? dotCallEngineText(text) : text].filter(Boolean).join('\n\n')
      await this.o.chats.send(chatId, { text: said, ...(context ? { subscriptionContext: context } : {}) })
    } catch (err) {
      if (!opening.stopped) this.dispatch({ type: 'chat/failed', id: chatId, message: `${brainLabel(chat.brain)} could not answer: ${why(err)}` })
    } finally {
      this.opening.delete(chatId)
      if (opening.stopped) this.onEvent({ type: 'turn-done', chatId, reason: 'cancelled' })
      this.starting.delete(chatId)
      this.drainQueues()
    }
  }

  /** ⌘Enter while it works (and the answer to a waiting card). */
  async steer(chatId: string, text: string): Promise<void> {
    const chat = this.state.chats[chatId]
    if (!chat) return
    if (!chat.running) return this.send(chatId, text)
    const steerId = `steer_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
    const answers = waitingApproval(chat)
    this.dispatch({ type: 'chat/steer-message', id: chatId, steerId, text, ...(answers ? { answers: true as const } : {}) })
    const accepted = await this.o.chats.steer(chatId, steerId, { text }).catch(() => false)
    if (!accepted) {
      this.dispatch({ type: 'chat/steer-failed', id: chatId, steerId })
      return
    }
    this.o.denyOwn?.(chatId)
    await this.o.chats.denyPending(chatId, ANSWERED_BY_MESSAGE).catch((e: unknown) => this.o.log?.(`could not dismiss the answered card: ${why(e)}`))
  }

  /** Allow / Deny on a waiting card. false = no such card waiting. */
  respond(chatId: string, requestId: string, allow: boolean): boolean {
    const chat = this.state.chats[chatId]
    if (!chat?.timeline.some((i) => i.kind === 'approval' && i.id === requestId && i.state === 'waiting')) return false
    if (this.o.respondOwn?.(chatId, requestId, allow)) return true
    void this.o.chats.respond(chatId, requestId, allow).catch((e: unknown) => this.o.log?.(`answer not sent: ${why(e)}`))
    return true
  }

  cancel(chatId: string): void {
    if (!this.state.chats[chatId]?.running) return
    const opening = this.opening.get(chatId)
    if (opening) opening.stopped = true
    else void this.o.chats.cancel(chatId).catch(() => undefined)
  }

  setAccess(chatId: string, access: AccessMode): void {
    this.dispatch({ type: 'chat/set-access', id: chatId, access })
  }

  /** The dot's AI changed (its AI card, or its settings): its chat follows from the next message. */
  followAi(chatId: string, brain: BrainId, model: string): void {
    const chat = this.state.chats[chatId]
    if (!chat || chat.running || !model) return
    if (chat.brain !== brain || choiceOf(this.state, chat).model !== model) this.dispatch({ type: 'chat/set-model', id: chatId, brain, model })
  }

  /** The dot a chat belongs to (dot chats only). */
  static dotOf(chatId: string): string | null {
    return dotIdOfChat(chatId)
  }
}
