/**
 * The skill market on screen: one shared copy of the catalog and the installed list, refreshed from
 * main (@shared/skill-market). Main says when the installed list changed (an update applied itself).
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import type { InstalledSkill, MarketCatalog, MarketInstalled, MarketMode } from '@shared/skill-market'

interface Snapshot {
  catalog: MarketCatalog | null
  loading: boolean
  installed: MarketInstalled | null
  /** Names with an action running (install, update, remove). */
  busy: ReadonlySet<string>
}

let snap: Snapshot = {
  catalog: null,
  loading: false,
  installed: null,
  busy: new Set()
}
const listeners = new Set<() => void>()
const emit = (next: Partial<Snapshot>) => {
  snap = { ...snap, ...next }
  for (const l of listeners) l()
}
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}
const api = () => (typeof window !== 'undefined' ? window.helm?.skillMarket : undefined)

async function loadInstalled(): Promise<void> {
  const a = api()
  if (!a) return
  const installed = await a.installed().catch(() => null)
  if (installed) emit({ installed })
}

async function loadCatalog(refresh = false): Promise<void> {
  const a = api()
  if (!a || snap.loading) return
  emit({ loading: true })
  const catalog = await a.catalog({ refresh }).catch(() => ({
    skills: snap.catalog?.skills ?? [],
    fetchedAt: snap.catalog?.fetchedAt ?? null,
    error: 'Tinihero could not read the skill market. Try again in a minute.'
  }))
  emit({ catalog, loading: false })
}

async function reloadCatalog(): Promise<void> {
  const a = api()
  if (!a || snap.loading) return
  const catalog = await a.catalog({ cached: true }).catch(() => null)
  if (catalog) emit({ catalog })
}

async function withBusy<T>(key: string, run: () => Promise<T>): Promise<T> {
  emit({ busy: new Set([...snap.busy, key]) })
  try {
    return await run()
  } finally {
    const rest = new Set(snap.busy)
    rest.delete(key)
    emit({ busy: rest })
    void loadInstalled()
  }
}

let changeHooked = false
function hookChanges(onChange: () => void): void {
  if (changeHooked) return
  const a = api()
  if (!a) return
  changeHooked = true
  a.onChanged(() => {
    void loadInstalled()
    // Newest dates (and other catalog changes) arrive later: re-read the cached list, no download.
    if (snap.catalog) void reloadCatalog()
    onChange()
  })
}

const NOTHING = () => undefined

/** The installed list (Yours). `onChange` = main changed something (the / menu needs a reload too). Keep it stable. */
export function useInstalledSkills(onChange: () => void = NOTHING) {
  const s = useSyncExternalStore(subscribe, () => snap)
  useEffect(() => {
    if (onChange !== NOTHING) hookChanges(onChange)
  }, [onChange])
  useEffect(() => {
    void loadInstalled()
  }, [])
  return s
}

/** Browse: the catalog, read when the view opens. */
export function useMarketCatalog() {
  const s = useSyncExternalStore(subscribe, () => snap)
  useEffect(() => {
    if (!snap.catalog) void loadCatalog()
  }, [])
  const refresh = useCallback(() => loadCatalog(true), [])
  return { catalog: s.catalog, loading: s.loading, refresh }
}

export const marketActions = {
  install: (id: string, mode: MarketMode): Promise<InstalledSkill> => withBusy(id, () => api()!.install({ id, mode })),
  remove: (name: string): Promise<void> => withBusy(name, () => api()!.remove(name)),
  setMode: (name: string, mode: MarketMode): Promise<void> => withBusy(name, () => api()!.setMode({ name, mode })),
  update: (name: string): Promise<InstalledSkill> => withBusy(name, () => api()!.update(name)),
  check: (): Promise<MarketInstalled> =>
    withBusy('check', async () => {
      const r = await api()!.check()
      emit({ installed: r })
      return r
    })
}

/** "2 hours ago" for the Checked / Updated lines. */
export function ago(ms: number | null | undefined, now = Date.now()): string {
  if (!ms) return 'never'
  const m = Math.round((now - ms) / 60000)
  if (m < 1) return 'just now'
  if (m < 60) return m === 1 ? '1 minute ago' : `${m} minutes ago`
  const h = Math.round(m / 60)
  if (h < 24) return h === 1 ? '1 hour ago' : `${h} hours ago`
  const d = Math.round(h / 24)
  return d === 1 ? 'yesterday' : `${d} days ago`
}

/** Publisher logos (the GitHub owner's avatar), fetched once by main and kept here for the session. */
const avatars = new Map<string, string | null>()
const avatarAsks = new Map<string, Promise<string | null>>()

export function useAvatar(owner: string | undefined): string | null {
  const key = owner?.toLowerCase() ?? ''
  const [url, setUrl] = useState<string | null>(() => avatars.get(key) ?? null)
  useEffect(() => {
    if (!key) return
    if (avatars.has(key)) return void setUrl(avatars.get(key) ?? null)
    const a = api()
    if (!a) return
    let live = true
    let ask = avatarAsks.get(key)
    if (!ask) {
      ask = a.avatar(key).catch(() => null)
      avatarAsks.set(key, ask)
    }
    void ask.then((u) => {
      avatars.set(key, u)
      if (live) setUrl(u)
    })
    return () => {
      live = false
    }
  }, [key])
  return url
}
