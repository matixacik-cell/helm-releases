/**
 * Work together: seeing and typing into a friend's chats.
 *
 * In a workspace two people share, each Helm shows the other's chats of THAT workspace, live, and
 * a message typed into one runs on its owner's Helm. Nothing is stored on any server: the realtime
 * room only relays, and everything about a chat travels sealed between two Helms that each proved
 * they hold that workspace's code (src/main/together/chats/). Whoever has the code is in that
 * workspace, and only that one: every other workspace stays private until it gets its own code.
 *
 * Main owns the keys, the proof, sealing and who may do what. The window owns the chats: it makes
 * the list, the pages and the live updates (features/friend-chat/), and main carries them.
 */
import type { AccessMode, BrainId, FileChange, ToolKind } from './engine'
import type { StepCode } from './step-code'

/** Bumped when the wire format changes. 1 = the three-word check: "needs to update". */
export const CHAT_SHARE_VERSION = 2
/** The one broadcast event every message of this feature travels in. */
export const CHAT_SHARE_EVENT = 'cs'

/* ------------------------------------------------------------------ friends */

/**
 * How things stand with one person in one shared workspace:
 * - `ready`: both Helms proved they hold the workspace's code. Chats are shared.
 * - `connecting`: their proof arrived; the line back is being opened (a second or two).
 * - `outdated`: their Helm is too old to share chats.
 */
export type FriendLinkState = 'ready' | 'connecting' | 'outdated'

export interface FriendLink {
  workspace: string
  /** Their person id (the same one presence uses). */
  id: string
  name: string
  /** In the room right now with a Helm that answers. */
  online: boolean
  state: FriendLinkState
}

/** Someone met in a shared workspace (their name while they are away). */
export interface TrustedFriend {
  id: string
  name: string
  /** When they were last met (ms). */
  at: number
}

/* ------------------------------------------------------------------ what travels (sealed) */

/** One row of a friend's chat list. Titles only: the conversation comes when it is opened. */
export interface SharedChatInfo {
  id: string
  title: string
  running: boolean
  /** Waiting on its owner's OK ("Ask for approval"). */
  waiting?: boolean
  pinned?: boolean
  createdAt: number
  updatedAt: number
}

/** A step of a tools row, as the friend sees it: what the owner's screen shows, nothing more. */
export interface WireStep {
  id: string
  kind: ToolKind
  title: string
  detail?: string
  status: 'running' | 'ok' | 'failed' | 'stopped'
  summary?: string
  tool?: string
  startedAt?: number
  endedAt?: number
  code?: StepCode
}

/** Who typed a message that did not come from the chat's owner. */
export interface MessageAuthor {
  id: string
  name: string
}

/**
 * A timeline item on the wire: the kinds a watcher can use, already cleaned
 * (features/friend-chat/project.ts). Cards that only work on the owner's Mac never travel.
 */
export type WireItem =
  | { kind: 'user'; id: string; text: string; at?: number; attachments?: string[]; skills?: string[]; quotes?: string[]; plan?: boolean; steer?: 'pending' | 'landed'; goalTurn?: { turn: number; limit: number }; from?: MessageAuthor }
  | { kind: 'text'; id: string; text: string; done: boolean }
  | { kind: 'tools'; id: string; steps: WireStep[]; startedAt?: number; endedAt?: number }
  | { kind: 'error'; id: string; message: string; fatal: boolean }
  | { kind: 'stopped'; id: string }
  | { kind: 'marker'; id: string; label: string }
  | { kind: 'worked'; id: string; ms: number }
  | { kind: 'together-note'; id: string; text: string }
  | { kind: 'changes'; id: string; files: FileChange[]; note?: string; undone?: { restored: string[]; skipped: string[] } }
  | { kind: 'goal-reached'; id: string; goal: string; summary: string; turns: number; ms: number }

/** A chat's own facts (not its messages). */
export interface WireHead {
  id: string
  title: string
  brain: BrainId
  access: AccessMode
  model?: string
  running: boolean
  compacting?: boolean
  waiting?: boolean
  createdAt: number
  updatedAt: number
  live?: { files: number; adds: number; dels: number }
  turnTokens?: number
  /** Messages waiting for the running turn to end. */
  queue?: { id: string; text: string; from?: MessageAuthor }[]
}

/** How a running update changes the watcher's copy. `at` and `from` count items of the owner's timeline. */
export type WireOp =
  /** From item `at` on, the timeline is now exactly `items`. */
  | { op: 'splice'; at: number; items: WireItem[] }
  /** More text for the answer being written. */
  | { op: 'text'; id: string; add: string; done?: boolean }
  /** A tools row: from step `from` on, its steps are now `steps`. */
  | { op: 'steps'; id: string; from: number; steps: WireStep[]; endedAt?: number }

/** Why a typed message was not run. */
export type PromptRefusal = 'typing-off' | 'no-chat' | 'busy'

export type FriendMsg =
  /** Friend -> owner: send me your list (asked again until one arrives). */
  | { k: 'ask' }
  /** Owner -> friend: my chats in this workspace, and whether you may type into them. */
  | { k: 'list'; chats: SharedChatInfo[]; canType: boolean }
  /**
   * Watcher -> owner: I opened this chat: send its latest messages, then keep me posted. Sent again
   * every few seconds with `have` = the update this copy is at: an owner that lost track of the
   * watcher, or whose last update never arrived, answers with the newest page; otherwise with nothing.
   */
  | { k: 'open'; chat: string; have?: number }
  /** Watcher -> owner: I left it. */
  | { k: 'close'; chat: string }
  /** Watcher -> owner: the messages before item `before` too. */
  | { k: 'more'; chat: string; before: number }
  /**
   * Owner -> watcher: items [from, from + items.length) of a chat of `total` items. `rev` = the
   * update it is current with. `tail` = the newest page (the answer to `open`).
   */
  | { k: 'page'; chat: string; head: WireHead; from: number; total: number; items: WireItem[]; rev: number; tail: boolean }
  /** Owner -> watcher: what changed since update `rev - 1`. A gap in `rev` = ask again with `open`. */
  | { k: 'delta'; chat: string; rev: number; total: number; head?: WireHead; ops: WireOp[] }
  /** Owner -> watcher: this chat is gone (deleted, archived, or not in the shared workspace any more). */
  | { k: 'gone'; chat: string }
  /** Friend -> owner: run this in your chat. `id` makes a re-send harmless. */
  | { k: 'prompt'; id: string; chat: string; text: string; steer?: boolean }
  /** Owner -> friend: taken, or why not. */
  | { k: 'ack'; id: string; ok: boolean; why?: PromptRefusal }

export const PROMPT_MAX_CHARS = 100_000
/** A page of history is cut at about this many characters of JSON (it is compressed, then sent in frames). */
export const PAGE_CHARS = 120_000
export const PAGE_MAX_ITEMS = 80

/* ------------------------------------------------------------------ window <-> main */

export const FRIEND_CHATS_IPC = {
  /** invoke() -> FriendLink[] */
  links: 'friend-chats:links',
  /** invoke() -> TrustedFriend[] */
  friends: 'friend-chats:friends',
  /** invoke({ workspace, to, msg }) -> SendResult */
  send: 'friend-chats:send',
  /** push: FriendEvent */
  event: 'friend-chats:event'
} as const

export type FriendEvent =
  | { type: 'links'; links: FriendLink[]; friends: TrustedFriend[] }
  /** A message from a checked friend, in the workspace's own room. Main vouches for `from` and `workspace`. */
  | { type: 'msg'; workspace: string; from: string; msg: FriendMsg }

export interface SendResult {
  ok: boolean
  /** 'offline' = not in the room now; 'not-ready' = their Helm has not answered this one yet. */
  why?: 'offline' | 'not-ready' | 'too-big'
}

/** `window.helm.friendChats`. */
export interface FriendChatsApi {
  links(): Promise<FriendLink[]>
  friends(): Promise<TrustedFriend[]>
  send(req: { workspace: string; to: string; msg: FriendMsg }): Promise<SendResult>
  onEvent(listener: (e: FriendEvent) => void): () => void
}

/** The line the brain gets in front of a friend's message, so it knows who is talking. */
export function friendPromptNote(name: string): string {
  return `(Note from Tinihero: this message was typed by ${name}, a friend who works on this project with the user through Tinihero's Work together.)`
}

/* ------------------------------------------------------------------ checking what arrived */

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isStr = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max
const isId = (v: unknown): v is string => isStr(v, 200) && (v as string).length > 0
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/**
 * Is this decoded message one of ours, with sane sizes? Main runs it on everything a friend
 * sends before the window sees it; the window still clips what it draws.
 */
export function isFriendMsg(v: unknown): v is FriendMsg {
  if (!isObj(v) || typeof v.k !== 'string') return false
  switch (v.k) {
    case 'ask':
      return true
    case 'list':
      return typeof v.canType === 'boolean' && Array.isArray(v.chats) && v.chats.length <= 500 && v.chats.every((c) => isObj(c) && isId(c.id) && isStr(c.title, 400) && typeof c.running === 'boolean' && isNum(c.createdAt) && isNum(c.updatedAt))
    case 'open':
      return isId(v.chat) && (v.have === undefined || isNum(v.have))
    case 'close':
    case 'gone':
      return isId(v.chat)
    case 'more':
      return isId(v.chat) && isNum(v.before) && v.before >= 0
    case 'page':
      return isId(v.chat) && isObj(v.head) && isId(v.head.id) && isNum(v.from) && isNum(v.total) && isNum(v.rev) && Array.isArray(v.items) && v.items.length <= 2000 && v.items.every(isWireItem) && typeof v.tail === 'boolean'
    case 'delta':
      return isId(v.chat) && isNum(v.rev) && isNum(v.total) && Array.isArray(v.ops) && v.ops.length <= 200 && v.ops.every(isWireOp) && (v.head === undefined || (isObj(v.head) && isId(v.head.id)))
    case 'prompt':
      return isId(v.id) && isId(v.chat) && isStr(v.text, PROMPT_MAX_CHARS) && (v.text as string).trim().length > 0 && (v.steer === undefined || typeof v.steer === 'boolean')
    case 'ack':
      return isId(v.id) && typeof v.ok === 'boolean'
    default:
      return false
  }
}

const ITEM_KINDS = new Set(['user', 'text', 'tools', 'error', 'stopped', 'marker', 'worked', 'together-note', 'changes', 'goal-reached'])

function isWireItem(v: unknown): v is WireItem {
  if (!isObj(v) || !isId(v.id) || typeof v.kind !== 'string' || !ITEM_KINDS.has(v.kind)) return false
  if (v.kind === 'user' || v.kind === 'text') return typeof v.text === 'string'
  if (v.kind === 'tools') return Array.isArray(v.steps) && v.steps.every(isWireStep)
  if (v.kind === 'changes') return Array.isArray(v.files)
  return true
}

const isWireStep = (v: unknown): v is WireStep => isObj(v) && isId(v.id) && typeof v.title === 'string' && typeof v.kind === 'string' && typeof v.status === 'string'

function isWireOp(v: unknown): v is WireOp {
  if (!isObj(v)) return false
  if (v.op === 'splice') return isNum(v.at) && v.at >= 0 && Array.isArray(v.items) && v.items.every(isWireItem)
  if (v.op === 'text') return isId(v.id) && typeof v.add === 'string'
  if (v.op === 'steps') return isId(v.id) && isNum(v.from) && v.from >= 0 && Array.isArray(v.steps) && v.steps.every(isWireStep)
  return false
}
