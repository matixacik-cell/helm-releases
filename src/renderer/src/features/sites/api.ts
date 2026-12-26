/**
 * The Sites page's bridge (window.helm.sites) and its live state hook.
 * Screenshot scenarios swap in a fake with `setSitesApi`.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { HelmSitesApi, SiteInfo, SiteLogLine, SitePicture, SiteRun } from '@shared/sites'
import type { AppState } from '../../state/store'
import { chatDir } from '../../state/store'

let override: HelmSitesApi | null = null

export function setSitesApi(api: HelmSitesApi | null): void {
  override = api
}

export function sitesApi(): HelmSitesApi | null {
  if (override) return override
  return (window as unknown as { helm?: { sites?: HelmSitesApi } }).helm?.sites ?? null
}

/** Folders to look in: every workspace, then every no-folder chat's own folder. */
export function siteRoots(state: Pick<AppState, 'projects' | 'chats'>): string[] {
  const out = new Set<string>()
  for (const p of state.projects) out.add(p.path)
  for (const c of Object.values(state.chats)) {
    // An Own-copy chat's copy is its own site: its dev server runs next to the project's, on another port.
    if (c.copy) out.add(c.copy.cwd)
    if (c.projectId) continue
    const d = chatDir(state as AppState, c)
    if (d) out.add(d)
  }
  return [...out]
}

/**
 * A folder as a person reads it: home becomes "~" and a deep path keeps only its last
 * folders ("~/…/clients/bakery"). Mac, Linux and Windows paths.
 */
export function friendlyPath(dir: string, max = 32): string {
  const win = /^[A-Za-z]:\\/.test(dir)
  const sep = win ? '\\' : '/'
  const home = win ? /^[A-Za-z]:\\Users\\[^\\]+/i : /^\/(?:Users|home)\/[^/]+/
  const p = dir.replace(home, '~').replace(/[\\/]+$/, '')
  if (p.length <= max) return p
  const parts = p.split(sep)
  const head = parts[0] === '~' ? '~' : win ? parts[0] : ''
  for (let keep = parts.length - 2; keep >= 1; keep--) {
    const tail = parts.slice(-keep).join(sep)
    const out = `${head}${sep}…${sep}${tail}`
    if (out.length <= max || keep === 1) return out
  }
  return p
}

/** Which workspace / chat a site was found in (for the card's second line). */
export function rootLabel(state: Pick<AppState, 'projects' | 'chats'>, root: string): string {
  const p = state.projects.find((x) => x.path === root)
  if (p) return p.name
  const own = Object.values(state.chats).find((x) => x.copy?.cwd === root)
  if (own) return `${own.title} (own copy)`
  const c = Object.values(state.chats).find((x) => !x.projectId && x.dir === root)
  return c ? c.title : root.split(/[\\/]/).filter(Boolean).pop() ?? root
}

export interface SitesModel {
  sites: SiteInfo[]
  runs: Record<string, SiteRun>
  loading: boolean
  refresh: () => void
  start: (site: SiteInfo, phone?: boolean) => Promise<SiteRun | null>
  stop: (site: SiteInfo) => Promise<void>
  /** Log lines per site (fetched on demand, then live). */
  logs: (id: string) => SiteLogLine[]
  loadLogs: (id: string) => void
  error: string | null
}

// Keep the last list in this window while the rail is showing another area.
let lastSites: { api: HelmSitesApi | null; key: string; sites: SiteInfo[]; runs: Record<string, SiteRun> } | null = null

export function useSites(roots: string[], keepList = false): SitesModel {
  const api = sitesApi()
  const key = roots.join('\n')
  const cached = keepList && lastSites?.api === api && lastSites.key === key ? lastSites : null
  const [sites, setSites] = useState<SiteInfo[]>(() => cached?.sites ?? [])
  const [runs, setRuns] = useState<Record<string, SiteRun>>(() => cached?.runs ?? {})
  const [loadedKey, setLoadedKey] = useState<string | null>(() => cached?.key ?? null)
  const [loading, setLoading] = useState(!cached)
  const [error, setError] = useState<string | null>(null)
  const [logVersion, setLogVersion] = useState(0)
  const logStore = useRef(new Map<string, SiteLogLine[]>())

  useEffect(() => {
    if (keepList && loadedKey === key) lastSites = { api, key, sites, runs }
  }, [keepList, api, key, loadedKey, sites, runs])

  const refresh = useCallback(() => {
    if (!api) return setLoading(false)
    setLoading(true)
    void Promise.all([api.list({ dirs: key ? key.split('\n') : [] }), api.runs()])
      .then(([list, rs]) => {
        // Running sites from folders no longer listed (e.g. the AI started one elsewhere) still show.
        setLoadedKey(key)
        setSites(list)
        setRuns(Object.fromEntries(rs.map((r) => [r.id, r])))
        setError(null)
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false))
  }, [api, key])

  useEffect(() => refresh(), [refresh])

  useEffect(() => {
    if (!api) return
    const offRun = api.onRun((r) => setRuns((m) => ({ ...m, [r.id]: r })))
    const offLog = api.onLog(({ id, lines }) => {
      const cur = logStore.current.get(id)
      if (!cur) return // not open: fetched in full when opened
      const last = cur[cur.length - 1]?.seq ?? 0
      logStore.current.set(id, [...cur, ...lines.filter((l) => l.seq > last)].slice(-2000))
      setLogVersion((v) => v + 1)
    })
    return () => {
      offRun()
      offLog()
    }
  }, [api])

  const loadLogs = useCallback(
    (id: string) => {
      if (!api) return
      void api.logs(id).then((lines) => {
        logStore.current.set(id, lines)
        setLogVersion((v) => v + 1)
      })
    },
    [api]
  )

  const start = useCallback(
    async (site: SiteInfo, phone = false) => {
      if (!api) return null
      setRuns((m) => ({ ...m, [site.id]: { ...(m[site.id] ?? { id: site.id, by: 'user' as const }), status: site.needsInstall ? 'installing' : 'starting', phone, error: undefined } as SiteRun }))
      try {
        const r = await api.start({ dir: site.dir, phone })
        setRuns((m) => ({ ...m, [r.id]: r }))
        return r
      } catch (e) {
        const msg = e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e)
        setRuns((m) => ({ ...m, [site.id]: { id: site.id, status: 'failed', phone, by: 'user', error: msg } }))
        return null
      }
    },
    [api]
  )

  const stop = useCallback(
    async (site: SiteInfo) => {
      if (!api) return
      await api.stop(site.dir).catch(() => undefined)
    },
    [api]
  )

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const logs = useCallback((id: string) => logStore.current.get(id) ?? [], [logVersion])

  return useMemo(
    () => ({ sites, runs, loading, refresh, start, stop, logs, loadLogs, error }),
    [sites, runs, loading, refresh, start, stop, logs, loadLogs, error]
  )
}

/** "localhost:3000" for a run's URL. */
export function shortUrl(url: string | undefined): string {
  return (url ?? '').replace(/^https?:\/\//, '').replace(/\/$/, '')
}

/** "Updated 3 days ago", or null when Helm does not know. */
export function updatedWords(at: number | undefined, now = Date.now()): string | null {
  if (!at) return null
  const minutes = Math.floor(Math.max(0, now - at) / 60_000)
  if (minutes < 1) return 'Updated just now'
  const days = Math.floor(minutes / 1440)
  const [n, unit] = minutes < 60 ? [minutes, 'minute'] : days < 1 ? [Math.floor(minutes / 60), 'hour'] : days < 60 ? [days, 'day'] : days < 730 ? [Math.floor(days / 30.44), 'month'] : [Math.floor(days / 365.25), 'year']
  return `Updated ${n} ${unit}${n === 1 ? '' : 's'} ago`
}

export type SitesView = 'grid' | 'list'
const VIEW_KEY = 'helm.sites.view'

/** Grid or list, remembered on this computer. */
export function useSitesView(): [SitesView, (view: SitesView) => void] {
  const [view, setView] = useState<SitesView>(() => {
    try { return localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'grid' } catch { return 'grid' }
  })
  return [view, useCallback((next: SitesView) => {
    setView(next)
    try { localStorage.setItem(VIEW_KEY, next) } catch { /* no storage: this session only */ }
  }, [])]
}

// Pictures already shown in this window: coming back to the page draws them at once.
const seenPictures = new Map<string, string>()

/** Each site's picture by id: the saved one first, then a new one when the site changed or started running. */
export function useSitePictures(sites: SiteInfo[], runs: Record<string, SiteRun>, on: boolean): Record<string, string> {
  const api = sitesApi()
  const [pictures, setPictures] = useState<Record<string, string>>(() => Object.fromEntries(seenPictures))
  const asked = useRef(new Map<string, string>())
  const show = useCallback((p: SitePicture | null) => {
    if (!p) return
    seenPictures.set(p.id, p.src)
    setPictures((all) => (all[p.id] === p.src ? all : { ...all, [p.id]: p.src }))
  }, [])
  useEffect(() => (api && on ? api.onPicture(show) : undefined), [api, on, show])
  useEffect(() => {
    if (!api || !on) return
    for (const site of sites) {
      const state = `${site.updatedAt ?? 0}:${runs[site.id]?.status === 'running'}`
      if (asked.current.get(site.id) === state) continue
      asked.current.set(site.id, state)
      void api.picture(site.dir).then(show, () => undefined)
    }
  }, [api, on, sites, runs, show])
  return pictures
}
