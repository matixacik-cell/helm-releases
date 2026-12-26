/**
 * Helm on the user's iPhone ("Reach this Mac from my phone", Settings > Phone). The contract between
 * main (the server, src/main/phone/), the window (the publisher, features/phone/) and the
 * iPhone app.
 *
 * The Mac listens ONLY on its Tailscale address (WireGuard: the traffic is encrypted between the user's
 * own devices), only while the setting is on. A phone pairs once with a 6-digit code shown on
 * the Mac (a QR holds the address, port and code) and gets its own token; the Mac keeps only the
 * token's hash, and Remove ends that phone's access at once.
 *
 * One WebSocket per phone (`/v1/link`), JSON text frames. The first message must be `hello` with
 * the token. The chat messages reuse Work together's shared-chat wire (`together-chats.ts`:
 * list / open / page / delta / more / close / prompt / ack, the same timeline projection and
 * running updates), plus what only the owner may do: approvals, model and effort, Stop, a turn's
 * diff, the live preview of the chat's site, pictures the AI made and new chats. And the user's dots
 * (shared/dots.ts): the list with what each is doing, its chat (`dot_<id>`, opened like any chat),
 * its setup cards answered from the phone, its asks (Send it / Make changes / Don't send), its
 * memory read and edited, and how a chat asks first (Ask for approval / Bypass permissions).
 *
 * Pictures travel over HTTP, never as a path: `GET /v1/image?chat=&item=` with the phone's token
 * as `Authorization: Bearer`, for pictures of chats the phone has open (the window tells main
 * which item is which file). The live preview goes through Helm too (src/main/phone/preview-proxy.ts).
 */
import type { DotsPairTarget } from './dots-pairing'
import type { BrainId } from './engine'
import { isCallCheckpoint, type CallCheckpoint, type PhoneCall } from './dot-call'
import type { DotLook, DotNote } from './dots'
import { isDotMenuAction, type DotMenuAction, type DotReaction } from './dot-menu'
import type { WireHead, WireItem, WireOp } from './together-chats'

export const PHONE_LINK_VERSION = 1
/** The port it tries first (the next few when that one is taken; the one it got is kept). */
export const PHONE_DEFAULT_PORT = 47861
/** A pairing code lives this long, once. */
export const PAIR_CODE_MS = 10 * 60_000
/** Wrong codes before the code on screen stops working (a new one must be shown). */
export const PAIR_MAX_TRIES = 5
export const PROMPT_MAX = 100_000
/** A dot's job or note the user edits on the phone, at most. */
export const NOTE_MAX = 60_000
/** The biggest frame a phone may send. */
export const PHONE_FRAME_MAX = 256 * 1024
/** A turn's diff, at most (the rest is cut with a note). */
export const DIFF_MAX = 200_000
/** A picture the AI made, served to the phone (bigger ones are not sent). */
export const PHONE_IMAGE_MAX = 30 * 1024 * 1024
export const PHONE_IMAGE_PATH = '/v1/image'
/** Picture files the phone may get. */
export const PHONE_IMAGE_TYPES: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  heic: 'image/heic'
}
/**
 * A photo or file from the phone for the user's next message: `POST /v1/upload?type=<ext>` with the
 * phone's token and the bytes as the body -> `{ ok: true, ref }`. The message then names `ref` in
 * `attachments`; the server swaps each ref (only ones this phone uploaded) for the saved file's path,
 * so a phone never names a path on the Mac.
 */
export const PHONE_UPLOAD_PATH = '/v1/upload'
export const PHONE_UPLOAD_MAX = 25 * 1024 * 1024
export const PHONE_UPLOAD_TYPES: Readonly<Record<string, string>> = { ...PHONE_IMAGE_TYPES, pdf: 'application/pdf' }
/** At most this many attachments on one message. */
export const PHONE_ATTACH_MAX = 6
export type PhoneUploadAnswer = { ok: true; ref: string } | { ok: false; why: string }

/** A folder the user can start a new chat in from the phone (most recently used first). */
export interface PhoneWorkspace {
  id: string
  name: string
}

/**
 * A folder on the user's Mac the phone can browse to make a project of: always under the user's home, never a
 * hidden one, written `~/...` (never the Mac's full path). `project` = it already is that workspace.
 */
export interface PhoneFolder {
  name: string
  path: string
  git: boolean
  project?: string
}
/** Where `folders` starts: the user's common folders that exist, and Helm's own Projects folder. */
export const PHONE_FOLDERS_ROOT = ''

/** What a phone sees in the chat list. */
export interface PhoneChatInfo {
  id: string
  title: string
  /** The workspace's name, or "" for a chat without a folder. */
  workspace: string
  brain: BrainId
  model?: string
  running: boolean
  /** An approval card waits for the user's OK. */
  waiting?: boolean
  /** Finished while the user was elsewhere. */
  unread?: boolean
  pinned?: boolean
  createdAt: number
  /** To the minute (a writing chat must not resend the list with every word). */
  updatedAt: number
}

/** The owner's own card: the phone can answer it. */
export interface PhoneApprovalItem {
  kind: 'approval'
  id: string
  title: string
  detail?: string
  heading?: string
  allowLabel?: string
  toolKind: string
  state: 'waiting' | 'allowed' | 'denied'
  /** A dot needs the user in its computer: Take control (shared/dot-screen.ts); Done = allowed, Cancel = denied. */
  takeover?: boolean
}
/** A picture the AI made (its bytes come from GET /v1/image). */
export interface PhoneImageItem {
  kind: 'image'
  id: string
  /** The file's name, for saving. */
  name: string
}
/** One of a dot's setup cards as the phone draws it: one question with lettered answers (features/dots/choices.ts). */
export interface PhoneSetupCard {
  title: string
  preview?: string
  /** The lettered answers (the Mac's "Choose another AI" stays on the Mac). */
  options: string[]
  /** "Something else": the user may write the user's own answer. */
  other: boolean
  /** "Choose all that apply": several answers go as one, joined (`pick` with `text`). */
  multi?: boolean
  /** Answered: the folded line ("Job saved · Answers client emails"). */
  answered?: string
  /** Answered: what the user picked (one of `options`, or the user's own words), for the folded card. */
  pick?: string
}
/** A dot's setup cards (its AI's propose_setup), the open one first to answer. */
export interface PhoneSetupItem {
  kind: 'setup'
  id: string
  cards: PhoneSetupCard[]
  /** The card waiting for the user; -1 = all answered. */
  current: number
}
export type PhoneItem = WireItem | PhoneApprovalItem | PhoneImageItem | PhoneSetupItem

/* ------------------------------------------------------------------ dots */

/** Something that starts a dot on its own: a schedule, or a watcher code runs. */
export interface PhoneDotTrigger {
  id: string
  /** schedule | site | github | email */
  kind: string
  title: string
  when: string
  detail?: string
  on: boolean
  next?: number
  last?: number
  every?: number
}
/** One run a schedule or watcher started, and what came of it. */
export interface PhoneDotRun {
  id: string
  at: number
  kind: string
  trigger: string
  result: string
  ok: boolean
}
/** Something only the user may OK (an approval card of its chat): sending, posting or spending. */
export interface PhoneDotAsk {
  /** The approval card's id. */
  id: string
  kind: 'email' | 'message' | 'post' | 'spend' | 'other'
  title: string
  detail: string
  at: number
  state: 'waiting' | 'allowed' | 'denied'
}
/** A dot as the phone shows it (the desktop's features/dots/real.ts, as data). */
export interface PhoneDotInfo {
  id: string
  name: string
  look: DotLook
  role: string
  status: 'working' | 'waiting' | 'idle' | 'setup'
  doing: string
  /** Its AI, as the model menu names it. */
  model: string
  /** Its chat (`dot_<id>`); it may not exist before its first turn. */
  chat: string
  setupDone: boolean
  primary?: true
  initiative?: import('./dot-initiative').InitiativeView[]
  /** Pinned: big at the top of the Dots home (the Mac's pin; the phone can change it). */
  pinned?: boolean
  group?: string
  hidden?: boolean
  unread?: boolean
  apps: string[]
  triggers: PhoneDotTrigger[]
  runs: PhoneDotRun[]
  asks: PhoneDotAsk[]
  /** The newest thing in its chat, for the list (a question waiting for the user says so). */
  last?: { text: string; at: number; question?: boolean }
  /** It has its own computer (dots on the dots computer): Watch it (shared/dot-screen.ts). */
  computer?: boolean
  /** It waits for the user in its computer: the card's id and what it needs ("Log in to Gmail"). */
  handoff?: { id: string; title: string }
  callFollowup?: { id: string; text: string; at: number }
}

/** The user on the Mac (Settings > Profile): the user's name and character, at the top of the phone's dots. */
export interface PhoneMe {
  name: string
  look: DotLook
}

/** A turn that is running now: the same live line as the desktop chat (components/Thinking.tsx). */
export interface PhoneTurn {
  /** workingWord(seed, elapsed) gives the same funny word on both screens. */
  seed: string
  startedAt: number
  /** What Helm is doing now ("Reading Header.tsx"). */
  doing: string
  steps: number
  /** An "Ask for approval" card is waiting. */
  waiting?: boolean
}

export interface PhoneHead extends WireHead {
  effort?: string
  /** A folder the chat works in: Preview can start its site. */
  hasDir?: boolean
  turn?: PhoneTurn
  calls?: PhoneCall[]
  reactions?: Record<string, DotReaction>
}

export type PhoneOp = Exclude<WireOp, { op: 'splice' }> | { op: 'splice'; at: number; items: PhoneItem[] }

/** Mac -> phone. */
export type PhoneOut =
  | { k: 'hello'; v: number; mac: string; device: string; calls?: boolean }
  | { k: 'list'; chats: PhoneChatInfo[]; workspaces?: PhoneWorkspace[] }
  | {
      k: 'page'
      chat: string
      head: PhoneHead
      from: number
      total: number
      items: PhoneItem[]
      rev: number
      tail: boolean
    }
  | {
      k: 'delta'
      chat: string
      rev: number
      total: number
      ops: PhoneOp[]
      head?: PhoneHead
    }
  | { k: 'gone'; chat: string }
  /** `chat` = the chat a `new` made. */
  | { k: 'ack'; id: string; ok: boolean; why?: string; chat?: string; workspace?: string; dot?: string; target?: DotsPairTarget }
  | {
      k: 'diff'
      chat: string
      turn: string
      path?: string
      text: string
      cut?: boolean
    }
  | { k: 'preview'; chat: string; url?: string; why?: string }
  | { k: 'dots'; dots: PhoneDotInfo[]; me?: PhoneMe; available?: false }
  /** A dot's job and notes (asked with `notes`, sent again after a `note` save). */
  | { k: 'notes'; dot: string; notes: DotNote[] }
  /** The folders in `path` (`''` = where to start), `up` = the folder above (none at the start). */
  | { k: 'folders'; path: string; up?: string; folders: PhoneFolder[]; why?: string }
  | { k: 'pong' }

/** Phone -> Mac (after `hello`). `id` on the ones the Mac answers with `ack`. */
export type PhoneIn =
  | { k: 'ask' }
  | { k: 'open'; chat: string; have?: number }
  | { k: 'more'; chat: string; before: number }
  | { k: 'close'; chat: string }
  | { k: 'prompt'; id: string; chat: string; text: string; steer?: boolean; attachments?: string[] }
  | { k: 'respond'; id: string; chat: string; request: string; allow: boolean }
  | { k: 'model'; id: string; chat: string; brain: BrainId; model: string }
  | { k: 'effort'; id: string; chat: string; effort: string }
  | { k: 'stop'; id: string; chat: string }
  | { k: 'diff'; chat: string; turn: string; path?: string }
  | { k: 'preview'; chat: string }
  /** A new chat on the Mac: in a workspace (none = no folder), on this model, starting with `text`. */
  | { k: 'new'; id: string; workspace?: string; brain: BrainId; model: string; effort?: string; text: string; attachments?: string[] }
  /** How the chat asks first (the hand in the message bar). */
  | { k: 'access'; id: string; chat: string; access: 'ask' | 'full' }
  /** A message to a dot (its chat is made on its first one; queued while it works). */
  | { k: 'dot-say'; id: string; dot: string; text: string; attachments?: string[] }
  | { k: 'dot-call'; id: string; dot: string; checkpoint: CallCheckpoint }
  /** The user's new character for a dot (its Characters picker): its look with what it wears, and maybe a new name. */
  | { k: 'dot-look'; id: string; dot: string; look: DotLook; name?: string }
  /** Pin a dot to the top of the Dots home, or unpin it (the Mac keeps it, so both show the same). */
  | { k: 'dot-pin'; id: string; dot: string; pinned: boolean }
  | { k: 'dot-menu'; id: string; dot: string; action: DotMenuAction }
  /** A setup card answered: one of its lettered answers, or the user's own words (`text`). */
  | { k: 'pick'; id: string; chat: string; item: string; card: number; option?: number; text?: string }
  /** "Make changes" on an ask: it is refused and the user's words go to the dot. */
  | { k: 'change'; id: string; chat: string; request: string; text: string }
  | { k: 'dots-pair-target'; id: string }
  | { k: 'notes'; dot: string }
  /** The user's edit of a dot's job or one of its notes. */
  | { k: 'note'; id: string; dot: string; file: string; text: string }
  /** The desktop's chat menu: Pin / Unpin, Rename, Archive. */
  | { k: 'chat-pin'; id: string; chat: string; pinned: boolean }
  | { k: 'chat-rename'; id: string; chat: string; title: string }
  | { k: 'chat-archive'; id: string; chat: string }
  /** Browse the user's Mac's folders (answered with `folders`). */
  | { k: 'folders'; path: string }
  /** Make a project of a folder the user browsed to (`~/...`); the ack's `workspace` is its id. */
  | { k: 'project-add'; id: string; path: string }
  /** A new, empty project folder in Helm's Projects folder (git-initialised); the ack's `workspace` is its id. */
  | { k: 'project-new'; id: string; name: string }
  /** A new dot (the phone's Create sheet): made like the Mac's New dot sheet, its interview starts. Ack carries `dot`. */
  | { k: 'dot-new'; id: string; name: string; look: DotLook }
  | { k: 'ping' }

export interface PhoneHello {
  k: 'hello'
  token: string
  v: number
  /** The phone's own name ("Morgan's iPhone"), shown in Settings. */
  name?: string
}

const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max
const optStr = (v: unknown, max: number): boolean => v === undefined || (typeof v === 'string' && v.length <= max)
const BRAINS: readonly BrainId[] = ['claude', 'deepseek', 'cli']
/** Attachments: none, or up to PHONE_ATTACH_MAX upload refs. */
const refs = (v: unknown): v is string[] | undefined => v === undefined || (Array.isArray(v) && v.length > 0 && v.length <= PHONE_ATTACH_MAX && v.every((r) => str(r, 80)))
/** A message's words and attachments: words, or (with at least one attachment) none. */
const said = (o: Record<string, unknown>): boolean =>
  refs(o.attachments) && (str(o.text, PROMPT_MAX) || (o.text === '' && Array.isArray(o.attachments)))
const ID = 200

/** A message from a phone, checked field by field (anything else is dropped). */
export function isPhoneIn(m: unknown): m is PhoneIn {
  if (typeof m !== 'object' || m === null) return false
  const o = m as Record<string, unknown>
  switch (o.k) {
    case 'ask':
    case 'ping':
      return true
    case 'access':
      return str(o.id, ID) && str(o.chat, ID) && (o.access === 'ask' || o.access === 'full')
    case 'dot-say':
      return str(o.id, ID) && str(o.dot, ID) && said(o)
    case 'dot-call':
      return str(o.id, ID) && str(o.dot, ID) && isCallCheckpoint(o.checkpoint)
    case 'dot-new': {
      const l = o.look as Record<string, unknown> | null
      return str(o.id, ID) && str(o.name, 32) && o.name.trim().length > 0 && typeof l === 'object' && l !== null && str(l.color, 20) && str(l.shape, 20) && (l.extra === undefined || (typeof l.extra === 'string' && l.extra.length <= 80)) && (l.character === undefined || (typeof l.character === 'string' && l.character.length <= 81)) && (l.body === undefined || str(l.body, 16))
    }
    case 'dot-pin':
      return str(o.id, ID) && str(o.dot, ID) && typeof o.pinned === 'boolean'
    case 'dot-menu':
      return str(o.id, ID) && str(o.dot, ID) && isDotMenuAction(o.action)
    case 'dot-look': {
      const l = o.look as Record<string, unknown> | null
      return (
        str(o.id, ID) &&
        str(o.dot, ID) &&
        typeof l === 'object' &&
        l !== null &&
        str(l.color, 20) &&
        str(l.shape, 20) &&
        (l.extra === undefined || (typeof l.extra === 'string' && l.extra.length <= 80)) &&
        (l.character === undefined || (typeof l.character === 'string' && l.character.length <= 81)) && (l.body === undefined || str(l.body, 16)) &&
        (o.name === undefined || (str(o.name, 32) && o.name.trim().length > 0))
      )
    }
    case 'pick':
      return (
        str(o.id, ID) &&
        str(o.chat, ID) &&
        str(o.item, ID) &&
        Number.isInteger(o.card) &&
        (o.card as number) >= 0 &&
        (o.option === undefined || (Number.isInteger(o.option) && (o.option as number) >= 0)) &&
        (o.option !== undefined ? o.text === undefined : str(o.text, PROMPT_MAX))
      )
    case 'change':
      return str(o.id, ID) && str(o.chat, ID) && str(o.request, ID) && str(o.text, PROMPT_MAX)
    case 'dots-pair-target':
      return str(o.id, ID)
    case 'notes':
      return str(o.dot, ID)
    case 'chat-pin':
      return str(o.id, ID) && str(o.chat, ID) && typeof o.pinned === 'boolean'
    case 'chat-rename':
      return str(o.id, ID) && str(o.chat, ID) && str(o.title, 200) && o.title.trim().length > 0
    case 'chat-archive':
      return str(o.id, ID) && str(o.chat, ID)
    case 'folders':
      return typeof o.path === 'string' && o.path.length <= 1024
    case 'project-add':
      return str(o.id, ID) && str(o.path, 1024)
    case 'project-new':
      return str(o.id, ID) && str(o.name, 80) && o.name.trim().length > 0
    case 'note':
      return str(o.id, ID) && str(o.dot, ID) && str(o.file, 300) && typeof o.text === 'string' && o.text.length <= NOTE_MAX
    case 'open':
      return str(o.chat, ID) && (o.have === undefined || Number.isFinite(o.have))
    case 'more':
      return str(o.chat, ID) && typeof o.before === 'number' && Number.isFinite(o.before)
    case 'close':
    case 'preview':
      return str(o.chat, ID)
    case 'prompt':
      return str(o.id, ID) && str(o.chat, ID) && said(o) && (o.steer === undefined || typeof o.steer === 'boolean')
    case 'respond':
      return str(o.id, ID) && str(o.chat, ID) && str(o.request, ID) && typeof o.allow === 'boolean'
    case 'model':
      return str(o.id, ID) && str(o.chat, ID) && BRAINS.includes(o.brain as BrainId) && str(o.model, ID)
    case 'effort':
      return str(o.id, ID) && str(o.chat, ID) && str(o.effort, 40)
    case 'stop':
      return str(o.id, ID) && str(o.chat, ID)
    case 'diff':
      return str(o.chat, ID) && str(o.turn, ID) && optStr(o.path, 4096)
    case 'new':
      return str(o.id, ID) && optStr(o.workspace, ID) && BRAINS.includes(o.brain as BrainId) && str(o.model, ID) && optStr(o.effort, 40) && said(o)
    default:
      return false
  }
}

export function isPhoneHello(m: unknown): m is PhoneHello {
  if (typeof m !== 'object' || m === null) return false
  const o = m as Record<string, unknown>
  return o.k === 'hello' && str(o.token, 200) && typeof o.v === 'number' && optStr(o.name, 100)
}

/* ------------------------------------------------------------------ pairing */

/** What the QR holds: helm-phone://pair?host=100.x.y.z&port=47861&code=123456&mac=MacBook%20Pro */
export interface PairLink {
  host: string
  port: number
  code: string
  mac: string
}

export function pairLink(p: PairLink): string {
  const q = new URLSearchParams({
    host: p.host,
    port: String(p.port),
    code: p.code,
    mac: p.mac
  })
  return `helm-phone://pair?${q.toString()}`
}

export function parsePairLink(s: string): PairLink | null {
  let u: URL
  try {
    u = new URL(s)
  } catch {
    return null
  }
  if (u.protocol !== 'helm-phone:') return null
  const host = u.searchParams.get('host') ?? ''
  const port = Number(u.searchParams.get('port'))
  const code = u.searchParams.get('code') ?? ''
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535 || !/^\d{6}$/.test(code)) return null
  return { host, port, code, mac: u.searchParams.get('mac') ?? '' }
}

/** POST /v1/pair body and answer. */
export interface PairRequest {
  code: string
  name: string
}
export type PairAnswer = { ok: true; token: string; device: string; mac: string } | { ok: false; why: 'wrong-code' | 'no-code' | 'too-many' | 'off' }

/* ------------------------------------------------------------------ Settings > Phone */

export interface PhoneDeviceInfo {
  id: string
  name: string
  pairedAt: number
  lastSeen?: number
  /** Connected right now. */
  online: boolean
}

export type PhoneLinkState =
  /** The setting is off: nothing listens. */
  | 'off'
  /** On, but this Mac has no Tailscale address (Tailscale off or not installed). Checked again every few seconds. */
  | 'no-tailscale'
  /** Listening on `host:port`. */
  | 'on'
  /** On, but the port could not be opened. */
  | 'failed'

export interface PhoneLinkStatus {
  state: PhoneLinkState
  host?: string
  port?: number
  mac: string
  error?: string
  devices: PhoneDeviceInfo[]
}

export interface PairingOffer {
  code: string
  link: string
  expiresAt: number
}

export const PHONE_IPC = {
  /** invoke() -> PhoneLinkStatus */
  status: 'helm:phone:status',
  /** invoke() -> PairingOffer | null (null = not listening) */
  pair: 'helm:phone:pair',
  /** invoke() -> void */
  cancelPair: 'helm:phone:cancel-pair',
  /** invoke(deviceId) -> void (its token stops working, its socket closes) */
  remove: 'helm:phone:remove',
  /** invoke({ device, msg: PhoneOut }) -> boolean (delivered) */
  send: 'helm:phone:send',
  /** push PhoneLinkStatus */
  statusChanged: 'helm:phone:status-changed',
  /** push { device, msg: PhoneIn } */
  message: 'helm:phone:message',
  /** invoke(path: string) -> { path, up?, folders } | { why } (the user's Mac's folders, under the user's home) */
  folders: 'helm:phone:folders',
  /** invoke(name: string) -> { path } | { why } (a new git-initialised folder in Helm's Projects) */
  newFolder: 'helm:phone:new-folder',
  /** invoke(path: string) -> absolute path | null (a `~/...` folder the phone picked, checked again) */
  resolveFolder: 'helm:phone:resolve-folder',
  /** push { device, name } a phone just paired (the sheet shows it) */
  paired: 'helm:phone:paired',
  /** invoke([{ chat, item, path }]) -> void: pictures the phones may fetch (chats they have open) */
  images: 'helm:phone:images',
  /** invoke({ device, port }) -> string | null: Helm's address for the site it runs on `port`, for that phone only */
  previewUrl: 'helm:phone:preview-url'
} as const

export interface PhoneImageRef {
  chat: string
  item: string
  path: string
}

export interface PhoneLinkApi {
  status(): Promise<PhoneLinkStatus>
  pair(): Promise<PairingOffer | null>
  cancelPair(): Promise<void>
  remove(device: string): Promise<void>
  send(req: { device: string; msg: PhoneOut }): Promise<boolean>
  onStatus(listener: (s: PhoneLinkStatus) => void): () => void
  onMessage(listener: (e: { device: string; msg: PhoneIn }) => void): () => void
  onPaired(listener: (e: { device: string; name: string }) => void): () => void
  folders(path: string): Promise<{ path: string; up?: string; folders: (PhoneFolder & { abs: string })[] } | { why: string }>
  resolveFolder(path: string): Promise<string | null>
  newFolder(name: string): Promise<{ abs: string } | { why: string }>
  images(refs: PhoneImageRef[]): Promise<void>
  previewUrl(req: { device: string; port: number }): Promise<string | null>
}
