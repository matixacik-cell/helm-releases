/**
 * PresenceChannel: one shared project's live room (who is in, what their Helm does,
 * which files it edits), on Supabase Realtime presence + broadcast. Nothing is stored:
 * each Helm "tracks" its own Person; the server forgets it when the socket goes.
 *
 * Contract: join / update / onPeople /
 * leave + editingConflict. Additions: onStatus (offline), broadcast/onBroadcast (the
 * "I just pushed" nudge so the others pull at once instead of waiting for the timer).
 */
import { toAvatarBody, toAvatarColor, toAvatarShape } from '@shared/avatar'
import { toCharacterId } from '@shared/dot-characters'
import { FRESH_MS, initialOf, type Person } from '@shared/together'
import type { RealtimeClient, SocketStatus, Timers } from './realtime'

export interface PresenceChannel {
  /** `listenOnly`: in the room for broadcasts only, never in anyone's list of people. */
  join(room: string, me: Person, opts?: { listenOnly?: boolean }): Promise<void>
  /** Throttled inside (max ~2/s), heartbeat every 10 s. */
  update(me: Partial<Person>): void
  onPeople(cb: (people: Person[]) => void): () => void
  leave(): Promise<void>
  /** Addition: the connection went offline / came back. */
  onStatus(cb: (s: SocketStatus) => void): () => void
  /** Addition: a small message to everyone else in the room (never stored). */
  broadcast(event: string, payload: Record<string, unknown>): void
  onBroadcast(cb: (event: string, payload: Record<string, unknown>) => void): () => void
}

export const HEARTBEAT_MS = 10_000
export const UPDATE_MIN_MS = 500
/** How long join() waits for the room before it resolves anyway (it keeps trying behind). */
export const JOIN_WAIT_MS = 5_000

const MAX_PATHS = 50

/** Paths compare without case, with forward slashes, without a leading "./" (Mac/Windows file systems ignore case). */
export function normalizeEditPath(p: string): string {
  return p
    .replace(/\\/g, '/')
    .replace(/^(\.\/)+/, '')
    .replace(/\/{2,}/g, '/')
    .toLowerCase()
}

/**
 * Is someone else editing one of these paths right now? Fresh = heartbeat < 60 s.
 * File paths from the repo root.
 */
export function editingConflict(people: Person[], paths: string[], now: number): { by: Person; path: string } | null {
  for (const by of people) {
    if (by.me || now - by.at >= FRESH_MS || by.editing.length === 0) continue
    const theirs = new Set(by.editing.map(normalizeEditPath))
    for (const path of paths) if (theirs.has(normalizeEditPath(path))) return { by, path }
  }
  return null
}

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/[\r\n\t]+/g, ' ').slice(0, max) : '')

/** A person from the network (untrusted): every field checked and clipped. */
export function personFromMeta(meta: Record<string, unknown>): Person | null {
  const id = str(meta.id, 80)
  if (!id) return null
  const name = str(meta.name, 60).trim() || 'Someone'
  const editing = Array.isArray(meta.editing) ? meta.editing.filter((x): x is string => typeof x === 'string').slice(0, MAX_PATHS).map((x) => x.slice(0, 300)) : []
  const at = typeof meta.at === 'number' && Number.isFinite(meta.at) ? meta.at : 0
  return {
    id,
    name,
    initial: str(meta.initial, 4) || initialOf(name),
    me: false,
    working: meta.working === true,
    activity: str(meta.activity, 140),
    editing,
    at,
    ...(toAvatarColor(meta.color) ? { color: toAvatarColor(meta.color)! } : {}),
    ...(toAvatarShape(meta.shape) ? { shape: toAvatarShape(meta.shape)! } : {}),
    ...(toAvatarBody(meta.body) ? { body: toAvatarBody(meta.body)! } : {}),
    ...(toCharacterId(meta.character) ? { character: toCharacterId(meta.character)! } : {})
  }
}

/** What we track (the network copy of me: no `me` flag). */
function metaOf(p: Person): Record<string, unknown> {
  return { id: p.id, name: p.name, initial: p.initial, working: p.working, activity: p.activity, editing: p.editing.slice(0, MAX_PATHS), at: p.at, ...(p.color ? { color: p.color } : {}), ...(p.shape ? { shape: p.shape } : {}), ...(p.body ? { body: p.body } : {}), ...(p.character ? { character: p.character } : {}) }
}

type Metas = Map<string, Record<string, unknown>[]>

const refOf = (m: Record<string, unknown>) => (typeof m.phx_ref === 'string' ? m.phx_ref : '')

function metasOf(entry: unknown): Record<string, unknown>[] {
  const metas = (entry as { metas?: unknown } | null)?.metas
  return Array.isArray(metas) ? metas.filter((m): m is Record<string, unknown> => !!m && typeof m === 'object') : []
}

/** Phoenix Presence: presence_state replaces, presence_diff adds joins then removes leaves (by phx_ref). */
export function applyPresence(state: Metas, event: 'presence_state' | 'presence_diff', payload: Record<string, unknown>): void {
  if (event === 'presence_state') {
    state.clear()
    for (const [key, entry] of Object.entries(payload)) {
      const metas = metasOf(entry)
      if (metas.length) state.set(key, metas)
    }
    return
  }
  const joins = (payload.joins ?? {}) as Record<string, unknown>
  const leaves = (payload.leaves ?? {}) as Record<string, unknown>
  for (const [key, entry] of Object.entries(joins)) {
    const fresh = metasOf(entry)
    const refs = new Set(fresh.map(refOf))
    state.set(key, [...(state.get(key) ?? []).filter((m) => !refs.has(refOf(m))), ...fresh])
  }
  for (const [key, entry] of Object.entries(leaves)) {
    const gone = new Set(metasOf(entry).map(refOf))
    const left = (state.get(key) ?? []).filter((m) => !gone.has(refOf(m)))
    if (left.length) state.set(key, left)
    else state.delete(key)
  }
}

export interface PresenceChannelOptions {
  now?: () => number
  timers?: Timers
  heartbeatMs?: number
}

const realTimers: Timers = {
  setTimeout: (fn, ms) => {
    const t = setTimeout(fn, ms)
    t.unref?.()
    return t
  },
  clearTimeout: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
  setInterval: (fn, ms) => {
    const t = setInterval(fn, ms)
    t.unref?.()
    return t
  },
  clearInterval: (t) => clearInterval(t as ReturnType<typeof setInterval>)
}

/** A PresenceChannel on a (shared) RealtimeClient. */
export function createPresenceChannel(client: RealtimeClient, opts: PresenceChannelOptions = {}): PresenceChannel {
  const now = opts.now ?? Date.now
  const timers = opts.timers ?? realTimers
  const heartbeatMs = opts.heartbeatMs ?? HEARTBEAT_MS
  let room: string | null = null
  let me: Person | null = null
  const presence: Metas = new Map()
  /** Last known others (kept while offline so their avatars can fade, not vanish). */
  let others: Person[] = []
  const peopleCbs = new Set<(people: Person[]) => void>()
  const statusCbs = new Set<(s: SocketStatus) => void>()
  const castCbs = new Set<(event: string, payload: Record<string, unknown>) => void>()
  let lastTrack = 0
  let trailing: unknown = null
  let beat: unknown = null
  let offStatus: (() => void) | null = null
  let joinedOnce: (() => void) | null = null

  const people = (): Person[] => (me ? [{ ...me, me: true }, ...others] : [...others])
  const emit = () => {
    const list = people()
    for (const cb of peopleCbs) cb(list)
  }

  const rebuildOthers = () => {
    if (!me) return
    const next: Person[] = []
    for (const [key, metas] of presence) {
      if (key === me.id) continue
      // The newest meta wins (a re-track leaves the old one for a moment).
      const latest = [...metas].sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0))[0]
      const p = latest ? personFromMeta(latest) : null
      if (p && p.id === key) next.push(p)
    }
    next.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    others = next
    emit()
  }

  const track = () => {
    if (!room || !me) return
    trailing = null
    lastTrack = now()
    me = { ...me, at: lastTrack }
    client.push(room, 'presence', { type: 'presence', event: 'track', payload: metaOf(me) })
  }

  const scheduleTrack = () => {
    if (trailing) return
    const wait = UPDATE_MIN_MS - (now() - lastTrack)
    if (wait <= 0) track()
    else trailing = timers.setTimeout(track, wait)
  }

  return {
    join(r, person, joinOpts) {
      if (room) return Promise.resolve()
      const listenOnly = joinOpts?.listenOnly === true
      room = r
      me = { ...person, me: true, at: now() }
      presence.clear()
      others = []
      offStatus = client.onStatus((s) => {
        for (const cb of statusCbs) cb(s)
      })
      const joined = new Promise<void>((resolve) => {
        joinedOnce = resolve
        timers.setTimeout(resolve, JOIN_WAIT_MS)
      })
      client.join(r, {
        joinPayload: () => ({
          config: { broadcast: { self: false, ack: false }, presence: { key: me?.id ?? '' }, private: false }
        }),
        onJoined: () => {
          // The socket only reports changes: a room joined on an already-online socket would never hear "online".
          for (const cb of statusCbs) cb('online')
          if (!listenOnly) track()
          joinedOnce?.()
          joinedOnce = null
        },
        onMessage: (event, payload) => {
          if (event === 'presence_state' || event === 'presence_diff') {
            applyPresence(presence, event, payload)
            rebuildOthers()
          } else if (event === 'broadcast') {
            const name = typeof payload.event === 'string' ? payload.event : ''
            const body = payload.payload && typeof payload.payload === 'object' ? (payload.payload as Record<string, unknown>) : {}
            if (name) for (const cb of castCbs) cb(name, body)
          }
        }
      })
      if (!listenOnly) beat = timers.setInterval(() => track(), heartbeatMs)
      emit()
      return joined
    },
    update(patch) {
      if (!me) return
      const { id: _id, me: _me, at: _at, ...rest } = patch
      const next: Person = { ...me, ...rest, ...(rest.name !== undefined && rest.initial === undefined ? { initial: initialOf(rest.name) } : {}) }
      const changed = (Object.keys(rest) as (keyof Person)[]).some((k) => JSON.stringify(next[k]) !== JSON.stringify(me![k]))
      me = next
      if (!changed) return
      emit()
      scheduleTrack()
    },
    onPeople(cb) {
      peopleCbs.add(cb)
      return () => peopleCbs.delete(cb)
    },
    async leave() {
      const r = room
      room = null
      if (trailing) timers.clearTimeout(trailing)
      if (beat) timers.clearInterval(beat)
      trailing = beat = null
      offStatus?.()
      offStatus = null
      joinedOnce?.()
      joinedOnce = null
      if (r) {
        client.push(r, 'presence', { type: 'presence', event: 'untrack' })
        client.leave(r)
      }
      presence.clear()
      others = []
      me = null
    },
    onStatus(cb) {
      statusCbs.add(cb)
      return () => statusCbs.delete(cb)
    },
    broadcast(event, payload) {
      if (room) client.push(room, 'broadcast', { type: 'broadcast', event, payload })
    },
    onBroadcast(cb) {
      castCbs.add(cb)
      return () => castCbs.delete(cb)
    }
  }
}
