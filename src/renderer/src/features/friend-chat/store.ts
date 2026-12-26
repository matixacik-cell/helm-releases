/**
 * Shared chats in the window: who the friends are in each shared workspace (from main), each
 * friend's chat list, and the one friend's chat that is open. A small module store (like the
 * Together one) so the sidebar, the page and Settings read it without threading props.
 *
 * Nothing of a friend's conversation is saved: only the titles of their last list are kept
 * (localStorage), so their chats can show greyed while they are offline.
 */
import { useSyncExternalStore } from 'react'
import type { FriendEvent, FriendLink, FriendMsg, MessageAuthor, PromptRefusal, SharedChatInfo, TrustedFriend, WireHead } from '@shared/together-chats'
import type { TimelineItem } from '../../types'
import { friendChatsApi } from './api'
import { applyOps, toTimelineItem } from './project'

export interface FriendChatRef {
  workspace: string
  friend: string
  chat: string
}

export interface FriendList {
  chats: SharedChatInfo[]
  canType: boolean
  /** When it arrived (0 = from the saved titles: the friend has not sent one this session). */
  at: number
}

export interface PendingPrompt {
  id: string
  text: string
  steer: boolean
  state: 'sending' | 'failed'
  why?: string
}

export interface FriendView {
  ref: FriendChatRef
  /** loading = asked, nothing yet; live = following it; gone = its owner deleted or archived it. */
  status: 'loading' | 'live' | 'gone'
  head: WireHead | null
  /** Index, in the owner's timeline, of the first item here. */
  from: number
  total: number
  rev: number
  items: TimelineItem[]
  earlier: boolean
  pending: PendingPrompt[]
}

export interface FriendChatsState {
  links: FriendLink[]
  friends: TrustedFriend[]
  /** By `listKey(workspace, friend)`. */
  lists: Record<string, FriendList>
  view: FriendView | null
  /** This Helm's person id. */
  me: string
}

export const listKey = (workspace: string, friend: string): string => `${workspace}\n${friend}`

const CACHE_KEY = 'helm.friend-chats.v1'
const MAX_CACHED = 60

function readCache(): Record<string, FriendList> {
  try {
    const raw = JSON.parse(localStorage.getItem(CACHE_KEY) ?? '{}') as Record<string, { chats?: SharedChatInfo[] }>
    const out: Record<string, FriendList> = {}
    for (const [k, v] of Object.entries(raw)) if (Array.isArray(v?.chats)) out[k] = { chats: v.chats.map((c) => ({ ...c, running: false, waiting: false })), canType: false, at: 0 }
    return out
  } catch {
    return {}
  }
}

function writeCache(lists: Record<string, FriendList>): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(Object.fromEntries(Object.entries(lists).map(([k, v]) => [k, { chats: v.chats.slice(0, MAX_CACHED) }]))))
  } catch {
    // no storage: offline friends just show no chats
  }
}

const EMPTY: FriendChatsState = { links: [], friends: [], lists: {}, view: null, me: '' }
let state: FriendChatsState = EMPTY
const listeners = new Set<() => void>()

function set(patch: Partial<FriendChatsState>): void {
  state = { ...state, ...patch }
  for (const l of [...listeners]) l()
}

export function friendChatsState(): FriendChatsState {
  return state
}

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => void listeners.delete(l)
}

export function useFriendChats(): FriendChatsState {
  return useSyncExternalStore(subscribe, friendChatsState)
}

/** Tests and scenarios: start from this. */
export function resetFriendChats(next: Partial<FriendChatsState> = {}): void {
  for (const t of timers) clearTimeout(t)
  timers.clear()
  asked.clear()
  refreshing = false
  following = false
  state = { ...EMPTY, ...next }
  for (const l of [...listeners]) l()
}

export const linkOf = (s: Pick<FriendChatsState, 'links'>, workspace: string, friend: string): FriendLink | undefined => s.links.find((l) => l.workspace === workspace && l.id === friend)
/** Chats flow with this friend right now. */
export const isLive = (l: FriendLink | undefined): boolean => !!l && l.state === 'ready' && l.online

/* ------------------------------------------------------------------ sending */

const timers = new Set<ReturnType<typeof setTimeout>>()
function later(ms: number, fn: () => void): void {
  const t = setTimeout(() => {
    timers.delete(t)
    fn()
  }, ms)
  timers.add(t)
}

function sendTo(workspace: string, to: string, msg: FriendMsg): Promise<boolean> {
  const api = friendChatsApi()
  if (!api) return Promise.resolve(false)
  return api.send({ workspace, to, msg }).then(
    (r) => r.ok,
    () => false
  )
}

/** What the owner's side of this window does with a friend's request (features/friend-chat/publisher.ts). */
let ownerHandler: ((workspace: string, from: string, msg: FriendMsg) => void) | null = null
let linksHandler: ((links: FriendLink[]) => void) | null = null
export function setOwnerHandlers(onMessage: typeof ownerHandler, onLinks: typeof linksHandler): void {
  ownerHandler = onMessage
  linksHandler = onLinks
}

/* ------------------------------------------------------------------ lists */

/** Friends whose list was asked for and has not come yet: how often. */
const asked = new Map<string, number>()

function askForLists(): void {
  for (const l of state.links) {
    const key = listKey(l.workspace, l.id)
    if (!isLive(l)) {
      asked.delete(key)
      continue
    }
    if ((state.lists[key]?.at ?? 0) > 0 || asked.has(key)) continue
    asked.set(key, 0)
    const ask = () => {
      const n = asked.get(key)
      const link = linkOf(state, l.workspace, l.id)
      if (n === undefined || !isLive(link) || (state.lists[key]?.at ?? 0) > 0) return void asked.delete(key)
      if (n >= 6) return void asked.delete(key)
      asked.set(key, n + 1)
      void sendTo(l.workspace, l.id, { k: 'ask' })
      later(2500, ask)
    }
    ask()
  }
}

const LIST_REFRESH_MS = 60_000
let refreshing = false

/** A list that never arrived (or a change that was lost) is asked for again, once a minute, while the friend is here. */
function refreshLists(): void {
  if (refreshing) return
  refreshing = true
  later(LIST_REFRESH_MS, () => {
    refreshing = false
    const liveLinks = state.links.filter(isLive)
    if (liveLinks.length === 0) return
    for (const l of liveLinks) void sendTo(l.workspace, l.id, { k: 'ask' })
    refreshLists()
  })
}

function setLinks(links: FriendLink[], friends: TrustedFriend[]): void {
  // A friend who left: their list is no longer live (it stays, greyed, from what was last heard).
  const lists = { ...state.lists }
  for (const [key, list] of Object.entries(lists)) {
    const [workspace, friend] = key.split('\n') as [string, string]
    if (list.at > 0 && !isLive(links.find((l) => l.workspace === workspace && l.id === friend))) lists[key] = { ...list, at: 0, chats: list.chats.map((c) => ({ ...c, running: false, waiting: false })) }
  }
  set({ links, friends, lists })
  linksHandler?.(links)
  askForLists()
  if (links.some(isLive)) refreshLists()
  // The friend whose chat is open came back: follow it again.
  const v = state.view
  if (v && v.status !== 'gone' && isLive(linkOf(state, v.ref.workspace, v.ref.friend)) && !following) requestOpen()
  if (v && !isLive(linkOf(state, v.ref.workspace, v.ref.friend))) following = false
}

/* ------------------------------------------------------------------ the open chat */

/** An `open` was sent for the current view and its friend has been reachable since. */
let following = false
let openTries = 0

function requestOpen(): void {
  const v = state.view
  if (!v) return
  following = true
  const ref = v.ref
  const mine = ++openTries
  void sendTo(ref.workspace, ref.friend, { k: 'open', chat: ref.chat })
  // The answer can be lost (the room never promises delivery): ask again while nothing came.
  later(3000, () => {
    const now = state.view
    if (mine !== openTries || !now || now.ref !== ref || now.status !== 'loading' || !isLive(linkOf(state, ref.workspace, ref.friend))) return
    requestOpen()
  })
}

const KEEP_ALIVE_MS = 10_000

/**
 * While a friend's chat is open: say every few seconds which update this copy is at. The room
 * never promises delivery, so the last update of a turn can be lost with nothing after it to
 * show the gap, and the friend's window can forget who watches (a reload): both are healed here.
 */
function keepAlive(ref: FriendChatRef): void {
  later(KEEP_ALIVE_MS, () => {
    const v = state.view
    if (!v || v.ref !== ref) return
    if (v.status === 'live' && isLive(linkOf(state, ref.workspace, ref.friend))) void sendTo(ref.workspace, ref.friend, { k: 'open', chat: ref.chat, have: v.rev })
    keepAlive(ref)
  })
}

const sameRef = (a: FriendChatRef, b: FriendChatRef) => a.workspace === b.workspace && a.friend === b.friend && a.chat === b.chat

export function openFriendChat(ref: FriendChatRef): void {
  const cur = state.view
  if (cur && sameRef(cur.ref, ref) && cur.status !== 'gone') return
  if (cur) void sendTo(cur.ref.workspace, cur.ref.friend, { k: 'close', chat: cur.ref.chat })
  set({ view: { ref, status: 'loading', head: null, from: 0, total: 0, rev: 0, items: [], earlier: false, pending: [] } })
  if (isLive(linkOf(state, ref.workspace, ref.friend))) requestOpen()
  keepAlive(ref)
}

export function closeFriendChat(): void {
  const cur = state.view
  if (!cur) return
  following = false
  void sendTo(cur.ref.workspace, cur.ref.friend, { k: 'close', chat: cur.ref.chat })
  set({ view: null })
}

/** The messages before the ones on screen. */
export function loadEarlier(): void {
  const v = state.view
  if (!v || v.status !== 'live' || v.from <= 0 || v.earlier) return
  const ref = v.ref
  set({ view: { ...v, earlier: true } })
  void sendTo(ref.workspace, ref.friend, { k: 'more', chat: ref.chat, before: v.from })
  later(6000, () => {
    const now = state.view
    if (now && now.ref === ref && now.earlier) set({ view: { ...now, earlier: false } })
  })
}

const REFUSAL: Record<PromptRefusal, (name: string) => string> = {
  'typing-off': (n) => `${n} turned off typing into their chats.`,
  'no-chat': (n) => `${n} no longer has this chat.`,
  busy: (n) => `${n}'s Tinihero could not take it right now.`
}

/** Type into the friend's chat: it runs on their Helm. `steer` = slip it into the running turn. */
export function typeToFriend(text: string, steer: boolean): void {
  const v = state.view
  const body = text.trim()
  if (!v || v.status !== 'live' || !body) return
  const ref = v.ref
  const id = `fp_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
  set({ view: { ...v, pending: [...v.pending, { id, text: body, steer, state: 'sending' }] } })
  const fail = (why: string) => {
    const now = state.view
    if (!now || now.ref !== ref) return
    set({ view: { ...now, pending: now.pending.map((p) => (p.id === id ? { ...p, state: 'failed' as const, why } : p)) } })
  }
  const name = linkOf(state, ref.workspace, ref.friend)?.name ?? 'Your friend'
  let tries = 0
  const go = () => {
    const now = state.view
    if (!now || now.ref !== ref || !now.pending.some((p) => p.id === id && p.state === 'sending')) return
    if (++tries > 3) return fail(`${name}'s Tinihero did not answer. Try again.`)
    void sendTo(ref.workspace, ref.friend, { k: 'prompt', id, chat: ref.chat, text: body, ...(steer ? { steer: true } : {}) }).then((ok) => {
      if (!ok && tries >= 3) fail(`${name} is offline.`)
    })
    // The same id again is harmless: their Helm runs it once.
    later(5000, go)
  }
  go()
}

export function dismissPending(id: string): void {
  const v = state.view
  if (v) set({ view: { ...v, pending: v.pending.filter((p) => p.id !== id) } })
}

function ownerOf(ref: FriendChatRef): MessageAuthor {
  return { id: ref.friend, name: linkOf(state, ref.workspace, ref.friend)?.name ?? state.friends.find((f) => f.id === ref.friend)?.name ?? 'Friend' }
}

function onViewMessage(workspace: string, from: string, msg: Extract<FriendMsg, { k: 'page' | 'delta' | 'gone' | 'ack' }>): void {
  const v = state.view
  if (!v || v.ref.workspace !== workspace || v.ref.friend !== from) return
  if (msg.k === 'ack') {
    if (msg.ok) set({ view: { ...v, pending: v.pending.filter((p) => p.id !== msg.id) } })
    else {
      const name = linkOf(state, workspace, from)?.name ?? 'Your friend'
      set({ view: { ...v, pending: v.pending.map((p) => (p.id === msg.id ? { ...p, state: 'failed' as const, why: (REFUSAL[msg.why ?? 'busy'] ?? REFUSAL.busy)(name) } : p)) } })
    }
    return
  }
  if (msg.chat !== v.ref.chat) return
  if (msg.k === 'gone') return set({ view: { ...v, status: 'gone' } })
  const owner = ownerOf(v.ref)
  if (msg.k === 'page') {
    const items = msg.items.map((w) => toTimelineItem(w, owner, state.me))
    if (msg.tail) return set({ view: { ...v, status: 'live', head: msg.head, from: msg.from, total: msg.total, rev: msg.rev, items, earlier: false } })
    // An earlier page: only when it ends exactly where this copy starts, at the same update.
    if (v.status !== 'live' || msg.rev !== v.rev || msg.from + msg.items.length !== v.from) return set({ view: { ...v, earlier: false } })
    return set({ view: { ...v, from: msg.from, items: [...items, ...v.items], earlier: false } })
  }
  if (v.status !== 'live') return
  // Already have it (an old update arriving after a newer page).
  if (msg.rev <= v.rev) return
  const next = msg.rev === v.rev + 1 ? applyOps({ from: v.from, items: v.items }, msg.ops, msg.total, owner, state.me) : null
  // An update was lost, or it reaches back before what this copy holds: get the chat again.
  if (!next) return requestOpen()
  set({ view: { ...v, items: next.items, total: msg.total, rev: msg.rev, ...(msg.head ? { head: msg.head } : {}) } })
}

/* ------------------------------------------------------------------ main's events */

export function handleFriendEvent(e: FriendEvent): void {
  if (e.type === 'links') return setLinks(e.links, e.friends)
  const { workspace, from, msg } = e
  switch (msg.k) {
    case 'list': {
      const lists = { ...state.lists, [listKey(workspace, from)]: { chats: msg.chats, canType: msg.canType, at: Date.now() } }
      writeCache(lists)
      return set({ lists })
    }
    case 'page':
    case 'delta':
    case 'gone':
    case 'ack':
      return onViewMessage(workspace, from, msg)
    default:
      return ownerHandler?.(workspace, from, msg)
  }
}

/** Start listening to main (once, from the bridge). Returns the stop function. */
export function startFriendChats(me: Promise<string>): () => void {
  const api = friendChatsApi()
  if (!api) return () => undefined
  state = { ...state, lists: { ...readCache(), ...state.lists } }
  void me.then((id) => set({ me: id }), () => undefined)
  const off = api.onEvent(handleFriendEvent)
  void Promise.all([api.links(), api.friends()]).then(([links, friends]) => setLinks(links, friends), () => undefined)
  return () => {
    off()
    for (const t of timers) clearTimeout(t)
    timers.clear()
  }
}
