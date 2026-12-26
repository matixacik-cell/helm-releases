/**
 * The Repo Wiki page's link to main: `window.helm.wiki`, or a fake one that
 * screenshot scenarios install (no disk, no brains).
 */
import { useCallback, useEffect, useState } from 'react'
import type { WikiApi, WikiState } from '@shared/wiki'

let override: WikiApi | null = null

/** Screenshots: replace the IPC with canned data. */
export function setWikiApi(api: WikiApi | null): void {
  override = api
}

export function wikiApi(): WikiApi {
  return override ?? window.helm.wiki
}

/** A workspace's wiki state, kept live by `helm:wiki:event`. */
export function useWikiState(dir: string | null): { state: WikiState | null; error: string | null; reload: () => void } {
  const [state, setState] = useState<WikiState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const reload = useCallback(() => setTick((t) => t + 1), [])
  useEffect(() => {
    setState(null)
    setError(null)
    if (!dir) return
    let alive = true
    const api = wikiApi()
    api.get(dir).then(
      (s) => alive && setState(s),
      (e: unknown) => alive && setError(ipcMessage(e))
    )
    const off = api.onEvent((e) => {
      if (alive && e.type === 'state' && e.dir === dir) setState(e.state)
    })
    return () => {
      alive = false
      off()
    }
  }, [dir, tick])
  return { state, error, reload }
}

export const ipcMessage = (err: unknown): string =>
  err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(err)
