/**
 * Helm on the user's iPhone, the window's side (main only carries the messages: src/main/phone/). Sends
 * each connected phone the chat list, a chat's newest page when the phone opens it (older pages
 * when asked), small running updates while it is open, and does what the phone asks: a message
 * (queued or steered while the chat works, exactly like typing it here), Allow / Deny, model and
 * effort, Stop, a turn's diff, the live preview of the chat's site, pictures the AI made, and new chats.
 * The user's dots go too: their list (what each is doing, its schedule, its asks), their chats (opened
 * like any chat, never in the chat list), setup cards and asks answered, memory read and edited.
 *
 * The same paging and running-update rules as shared chats (features/friend-chat/publisher.ts),
 * on the same projection, with real approval cards (./project.ts). No React here.
 */
import type { DotsPairTarget } from '@shared/dots-pairing'
import { DOTS_ENABLED, DOT_NAME } from '@shared/edition'
import { DIFF_MAX, type PhoneChatInfo, type PhoneDotInfo, type PhoneHead, type PhoneImageRef, type PhoneIn, type PhoneItem, type PhoneMe, type PhoneOp, type PhoneOut, type PhoneFolder, type PhoneWorkspace } from '@shared/phone-link'
import type { DotLook, DotNote } from '@shared/dots'
import type { DotMenuAction } from '@shared/dot-menu'
import { PAGE_CHARS, type WireItem } from '@shared/together-chats'
import type { BrainId } from '@shared/engine'
import type { Chat } from '../../types'
import { diffTimeline, pageStart } from '../friend-chat/project'
import { chatPictures, phoneChatInfo, phoneHead, projectPhoneTimeline } from './project'
import { CALL_LEASE_MS, type CallCheckpoint, type StoredCall } from '@shared/dot-call'
import { dotChatId, dotIdOfChat } from '@shared/dots'
import { nextCallTurn } from './calls'

export interface PhoneHost {
  send(device: string, msg: PhoneOut): Promise<boolean>
  /** Every top-level chat that is not archived, newest first. */
  chats(): Chat[]
  workspaceOf(chat: Chat): string
  choiceOf(chat: Chat): { model?: string; effort?: string }
  hasDir(chat: Chat): boolean
  /** Run it like a message typed here (queue or steer while it works). */
  /** `attachments`: saved files' paths (the phone server swapped its refs for them). */
  prompt(chat: Chat, text: string, steer: boolean, attachments?: string[]): void
  /** false = no such card waiting. */
  respond(chat: Chat, request: string, allow: boolean): boolean
  /** null = done; else why not. */
  setModel(chat: Chat, brain: BrainId, model: string): string | null
  setEffort(chat: Chat, effort: string): string | null
  stop(chat: Chat): void
  diff(chat: Chat, turn: string, path?: string): Promise<string | null>
  preview(chat: Chat, device: string): Promise<{ url?: string; why?: string }>
  /** Folders a new chat can start in, most recently used first. */
  workspaces(): PhoneWorkspace[]
  /** A new chat (in that workspace, or none = no folder), started with `text`: its id, or why not. */
  newChat(req: { workspace?: string; brain: BrainId; model: string; effort?: string; text: string; attachments?: string[] }): { chat: string } | { why: string }
  /** main may serve these pictures to the phones. */
  allowImages(refs: PhoneImageRef[]): void
  /** The user's dots, as the phone draws them. */
  dots(): PhoneDotInfo[]
  /** The user (Settings > Profile), shown above the user's dots; none on a dots computer. */
  me?(): PhoneMe | null
  /** The dots' chats (`dot_<id>`): a phone opens them like chats; they are never in its chat list. */
  dotChats(): Chat[]
  /** A dot chat's dot name (its setup cards say it); undefined = not a dot's chat. */
  dotName(chatId: string): string | undefined
  /** Ask for approval / Bypass permissions. null = done; else why not. */
  setAccess(chat: Chat, access: 'ask' | 'full'): string | null
  /** A message to a dot (its chat made on the first one; queued while it works). null = sent; else why not. */
  dotSay(dot: string, text: string, attachments?: string[]): string | null
  callCheckpoint?(dot: string, device: string, checkpoint: CallCheckpoint, at: number): string | null
  sendCallTurn?(chat: Chat, text: string): Promise<void>
  /** The user's new character (and maybe name) for a dot, picked on the phone. null = saved; else why not. */
  dotLook(dot: string, look: DotLook, name?: string): Promise<string | null>
  /** Pin a dot to the top of the Dots home, or unpin it: null when done, else why not. */
  dotPin(dot: string, pinned: boolean): Promise<string | null>
  dotMenu(dot: string, action: DotMenuAction): Promise<string | null>
  /** A new dot from the phone's Create sheet: its id, or why not. */
  newDot(name: string, look: DotLook): Promise<{ dot: string } | { why: string }>
  /** A setup card answered (one of the phone's answers, or the user's own words). null = done; else why not. */
  pick(chat: Chat, item: string, card: number, answer: { option: number } | { text: string }): Promise<string | null>
  /** "Make changes" on an ask: refused, the user's words go to the dot. false = no such ask waiting. */
  change(chat: Chat, request: string, text: string): boolean
  /** The primary Mac can discover the runner for an already-linked iPhone. */
  dotsPairTarget?(): Promise<DotsPairTarget>
  /** A dot's job and notes (null = no such dot). */
  notes(dot: string): Promise<DotNote[] | null>
  /** The user's edit of its job or a note: the notes after, or why not. */
  saveNote(dot: string, file: string, text: string): Promise<{ notes: DotNote[] } | { why: string }>
  /** The desktop's chat menu: Pin / Unpin, Rename, Archive. null = done; else why not. */
  chatMenu(chat: Chat, act: { pin: boolean } | { rename: string } | { archive: true }): string | null
  /** The user's Mac's folders in `path` (`''` = where to start), each marked with its workspace when it is one. */
  folders(path: string): Promise<{ path: string; up?: string; folders: PhoneFolder[] } | { why: string }>
  /** A folder the user browsed to (`~/...`) as a workspace (the one already open on it, if any): its id, or why not. */
  addProject(path: string): Promise<{ workspace: string } | { why: string }>
  /** A new empty project folder in Helm's Projects, as a workspace: its id, or why not. */
  newProject(name: string): Promise<{ workspace: string } | { why: string }>
}

interface Watched {
  watchers: Set<string>
  wire: PhoneItem[]
  rev: number
  head: string
}

const LIST_MAX = 200
const LIST_WAIT_MS = 300
const DELTA_WAIT_MS = 120
// The friend wire's helpers work on the item shapes they know; approval cards ride along as whole items.
const asWire = (items: readonly PhoneItem[]): WireItem[] => items as unknown as WireItem[]

export class PhonePublisher {
  private online = new Set<string>()
  private readonly sentLists = new Map<string, string>()
  private readonly sentDots = new Map<string, string>()
  private readonly watched = new Map<string, Watched>()
  private readonly seen = new Set<string>()
  /** device + request id of a `new` -> the chat it made. */
  private readonly made = new Map<string, string>()
  /** chat + item of pictures main already knows. */
  private readonly allowed = new Set<string>()
  private listTimer: ReturnType<typeof setTimeout> | null = null
  private deltaTimer: ReturnType<typeof setTimeout> | null = null
  private callTimer: ReturnType<typeof setTimeout> | null = null
  private readonly callSending = new Set<string>()
  private flushing = false
  private again = false
  private stopped = false

  constructor(private readonly host: PhoneHost) {
    this.scheduleCalls(0)
  }

  stop(): void {
    this.stopped = true
    if (this.listTimer) clearTimeout(this.listTimer)
    if (this.deltaTimer) clearTimeout(this.deltaTimer)
    if (this.callTimer) clearTimeout(this.callTimer)
  }

  /** Which phones are connected right now (Settings > Phone's status). */
  setOnline(devices: readonly string[]): void {
    const next = new Set(devices)
    for (const d of this.online) {
      if (next.has(d)) continue
      // Gone: a fresh list when it is back, and it stops watching.
      this.sentLists.delete(d)
      this.sentDots.delete(d)
      this.unwatch(d)
    }
    this.online = next
    this.scheduleList(0)
  }

  /** The chats changed (a word of an answer, a new chat, a title). */
  changed(): void {
    this.scheduleList(LIST_WAIT_MS)
    this.scheduleCalls(0)
    if (this.watched.size && !this.deltaTimer) {
      this.deltaTimer = setTimeout(() => {
        this.deltaTimer = null
        void this.flush()
      }, DELTA_WAIT_MS)
    }
  }

  private scheduleCalls(delay: number): void {
    if (!this.host.sendCallTurn || this.stopped) return
    if (this.callTimer) clearTimeout(this.callTimer)
    this.callTimer = setTimeout(() => {
      this.callTimer = null
      this.runCalls()
    }, delay)
  }

  private runCalls(): void {
    const now = Date.now()
    let deadline = Infinity
    for (const chat of this.host.dotChats()) {
      if (chat.remote) continue
      const calls = chat.calls ?? []
      if (!calls.length) continue
      for (const call of calls) {
        if (call.state !== 'live') continue
        const expires = call.updatedAt + CALL_LEASE_MS
        if (expires > now) deadline = Math.min(deadline, expires)
        else this.expireCall(chat, call)
      }
      if (chat.running || this.callSending.has(chat.id) || chat.timeline.some((item) => item.kind === 'approval' && item.state === 'waiting')) continue
      const next = nextCallTurn(chat)
      if (!next) continue
      this.callSending.add(chat.id)
      void this.host.sendCallTurn?.(chat, next).finally(() => {
        this.callSending.delete(chat.id)
        this.scheduleCalls(50)
      })
    }
    if (deadline < Infinity) this.scheduleCalls(Math.max(0, deadline - now))
  }

  private expireCall(chat: Chat, call: StoredCall): void {
    const dot = dotIdOfChat(chat.id)
    if (!dot) return
    this.host.callCheckpoint?.(dot, call.device, {
      call: call.call, revision: call.revision + 1, state: 'dropped', lines: call.lines, partial: call.partial
    }, call.updatedAt)
  }

  /* ------------------------------------------------------------------ the list */

  private scheduleList(ms: number): void {
    if (this.listTimer || this.stopped) return
    this.listTimer = setTimeout(() => {
      this.listTimer = null
      this.sendLists()
    }, ms)
  }

  list(): PhoneChatInfo[] {
    return this.host
      .chats()
      .slice(0, LIST_MAX)
      .map((c) => phoneChatInfo(c, this.host.workspaceOf(c), this.host.choiceOf(c).model))
  }

  private sendLists(): void {
    if (this.online.size === 0) return
    this.sendOnce(this.sentLists, JSON.stringify({ k: 'list', chats: this.list(), workspaces: this.host.workspaces().slice(0, 200) }))
    const me = this.host.me?.()
    const dots: PhoneOut = DOTS_ENABLED
      ? { k: 'dots', dots: this.host.dots(), ...(me ? { me } : {}) }
      : { k: 'dots', dots: [], available: false, ...(me ? { me } : {}) }
    this.sendOnce(this.sentDots, JSON.stringify(dots))
  }

  /** To every phone that has not had exactly this yet. */
  private sendOnce(sent: Map<string, string>, json: string): void {
    for (const d of this.online) {
      if (sent.get(d) === json) continue
      sent.set(d, json)
      void this.host.send(d, JSON.parse(json) as PhoneOut).then((ok) => {
        if (!ok && sent.get(d) === json) sent.delete(d)
      })
    }
  }

  /* ------------------------------------------------------------------ an open chat */

  private chatOf(id: string): Chat | undefined {
    return this.host.chats().find((c) => c.id === id) ?? this.host.dotChats().find((c) => c.id === id)
  }

  private wireOf(chat: Chat): PhoneItem[] {
    return projectPhoneTimeline(chat, this.host.dotName(chat.id))
  }

  private headOf(chat: Chat): PhoneHead {
    return phoneHead(chat, this.host.choiceOf(chat), this.host.hasDir(chat))
  }

  /** Tell main about pictures of a chat a phone has open (once each). */
  private allowPictures(chat: Chat): void {
    const refs: PhoneImageRef[] = []
    for (const p of chatPictures(chat)) {
      const key = `${chat.id}\n${p.item}`
      if (this.allowed.has(key)) continue
      this.allowed.add(key)
      refs.push({ chat: chat.id, item: p.item, path: p.path })
    }
    if (refs.length) this.host.allowImages(refs)
  }

  private async toWatchers(w: Watched, msg: PhoneOut): Promise<void> {
    await Promise.all([...w.watchers].map((d) => this.host.send(d, msg)))
  }

  private async flush(): Promise<void> {
    if (this.flushing) {
      this.again = true
      return
    }
    this.flushing = true
    try {
      do {
        this.again = false
        for (const [id, w] of [...this.watched]) await this.flushChat(id, w)
      } while (this.again && !this.stopped)
    } finally {
      this.flushing = false
    }
  }

  private async flushChat(id: string, w: Watched): Promise<void> {
    const chat = this.chatOf(id)
    if (!chat) {
      this.watched.delete(id)
      await this.toWatchers(w, { k: 'gone', chat: id })
      return
    }
    const next = this.wireOf(chat)
    if (next.some((i) => i.kind === 'image')) this.allowPictures(chat)
    const head = this.headOf(chat)
    const headJson = JSON.stringify(head)
    const ops = diffTimeline(asWire(w.wire), asWire(next)) as PhoneOp[]
    if (ops.length === 0 && headJson === w.head) return
    w.rev++
    w.wire = next
    w.head = headJson
    const big = ops.some((op) => op.op === 'splice' && op.items.length > 1 && JSON.stringify(op.items).length > PAGE_CHARS)
    if (big) {
      const from = pageStart(asWire(next), next.length)
      await this.toWatchers(w, {
        k: 'page',
        chat: id,
        head,
        from,
        total: next.length,
        items: next.slice(from),
        rev: w.rev,
        tail: true
      })
    } else
      await this.toWatchers(w, {
        k: 'delta',
        chat: id,
        rev: w.rev,
        total: next.length,
        ops,
        head
      })
  }

  private unwatch(device: string, except?: string): void {
    for (const [id, w] of this.watched) {
      if (id === except) continue
      w.watchers.delete(device)
      if (!w.watchers.size) this.watched.delete(id)
    }
  }

  private async open(device: string, id: string, have?: number): Promise<void> {
    // Each phone has one open chat. SwiftUI can open the next one before the old view disappears.
    this.unwatch(device, id)
    const chat = this.chatOf(id)
    if (!chat) return void this.host.send(device, { k: 'gone', chat: id })
    let w = this.watched.get(id)
    // The flush updates the snapshot synchronously before sending it. Register this watcher
    // in the same tick, so a close cannot race with a deferred registration.
    if (w) void this.flushChat(id, w)
    else {
      w = {
        watchers: new Set(),
        wire: this.wireOf(chat),
        rev: Date.now(),
        head: JSON.stringify(this.headOf(chat))
      }
      this.watched.set(id, w)
    }
    const known = w.watchers.has(device)
    w.watchers.add(device)
    this.allowPictures(chat)
    if (known && have === w.rev) return
    const start = pageStart(asWire(w.wire), w.wire.length)
    await this.host.send(device, {
      k: 'page',
      chat: id,
      head: JSON.parse(w.head) as PhoneHead,
      from: start,
      total: w.wire.length,
      items: w.wire.slice(start),
      rev: w.rev,
      tail: true
    })
  }

  private async more(device: string, id: string, before: number): Promise<void> {
    const w = this.watched.get(id)
    if (!w || !w.watchers.has(device)) return
    const end = Math.max(0, Math.min(Math.floor(before), w.wire.length))
    const start = pageStart(asWire(w.wire), end)
    await this.host.send(device, {
      k: 'page',
      chat: id,
      head: JSON.parse(w.head) as PhoneHead,
      from: start,
      total: w.wire.length,
      items: w.wire.slice(start, end),
      rev: w.rev,
      tail: false
    })
  }

  /* ------------------------------------------------------------------ what the phone asks for */

  onMessage(device: string, msg: PhoneIn): void {
    if (this.stopped) return
    if (!this.online.has(device)) this.online.add(device)
    switch (msg.k) {
      case 'ask':
        this.sentLists.delete(device)
        this.sentDots.delete(device)
        this.scheduleList(0)
        return
      case 'dots-pair-target':
        return void this.dotsPairTarget(device, msg.id)
      case 'notes':
        if (!DOTS_ENABLED) return
        return void this.notes(device, msg.dot)
      case 'folders':
        return void this.folders(device, msg.path)
      case 'open':
        return void this.open(device, msg.chat, msg.have)
      case 'more':
        return void this.more(device, msg.chat, msg.before)
      case 'close': {
        const w = this.watched.get(msg.chat)
        w?.watchers.delete(device)
        if (w && w.watchers.size === 0) this.watched.delete(msg.chat)
        return
      }
      case 'diff':
        return void this.diff(device, msg)
      case 'preview':
        return void this.preview(device, msg.chat)
      case 'ping':
        return
      default:
        return this.act(device, msg)
    }
  }

  /** The ones answered with `ack`. */
  private act(device: string, msg: Exclude<Extract<PhoneIn, { id: string }>, { k: 'dots-pair-target' }>): void {
    const ack = (ok: boolean, why?: string) =>
      void this.host.send(device, {
        k: 'ack',
        id: msg.id,
        ok,
        ...(why ? { why } : {})
      })
    if (!DOTS_ENABLED && (msg.k.startsWith('dot-') || msg.k === 'note' || msg.k === 'pick' || msg.k === 'change')) {
      return ack(false, `${DOT_NAME.Dots} are unavailable in this edition.`)
    }
    const seen = `${device}\n${msg.id}`
    if (msg.k === 'dot-call') {
      if (!this.host.callCheckpoint) return ack(false, 'Calls are not supported here.')
      const existing = this.chatOf(dotChatId(msg.dot))?.calls?.find((call) => call.call === msg.checkpoint.call)
      if (existing && existing.device !== device) return ack(false, 'This call belongs to another device.')
      const why = this.host.callCheckpoint(msg.dot, device, msg.checkpoint, Date.now())
      return why ? ack(false, why) : ack(true)
    }
    // The ones about a dot rather than a chat (its chat may not exist yet).
    if (msg.k === 'dot-menu') {
      // The actions set a value (or remove), so retries remain safe and receive a real result.
      return void this.host.dotMenu(msg.dot, msg.action).then(
        (why) => {
          if (why) return ack(false, why)
          ack(true)
          this.changed()
        },
        (e: unknown) => ack(false, e instanceof Error ? e.message : String(e))
      )
    }
    if (msg.k === 'dot-look' || msg.k === 'dot-pin') {
      if (this.seen.has(seen)) return ack(true)
      this.seen.add(seen)
      return void (msg.k === 'dot-pin' ? this.host.dotPin(msg.dot, msg.pinned) : this.host.dotLook(msg.dot, msg.look, msg.name)).then(
        (why) => {
          if (why) return ack(false, why)
          ack(true)
          this.changed()
        },
        (e: unknown) => ack(false, e instanceof Error ? e.message : String(e))
      )
    }
    if (msg.k === 'dot-say' || msg.k === 'note') {
      if (this.seen.has(seen)) return ack(true)
      this.seen.add(seen)
      if (msg.k === 'dot-say') {
        const why = this.host.dotSay(msg.dot, msg.text, msg.attachments)
        if (!why) this.changed()
        return why ? ack(false, why) : ack(true)
      }
      return void this.host.saveNote(msg.dot, msg.file, msg.text).then(
        (r) => {
          if ('why' in r) return ack(false, r.why)
          ack(true)
          void this.host.send(device, { k: 'notes', dot: msg.dot, notes: r.notes })
        },
        (e: unknown) => ack(false, e instanceof Error ? e.message : String(e))
      )
    }
    if (msg.k === 'dot-new') {
      // The same request again (the phone did not hear the answer): the dot it made.
      const made = this.made.get(seen)
      if (made) return void this.host.send(device, { k: 'ack', id: msg.id, ok: true, dot: made })
      if (this.seen.has(seen)) return
      this.seen.add(seen)
      return void this.host.newDot(msg.name.trim(), msg.look).then(
        (r) => {
          if ('why' in r) return ack(false, r.why)
          this.made.set(seen, r.dot)
          this.changed()
          void this.host.send(device, { k: 'ack', id: msg.id, ok: true, dot: r.dot })
        },
        (e: unknown) => ack(false, e instanceof Error ? e.message : String(e))
      )
    }
    if (msg.k === 'project-add' || msg.k === 'project-new') {
      // The same request again (the phone did not hear the answer): the workspace it made.
      const made = this.made.get(seen)
      if (made) return void this.host.send(device, { k: 'ack', id: msg.id, ok: true, workspace: made })
      const run = msg.k === 'project-add' ? this.host.addProject(msg.path) : this.host.newProject(msg.name)
      return void run.then(
        (r) => {
          if ('why' in r) return ack(false, r.why)
          this.made.set(seen, r.workspace)
          if (this.made.size > 100) this.made.delete(this.made.keys().next().value as string)
          this.scheduleList(0)
          void this.host.send(device, { k: 'ack', id: msg.id, ok: true, workspace: r.workspace })
        },
        (e: unknown) => ack(false, e instanceof Error ? e.message : String(e))
      )
    }
    if (msg.k === 'new') {
      // The same request again (the phone did not hear the answer): the chat it made.
      const made = this.made.get(seen)
      if (made) return void this.host.send(device, { k: 'ack', id: msg.id, ok: true, chat: made })
      const r = this.host.newChat(msg)
      if ('why' in r) return ack(false, r.why)
      this.made.set(seen, r.chat)
      if (this.made.size > 100) this.made.delete(this.made.keys().next().value as string)
      this.scheduleList(0)
      return void this.host.send(device, { k: 'ack', id: msg.id, ok: true, chat: r.chat })
    }
    const chat = this.chatOf(msg.chat)
    if (!chat) return ack(false, 'no-chat')
    // The same request again (the phone did not hear the answer): it already happened.
    if (this.seen.has(seen)) return ack(true)
    this.seen.add(seen)
    if (this.seen.size > 500) this.seen.delete(this.seen.values().next().value as string)
    switch (msg.k) {
      case 'prompt':
        this.host.prompt(chat, msg.text, msg.steer === true, msg.attachments)
        return ack(true)
      case 'respond':
        return this.host.respond(chat, msg.request, msg.allow) ? ack(true) : ack(false, 'not-waiting')
      case 'model': {
        const why = this.host.setModel(chat, msg.brain, msg.model)
        return why ? ack(false, why) : ack(true)
      }
      case 'effort': {
        const why = this.host.setEffort(chat, msg.effort)
        return why ? ack(false, why) : ack(true)
      }
      case 'stop':
        if (chat.running) this.host.stop(chat)
        return ack(true)
      case 'access': {
        const why = this.host.setAccess(chat, msg.access)
        return why ? ack(false, why) : ack(true)
      }
      case 'change':
        return this.host.change(chat, msg.request, msg.text) ? ack(true) : ack(false, 'not-waiting')
      case 'chat-pin':
      case 'chat-rename':
      case 'chat-archive': {
        const why = this.host.chatMenu(chat, msg.k === 'chat-pin' ? { pin: msg.pinned } : msg.k === 'chat-rename' ? { rename: msg.title.trim() } : { archive: true })
        if (why) return ack(false, why)
        this.scheduleList(0)
        return ack(true)
      }
      case 'pick':
        return void this.host.pick(chat, msg.item, msg.card, msg.option !== undefined ? { option: msg.option } : { text: msg.text ?? '' }).then(
          (why) => (why ? ack(false, why) : ack(true)),
          (e: unknown) => ack(false, e instanceof Error ? e.message : String(e))
        )
    }
  }

  private async folders(device: string, path: string): Promise<void> {
    const r = await this.host.folders(path).catch((e: unknown) => ({ why: e instanceof Error ? e.message : String(e) }))
    await this.host.send(device, 'why' in r ? { k: 'folders', path, folders: [], why: r.why } : { k: 'folders', ...r })
  }

  private async dotsPairTarget(device: string, id: string): Promise<void> {
    try {
      if (!DOTS_ENABLED) throw new Error(`${DOT_NAME.Dots} are unavailable in this edition.`)
      const target = await this.host.dotsPairTarget?.()
      if (!target) throw new Error('Open the updated Tinihero app on your Mac.')
      await this.host.send(device, { k: 'ack', id, ok: true, target })
    } catch (e) {
      const why = e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : `Could not find the ${DOT_NAME.Dots} computer.`
      await this.host.send(device, { k: 'ack', id, ok: false, why })
    }
  }

  private async notes(device: string, dot: string): Promise<void> {
    const notes = await this.host.notes(dot).catch(() => null)
    if (notes) await this.host.send(device, { k: 'notes', dot, notes })
  }

  private async diff(device: string, msg: Extract<PhoneIn, { k: 'diff' }>): Promise<void> {
    const chat = this.chatOf(msg.chat)
    const text = chat ? await this.host.diff(chat, msg.turn, msg.path).catch(() => null) : null
    const cut = (text?.length ?? 0) > DIFF_MAX
    await this.host.send(device, {
      k: 'diff',
      chat: msg.chat,
      turn: msg.turn,
      ...(msg.path ? { path: msg.path } : {}),
      text: (text ?? '').slice(0, DIFF_MAX),
      ...(cut ? { cut: true } : {})
    })
  }

  private async preview(device: string, id: string): Promise<void> {
    const chat = this.chatOf(id)
    const r = chat
      ? await this.host.preview(chat, device).catch((e: unknown) => ({
          why: e instanceof Error ? e.message : String(e)
        }))
      : { why: 'This chat is gone.' }
    await this.host.send(device, { k: 'preview', chat: id, ...r })
  }
}
