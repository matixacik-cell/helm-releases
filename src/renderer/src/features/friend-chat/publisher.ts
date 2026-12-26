/**
 * Shared chats, the owner's side in the window: sends friends the list of this person's chats in
 * each shared workspace, a chat's messages when a friend opens it (the newest page first, older
 * ones when asked), small running updates while they watch, and takes what they type.
 *
 * Only chats of the workspace the request came in through are ever touched: main vouches for
 * the workspace and the friend, and every request names a chat that must be in that workspace.
 * No React here: the bridge gives it the app's state and the sealed line.
 */
import { PAGE_CHARS, type FriendLink, type FriendMsg, type MessageAuthor, type SendResult, type WireItem } from '@shared/together-chats'
import type { Chat } from '../../types'
import { chatInfo, diffTimeline, headOf, pageStart, projectTimeline } from './project'

export interface PublisherHost {
  send(workspace: string, to: string, msg: FriendMsg): Promise<SendResult>
  /** This person's chats in a shared workspace (top level, not archived), in sidebar order. */
  chatsIn(workspace: string): Chat[]
  /** Settings > Together > "Let friends type into my chats". */
  canType(): boolean
  modelOf(chat: Chat): string | undefined
  /** A friend typed into this chat: run it like a message of the owner's (queue or steer while it works). */
  prompt(chat: Chat, text: string, steer: boolean, from: MessageAuthor): void
}

interface Watched {
  workspace: string
  watchers: Set<string>
  /** What the watchers have. */
  wire: WireItem[]
  rev: number
  head: string
}

const LIST_MAX = 200
const LIST_WAIT_MS = 400
const DELTA_WAIT_MS = 180
const key = (workspace: string, friend: string) => `${workspace}\n${friend}`

export class Publisher {
  private links: FriendLink[] = []
  private readonly sentLists = new Map<string, string>()
  private readonly watched = new Map<string, Watched>()
  private readonly seenPrompts = new Set<string>()
  private listTimer: ReturnType<typeof setTimeout> | null = null
  private deltaTimer: ReturnType<typeof setTimeout> | null = null
  private flushing = false
  private again = false
  private stopped = false

  constructor(private readonly host: PublisherHost) {}

  stop(): void {
    this.stopped = true
    if (this.listTimer) clearTimeout(this.listTimer)
    if (this.deltaTimer) clearTimeout(this.deltaTimer)
  }

  private live(workspace: string, friend: string): boolean {
    return this.links.some((l) => l.workspace === workspace && l.id === friend && l.state === 'ready' && l.online)
  }

  private nameOf(workspace: string, friend: string): string {
    return this.links.find((l) => l.workspace === workspace && l.id === friend)?.name ?? 'A friend'
  }

  setLinks(links: FriendLink[]): void {
    this.links = links
    // Whoever left gets a fresh list when they are back, and stops watching.
    for (const k of [...this.sentLists.keys()]) {
      const [workspace, friend] = k.split('\n') as [string, string]
      if (!this.live(workspace, friend)) this.sentLists.delete(k)
    }
    for (const [id, w] of this.watched) {
      for (const f of [...w.watchers]) if (!this.live(w.workspace, f)) w.watchers.delete(f)
      if (w.watchers.size === 0) this.watched.delete(id)
    }
    this.scheduleLists(0)
  }

  /** The chats, or the typing switch, changed. */
  changed(): void {
    this.scheduleLists(LIST_WAIT_MS)
    if (this.watched.size && !this.deltaTimer) {
      this.deltaTimer = setTimeout(() => {
        this.deltaTimer = null
        void this.flush()
      }, DELTA_WAIT_MS)
    }
  }

  /* ------------------------------------------------------------------ lists */

  private scheduleLists(ms: number): void {
    if (this.listTimer || this.stopped) return
    this.listTimer = setTimeout(() => {
      this.listTimer = null
      this.sendLists()
    }, ms)
  }

  private sendLists(): void {
    const canType = this.host.canType()
    const byWorkspace = new Map<string, string>()
    for (const l of this.links) {
      if (l.state !== 'ready' || !l.online) continue
      let json = byWorkspace.get(l.workspace)
      if (json === undefined) {
        json = JSON.stringify({ k: 'list', chats: this.host.chatsIn(l.workspace).slice(0, LIST_MAX).map(chatInfo), canType })
        byWorkspace.set(l.workspace, json)
      }
      const k = key(l.workspace, l.id)
      if (this.sentLists.get(k) === json) continue
      this.sentLists.set(k, json)
      const sent = json
      void this.host.send(l.workspace, l.id, JSON.parse(json) as FriendMsg).then((r) => {
        // Not delivered: the next change (or their next ask) sends it again.
        if (!r.ok && this.sentLists.get(k) === sent) this.sentLists.delete(k)
      })
    }
  }

  /* ------------------------------------------------------------------ watched chats */

  /** The chat, when it is one of this workspace's chats. */
  private chatOf(workspace: string, id: string): Chat | undefined {
    return this.host.chatsIn(workspace).find((c) => c.id === id)
  }

  private async toWatchers(w: Watched, msg: FriendMsg): Promise<void> {
    await Promise.all([...w.watchers].map((f) => this.host.send(w.workspace, f, msg)))
  }

  /** Send every watched chat's news. One run at a time; a change meanwhile runs it once more. */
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
    const chat = this.chatOf(w.workspace, id)
    if (!chat) {
      this.watched.delete(id)
      await this.toWatchers(w, { k: 'gone', chat: id })
      return
    }
    const next = projectTimeline(chat)
    const head = headOf(chat, this.host.modelOf(chat))
    const headJson = JSON.stringify(head)
    const ops = diffTimeline(w.wire, next)
    if (ops.length === 0 && headJson === w.head) return
    w.rev++
    w.wire = next
    w.head = headJson
    // A change too big for an update (a long history coming back at once): the newest page again.
    const big = ops.some((op) => op.op === 'splice' && op.items.length > 1 && JSON.stringify(op.items).length > PAGE_CHARS)
    if (big) {
      const from = pageStart(next, next.length)
      await this.toWatchers(w, { k: 'page', chat: id, head, from, total: next.length, items: next.slice(from), rev: w.rev, tail: true })
    } else await this.toWatchers(w, { k: 'delta', chat: id, rev: w.rev, total: next.length, ops, head })
  }

  /* ------------------------------------------------------------------ what a friend asks for */

  /** A message from a checked friend, in `workspace`'s own room (main vouches for both). */
  onMessage(workspace: string, from: string, msg: FriendMsg): void {
    if (this.stopped || !this.live(workspace, from)) return
    if (msg.k === 'ask') {
      this.sentLists.delete(key(workspace, from))
      this.scheduleLists(0)
    } else if (msg.k === 'open') void this.open(workspace, from, msg.chat, msg.have)
    else if (msg.k === 'more') void this.more(workspace, from, msg.chat, msg.before)
    else if (msg.k === 'close') {
      const w = this.watched.get(msg.chat)
      w?.watchers.delete(from)
      if (w && w.watchers.size === 0) this.watched.delete(msg.chat)
    } else if (msg.k === 'prompt') this.prompt(workspace, from, msg)
  }

  /** `have` = the update the watcher says it is at (its keep-alive): nothing to send when that is still true. */
  private async open(workspace: string, from: string, id: string, have?: number): Promise<void> {
    const chat = this.chatOf(workspace, id)
    if (!chat) return void this.host.send(workspace, from, { k: 'gone', chat: id })
    let w = this.watched.get(id)
    if (w && w.workspace === workspace) {
      // Others watch it already: bring them up to date first, so one `rev` is true for everyone.
      await this.flushChat(id, w)
      w = this.watched.get(id)
    }
    if (!w || w.workspace !== workspace) {
      // Never 1 again after a restart of this window: a watcher's old number must not look current.
      w = { workspace, watchers: new Set(), wire: projectTimeline(chat), rev: Date.now(), head: JSON.stringify(headOf(chat, this.host.modelOf(chat))) }
      this.watched.set(id, w)
    }
    const known = w.watchers.has(from)
    w.watchers.add(from)
    if (known && have === w.rev) return
    const start = pageStart(w.wire, w.wire.length)
    await this.host.send(workspace, from, { k: 'page', chat: id, head: JSON.parse(w.head) as ReturnType<typeof headOf>, from: start, total: w.wire.length, items: w.wire.slice(start), rev: w.rev, tail: true })
  }

  private async more(workspace: string, from: string, id: string, before: number): Promise<void> {
    const w = this.watched.get(id)
    if (!w || w.workspace !== workspace || !w.watchers.has(from)) return
    const end = Math.max(0, Math.min(Math.floor(before), w.wire.length))
    const start = pageStart(w.wire, end)
    await this.host.send(workspace, from, { k: 'page', chat: id, head: JSON.parse(w.head) as ReturnType<typeof headOf>, from: start, total: w.wire.length, items: w.wire.slice(start, end), rev: w.rev, tail: false })
  }

  private prompt(workspace: string, from: string, msg: Extract<FriendMsg, { k: 'prompt' }>): void {
    const ack = (ok: boolean, why?: 'typing-off' | 'no-chat') => void this.host.send(workspace, from, { k: 'ack', id: msg.id, ok, ...(why ? { why } : {}) })
    // Main refuses these before the window hears of them; this is the same rule, once more.
    if (!this.host.canType()) return ack(false, 'typing-off')
    const chat = this.chatOf(workspace, msg.chat)
    if (!chat) return ack(false, 'no-chat')
    const seen = `${from}\n${msg.id}`
    // The same message again (their Helm did not hear the answer): it already ran.
    if (this.seenPrompts.has(seen)) return ack(true)
    this.seenPrompts.add(seen)
    if (this.seenPrompts.size > 500) this.seenPrompts.delete(this.seenPrompts.values().next().value as string)
    this.host.prompt(chat, msg.text, msg.steer === true, { id: from, name: this.nameOf(workspace, from) })
    ack(true)
  }
}
