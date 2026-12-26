/**
 * Work together: the main-side service. Holds the shared projects (saved in
 * <userData>/together.json: which folder is shared with which code, and this
 * install's person id; nothing about anyone else), one realtime room per project,
 * this Helm's live state (working, activity, editing) from the turns of chats in that
 * folder, the git auto-sync, and the lock decisions the engines ask for.
 *
 * Electron-free: index.ts wires IPC, the chat hooks and the window pushes.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { EngineEvent, LocksAccess } from '@shared/engine'
import type { StartChatRequest } from '@shared/ipc'
import {
  BAD_GITHUB_NAME,
  CODE_ADDS_MS,
  GITHUB_SIGN_IN_NEEDED,
  JOIN_CANCELLED,
  NEED_GITHUB_NAME,
  TOGETHER_IPC,
  NO_GIT_MESSAGE,
  OLDER_CODE_MESSAGE,
  TOGETHER_PUSH,
  initialOf,
  othersPresent,
  type ChannelStatus,
  type JoinRequest,
  type JoinStep,
  type Person,
  type ShareRequest,
  type ShareResult,
  type SharedProject,
  type SyncState,
  type TogetherChatRequest,
  type WorkspaceReadiness
} from '@shared/together'
import { avatarLook, type AvatarLook } from '@shared/avatar'
import { decodeShareCode, packRepo, readCode, repoName, shareLink, stripCredentials, type DecodedCode } from '@shared/together-code'
import { createPresenceChannel, editingConflict, type PresenceChannel } from './channel'
import { ACCEPT_LINE, ADD_NOT_OPEN, ADD_UNREACHED, ASKING_LINE, INVITE_NOT_ACCEPTED, STILL_NO_ACCESS, acceptInvite, addCollaborator, addProof, addSentence, alreadyAdded, findGithubName, githubPath, isAddResult, isGithubUser, isGood, proofMatches, type AddResult } from './auto-add'
import { makeShare, newShortCode, renewShare, roomName, roomProofKey, shortRoom } from './code'
import { GIT_MISSING, cloneArgs, gitProblem, githubSignInNeeded, runGit, type GitRunner } from './git'
import { LockServer, type LockDecision, type LockQuery } from './locks'
import { RealtimeClient, type RealtimeConfig, type SocketStatus, type WebSocketFactory } from './realtime'
import { githubStatus, publishToGitHub, runGh, type GhRunner } from './github-publish'
import { GitSync, SYNC_INTERVAL_MS, resolvePrompt, shouldSync, type GitSyncOptions, type SyncReason, type SyncStatus } from './sync'
import type { RoomPort } from './chats/share'

/** Something else that lives in each shared project's room (shared chats: together/chats/share.ts). */
export interface RoomGuest {
  roomOpened(port: RoomPort): void
  roomClosed(workspace: string): void
  roomStatus(workspace: string, online: boolean): void
  roomPeople(workspace: string): void
  roomMessage(workspace: string, event: string, payload: Record<string, unknown>): void
}

export interface TogetherDeps {
  /** <userData>: together.json lives here. */
  dataDir: string
  /** Where joined projects are cloned: ~/Helm/Projects (Windows: %USERPROFILE%\Helm\Projects). */
  projectsDir: () => string
  /** Supabase project URL + publishable key (null = not set up in this build). */
  realtime: RealtimeConfig | null
  /** The user's display name (Settings > Profile). */
  name: () => string
  /** The user's avatar picks (Settings > Profile; '' = still the id default). */
  avatar?: () => { color: string; shape: string; character?: string; body?: string }
  /** How a chat was started (its folder and title). */
  chats: { requestOf(chatId: string): StartChatRequest | undefined }
  /** Main -> window. */
  push: (channel: string, payload: unknown) => void
  git?: GitRunner
  now?: () => number
  syncIntervalMs?: number
  /** After a friend pushed: pull this soon. */
  nudgeMs?: number
  /** Tests: the WebSocket to use. */
  socketFactory?: WebSocketFactory
  /** Tests: how long a join waits for the owner's Helm (default 20 s). */
  askMs?: number
  /** Tests: the gh command-line tool. */
  gh?: GhRunner
  /** Tests: is the live channel reachable (default: one plain HTTP request, no key sent). */
  probe?: (url: string) => Promise<boolean>
  /** Opens GitHub's invite page in the friend's browser. */
  openExternal?: (url: string) => void
  /** Tests: how long a join waits for the invite to be accepted (default 5 minutes). */
  acceptMs?: number
  /** Tests: how often it looks while waiting (default 3 s). */
  accessPollMs?: number
  /** Shared chats: told about every room, its people and the messages this service does not know. */
  guest?: RoomGuest
  /** The project a chat's own private copy belongs to (Own copy: the chat's folder is the copy, outside the shared one). */
  workspaceOf?: (dir: string) => string | undefined
  /** Tests: GitSync's flood limits and push time limit. */
  syncOptions?: Pick<GitSyncOptions, 'limits' | 'pushLimitMs'>
}

/** Can this Helm reach the channel's server? Any answer below 500 counts (a paused project answers 5xx). */
export async function probeChannel(url: string): Promise<boolean> {
  try {
    const res = await fetch(url.trim().replace(/\/+$/, ''), { method: 'HEAD', signal: AbortSignal.timeout(4000) })
    return res.status < 500
  } catch {
    return false
  }
}

interface Saved {
  workspace: string
  code: string
  /** 'git'. Older versions saved other kinds too (and fields of their own): those open as people only, and stay in the file as they are. */
  kind: string
  repo: string | null
  branch: string
  /** The repo's top folder (edit paths are relative to it). */
  root: string
  /** The short code people send: only on the Helm that shared it. */
  short?: string
  /** When this code was made (ms), on the Helm that made it. Missing = shared before auto-add: counts as expired. */
  codeAt?: number
  /** Codes New code replaced: their rooms still hand over the project, and they never add anyone new. */
  retired?: { short: string; code: string }[]
  /** This Helm joined with a code (it did not share the project). */
  joined?: boolean
}

interface Store {
  me: { id: string }
  projects: Saved[]
}

interface Live {
  saved: Saved
  room: string
  /** root with symlinks resolved (Claude reports real paths: /private/var vs /var on a Mac). */
  realRoot: string
  channel: PresenceChannel | null
  /** The owner's Helm waiting in each short code's room (the current one + retired ones) to hand over the project. */
  handovers: Map<string, PresenceChannel>
  people: Person[]
  online: boolean
  /** A short code being picked right now. */
  claiming: Promise<string> | null
  socket: SocketStatus
  sync: GitSync | null
  status: SyncStatus
  hadOthers: boolean
  wantSync: boolean
  /** One quiet line on the card (who was just added); lasts until Helm quits. */
  note: string | null
  add: AddDesk
  nudge: ReturnType<typeof setTimeout> | null
  offs: (() => void)[]
}

interface ChatLive {
  workspace: string
  editing: Set<string>
  step: string
  plan: Map<string, { text: string; status: string }>
  changed: boolean
  at: number
}

/** The owner's Helm answering "add me": asks in the last 10 s, every request it has seen, one gh at a time. */
interface AddDesk {
  windowAt: number
  answered: number
  seen: Map<string, 'running' | { result: AddResult; owner: string }>
  chain: Promise<unknown>
}

/** How long a sent message counts as "working" before its turn has really started (the wait for a sync is 20 s at most). */
const STARTING_MS = 30_000
const MAX_RETIRED = 5
const MAX_SEEN = 100
/** Did this Helm make the code? (A pre-update owner has a short code but no date.) */
const isSharer = (s: Saved): boolean => !s.joined && (s.codeAt !== undefined || !!s.short)
const cleanOwner = (v: unknown): string => (typeof v === 'string' ? v.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 40) : '')

const NOT_SET_UP = 'Live sharing is not set up in this Tinihero yet.'
const OFFLINE = 'Offline. Tinihero reconnects on its own.'
/** A short code's handover gave no answer: the three different reasons, each said plainly. */
const HANDOVER_UNREACHED = 'Tinihero could not reach the live channel. Check your internet connection, then try again.'
const HANDOVER_NO_ANSWER = 'Your friend’s Tinihero is there but did not answer. Ask them to quit and reopen Tinihero, then try again.'
const HANDOVER_NOT_OPEN = 'Your friend’s Tinihero needs to be open to hand over the project. Ask them to open Tinihero, then try again.'

/** A turn's end waits for its sync, but not for a long send to GitHub (minutes for a big one): that goes on behind. */
const TURN_END_WAIT_MS = 45_000
function settled(run: Promise<unknown> | null): Promise<unknown> {
  if (!run) return Promise.resolve()
  let timer: ReturnType<typeof setTimeout> | undefined
  const cap = new Promise((r) => {
    timer = setTimeout(r, TURN_END_WAIT_MS)
    timer.unref?.()
  })
  return Promise.race([run, cap]).finally(() => clearTimeout(timer))
}

/** `path` inside `root` (or root itself)? Then its path from root with forward slashes. */
function inside(root: string, path: string): string | null {
  const rel = relative(root, path)
  if (rel === '') return ''
  if (rel.startsWith('..') || isAbsolute(rel)) return null
  return rel.split(sep).join('/')
}

/** A path with symlinks resolved, even when the file does not exist yet (its nearest existing folder is). */
export function realPath(p: string): string {
  let dir = resolve(p)
  const rest: string[] = []
  for (let i = 0; i < 64; i++) {
    try {
      return join(realpathSync.native(dir), ...rest.reverse())
    } catch {
      const up = dirname(dir)
      if (up === dir) return resolve(p)
      rest.push(dir.slice(up.length).replace(/^[\\/]+/, ''))
      dir = up
    }
  }
  return resolve(p)
}

/** Same repo? GitHub URLs compare by owner/name (https or ssh, with or without .git); paths by folder. */
export function sameRepo(a: string | null, b: string | null): boolean {
  if (!a || !b) return false
  const pa = packRepo(stripCredentials(a))
  const pb = packRepo(stripCredentials(b))
  if (pa?.startsWith('gh:') || pb?.startsWith('gh:')) return pa?.toLowerCase() === pb?.toLowerCase()
  const clean = (x: string) => x.replace(/^file:\/\//, '').replace(/[\\/]+$/, '').replace(/\.git$/i, '')
  return resolve(clean(a)) === resolve(clean(b))
}

export class TogetherService {
  private store: Store
  private readonly file: string
  private readonly live = new Map<string, Live>()
  private readonly chatLive = new Map<string, ChatLive>()
  /** Chats whose message was sent and whose turn has not started yet (it waits for a sync to finish): chat id -> workspace + when. */
  private readonly starting = new Map<string, { workspace: string; at: number }>()
  private client: RealtimeClient | null = null
  /** What we last learned about the channel (a probe, or a socket that changed state). */
  private channelKnown: 'online' | 'offline' = 'offline'
  private channelSent: ChannelStatus | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  private emitTimer: ReturnType<typeof setTimeout> | null = null
  private readonly locks: LockServer
  private locksUrl = ''
  private readonly git: GitRunner
  private readonly now: () => number
  private joinAbort: AbortController | null = null

  constructor(private readonly deps: TogetherDeps) {
    this.file = join(deps.dataDir, 'together.json')
    this.store = this.load()
    this.git = deps.git ?? runGit
    this.now = deps.now ?? Date.now
    this.locks = new LockServer((q) => this.checkEdit(q))
  }

  /* ------------------------------------------------------------------ lifecycle */

  async start(): Promise<void> {
    this.locksUrl = await this.locks.start()
    for (const saved of this.store.projects) this.open(saved)
    this.emit()
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.starting.clear()
    await Promise.all([...this.live.values()].map((l) => this.close(l)))
    this.client?.close()
    this.client = null
    this.locks.stop()
  }

  /** The engines' lock endpoint (undefined until started). */
  locksAccess(): LocksAccess | undefined {
    return this.locksUrl ? { url: this.locksUrl } : undefined
  }

  /** Settings > Profile changed: everyone sees the new name or avatar. */
  profileChanged(): void {
    const name = this.deps.name()
    const look = this.myAvatar()
    for (const l of this.live.values()) l.channel?.update({ name, initial: initialOf(name), color: look.color, shape: look.shape, ...(look.body ? { body: look.body } : {}), ...(look.character ? { character: look.character } : {}) })
    this.emit()
  }

  /* ------------------------------------------------------------------ the store */

  private load(): Store {
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<Store>
      const id = typeof raw.me?.id === 'string' && raw.me.id ? raw.me.id : randomUUID()
      const projects = (Array.isArray(raw.projects) ? raw.projects : []).filter(
        (p): p is Saved => !!p && typeof p.workspace === 'string' && typeof p.code === 'string' && typeof p.root === 'string' && typeof p.kind === 'string'
      )
      for (const p of projects) {
        if (typeof p.codeAt !== 'number' || !Number.isFinite(p.codeAt)) delete p.codeAt
        p.retired = Array.isArray(p.retired) ? p.retired.filter((r) => !!r && typeof r.short === 'string' && typeof r.code === 'string').slice(0, MAX_RETIRED) : undefined
        if (!p.retired) delete p.retired
      }
      return { me: { id }, projects }
    } catch {
      return { me: { id: randomUUID() }, projects: [] }
    }
  }

  private save(): void {
    try {
      mkdirSync(this.deps.dataDir, { recursive: true })
      const tmp = `${this.file}.tmp`
      writeFileSync(tmp, JSON.stringify(this.store, null, 2))
      renameSync(tmp, this.file)
    } catch {
      // not fatal: the share lasts until Helm quits
    }
  }

  /* ------------------------------------------------------------------ rooms */

  private realtimeClient(): RealtimeClient | null {
    if (!this.deps.realtime) return null
    this.client ??= new RealtimeClient(this.deps.realtime, this.deps.socketFactory ? { factory: this.deps.socketFactory } : {})
    return this.client
  }

  private myAvatar(): AvatarLook {
    const picks = this.deps.avatar?.() ?? { color: '', shape: '' }
    return avatarLook({ id: this.store.me.id, color: picks.color, shape: picks.shape, character: picks.character, body: picks.body })
  }

  /** This install's person id (the window computes the same default avatar from it). */
  personId(): string {
    return this.store.me.id
  }

  private me(l: Live): Person {
    const name = this.deps.name().trim() || 'Me'
    const chats = [...this.chatLive.values()].filter((c) => c.workspace === l.saved.workspace)
    const latest = chats.sort((a, b) => b.at - a.at)[0]
    const plan = latest ? [...latest.plan.values()].find((p) => p.status === 'in_progress')?.text : undefined
    const editing = [...new Set(chats.flatMap((c) => [...c.editing]))]
    // A message was sent and its turn is about to start (it waits for a running sync): that is working too.
    const about = this.aboutToStart(l)
    return {
      ...this.myAvatar(),
      id: this.store.me.id,
      name,
      initial: initialOf(name),
      me: true,
      working: chats.length > 0 || about,
      activity: latest ? plan || latest.step || 'Thinking' : about ? 'Thinking' : '',
      editing,
      at: this.now()
    }
  }

  private open(saved: Saved): Live {
    const existing = this.live.get(saved.workspace)
    if (existing) return existing
    const l: Live = {
      saved,
      room: roomName(saved.code),
      realRoot: realPath(saved.root),
      channel: null,
      handovers: new Map(),
      people: [],
      online: false,
      claiming: null,
      socket: 'connecting',
      sync: null,
      status: { state: 'idle', lastAt: null },
      hadOthers: false,
      wantSync: false,
      note: null,
      add: { windowAt: 0, answered: 0, seen: new Map(), chain: Promise.resolve() },
      nudge: null,
      offs: []
    }
    l.people = [this.me(l)]
    if (saved.kind === 'git') {
      l.sync = new GitSync({
        root: saved.root,
        branch: saved.branch,
        git: this.git,
        now: this.now,
        author: () => this.deps.name().trim() || 'Someone',
        others: () => othersPresent(l, this.now()).map((p) => p.name),
        onStatus: (s) => {
          l.status = s
          this.emit()
        },
        onPushed: () => l.channel?.broadcast('pushed', { by: this.store.me.id }),
        onPulled: (e) => this.deps.push(TOGETHER_PUSH.pulled, { workspace: saved.workspace, ...e }),
        // A turn started while a sync was still sending: nothing may move its files now. Its end syncs.
        mayMove: () => {
          if (!this.turnRunning(l)) return true
          l.wantSync = true
          return false
        },
        ...this.deps.syncOptions
      })
    }
    this.live.set(saved.workspace, l)
    const client = this.realtimeClient()
    if (client) {
      const ch = createPresenceChannel(client)
      l.channel = ch
      const guest = this.deps.guest
      const workspace = saved.workspace
      guest?.roomOpened({ workspace, room: l.room, proof: roomProofKey(saved.code), people: () => l.people, online: () => l.online, send: (event, payload) => ch.broadcast(event, payload) })
      l.offs.push(
        ch.onPeople((people) => {
          l.people = people
          this.peopleChanged(l)
          guest?.roomPeople(workspace)
        }),
        ch.onStatus((s) => {
          l.online = s === 'online'
          l.socket = s
          if (s !== 'connecting') this.channelKnown = s
          this.emit()
          if (s !== 'connecting') guest?.roomStatus(workspace, s === 'online')
        }),
        ch.onBroadcast((event, payload) => {
          if (event === 'pushed') this.nudge(l)
          else if (event === 'add-me') this.onAddMe(l, payload)
          else guest?.roomMessage(workspace, event, payload)
        })
      )
      void ch.join(l.room, this.me(l))
      this.openHandovers(l)
    }
    return l
  }

  private async close(l: Live): Promise<void> {
    for (const off of l.offs.splice(0)) off()
    if (l.nudge) clearTimeout(l.nudge)
    l.nudge = null
    if (l.channel) this.deps.guest?.roomClosed(l.saved.workspace)
    await l.channel?.leave()
    l.channel = null
    await Promise.all([...l.handovers.values()].map((ch) => ch.leave()))
    l.handovers.clear()
  }

  private peopleChanged(l: Live): void {
    const others = othersPresent(l, this.now()).length > 0
    // Someone just came in: share what we have now, do not wait for the timer.
    if (others && !l.hadOthers) this.maybeSync(l, 'tick')
    l.hadOthers = others
    this.ensureTimer()
    this.emit()
  }

  /** One timer for every shared project, running only while someone else is in somewhere. */
  private ensureTimer(): void {
    const wanted = [...this.live.values()].some((l) => l.saved.kind === 'git' && othersPresent(l, this.now()).length > 0)
    if (wanted && !this.timer) {
      this.timer = setInterval(() => this.tick(), this.deps.syncIntervalMs ?? SYNC_INTERVAL_MS)
      this.timer.unref?.()
    } else if (!wanted && this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  private tick(): void {
    for (const l of this.live.values()) this.maybeSync(l, 'tick')
    this.ensureTimer()
  }

  private nudge(l: Live): void {
    if (l.nudge) clearTimeout(l.nudge)
    l.nudge = setTimeout(() => {
      l.nudge = null
      this.maybeSync(l, 'nudge')
    }, this.deps.nudgeMs ?? 400)
    l.nudge.unref?.()
  }

  private turnRunning(l: Live): boolean {
    for (const c of this.chatLive.values()) if (c.workspace === l.saved.workspace) return true
    return this.aboutToStart(l)
  }

  /** A message was sent in this project and its turn has not started yet. */
  private aboutToStart(l: Live): boolean {
    const now = this.now()
    for (const s of this.starting.values()) if (s.workspace === l.saved.workspace && now - s.at < STARTING_MS) return true
    return false
  }

  private maybeSync(l: Live, reason: SyncReason): Promise<SyncStatus> | null {
    if (!l.sync) return null
    const d = shouldSync({ reason, othersPresent: othersPresent(l, this.now()).length > 0, turnRunning: this.turnRunning(l), state: l.status.state })
    if (d === 'wait') l.wantSync = true
    if (d !== 'run') return null
    return l.sync.run(reason === 'now' ? { interactive: true } : {})
  }

  private publish(l: Live): void {
    const me = this.me(l)
    if (l.channel) l.channel.update({ working: me.working, activity: me.activity, editing: me.editing })
    else {
      l.people = [me]
      this.emit()
    }
  }

  /* ------------------------------------------------------------------ the list */

  private project(l: Live): SharedProject {
    const me = this.me(l)
    const people = l.people.length && l.people[0]!.me ? [{ ...l.people[0]!, ...me, at: l.people[0]!.at }, ...l.people.slice(1)] : [me, ...l.people.filter((p) => !p.me)]
    let state: SyncState = l.status.state
    let message = l.status.message
    if (state !== 'conflict' && state !== 'error' && state !== 'syncing') {
      if (!this.deps.realtime) {
        state = 'offline'
        message = NOT_SET_UP
      } else if (!l.online) {
        state = 'offline'
        message = OFFLINE
      }
    }
    return {
      workspace: l.saved.workspace,
      code: l.saved.code,
      repo: l.saved.repo,
      branch: l.saved.branch,
      ...(l.saved.short ? { short: l.saved.short } : {}),
      ...(isSharer(l.saved) ? { addsUntil: l.saved.codeAt === undefined ? 0 : l.saved.codeAt + CODE_ADDS_MS } : {}),
      ...(l.note ? { note: l.note } : {}),
      ...(l.sync ? {} : { peopleOnly: true as const }),
      people,
      sync: { state, lastAt: l.status.lastAt, ...(message ? { message } : {}), ...(l.status.held ? { held: l.status.held } : {}), ...(l.status.stuck ? { stuck: l.status.stuck } : {}) }
    }
  }

  list(): SharedProject[] {
    return [...this.live.values()].map((l) => this.project(l))
  }

  /** Coalesced push of the whole list (people can change a few times a second). */
  private emit(): void {
    if (this.emitTimer) return
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null
      this.deps.push(TOGETHER_IPC.changed, this.list())
      this.pushChannel()
    }, 16)
    this.emitTimer.unref?.()
  }

  /* ------------------------------------------------------------------ the live channel + readiness */

  /** A socket that is online proves it; otherwise the last thing we learned. No channel = not set up. */
  channelStatus(): ChannelStatus {
    if (!this.deps.realtime) return 'not-set-up'
    if ([...this.live.values()].some((l) => l.socket === 'online')) return 'online'
    return this.channelKnown
  }

  /** The window asks when the page opens or the network changes: an idle Helm keeps no socket, so look once. */
  async checkChannel(): Promise<ChannelStatus> {
    if (!this.deps.realtime) return 'not-set-up'
    if ([...this.live.values()].some((l) => l.socket === 'online')) return 'online'
    const reachable = await (this.deps.probe ?? probeChannel)(this.deps.realtime.url)
    this.channelKnown = reachable ? 'online' : 'offline'
    this.pushChannel()
    return this.channelStatus()
  }

  private pushChannel(): void {
    const s = this.channelStatus()
    if (s === this.channelSent) return
    this.channelSent = s
    this.deps.push(TOGETHER_PUSH.channelChanged, s)
  }

  /** Would Share work for these folders, and what is missing? The same checks as `share`, read-only. */
  async readiness(req: { workspaces: string[] }): Promise<WorkspaceReadiness[]> {
    const dirs = (Array.isArray(req?.workspaces) ? req.workspaces : []).map(String)
    return Promise.all(dirs.map((d) => this.readinessOf(d)))
  }

  private async readinessOf(workspace: string): Promise<WorkspaceReadiness> {
    const known = this.live.get(workspace)
    if (known) return { workspace, repo: known.saved.repo, problem: null }
    if (!existsSync(workspace)) return { workspace, repo: null, problem: 'gone' }
    if (await this.gitMissing()) return { workspace, repo: null, problem: 'git-missing' }
    const top = await this.g(workspace, ['rev-parse', '--show-toplevel'])
    if (!top.ok) return { workspace, repo: null, problem: 'no-git' }
    const origin = await this.g(workspace, ['remote', 'get-url', 'origin'])
    const repo = origin.ok && origin.stdout.trim() ? stripCredentials(origin.stdout.trim()) : null
    if (!repo) return { workspace, repo: null, problem: 'no-remote' }
    const head = await this.g(workspace, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
    if (!head.ok || !head.stdout.trim()) return { workspace, repo, problem: 'no-branch' }
    return { workspace, repo, problem: null }
  }

  /** Asked before a Join or a Share: true means the next push or pull opens GitHub's sign-in window. */
  async signInNeeded(req: { repo: string | null }): Promise<boolean> {
    this.ensureDataDir()
    return githubSignInNeeded(this.git, this.deps.dataDir, req?.repo ?? null)
  }

  /** Can Helm make a GitHub repo for this person (their own gh, their own sign-in)? */
  async githubStatus(): Promise<'ready' | 'no-gh' | 'signed-out'> {
    this.ensureDataDir()
    return githubStatus(this.deps.gh ?? runGh, this.deps.dataDir)
  }

  /** "Put it on GitHub (private)". */
  async publishGithub(req: { workspace: string }): Promise<{ held: string[] }> {
    const workspace = String(req?.workspace ?? '')
    if (!workspace || !existsSync(workspace)) throw new Error('That folder is gone.')
    await this.needGit()
    const publish = (s: string) => this.deps.push(TOGETHER_PUSH.publishStep, { workspace, step: s })
    return publishToGitHub({ workspace, git: this.git, gh: this.deps.gh ?? runGh, authorName: this.deps.name().trim(), onStep: publish })
  }

  private ensureDataDir(): void {
    mkdirSync(this.deps.dataDir, { recursive: true })
  }

  /** Git installed? Asked fresh every time, so installing it and pressing Try again just works. */
  private async gitMissing(): Promise<boolean> {
    this.ensureDataDir()
    const r = await this.g(this.deps.dataDir, ['--version'])
    return !r.ok && r.stderr === GIT_MISSING
  }

  private async needGit(): Promise<void> {
    if (await this.gitMissing()) throw new Error(NO_GIT_MESSAGE)
  }

  private require(workspace: unknown): Live {
    const l = this.live.get(String(workspace ?? ''))
    if (!l) throw new Error('This project is not shared.')
    return l
  }

  /* ------------------------------------------------------------------ share / join / leave */

  private async g(cwd: string, args: string[], timeoutMs?: number) {
    return this.git(cwd, args, timeoutMs ? { timeoutMs } : undefined)
  }

  async share(req: ShareRequest): Promise<ShareResult> {
    const workspace = String(req?.workspace ?? '')
    if (!workspace || !existsSync(workspace)) throw new Error('That folder is gone.')
    const known = this.live.get(workspace)
    if (known) return { code: known.saved.short ?? (await this.claimShort(known)), link: shareLink(known.saved.code) }
    await this.needGit()
    const top = await this.g(workspace, ['rev-parse', '--show-toplevel'])
    if (!top.ok) throw new Error('This folder is not a git project yet. Put it on GitHub first, then share it.')
    const root = resolve(top.stdout.trim())
    const origin = await this.g(workspace, ['remote', 'get-url', 'origin'])
    const repo = origin.ok && origin.stdout.trim() ? stripCredentials(origin.stdout.trim()) : null
    const head = await this.g(workspace, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
    const branch = head.ok ? head.stdout.trim() : ''
    if (!branch) throw new Error('Switch to a branch first: Tinihero shares one branch.')
    if (!repo) throw new Error('This project is not on GitHub yet. Push it to GitHub first (Tinihero needs its "origin"), then share it.')
    const { code, link } = makeShare({ repo, branch })
    const saved: Saved = { workspace, code, kind: 'git', repo, branch, root, codeAt: this.now() }
    this.store.projects.push(saved)
    this.save()
    const l = this.open(saved)
    this.emit()
    // The friend clones this branch: make sure GitHub has it (pushes nothing else).
    // When that opens GitHub's sign-in, the sheet says so first and the window waits a moment.
    const signIn = await githubSignInNeeded(this.git, root, repo)
    if (l.sync) {
      const sync = l.sync
      if (signIn) setTimeout(() => void sync.publishBranch(), 1500).unref?.()
      else void sync.publishBranch()
    }
    return { code: await this.claimShort(l), link, ...(signIn ? { signIn } : {}) }
  }

  async join(req: JoinRequest): Promise<SharedProject> {
    let text = String(req?.code ?? '')
    const read = readCode(text)
    if (read.kind === 'short') {
      const mine = [...this.live.values()].find((l) => l.saved.short === read.code)
      if (mine) return this.project(mine)
      text = await this.askOwner(read.code)
    } else if (read.kind === 'bad') {
      throw new Error(read.message)
    }
    const decoded = decodeShareCode(text)
    const { info } = decoded
    const room = roomName(decoded.code)
    for (const l of this.live.values()) if (l.room === room) return this.project(l)
    if (info.older) throw new Error(OLDER_CODE_MESSAGE)
    const given = typeof req.folder === 'string' && req.folder.trim() ? resolve(req.folder.trim()) : null
    await this.needGit()
    let folder = given ?? join(this.deps.projectsDir(), repoName(info.repo))
    if (!(await this.holdsRepo(folder, info.repo))) {
      if (existsSync(folder) && readdirSync(folder).length > 0) {
        if (given) throw new Error('That folder already has other files in it. Pick an empty folder.')
        folder = this.freeFolder(folder)
      }
      await this.cloneWithAccess(decoded, info.branch, folder, req.githubUser)
    }
    const top = await this.g(folder, ['rev-parse', '--show-toplevel'])
    const root = top.ok ? resolve(top.stdout.trim()) : folder
    const saved: Saved = { workspace: folder, code: decoded.code, kind: 'git', repo: info.repo, branch: info.branch, root, joined: true }
    this.store.projects = this.store.projects.filter((p) => p.workspace !== folder)
    this.store.projects.push(saved)
    this.save()
    const l = this.open(saved)
    this.emit()
    return this.project(l)
  }

  /* ------------------------------------------------------------------ short codes */

  private handoverPerson(): Person {
    return { id: `handover-${randomUUID()}`, name: '', initial: '', me: true, working: false, activity: '', editing: [], at: this.now() }
  }

  /** Every short code this project still answers to. */
  private openHandovers(l: Live): void {
    for (const short of [l.saved.short, ...(l.saved.retired ?? []).map((r) => r.short)]) if (short) this.openHandover(l, short)
  }

  /** The full code a short code hands over: its own, so a retired one never gets the current invite. */
  private codeForShort(l: Live, short: string): string | null {
    if (l.saved.short === short) return l.saved.code
    return l.saved.retired?.find((r) => r.short === short)?.code ?? null
  }

  /** Sits in a short code's room and answers Helms that know the code, at a limited rate. */
  private openHandover(l: Live, short: string): void {
    const client = this.realtimeClient()
    if (!client || l.handovers.has(short)) return
    const ch = createPresenceChannel(client)
    l.handovers.set(short, ch)
    let windowAt = 0
    let answered = 0
    l.offs.push(
      ch.onBroadcast((event, payload) => {
        const nonce = typeof payload.nonce === 'string' ? payload.nonce.slice(0, 64) : ''
        if (event !== 'ask' || !nonce) return
        const now = this.now()
        if (now - windowAt > 10_000) {
          windowAt = now
          answered = 0
        }
        if (++answered > 10) return
        const code = this.codeForShort(l, short)
        if (code) ch.broadcast('answer', { nonce, code })
      })
    )
    void ch.join(shortRoom(short), this.handoverPerson())
  }

  /** Someone already sitting in that room? Then that code is taken. */
  private async shortTaken(short: string): Promise<boolean> {
    const client = this.realtimeClient()
    if (!client) return false
    const ch = createPresenceChannel(client)
    const taken = await new Promise<boolean>((resolve) => {
      const off = ch.onPeople((people) => {
        if (people.some((p) => !p.me)) {
          off()
          resolve(true)
        }
      })
      void ch.join(shortRoom(short), this.handoverPerson())
      setTimeout(() => resolve(false), 600).unref?.()
    })
    await ch.leave().catch(() => undefined)
    return taken
  }

  /** One short code per project, even when two windows of the flow ask at once: the owner only listens on one. */
  private claimShort(l: Live): Promise<string> {
    l.claiming ??= this.pickShort(l).finally(() => {
      l.claiming = null
    })
    return l.claiming
  }

  /** Gives a shared project its short code (an empty room, so two shares never collide). */
  private async pickShort(l: Live): Promise<string> {
    let short = newShortCode()
    for (let tries = 0; tries < 5 && (await this.shortTaken(short)); tries++) short = newShortCode()
    l.saved.short = short
    this.save()
    this.openHandover(l, short)
    this.emit()
    return short
  }

  /** New code: a different code, 24 fresh hours for new people, and nobody already in is cut off. */
  async renewCode(req: { workspace: string }): Promise<ShareResult> {
    const l = this.require(req?.workspace)
    const saved = l.saved
    if (!isSharer(saved)) throw new Error('Only the Tinihero that shared this project can make a new code.')
    await l.claiming?.catch(() => undefined)
    const retired = [{ short: saved.short ?? '', code: saved.code }, ...(saved.retired ?? [])]
    for (const old of retired.slice(MAX_RETIRED)) {
      void l.handovers.get(old.short)?.leave()
      l.handovers.delete(old.short)
    }
    const { code, link } = renewShare(saved.code)
    saved.retired = retired.slice(0, MAX_RETIRED)
    saved.code = code
    saved.codeAt = this.now()
    delete saved.short
    this.save()
    this.emit()
    return { code: await this.claimShort(l), link }
  }

  /** Enters the short code's room and asks; the owner's Helm answers with the full code. */
  private async askOwner(short: string): Promise<string> {
    const client = this.realtimeClient()
    if (!client) throw new Error(NOT_SET_UP)
    const ch = createPresenceChannel(client)
    const nonce = randomUUID()
    let finish: (code: string | null) => void = () => undefined
    const answer = new Promise<string | null>((resolve) => (finish = resolve))
    const off = ch.onBroadcast((event, payload) => {
      if (event === 'answer' && payload.nonce === nonce && typeof payload.code === 'string') finish(payload.code)
    })
    // No answer can mean three different things: track which one this was.
    let reached = false
    let someoneThere = false
    const offStatus = ch.onStatus((s) => {
      if (s === 'online') reached = true
    })
    const offPeople = ch.onPeople((people) => {
      if (people.some((p) => !p.me)) someoneThere = true
    })
    void ch.join(shortRoom(short), this.handoverPerson())
    const ask = () => ch.broadcast('ask', { nonce })
    const again = setInterval(ask, 1000)
    again.unref?.()
    setTimeout(ask, 300).unref?.()
    const giveUp = setTimeout(() => finish(null), this.deps.askMs ?? 20_000)
    giveUp.unref?.()
    const code = await answer
    clearInterval(again)
    clearTimeout(giveUp)
    off()
    offStatus()
    offPeople()
    await ch.leave().catch(() => undefined)
    if (!code) throw new Error(!reached ? HANDOVER_UNREACHED : someoneThere ? HANDOVER_NO_ANSWER : HANDOVER_NOT_OPEN)
    return code
  }

  private async holdsRepo(folder: string, repo: string | null): Promise<boolean> {
    if (!existsSync(join(folder, '.git'))) return false
    const r = await this.g(folder, ['remote', 'get-url', 'origin'])
    return r.ok && sameRepo(r.stdout.trim(), repo)
  }

  private freeFolder(base: string): string {
    for (let i = 2; i < 100; i++) {
      const f = `${base}-${i}`
      if (!existsSync(f) || readdirSync(f).length === 0) return f
    }
    throw new Error('Tinihero could not find a free folder for it. Pick a folder yourself.')
  }

  private async tryClone(repo: string, branch: string, folder: string): Promise<{ ok: true } | { ok: false; stderr: string }> {
    mkdirSync(dirname(folder), { recursive: true })
    const r = await this.git(dirname(folder), cloneArgs(repo, branch, folder), { timeoutMs: 15 * 60_000, interactive: true })
    if (!r.ok) return { ok: false, stderr: r.stderr }
    if (process.platform === 'win32') await this.g(folder, ['config', 'core.longpaths', 'true'])
    return { ok: true }
  }

  /** A clone that failed, in one plain sentence. */
  private cloneError(repo: string, branch: string, stderr: string): Error {
    const p = gitProblem(stderr)
    if (p === 'sign-in') return new Error(GITHUB_SIGN_IN_NEEDED)
    if (p === 'permission') return new Error(`Tinihero could not download ${repoName(repo)}. Ask the owner to add you on GitHub, then try again.`)
    if (p === 'network') return new Error('Tinihero cannot reach GitHub right now. Check the internet, then try again.')
    if (p === 'missing-branch' || /not found in upstream/i.test(stderr)) return new Error(`The branch ${branch} is not on GitHub yet. Ask your friend to open Tinihero so it can send it.`)
    return new Error(`Tinihero could not download it: ${stderr.split(/\r?\n/).find((x) => x.trim())?.replace(/^fatal:\s*/, '') ?? 'git failed'}`)
  }

  /** Clones. Not allowed in yet, on a GitHub project: gets this person added, then clones. */
  private async cloneWithAccess(decoded: DecodedCode, branch: string, folder: string, typedName?: string): Promise<void> {
    const repo = decoded.info.repo!
    const first = await this.tryClone(repo, branch, folder)
    if (first.ok) return
    if (gitProblem(first.stderr) !== 'permission' || !githubPath(repo) || !this.deps.realtime) throw this.cloneError(repo, branch, first.stderr)
    await this.getAccess(decoded, typedName)
    this.step({ line: `Downloading ${repoName(repo)}. Big projects take a minute.` })
    const second = await this.tryClone(repo, branch, folder)
    if (!second.ok) throw this.cloneError(repo, branch, second.stderr)
  }

  private step(s: JoinStep): void {
    this.deps.push(TOGETHER_PUSH.joinStep, s)
  }

  /** The Join sheet's Cancel: stop waiting for the invite. */
  cancelJoin(): void {
    this.joinAbort?.abort()
  }

  /** The friend's side, start to finish: who am I, ask the owner, accept the invite, wait until GitHub lets me in. */
  private async getAccess(decoded: DecodedCode, typedName?: string): Promise<void> {
    const user = await this.githubName(typedName)
    const abort = new AbortController()
    this.joinAbort = abort
    try {
      this.step({ line: ASKING_LINE })
      const { result, owner } = await this.askToBeAdded(decoded, user, abort.signal)
      if (!isGood(result)) throw new Error(addSentence(result, owner, user))
      await this.waitForAccess(decoded, result === 'already', abort.signal)
    } finally {
      if (this.joinAbort === abort) this.joinAbort = null
    }
  }

  private async githubName(typedName?: string): Promise<string> {
    const typed = typeof typedName === 'string' ? typedName.trim().replace(/^@/, '') : ''
    if (typed) {
      if (!isGithubUser(typed)) throw new Error(BAD_GITHUB_NAME)
      return typed
    }
    this.ensureDataDir()
    const found = await findGithubName(this.deps.gh ?? runGh, this.git, this.deps.dataDir)
    if (!found) throw new Error(NEED_GITHUB_NAME)
    return found
  }

  /** Asks in the project's room and waits for the owner's Helm. It listens only, so nobody sees a stranger arrive. */
  private async askToBeAdded(decoded: DecodedCode, user: string, signal: AbortSignal, inRoom: PresenceChannel | null = null): Promise<{ result: AddResult; owner: string }> {
    const client = this.realtimeClient()
    if (!client) throw new Error(NOT_SET_UP)
    // One socket holds one join per room: a Helm already in the room asks through that join.
    const ch = inRoom ?? createPresenceChannel(client)
    const nonce = randomUUID()
    const proof = addProof(decoded.code, nonce, user)
    const askMs = this.deps.askMs ?? 20_000
    type Reply = { result: AddResult; owner: string }
    let finish: (r: Reply | null) => void = () => undefined
    const answer = new Promise<Reply | null>((resolve) => (finish = resolve))
    let best: Reply | null = null
    let reached = false
    let giveUp = setTimeout(() => finish(null), askMs)
    giveUp.unref?.()
    let grace: ReturnType<typeof setTimeout> | null = null
    const offs = [
      ch.onStatus((s) => {
        if (s === 'online') reached = true
      }),
      ch.onBroadcast((event, payload) => {
        if (payload.nonce !== nonce) return
        if (event === 'add-wait') {
          // The owner's Helm has it and gh is running: give GitHub time to answer.
          clearTimeout(giveUp)
          giveUp = setTimeout(() => finish(best), askMs * 3)
          giveUp.unref?.()
        } else if (event === 'add-reply' && isAddResult(payload.result)) {
          const reply = { result: payload.result, owner: cleanOwner(payload.owner) }
          if (isGood(reply.result)) return finish(reply)
          best ??= reply
          // Another Helm may hold this project too: the real owner's yes beats anyone's no.
          grace ??= setTimeout(() => finish(best), 1200)
        }
      })
    ]
    const onAbort = () => finish(null)
    signal.addEventListener('abort', onAbort)
    if (!inRoom) void ch.join(roomName(decoded.code), this.handoverPerson(), { listenOnly: true })
    const ask = () => ch.broadcast('add-me', { nonce, user, proof })
    const again = setInterval(ask, 1000)
    again.unref?.()
    setTimeout(ask, 300).unref?.()
    const reply = await answer
    clearInterval(again)
    clearTimeout(giveUp)
    if (grace) clearTimeout(grace)
    signal.removeEventListener('abort', onAbort)
    for (const off of offs) off()
    if (!inRoom) await ch.leave().catch(() => undefined)
    if (signal.aborted) throw new Error(JOIN_CANCELLED)
    if (!reply) throw new Error(reached ? ADD_NOT_OPEN : ADD_UNREACHED)
    return reply
  }

  /** Accepts the invite (their gh, else the browser page) and waits until GitHub really lets them in. */
  private async waitForAccess(decoded: DecodedCode, alreadyOn: boolean, signal: AbortSignal): Promise<void> {
    const repo = decoded.info.repo!
    const path = githubPath(repo)!
    const gh = this.deps.gh ?? runGh
    const poll = this.deps.accessPollMs ?? 3000
    const started = Date.now()
    const limit = alreadyOn ? 15_000 : (this.deps.acceptMs ?? 5 * 60_000)
    const canAccept = !alreadyOn && (await githubStatus(gh, this.deps.dataDir)) === 'ready'
    let accepted = false
    let tries = 0
    let opened = false
    const openPage = () => {
      if (opened) return
      opened = true
      const url = `https://github.com/${path}/invitations`
      this.deps.openExternal?.(url)
      this.step({ line: ACCEPT_LINE, url })
    }
    if (!alreadyOn && !canAccept) openPage()
    for (;;) {
      if (signal.aborted) throw new Error(JOIN_CANCELLED)
      if (canAccept && !accepted) {
        accepted = await acceptInvite(gh, this.deps.dataDir, path)
        // gh is signed in but sees no invite: a different account from git's, or GitHub is slow.
        if (!accepted && ++tries >= 3) openPage()
      }
      const r = await this.g(this.deps.dataDir, ['ls-remote', '--heads', '--', repo], 20_000)
      if (r.ok) return
      if (gitProblem(r.stderr) === 'sign-in') throw new Error(GITHUB_SIGN_IN_NEEDED)
      if (Date.now() - started > limit) throw new Error(alreadyOn || !opened ? STILL_NO_ACCESS : INVITE_NOT_ACCEPTED)
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, poll)
        t.unref?.()
        signal.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true })
      })
    }
  }

  /* ------------------------------------------------------------------ the owner's side of "add me" */

  private onAddMe(l: Live, payload: Record<string, unknown>): void {
    const ch = l.channel
    const nonce = typeof payload.nonce === 'string' ? payload.nonce.slice(0, 64) : ''
    if (!ch || !nonce || !isSharer(l.saved)) return
    const desk = l.add
    const seen = desk.seen.get(nonce)
    if (seen === 'running') return
    const now = this.now()
    if (now - desk.windowAt > 10_000) {
      desk.windowAt = now
      desk.answered = 0
    }
    if (++desk.answered > 10) return
    if (seen) return ch.broadcast('add-reply', { nonce, ...seen })
    while (desk.seen.size >= MAX_SEEN) desk.seen.delete(desk.seen.keys().next().value as string)
    desk.seen.set(nonce, 'running')
    ch.broadcast('add-wait', { nonce })
    // One gh at a time per project, in the order they asked.
    desk.chain = desk.chain.then(async () => {
      const result = await this.judgeAdd(l, nonce, payload.user, payload.proof).catch((): AddResult => 'failed')
      const reply = { result, owner: this.deps.name().trim().slice(0, 40) }
      desk.seen.set(nonce, reply)
      l.channel?.broadcast('add-reply', { nonce, ...reply })
    })
  }

  /** Only this Helm decides, from its own saved project. The repo never comes from the message. */
  private async judgeAdd(l: Live, nonce: string, user: unknown, proof: unknown): Promise<AddResult> {
    const saved = l.saved
    const name = typeof user === 'string' ? user : ''
    const holdsCurrent = proofMatches(saved.code, nonce, name, proof)
    if (!holdsCurrent && !(saved.retired ?? []).some((r) => proofMatches(r.code, nonce, name, proof))) return 'expired'
    if (!isGithubUser(name)) return 'failed'
    const path = githubPath(saved.repo)
    if (!path) return 'failed'
    this.ensureDataDir()
    const gh = this.deps.gh ?? runGh
    const fresh = holdsCurrent && saved.codeAt !== undefined && this.now() - saved.codeAt < CODE_ADDS_MS
    if (!fresh) return alreadyAdded(gh, this.deps.dataDir, path, name)
    const result = await addCollaborator(gh, this.deps.dataDir, path, name)
    if (result === 'invited') {
      l.note = `${name} was added to ${repoName(saved.repo)} on GitHub.`
      this.emit()
    }
    return result
  }

  /** Stop working together on it: leaves the room (the folder and its files stay). */
  async leave(req: { workspace: string }): Promise<void> {
    const workspace = String(req?.workspace ?? '')
    const l = this.live.get(workspace)
    this.store.projects = this.store.projects.filter((p) => p.workspace !== workspace)
    this.save()
    if (l) {
      this.live.delete(workspace)
      await this.close(l)
    }
    this.ensureTimer()
    this.emit()
  }

  async syncNow(req: { workspace: string }): Promise<SharedProject> {
    const l = this.require(req?.workspace)
    if (!l.sync) return this.project(l)
    const run = this.maybeSync(l, 'now')
    if (run) await run
    return this.project(l)
  }

  /** The user's answer to held files: share them (send anyway), or keep them on this computer (leave them out). */
  async decideHeld(req: { workspace: string; share: boolean }): Promise<SharedProject> {
    const l = this.require(req?.workspace)
    if (!l.sync) return this.project(l)
    l.sync.decide(req?.share === true)
    // Under a running turn the answer waits for its end (`maybeSync` remembers).
    const run = this.maybeSync(l, 'now')
    if (run) await run
    return this.project(l)
  }

  /** Start a Helm task in that workspace that merges the conflict (the window starts it). */
  async resolve(req: { workspace: string }): Promise<void> {
    const l = this.require(req?.workspace)
    if (!l.sync || l.status.state !== 'conflict') throw new Error('Nothing to merge right now.')
    const others = othersPresent(l, this.now()).map((p) => p.name)
    const named = others.length ? others : l.people.filter((p) => !p.me).map((p) => p.name)
    const chat: TogetherChatRequest = {
      workspace: l.saved.workspace,
      title: `Merge ${named[0] ? `${named[0]}’s` : 'your friend’s'} changes`,
      prompt: resolvePrompt({ branch: l.saved.branch, remote: 'origin', files: l.status.conflictFiles ?? [], others: named })
    }
    this.deps.push(TOGETHER_PUSH.startChat, chat)
  }

  /* ------------------------------------------------------------------ turns + locks */

  private liveOfDir(dir: string | undefined): Live | null {
    if (!dir) return null
    let real: string | null = null
    // Only the shared workspace itself: a workspace inside its folder (or its git repo) is a workspace of its own,
    // private until it is shared with its own code.
    for (const l of this.live.values()) {
      if (dir === l.saved.workspace) return l
      real ??= realPath(dir)
      if (real === realPath(l.saved.workspace)) return l
    }
    // A chat on its own private copy works in a folder outside the project: it still belongs to the project.
    let home: string | undefined
    try {
      home = this.deps.workspaceOf?.(dir)
    } catch {
      home = undefined
    }
    return home && home !== dir ? this.liveOfDir(home) : null
  }

  private liveOfChat(chatId: string): Live | null {
    const c = this.chatLive.get(chatId)
    if (c) return this.live.get(c.workspace) ?? null
    return this.liveOfDir(this.deps.chats.requestOf(chatId)?.projectDir)
  }

  /**
   * Awaited before a turn: never start one while a sync may still change the files (a rebase moves them).
   * Sending to GitHub changes none, so a turn does not wait for a long push. Friends see "working" from the
   * moment the message is sent, not only once this wait is over.
   */
  async beforeTurn(chatId: string): Promise<void> {
    const l = this.liveOfChat(chatId)
    if (!l) return
    const mark = { workspace: l.saved.workspace, at: this.now() }
    this.starting.set(chatId, mark)
    this.publish(l)
    // The turn never started (its chat was closed meanwhile): stop saying "working".
    setTimeout(() => {
      if (this.starting.get(chatId) !== mark) return
      this.starting.delete(chatId)
      const still = this.live.get(mark.workspace)
      if (still) this.publish(still)
    }, STARTING_MS + 50).unref?.()
    const sync = l.sync
    if (!sync?.moving) return
    const until = Date.now() + 20_000
    while (sync.moving && Date.now() < until) await new Promise((r) => setTimeout(r, 40))
  }

  onTurnStart(chatId: string): void {
    const l = this.liveOfChat(chatId)
    this.starting.delete(chatId)
    if (!l) return
    this.chatLive.set(chatId, { workspace: l.saved.workspace, editing: new Set(), step: '', plan: new Map(), changed: false, at: this.now() })
    this.publish(l)
  }

  /** Every event the window gets (ChatManager's forward): activity, plan, and "this turn changed files". */
  record(e: EngineEvent): void {
    const c = this.chatLive.get(e.chatId)
    if (!c) return
    const l = this.live.get(c.workspace)
    if (!l) return
    if (e.type === 'tool-start') {
      c.step = e.title
      c.at = this.now()
      this.publish(l)
    } else if (e.type === 'todos') {
      if (e.mode === 'replace') c.plan.clear()
      for (const item of e.items) {
        const old = c.plan.get(item.id)
        if (item.status === 'removed') c.plan.delete(item.id)
        else c.plan.set(item.id, { text: item.text ?? old?.text ?? '', status: item.status ?? old?.status ?? 'pending' })
      }
      c.at = this.now()
      this.publish(l)
    } else if (e.type === 'changes' && e.files.length > 0) {
      c.changed = true
    }
  }

  async onTurnEnd(chatId: string): Promise<void> {
    const c = this.chatLive.get(chatId)
    if (!c) return
    this.chatLive.delete(chatId)
    const l = this.live.get(c.workspace)
    if (!l) return
    this.publish(l)
    if (!l.sync) return
    if (c.changed) l.sync.noteTurn(this.deps.chats.requestOf(chatId)?.title ?? '')
    if (this.turnRunning(l)) return // the last turn in this folder syncs
    if (l.status.state === 'conflict') {
      // The Resolve chat (or the user) merged it: syncing picks up again.
      if (await l.sync.resolved()) await settled(l.sync.run())
      return
    }
    if (l.wantSync) {
      l.wantSync = false
      await settled(l.sync.run())
      return
    }
    if (c.changed) await settled(this.maybeSync(l, 'turn'))
  }

  /** The engines ask before an edit: refuse what someone else's Helm is editing; publish ours. */
  checkEdit(q: LockQuery): LockDecision {
    const dir = this.deps.chats.requestOf(q.chatId)?.projectDir ?? q.cwd
    const abs = isAbsolute(q.path) ? q.path : resolve(q.cwd ?? dir ?? '.', q.path)
    let real: string | null = null
    for (const l of this.live.values()) {
      let rel = inside(l.saved.root, abs)
      if (rel === null) {
        real ??= realPath(abs)
        rel = inside(l.realRoot, real)
      }
      if (rel === null || rel === '') continue
      const hit = editingConflict(l.people, [rel], this.now())
      if (hit) {
        this.deps.push(TOGETHER_PUSH.lockWait, { chatId: q.chatId, by: hit.by.name, path: rel })
        return { allow: false, reason: `${hit.by.name}'s Tinihero is editing ${rel}; wait or ask.` }
      }
      const c = this.chatLive.get(q.chatId)
      if (c && c.workspace === l.saved.workspace && !c.editing.has(rel)) {
        c.editing.add(rel)
        c.at = this.now()
        this.publish(l)
      }
      return { allow: true }
    }
    return { allow: true }
  }
}
