/**
 * Work together: the shared contract (owned by helm-together).
 * GitHub carries the CODE; a free realtime channel (Supabase Realtime:
 * presence + broadcast, nothing stored) carries the LIVE signals (who is in, what their
 * Helm is doing, which files it is editing). Main side: src/main/together/.
 *
 * The block below (Person ... TOGETHER_IPC) is the contract, verbatim. Everything after
 * "Additions" is additive: extra pushes for the window and the typed renderer API.
 */

import type { AvatarColorId, AvatarShape } from './avatar'

export interface Person {
  id: string // stable per install (random uuid saved in settings), not a secret
  name: string // display name from Settings > Profile
  initial: string
  me: boolean
  working: boolean // their Helm is in a turn
  activity: string // plain words, '' when idle
  editing: string[] // paths being edited this turn: file paths from the project's root
  at: number // last heartbeat ms
  /** Their character (Settings > Profile): palette id + shape id. An older Helm sends neither: everyone draws the id default. */
  color?: AvatarColorId
  shape?: AvatarShape
  /** The bot shape they are drawn as (@shared/blob-shapes id). An older Helm sends none: the circle. */
  body?: string
  /** Their pixel character (@shared/dot-characters id). A Helm without its pack draws the id default. */
  character?: string
}

export type SyncState = 'idle' | 'syncing' | 'conflict' | 'offline' | 'error'

export interface SharedProject {
  workspace: string // local folder
  code: string // the share code (also the room id)
  repo: string | null // e.g. https://github.com/acme/rescue-animals
  branch: string
  people: Person[] // me first
  sync: { state: SyncState; lastAt: number | null; message?: string; /** Additions. */ held?: HeldFiles; stuck?: StuckPush }
  /** Addition: the short code people send (only the Helm that shared it has one). */
  short?: string
  /** Addition, only on the Helm that shared it: when this code stops adding new people (ms; 0 = it already has). */
  addsUntil?: number
  /** Addition: one quiet line on the project's card (who was just added). */
  note?: string
  /** Addition: shared by an older version in a way that never sent files. People and chats work; Tinihero runs no git here. */
  peopleOnly?: true
}

export const TOGETHER_IPC = {
  list: 'together:list', // invoke -> SharedProject[]
  changed: 'together:changed', // push -> SharedProject[]
  share: 'together:share', // invoke({ workspace }) -> { code: string; link: string }
  join: 'together:join', // invoke({ code, folder? }) -> SharedProject   (clones the repo if the folder is empty/missing)
  leave: 'together:leave', // invoke({ workspace }) -> void
  syncNow: 'together:sync-now', // invoke({ workspace }) -> SharedProject
  resolve: 'together:resolve' // invoke({ workspace }) -> starts a Helm chat that merges the conflict
} as const

/* ------------------------------------------------------------------ Additions */

/** Window-side pushes (not in the contract's list; main -> window). */
export const TOGETHER_PUSH = {
  /** push: { code } — a helm://join/... link was opened: show the Join sheet with this code. */
  openJoin: 'together:open-join',
  /** push: TogetherChatRequest — start a normal Helm task in this workspace (Resolve). */
  startChat: 'together:start-chat',
  /** invoke() -> string | null — the window is listening; a helm:// link that launched Helm. */
  takePendingJoin: 'together:take-pending-join',
  /** invoke() -> ChannelStatus — checks the live channel now. */
  channelStatus: 'together:channel-status',
  /** push: ChannelStatus — it changed. */
  channelChanged: 'together:channel-changed',
  /** invoke({ workspaces }) -> WorkspaceReadiness[] — can each folder be shared, and what is missing. */
  readiness: 'together:readiness',
  /** invoke({ repo }) -> boolean — will touching this repo open a GitHub sign-in window? */
  signInNeeded: 'together:sign-in-needed',
  /** invoke() -> string — this Helm's person id (its default avatar comes from it). */
  meId: 'together:me-id',
  /** invoke() -> GithubStatus — can Helm make a GitHub repo through the user's own gh? */
  githubStatus: 'together:github-status',
  /** invoke({ workspace }) -> { held: string[] } — make it a private GitHub repo. */
  publishGithub: 'together:publish-github',
  /** push: { workspace, by, files } — a sync brought in a friend's changes. */
  pulled: 'together:pulled',
  /** push: { chatId, by, path } — this chat's edit was refused: a friend is editing that file. */
  lockWait: 'together:lock-wait',
  /** push: { workspace, step } — what publishing is doing, in plain words. */
  publishStep: 'together:publish-step',
  /** invoke({ workspace }) -> ShareResult — a new code: 24 fresh hours for new people. */
  renewCode: 'together:renew-code',
  /** push: JoinStep — what a Join is waiting for, in plain words. */
  joinStep: 'together:join-step',
  /** invoke() -> void — stop waiting for the GitHub invite. */
  cancelJoin: 'together:cancel-join',
  /** invoke({ workspace, share }) -> SharedProject — the user's answer to held files: share them, or keep them on this
* computer. */
  decideHeld: 'together:decide-held'
} as const

/**
 * New files Helm did not share on its own: too many at once, or too big (`FLOOD_MAX_FILES`, `FLOOD_MAX_BYTES`).
 * They wait for the user's answer (`decideHeld`). Secrets and known tool leftovers are never asked about: they just
 * stay.
 */
export interface HeldFiles {
  count: number
  bytes: number
  /** Where most of them are, biggest first, at most 3 (folders end with "/"). */
  where: string[]
  /** They are inside saved changes that were not sent yet: nothing goes out until the user answers. */
  committed: boolean
  /** Every one of them is over GitHub's 100 MB limit for a file: sending anyway cannot work. */
  tooBig?: boolean
}

/** A send to GitHub that failed, and failed again. Shown until one works. */
export interface StuckPush {
  /** About how much there is to send. */
  bytes: number
  tries: number
  /** When it first failed (ms). */
  since: number
}

/** More new files than this in one sync wait for the user's answer. A new app's first files are a few dozen; thousands are a cache, a browser profile or build
* output. */
export const FLOOD_MAX_FILES = 200
/** More new data than this in one sync waits for the user's answer. 25 MB is a few minutes on a slow upload; code is almost never that
* big. */
export const FLOOD_MAX_BYTES = 25 * 1024 * 1024

/** "850 KB", "36 MB", "1.4 GB". */
export function sizeWords(bytes: number): string {
  const b = Math.max(0, bytes)
  if (b < 1024 * 1024) return `${Math.max(1, Math.round(b / 1024))} KB`
  if (b < 1024 * 1024 * 1024) {
    const mb = b / (1024 * 1024)
    return `${mb < 10 ? Math.round(mb * 10) / 10 : Math.round(mb)} MB`
  }
  return `${Math.round((b / (1024 * 1024 * 1024)) * 10) / 10} GB`
}

/** "2,263 new files (130 MB)". */
export function heldAmount(h: Pick<HeldFiles, 'count' | 'bytes'>): string {
  return `${h.count.toLocaleString('en-US')} new file${h.count === 1 ? '' : 's'} (${sizeWords(h.bytes)})`
}

/** The one sentence for held files, the same on the pill, the Together page and in tests. */
export function heldSentence(h: HeldFiles): string {
  const where = h.where.length ? `${h.committed ? ', mostly in ' : ' in '}${h.where.slice(0, 2).join(' and ')}` : ''
  if (h.tooBig) return `Not sent: ${h.where.slice(0, 2).join(' and ') || heldAmount(h)} is over 100 MB, and GitHub refuses a file that big.`
  return h.committed
    ? `Not sent: your saved changes add ${heldAmount(h)}${where}. That is a lot for one share, so Tinihero is asking first.`
    : `${heldAmount(h)}${where} stayed on this computer. That is a lot for one share, so Tinihero is asking first.`
}

/** The two answers, worded for where the files are. */
export function heldButtons(h: Pick<HeldFiles, 'committed' | 'tooBig'>): { share: string | null; keep: string } {
  if (h.tooBig) return { share: null, keep: 'Leave them out' }
  return h.committed ? { share: 'Send anyway', keep: 'Leave them out' } : { share: 'Share them', keep: 'Keep private' }
}

/** How long a code adds new people. Only the owner's Helm judges this. */
export const CODE_ADDS_MS = 24 * 60 * 60_000
export const GITHUB_SIGNUP_URL = 'https://github.com/signup'

/** What the Join sheet shows while it waits; `url` = the invite page, to open again. */
export interface JoinStep {
  line: string
  url?: string
}

/** Join errors the sheet answers with its GitHub name field. */
export const NEED_GITHUB_NAME = 'Tinihero needs your GitHub username to add you to this project.'
export const BAD_GITHUB_NAME = 'That does not look like a GitHub username. Check it, then press Join again.'
/** No GitHub login on this computer: the sheet adds the signup link for exactly this. */
export const GITHUB_SIGN_IN_NEEDED = 'Sign in to GitHub to get this project: press Join again and finish the sign-in. No GitHub account yet? Make one for free.'
export const JOIN_CANCELLED = 'Join stopped.'
/** A code of a kind this version does not open (`ShareCodeInfo.older`). */
export const OLDER_CODE_MESSAGE = 'That code is from an older kind of share. Ask your friend to update Tinihero and share the project again.'

export const asksGithubName = (message: string): boolean => message === NEED_GITHUB_NAME || message === BAD_GITHUB_NAME || message.startsWith('GitHub has no account called ')

/** What Share and Join say when git is not installed (the sheets add the install button for exactly this). */
export const NO_GIT_MESSAGE = 'Tinihero needs Git to work together, and it is not on this computer. Install it, then press Try again.'

export type GithubStatus = 'ready' | 'no-gh' | 'signed-out'
export const GITHUB_NEW_URL = 'https://github.com/new'
export const HELM_DOWNLOAD_URL = 'https://github.com/matixacik-cell/tinihero/releases/latest'

/** The ready-to-send message: the link, the code, and where to get Helm. */
export function inviteMessage(code: string, link: string): string {
  return ['Join my project on Tinihero:', link, '', `Or open Tinihero, go to Together, click Join with a code and paste: ${code}`, '', `Don't have Tinihero yet? Download it here: ${HELM_DOWNLOAD_URL}`].join('\n')
}

export const GIT_DOWNLOAD_URL = { win32: 'https://git-scm.com/download/win', other: 'https://git-scm.com/downloads' } as const

/** The live channel, as the You card says it: reachable, not reachable, or no channel in this build. */
export type ChannelStatus = 'online' | 'offline' | 'not-set-up'

/** Why a folder cannot be shared yet (the same checks, in the same order, as `share`). */
export type ShareProblem = 'git-missing' | 'gone' | 'no-git' | 'no-remote' | 'no-branch'

export interface WorkspaceReadiness {
  workspace: string
  /** origin without credentials (null when there is none). */
  repo: string | null
  /** null = Share will work. */
  problem: ShareProblem | null
}

export interface ShareRequest {
  workspace: string
}

export interface ShareResult {
  code: string
  link: string
  /** The first push will open a GitHub sign-in window (the sheet says so first). */
  signIn?: boolean
}

export interface JoinRequest {
  code: string
  /** Where to put it. Missing = ~/Helm/Projects/<name> (Windows: %USERPROFILE%\Helm\Projects). */
  folder?: string
  /** The GitHub username typed into the Join sheet, when Helm could not find it itself. */
  githubUser?: string
}

/** Main asks the window to start a task (Resolve a conflict). */
export interface TogetherChatRequest {
  workspace: string
  title: string
  prompt: string
}

/** What a share code carries (decoded locally, before joining: the Join sheet's preview). */
export interface ShareCodeInfo {
  repo: string | null
  branch: string
  /** Changes with every New code; missing on codes made before it existed. */
  invite?: string
  /** A kind of code only older versions make, with its own fields kept, so New code still gives those versions one they can read. */
  older?: Record<string, unknown>
}

/** A person's heartbeat older than this is stale (their avatars fade; their edits no longer lock). */
export const FRESH_MS = 60_000

/** `window.helm.together`. */
export interface TogetherApi {
  list(): Promise<SharedProject[]>
  share(req: ShareRequest): Promise<ShareResult>
  join(req: JoinRequest): Promise<SharedProject>
  leave(req: { workspace: string }): Promise<void>
  syncNow(req: { workspace: string }): Promise<SharedProject>
  resolve(req: { workspace: string }): Promise<void>
  onChanged(listener: (projects: SharedProject[]) => void): () => void
  onOpenJoin(listener: (req: { code: string }) => void): () => void
  onStartChat(listener: (req: TogetherChatRequest) => void): () => void
  /** The window is ready for Join links: returns one that arrived before (or null). */
  takePendingJoin(): Promise<string | null>
  /** Asks main to check the live channel (answers with the result). */
  channelStatus(): Promise<ChannelStatus>
  onChannelChanged(listener: (status: ChannelStatus) => void): () => void
  readiness(req: { workspaces: string[] }): Promise<WorkspaceReadiness[]>
  signInNeeded(req: { repo: string | null }): Promise<boolean>
  meId(): Promise<string>
  githubStatus(): Promise<GithubStatus>
  publishGithub(req: { workspace: string }): Promise<{ held: string[] }>
  onPublishStep(listener: (e: { workspace: string; step: string }) => void): () => void
  onPulled(listener: (e: { workspace: string; by: string[]; files: string[] }) => void): () => void
  onLockWait(listener: (e: { chatId: string; by: string; path: string }) => void): () => void
  /** A new code for a project this Helm shared: new people get 24 fresh hours. */
  renewCode(req: { workspace: string }): Promise<ShareResult>
  onJoinStep(listener: (step: JoinStep) => void): () => void
  cancelJoin(): Promise<void>
  /** Held files: `share` true = share them (send anyway), false = keep them on this computer (leave them out). */
  decideHeld(req: { workspace: string; share: boolean }): Promise<SharedProject>
}

/** "Morgan" -> "M"; "" -> "?". */
export function initialOf(name: string): string {
  const ch = [...name.trim()][0]
  return ch ? ch.toUpperCase() : '?'
}

/** The other people in a project whose heartbeat is fresh. */
export function othersPresent(p: Pick<SharedProject, 'people'>, now: number): Person[] {
  return p.people.filter((x) => !x.me && now - x.at < FRESH_MS)
}
