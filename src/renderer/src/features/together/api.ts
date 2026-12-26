/**
 * Work together in the renderer: the bridge (window.helm.together, or a fake
 * for scenarios/tests) and ONE shared live list of shared projects, used by the
 * Together page, the sidebar avatars and the chat strip. Cached (memory +
 * localStorage) so everything draws at once; no polling: main pushes changes.
 * Every click shows its next state at once (Syncing…, Leaving) and main fills in.
 */
import { useEffect, useSyncExternalStore } from 'react'
import type { ChannelStatus, SharedProject, WorkspaceReadiness } from '@shared/together'
import type { TogetherApi as HelmTogetherApi } from '@shared/together'

let override: HelmTogetherApi | null = null

export function setTogetherApi(api: HelmTogetherApi | null): void {
  override = api
  resetTogetherStore()
}

export function togetherApi(): HelmTogetherApi | null {
  if (override) return override
  return (window as unknown as { helm?: { together?: HelmTogetherApi } }).helm?.together ?? null
}

const CACHE_KEY = 'helm.together.v1'

export interface TogetherState {
  projects: SharedProject[]
  /** true once main answered. */
  live: boolean
  error: string | null
  /** null = not known yet (first ever open). */
  channel: ChannelStatus | null
  /** By workspace folder. */
  readiness: Record<string, WorkspaceReadiness>
  /** This Helm's person id ('' until main answers): its default avatar comes from it. */
  meId: string
  /** By chat: the file this chat was refused because a friend is editing it. */
  lockWaits: Record<string, { by: string; path: string; at: number }>
}

const CHANNEL_KEY = 'helm.together.channel.v1'
const ME_KEY = 'helm.together.me.v1'
const READINESS_KEY = 'helm.together.readiness.v1'

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}
function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // no storage: it still works, from the live answer
  }
}

function readCache(): SharedProject[] {
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    // An older version cached a kind instead of `peopleOnly`.
    return raw ? (JSON.parse(raw) as (SharedProject & { kind?: string })[]).map((p) => (p.kind && p.kind !== 'git' ? { ...p, peopleOnly: true } : p)) : []
  } catch {
    return []
  }
}
function writeCache(p: SharedProject[]): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(p))
  } catch {
    // no storage: it still works, from the live list
  }
}

const EMPTY: TogetherState = { projects: [], live: false, error: null, channel: null, readiness: {}, meId: '', lockWaits: {} }
let state: TogetherState = EMPTY
let started = false
let stops: (() => void)[] = []
const listeners = new Set<() => void>()

function set(patch: Partial<TogetherState>): void {
  state = { ...state, ...patch }
  for (const l of [...listeners]) l()
}
function setChannel(channel: ChannelStatus): void {
  writeJson(CHANNEL_KEY, channel)
  set({ channel })
}
function setProjects(projects: SharedProject[]): void {
  writeCache(projects)
  set({ projects, live: true, error: null })
}

export function cleanError(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e)
  return m.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

export function ensureTogetherStore(): void {
  if (started) return
  started = true
  if (!override && !state.live) state = { ...state, projects: readCache() }
  state = {
    ...state,
    channel: state.channel ?? readJson<ChannelStatus | null>(CHANNEL_KEY, null),
    readiness: Object.keys(state.readiness).length ? state.readiness : readJson<TogetherState['readiness']>(READINESS_KEY, {}),
    meId: state.meId || readJson(ME_KEY, '')
  }
  const api = togetherApi()
  if (!api) return
  stops = [api.onChanged(setProjects), api.onChannelChanged(setChannel), api.onLockWait((e) => set({ lockWaits: { ...state.lockWaits, [e.chatId]: { by: e.by, path: e.path, at: Date.now() } } }))]
  void api.meId().then((meId) => (writeJson(ME_KEY, meId), set({ meId })), () => undefined)
  void api
    .list()
    .then(setProjects)
    .catch((e: unknown) => set({ live: true, error: cleanError(e) }))
}

export function resetTogetherStore(): void {
  for (const s of stops) s()
  stops = []
  started = false
  state = EMPTY
  for (const l of [...listeners]) l()
}

export function togetherState(): TogetherState {
  return state
}

function subscribe(l: () => void): () => void {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}

export function useTogether(): TogetherState {
  useEffect(() => ensureTogetherStore(), [])
  return useSyncExternalStore(subscribe, togetherState)
}

/**
 * The Together page is open: ask main about the live channel (now, and when the network
 * changes) and about these folders' readiness. Cached answers are already on screen.
 */
export function useTogetherLive(workspaces: string[]): void {
  useEffect(() => {
    const ask = () => {
      void togetherApi()?.channelStatus().then(setChannel, () => undefined)
    }
    ask()
    window.addEventListener('online', ask)
    window.addEventListener('offline', ask)
    return () => {
      window.removeEventListener('online', ask)
      window.removeEventListener('offline', ask)
    }
  }, [])
  const key = workspaces.join('\n')
  const sharedKey = state.projects.map((p) => p.workspace).join('\n')
  useEffect(() => {
    if (!key) return
    let live = true
    const ask = () => {
      void togetherApi()
        ?.readiness({ workspaces: key.split('\n') })
        .then((list) => {
          if (!live) return
          const readiness = { ...state.readiness }
          for (const r of list) readiness[r.workspace] = r
          writeJson(READINESS_KEY, readiness)
          set({ readiness })
        }, () => undefined)
    }
    ask()
    // Back from installing Git, or pushing the folder to GitHub in a terminal.
    window.addEventListener('focus', ask)
    return () => {
      live = false
      window.removeEventListener('focus', ask)
    }
  }, [key, sharedKey])
}

/* ------------------------------------------------------------------ actions */

const patchProject = (workspace: string, p: Partial<SharedProject>) =>
  set({ projects: state.projects.map((x) => (x.workspace === workspace ? { ...x, ...p } : x)) })

export async function syncNow(workspace: string): Promise<void> {
  const api = togetherApi()
  const cur = state.projects.find((p) => p.workspace === workspace)
  if (!api || !cur || cur.sync.state === 'syncing') return
  patchProject(workspace, { sync: { ...cur.sync, state: 'syncing' } })
  try {
    const p = await api.syncNow({ workspace })
    patchProject(workspace, p)
  } catch (e) {
    patchProject(workspace, { sync: { state: 'error', lastAt: cur.sync.lastAt, message: cleanError(e) } })
  }
}

/** The user's answer to held files: share them (send anyway), or keep them on this computer (leave them out). */
export async function decideHeld(workspace: string, share: boolean): Promise<void> {
  const api = togetherApi()
  const cur = state.projects.find((p) => p.workspace === workspace)
  if (!api || !cur) return
  // The card goes at once; main's next push says how it ended.
  const { held: _held, ...sync } = cur.sync
  patchProject(workspace, { sync: { ...sync, state: 'syncing', message: undefined } })
  try {
    patchProject(workspace, await api.decideHeld({ workspace, share }))
  } catch (e) {
    patchProject(workspace, { sync: { state: 'error', lastAt: cur.sync.lastAt, message: cleanError(e) } })
  }
}

export async function leaveProject(workspace: string): Promise<void> {
  const api = togetherApi()
  if (!api) return
  const before = state.projects
  set({ projects: before.filter((p) => p.workspace !== workspace) })
  try {
    await api.leave({ workspace })
  } catch (e) {
    set({ projects: before, error: cleanError(e) })
  }
}

/** New code for a project this Helm shared. Returns the short code, or null when it failed. */
export async function renewCode(workspace: string): Promise<string | null> {
  try {
    return (await togetherApi()?.renewCode({ workspace }))?.code ?? null
  } catch (e) {
    set({ error: cleanError(e) })
    return null
  }
}

export async function resolveConflict(workspace: string): Promise<void> {
  try {
    await togetherApi()?.resolve({ workspace })
  } catch (e) {
    set({ error: cleanError(e) })
  }
}
