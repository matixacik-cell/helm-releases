/**
 * Dots on the user's own always-on computer (the "dots computer": a Linux VM on the user's tailnet).
 *
 * The dot runner (src/runner/) is Helm without a window: the same ChatManager, engines, dots,
 * schedules, watchers and connectors, plus the phone link's server (src/main/phone/server.ts).
 * The user's iPhone pairs with it exactly like with a Mac. Helm on the user's Mac pairs with it too, as an
 * "owner desktop": on top of the phone messages it may subscribe to the dots themselves (the same
 * DotsState the Mac's own dots give the window) and to their chats as whole timeline items, so
 * the Dots screens draw the same thing whichever computer runs them, and call the dots' service
 * (create, setup cards, schedules, memory...) remotely.
 *
 * Everything is started by the Mac or the phone (the VM cannot open a connection to them): one
 * WebSocket per device, `/v1/link`, the same hello + token as the phone.
 *
 * Pure: types and validators only.
 */
import type { DotsPairRequest, DotsPairTarget } from './dots-pairing'
import type { ScreenComputer, ScreenHost, ScreenIn, ScreenOut } from './dot-screen'
import type { EngineEvent } from './engine'
import type { DotsState } from './dots'

/** Settings > Dots: where the user's dots run. */
export type DotsHome = 'mac' | 'remote'

/** A desktop's link may carry bigger frames than a phone's (moving dots sends their chats). */
export const DESKTOP_FRAME_MAX = 32 * 1024 * 1024

/** The dots' service calls a desktop may make (DotService methods + the window's own dot actions). */
export const DOTS_CALLS = ['list', 'create', 'update', 'remove', 'apply', 'setWatch', 'removeWatch', 'notes', 'saveNote', 'groupSay', 'groupAction', 'groupEdit', 'say', 'queueItem', 'setupAnswer', 'respond', 'stop', 'markDone', 'chatMenu', 'runNow'] as const
export type DotsCall = (typeof DOTS_CALLS)[number]

/** One chat item change: replace `del` items at `at` with `items` (whole timeline items). */
export interface MirrorOp {
  at: number
  del: number
  items: unknown[]
}

/** Desktop -> runner (after hello). */
export type DesktopIn =
  /** Send me the dots and their chats, and every change from now on. */
  | { k: 'dots-sub' }
  | { k: 'dots-call'; id: string; method: DotsCall; args: unknown[] }
  /** "Move my dots here": dots, their folders' text files, their chats and schedules (dots-move.ts). */
  | { k: 'dots-import'; id: string; bundle: unknown }
  | { k: 'dots-computer'; id: string; dot: string; operation: string; args: unknown }

/** Runner -> desktop. */
export type DesktopOut =
  | { k: 'dots-state'; state: DotsState }
  /**
   * A dot chat, whole (`items` set: first time, or after a gap) or as ops on the last one sent.
   * `head` = the chat without its timeline. `rev` counts up per chat; a gap = ask again (dots-sub).
   */
  | { k: 'dot-chat'; chat: string; rev: number; head: Record<string, unknown>; items?: unknown[]; ops?: MirrorOp[] }
  | { k: 'dot-chat-gone'; chat: string }
  | { k: 'dots-computer-event'; event: EngineEvent }
  | { k: 'dots-result'; id: string; ok: boolean; result?: unknown; why?: string }

const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max

export function isDesktopIn(m: unknown): m is DesktopIn {
  if (typeof m !== 'object' || m === null) return false
  const o = m as Record<string, unknown>
  switch (o.k) {
    case 'dots-sub':
      return true
    case 'dots-call':
      return str(o.id, 200) && (DOTS_CALLS as readonly string[]).includes(o.method as string) && Array.isArray(o.args) && o.args.length <= 8
    case 'dots-computer':
      return str(o.id, 200) && str(o.dot, 48) && str(o.operation, 32)
    case 'dots-import':
      return str(o.id, 200) && typeof o.bundle === 'object' && o.bundle !== null
    default:
      return false
  }
}

/**
 * The smallest change from `prev` to `next` (items compared as JSON): one splice between the
 * common head and the common tail. A streaming answer changes only its last item.
 */
export function mirrorOps(prev: readonly string[], next: readonly string[]): MirrorOp[] | null {
  let head = 0
  while (head < prev.length && head < next.length && prev[head] === next[head]) head++
  let tail = 0
  while (tail < prev.length - head && tail < next.length - head && prev[prev.length - 1 - tail] === next[next.length - 1 - tail]) tail++
  const del = prev.length - head - tail
  const add = next.slice(head, next.length - tail)
  if (del === 0 && add.length === 0) return null
  return [{ at: head, del, items: add.map((s) => JSON.parse(s) as unknown) }]
}

/** Apply ops to a timeline (the desktop's side of mirrorOps). */
export function applyMirrorOps<T>(items: readonly T[], ops: readonly MirrorOp[]): T[] {
  const out = [...items]
  for (const op of ops) out.splice(op.at, op.del, ...(op.items as T[]))
  return out
}

/* ------------------------------------------------------------------ status */

/** Settings > Dots on the Mac: the link to the dots computer. */
export interface DotsRemoteStatus {
  home: DotsHome
  /** The dots computer's address and port (when one is set). */
  host?: string
  port?: number
  /** Its name, as it said in hello. */
  name?: string
  /** Set up in the app and reached through its own SSH sign-in (no Tailscale, no phone yet). */
  ssh?: boolean
  state: 'off' | 'not-paired' | 'connecting' | 'online' | 'offline'
  request?: DotsPairRequest
  /** Why it is not online, in words. */
  why?: string
}

export const DOTS_REMOTE_IPC = {
  /** invoke() -> DotsRemoteStatus */
  status: 'helm:dots-remote:status',
  /** invoke({ host, port, code }) -> DotsRemoteStatus (pairs, then connects) */
  pair: 'helm:dots-remote:pair',
  /** invoke(home: DotsHome) -> DotsRemoteStatus */
  requestPair: 'helm:dots-remote:request-pair',
  pairTarget: 'helm:dots-remote:pair-target',
  pendingPairs: 'helm:dots-remote:pending-pairs',
  approvePair: 'helm:dots-remote:approve-pair',
  setHome: 'helm:dots-remote:set-home',
  /** invoke(chats: the window's dot chats) -> { moved, skipped }: this Mac's dots to the dots computer */
  move: 'helm:dots-remote:move',
  /** invoke({ method, args }) -> the result: a dot chat's action on the dots computer (say, respond, stop...) */
  call: 'helm:dots-remote:call',
  /** invoke() -> number : how many dots this Mac has (Move shows only with some) */
  localCount: 'helm:dots-remote:local-count',
  /** invoke() -> void: forget the dots computer (its token) */
  forget: 'helm:dots-remote:forget',
  /** push DotsRemoteStatus */
  statusChanged: 'helm:dots-remote:status-changed',
  /** push RemoteChatPush: a dot chat on the dots computer */
  chat: 'helm:dots-remote:chat',
  /** invoke({ dot, control, maxWidth }) -> void: show a dot's computer (shared/dot-screen.ts); one at a time */
  screenOpen: 'helm:dots-remote:screen-open',
  /** send(ScreenIn): the user's mouse and keys while the user is in control */
  screenInput: 'helm:dots-remote:screen-input',
  /** send(): stop showing it */
  screenClose: 'helm:dots-remote:screen-close',
  /** push ScreenOut (what is shown, control ended, closed) */
  screenInfo: 'helm:dots-remote:screen-info',
  /** push Uint8Array: a JPEG picture of the page */
  screenFrame: 'helm:dots-remote:screen-frame',
  /** invoke() -> DotsComputerList: every dot's computer there and its load (the Dots computer page) */
  computers: 'helm:dots-remote:computers',
  /** invoke(dots: string[]) -> void: small live pictures of these dots' screens (the rest stop) */
  thumbsOpen: 'helm:dots-remote:thumbs-open',
  /** send(): stop every small picture */
  thumbsClose: 'helm:dots-remote:thumbs-close',
  /** push DotsThumb */
  thumb: 'helm:dots-remote:thumb'
} as const

/** The Dots computer page's list, with this Mac's own dot ids. */
export interface DotsComputerList {
  host: ScreenHost
  dots: ScreenComputer[]
}

/** A small live picture of one dot's screen, or "asleep" (never woken for a thumbnail). */
export type DotsThumb = { dot: string; jpeg: Uint8Array } | { dot: string; asleep: true } | { dot: string; closed: string }

/** A snapshot, incremental update or removal for the window's copy of a dot chat. */
export type RemoteChatPush =
  | { chat: string; head: Record<string, unknown>; items: unknown[] }
  | { chat: string; head: Record<string, unknown>; ops: MirrorOp[] }
  | { chat: string; gone: true }

export interface DotsRemoteApi {
  status(): Promise<DotsRemoteStatus>
  pair(req: { host: string; port: number; code: string }): Promise<DotsRemoteStatus>
  requestPair(): Promise<DotsRemoteStatus>
  pairTarget(): Promise<DotsPairTarget>
  pendingPairs(): Promise<DotsPairRequest[]>
  approvePair(id: string): Promise<void>
  setHome(home: DotsHome): Promise<DotsRemoteStatus>
  move(chats: unknown[]): Promise<{ moved: number; skipped: number }>
  call(method: DotsCall, args: unknown[]): Promise<unknown>
  localCount(): Promise<number>
  forget(): Promise<void>
  onStatus(listener: (s: DotsRemoteStatus) => void): () => void
  onChat(listener: (c: RemoteChatPush) => void): () => void
  /** A dot's own computer on screen: Watch, or Take control from its "needs you" card. */
  screenOpen(req: { dot: string; control: boolean; maxWidth: number }): Promise<void>
  screenInput(m: ScreenIn): void
  screenClose(): void
  onScreenInfo(listener: (m: ScreenOut) => void): () => void
  onScreenFrame(listener: (jpeg: Uint8Array) => void): () => void
  computers(): Promise<DotsComputerList>
  thumbsOpen(dots: string[]): Promise<void>
  thumbsClose(): void
  onThumb(listener: (t: DotsThumb) => void): () => void
}
