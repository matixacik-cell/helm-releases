/**
 * The connector list and the market on screen: one shared copy (the MCP tab, Settings'
 * pointer and the + menu show the same thing), refreshed from main. Definitions and
 * secrets never come here, only masked info.
 */
import { useCallback, useEffect, useSyncExternalStore } from 'react'
import type { ConnectorCheck, ConnectorInfo, ConnectorList, ConnectorRef, MarketView } from '@shared/connectors'

interface Snapshot {
  list: ConnectorList | null
  checking: ReadonlySet<string>
  market: MarketView | null
  /** Fetching GitHub's list right now. */
  refreshing: boolean
}

let snapshot: Snapshot = { list: null, checking: new Set(), market: null, refreshing: false }
const listeners = new Set<() => void>()
const emit = (next: Partial<Snapshot>) => {
  snapshot = { ...snapshot, ...next }
  for (const l of listeners) l()
}
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}
const api = () => (typeof window !== 'undefined' ? window.helm?.connectors : undefined)

export const connectorKey = (c: Pick<ConnectorRef, 'scope' | 'name'>) => `${c.scope}:${c.name}`

async function refresh(dir: string | undefined): Promise<ConnectorList | null> {
  const a = api()
  if (!a) return null
  const list = await a.list(dir ?? null).catch(() => null)
  if (list) emit({ list })
  return list
}

function applyCheck(c: ConnectorRef, check: ConnectorCheck | null): void {
  const list = snapshot.list
  if (!list || !check) return
  const put = (rows: ConnectorInfo[]) => rows.map((r) => (r.scope === c.scope && r.name === c.name && r.fingerprint === c.fingerprint ? { ...r, check } : r))
  emit({ list: { ...list, helm: put(list.helm ?? []), user: put(list.user), project: put(list.project) } })
}

async function check(c: ConnectorRef, dir: string | undefined): Promise<void> {
  const a = api()
  const key = connectorKey(c)
  if (!a || snapshot.checking.has(key)) return
  emit({ checking: new Set([...snapshot.checking, key]) })
  const result = await a.check({ scope: c.scope, name: c.name, ...(dir ? { dir, fingerprint: c.fingerprint } : {}) }).catch(() => null)
  if (c.scope === 'project' && !result && snapshot.list?.dir === dir) await refresh(dir)
  else applyCheck(c, result)
  const rest = new Set(snapshot.checking)
  rest.delete(key)
  emit({ checking: rest })
}

/** The list for this folder, kept fresh when Helm comes back to the front. */
export function useConnectors(dir: string | undefined) {
  const snap = useSyncExternalStore(subscribe, () => snapshot)
  const reload = useCallback(() => refresh(dir), [dir])
  useEffect(() => {
    void reload()
    window.addEventListener('focus', reload)
    return () => window.removeEventListener('focus', reload)
  }, [reload])
  const checkOne = useCallback((c: ConnectorRef) => check(c, dir), [dir])
  return { list: snap.list?.dir === (dir ?? null) ? snap.list : null, checking: snap.checking, reload, check: checkOne }
}

async function loadMarket(): Promise<void> {
  const a = api()
  if (!a) return
  const market = await a.market().catch(() => null)
  if (market) emit({ market })
}

/** Fetch GitHub's registry again (main allows it at most daily unless the list is empty). */
export async function refreshRegistry(): Promise<void> {
  const a = api()
  if (!a || snapshot.refreshing) return
  emit({ refreshing: true })
  const registry = await a.refreshRegistry().catch(() => null)
  emit({ refreshing: false, ...(registry && snapshot.market ? { market: { ...snapshot.market, registry } } : {}) })
}

/** Featured + the cached registry; asks main to refresh a stale registry once per open (`fresh`, where that list shows). */
export function useMarket(fresh = true) {
  const snap = useSyncExternalStore(subscribe, () => snapshot)
  useEffect(() => {
    void loadMarket().then(() => {
      const r = snapshot.market?.registry
      if (fresh && r && (r.fetchedAt === null || Date.now() - r.fetchedAt > 24 * 60 * 60 * 1000)) void refreshRegistry()
    })
  }, [fresh])
  return { market: snap.market, refreshing: snap.refreshing, reload: loadMarket }
}

export function canCheck(c: ConnectorInfo): boolean {
  return c.missingVars.length === 0 && !c.helm?.missing
}

export const connectorsApi = api
