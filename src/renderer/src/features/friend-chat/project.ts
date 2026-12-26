/**
 * Shared chats, the pure part: what of a chat a friend gets (the owner's side), how a running
 * update is worked out, and how the watcher's copy follows it. No React, no IPC.
 *
 * What travels is what the owner's screen shows, minus everything that only works on the owner's
 * Mac. The timeline already holds only masked data (a secret file's lines never reach the window:
 * shared/step-code.ts), attachments go as file names, pictures and local cards do not go at all.
 */
import { PAGE_CHARS, PAGE_MAX_ITEMS, type MessageAuthor, type SharedChatInfo, type WireHead, type WireItem, type WireOp, type WireStep } from '@shared/together-chats'
import { visibleItems } from '../../lib/chat-window'
import { waitingApproval } from '../../lib/timeline'
import type { Chat, TimelineItem, ToolStep } from '../../types'

const CLIP = 4000
const clip = (s: string | undefined, max = CLIP): string | undefined => (s === undefined ? undefined : s.length > max ? `${s.slice(0, max)}…` : s)
const leaf = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path

/* ------------------------------------------------------------------ the owner's side */

export function chatInfo(chat: Chat): SharedChatInfo {
  return {
    id: chat.id,
    title: chat.title.slice(0, 200),
    running: chat.running,
    ...(waitingApproval(chat) ? { waiting: true } : {}),
    ...(chat.pinned ? { pinned: true } : {}),
    createdAt: chat.createdAt,
    // To the minute: a chat that is writing must not make the whole list travel again with every word.
    updatedAt: Math.floor(chat.updatedAt / 60_000) * 60_000
  }
}

export function headOf(chat: Chat, model?: string): WireHead {
  return {
    id: chat.id,
    title: chat.title.slice(0, 200),
    brain: chat.brain,
    access: chat.access,
    ...(model ? { model } : {}),
    running: chat.running,
    ...(chat.compacting ? { compacting: true } : {}),
    ...(waitingApproval(chat) ? { waiting: true } : {}),
    createdAt: chat.createdAt,
    updatedAt: chat.updatedAt,
    ...(chat.live ? { live: chat.live } : {}),
    ...(chat.turnTokens !== undefined ? { turnTokens: chat.turnTokens } : {}),
    ...(chat.queue?.length ? { queue: chat.queue.slice(0, 20).map((q) => ({ id: q.id, text: q.text.slice(0, 500), ...(q.from ? { from: q.from } : {}) })) } : {})
  }
}

/** One wire object per timeline object, for as long as that object lives (the reducer replaces what changes). */
const items = new WeakMap<object, WireItem | null>()
const steps = new WeakMap<object, WireStep>()

function projectStep(s: ToolStep): WireStep {
  let w = steps.get(s)
  if (!w) {
    const detail = clip(s.detail)
    const summary = clip(s.summary)
    w = {
      id: s.id,
      kind: s.kind,
      title: s.title.slice(0, 300),
      status: s.status,
      ...(detail !== undefined ? { detail } : {}),
      ...(summary !== undefined ? { summary } : {}),
      ...(s.tool ? { tool: s.tool } : {}),
      ...(s.startedAt !== undefined ? { startedAt: s.startedAt } : {}),
      ...(s.endedAt !== undefined ? { endedAt: s.endedAt } : {}),
      ...(s.code ? { code: s.code } : {})
    }
    steps.set(s, w)
  }
  return w
}

function project(item: TimelineItem): WireItem | null {
  switch (item.kind) {
    case 'user':
      return {
        kind: 'user',
        id: item.id,
        text: item.text,
        ...(item.at !== undefined ? { at: item.at } : {}),
        // File names only: the paths are this Mac's, and the files stay here.
        ...(item.attachments?.length ? { attachments: item.attachments.map(leaf) } : {}),
        ...(item.skills?.length ? { skills: item.skills } : {}),
        ...(item.quotes?.length ? { quotes: item.quotes } : {}),
        ...(item.plan ? { plan: true } : {}),
        ...(item.steer ? { steer: item.steer } : {}),
        ...(item.goalTurn ? { goalTurn: item.goalTurn } : {}),
        ...(item.from ? { from: item.from } : {})
      }
    case 'text':
      // `raw` (a goal's hidden verdict) stays here.
      return { kind: 'text', id: item.id, text: item.text, done: item.done }
    case 'tools':
      return { kind: 'tools', id: item.id, steps: item.steps.map(projectStep), ...(item.startedAt !== undefined ? { startedAt: item.startedAt } : {}), ...(item.endedAt !== undefined ? { endedAt: item.endedAt } : {}) }
    case 'plan':
      return { kind: 'text', id: item.id, text: item.text, done: true }
    case 'approval':
      // The card's buttons are the owner's alone; a watcher sees that it waits.
      return item.state === 'waiting' ? { kind: 'marker', id: item.id, label: `Waiting for an OK: ${item.title.slice(0, 200)}` } : null
    case 'changes':
      return { kind: 'changes', id: item.id, files: item.files, ...(item.note ? { note: item.note } : {}), ...(item.undone ? { undone: item.undone } : {}) }
    case 'error':
      return { kind: 'error', id: item.id, message: clip(item.message) ?? '', fatal: item.fatal }
    case 'stopped':
    case 'marker':
    case 'worked':
    case 'together-note':
    case 'goal-reached':
      return item
    // Cards that only mean something on the owner's Mac (screenshots, generated images, proposals, setup, sources).
    default:
      return null
  }
}

export function projectItem(item: TimelineItem): WireItem | null {
  let w = items.get(item)
  if (w === undefined) {
    w = project(item)
    items.set(item, w)
  }
  return w
}

/** What a friend can see of a chat, oldest first. The same objects come back while the chat's items do not change. */
export function projectTimeline(chat: Pick<Chat, 'timeline' | 'hiddenThrough'>): WireItem[] {
  const out: WireItem[] = []
  for (const item of visibleItems(chat)) {
    const w = projectItem(item)
    if (w) out.push(w)
  }
  return out
}

/** Where a page that ends before item `end` starts: back until it is big enough, at least one item. */
export function pageStart(wire: readonly WireItem[], end: number): number {
  let chars = 0
  let i = Math.min(end, wire.length)
  while (i > 0 && end - i < PAGE_MAX_ITEMS) {
    const size = JSON.stringify(wire[i - 1]).length
    if (i < end && chars + size > PAGE_CHARS) break
    chars += size
    i--
  }
  return i
}

/**
 * How `next` differs from what the watchers have. Appended text and new steps travel as just
 * that; anything else as "from item N on, it is now this".
 */
export function diffTimeline(prev: readonly WireItem[], next: readonly WireItem[]): WireOp[] {
  let i = 0
  const n = Math.min(prev.length, next.length)
  while (i < n && prev[i] === next[i]) i++
  if (i === prev.length && i === next.length) return []
  const a = prev[i]
  const b = next[i]
  const ops: WireOp[] = []
  // The item that was being written is the last one the watchers have: send what was added to it.
  if (a && b && a.id === b.id && i === prev.length - 1) {
    if (a.kind === 'text' && b.kind === 'text' && b.text.startsWith(a.text)) {
      ops.push({ op: 'text', id: b.id, add: b.text.slice(a.text.length), ...(b.done !== a.done ? { done: b.done } : {}) })
      i++
    } else if (a.kind === 'tools' && b.kind === 'tools' && a.startedAt === b.startedAt) {
      let j = 0
      const m = Math.min(a.steps.length, b.steps.length)
      while (j < m && a.steps[j] === b.steps[j]) j++
      ops.push({ op: 'steps', id: b.id, from: j, steps: b.steps.slice(j), ...(b.endedAt !== undefined ? { endedAt: b.endedAt } : {}) })
      i++
    }
  }
  if (ops.length === 0 || i < next.length) ops.push({ op: 'splice', at: i, items: next.slice(i) })
  return ops
}

/* ------------------------------------------------------------------ the watcher's side */

/** A wire item as a timeline item this Helm's chat view draws. `owner` = whose chat it is; `me` = this Helm's person id. */
export function toTimelineItem(w: WireItem, owner: MessageAuthor, me: string): TimelineItem {
  if (w.kind === 'user') {
    const { from, ...rest } = w
    // My own messages look like mine; everyone else's say who.
    const author = from ? (from.id === me ? undefined : from) : owner
    return { ...rest, ...(author ? { from: author } : {}) }
  }
  if (w.kind === 'changes') return { kind: 'changes', id: w.id, files: w.files, saved: false, ...(w.note ? { note: w.note } : {}), ...(w.undone ? { undone: w.undone } : {}) }
  return w
}

export interface WatchedTimeline {
  /** Index, in the owner's list, of the first item this Helm has. */
  from: number
  items: TimelineItem[]
}

/** Apply a running update. null = this copy cannot follow it (ask for the chat again). */
export function applyOps(view: WatchedTimeline, ops: readonly WireOp[], total: number, owner: MessageAuthor, me: string): WatchedTimeline | null {
  let items = view.items
  for (const op of ops) {
    if (op.op === 'splice') {
      const at = op.at - view.from
      if (at < 0 || at > items.length) return null
      items = [...items.slice(0, at), ...op.items.map((w) => toTimelineItem(w, owner, me))]
    } else if (op.op === 'text') {
      const i = items.findLastIndex((x) => x.kind === 'text' && x.id === op.id)
      const old = items[i]
      if (!old || old.kind !== 'text') return null
      items = [...items]
      items[i] = { ...old, text: old.text + op.add, ...(op.done !== undefined ? { done: op.done } : {}) }
    } else {
      const i = items.findLastIndex((x) => x.kind === 'tools' && x.id === op.id)
      const old = items[i]
      if (!old || old.kind !== 'tools' || op.from > old.steps.length) return null
      const { endedAt: _open, ...group } = old
      items = [...items]
      items[i] = { ...group, steps: [...old.steps.slice(0, op.from), ...op.steps], ...(op.endedAt !== undefined ? { endedAt: op.endedAt } : {}) }
    }
  }
  return view.from + items.length === total ? { from: view.from, items } : null
}

/** The chat object the chat view draws for a friend's chat. Its id never collides with one of mine. */
export const friendChatId = (friend: string, chat: string): string => `friend:${friend}:${chat}`

/** No project and no folder: nothing in the chat view may reach for this Mac's files on its behalf. */
export function watchedChat(opts: { friend: string; head: WireHead; items: TimelineItem[] }): Chat {
  const h = opts.head
  return {
    id: friendChatId(opts.friend, h.id),
    projectId: null,
    title: h.title,
    brain: h.brain,
    access: h.access,
    ...(h.model ? { model: h.model } : {}),
    timeline: opts.items,
    running: h.running,
    ...(h.compacting ? { compacting: true } : {}),
    needsYou: false,
    ...(h.live ? { live: h.live } : {}),
    ...(h.turnTokens !== undefined ? { turnTokens: h.turnTokens } : {}),
    createdAt: h.createdAt,
    updatedAt: h.updatedAt
  }
}
