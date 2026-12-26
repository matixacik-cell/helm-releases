/**
 * window.helm.copies, the new-task chip's choice, and a live hook for one copy.
 * Screenshot scenarios swap in a fake with `setCopiesApi`.
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import type { CopyInfo, HelmCopiesApi } from '@shared/copies'

let override: HelmCopiesApi | null = null

export function setCopiesApi(api: HelmCopiesApi | null): void {
  override = api
}

export function copiesApi(): HelmCopiesApi | null {
  if (override) return override
  return (window as unknown as { helm?: { copies?: HelmCopiesApi } }).helm?.copies ?? null
}

export const cleanError = (e: unknown, fallback: string): string =>
  e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '') : fallback

/* ---- the chip's choice for the next new task (one project at a time; Local is the default) ---- */

let draftProject: string | null = null
const listeners = new Set<() => void>()
const changed = () => listeners.forEach((l) => l())

export function setDraftCopy(projectId: string, on: boolean): void {
  draftProject = on ? projectId : null
  changed()
}

export function wantsCopy(projectId: string | null): boolean {
  return !!projectId && draftProject === projectId
}

export function clearDraftCopy(): void {
  draftProject = null
  changed()
}

export function useDraftCopy(projectId: string | null): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => wantsCopy(projectId)
  )
}

/* ---- one copy, kept fresh ---- */

/** A copy's status. Re-read when main says it changed and whenever `tick` does (a turn ended). */
export function useCopy(id: string | undefined, tick: unknown): { info: CopyInfo | null; refresh: () => void } {
  const [info, setInfo] = useState<CopyInfo | null>(null)
  const refresh = useCallback(() => {
    if (!id) return
    void copiesApi()?.get(id).then(setInfo).catch(() => undefined)
  }, [id])
  useEffect(refresh, [refresh, tick])
  useEffect(() => {
    if (!id) return
    return copiesApi()?.onEvent((changedId) => changedId === id && refresh())
  }, [id, refresh])
  return { info, refresh }
}
