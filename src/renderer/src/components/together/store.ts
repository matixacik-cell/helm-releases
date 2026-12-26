/**
 * Work together, window side: which sheet is open (Share / Join), the latest shared
 * projects from main, and adding a joined folder as a workspace (once). A tiny module
 * store so the workspace menu, the / menu and the together bridge can open sheets without
 * threading props. The Together page itself (people, avatars, activity) lives elsewhere.
 */
import { useSyncExternalStore } from 'react'
import type { SharedProject, TogetherApi } from '@shared/together'
import type { Project } from '../../types'
import { projectFromPath } from '../../state/controller'
import type { Action } from '../../state/store'

export type TogetherSheet = { kind: 'share'; workspace: string } | { kind: 'join'; code: string } | null

let sheet: TogetherSheet = null
let shared: SharedProject[] = []
const listeners = new Set<() => void>()
const notify = () => {
  for (const l of listeners) l()
}
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** `window.helm.together` (missing in screenshots and unit tests). */
export function togetherApi(): TogetherApi | undefined {
  return (globalThis as { helm?: { together?: TogetherApi } }).helm?.together
}

export function openShareSheet(workspace: string): void {
  sheet = { kind: 'share', workspace }
  notify()
}

export function openJoinSheet(code = ''): void {
  sheet = { kind: 'join', code }
  notify()
}

export function closeTogetherSheet(): void {
  if (!sheet) return
  sheet = null
  notify()
}

export function useTogetherSheet(): TogetherSheet {
  return useSyncExternalStore(subscribe, () => sheet)
}

export function setSharedProjects(list: SharedProject[]): void {
  shared = list
  notify()
}

export function useSharedProjects(): SharedProject[] {
  return useSyncExternalStore(subscribe, () => shared)
}

const samePath = (a: string, b: string) => a.replace(/[\\/]+$/, '') === b.replace(/[\\/]+$/, '')

/** Folders being added right now (an add from the Join sheet and one from the bridge never double up). */
const adding = new Map<string, string>()

/** The workspace for a folder: the one the user has, or a new one (named after the folder). Returns its id. */
export function ensureWorkspace(projects: Project[], dispatch: (a: Action) => void, path: string): string {
  const found = projects.find((p) => samePath(p.path, path))
  if (found) {
    adding.delete(path)
    return found.id
  }
  const pending = adding.get(path)
  if (pending) return pending
  const project = projectFromPath(path)
  adding.set(path, project.id)
  dispatch({ type: 'project/add', project })
  return project.id
}

/** GitHub's "Collaborators" page for a repo URL, or null for any other host. */
export function githubAccessUrl(repo: string | null): string | null {
  const m = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(repo ?? '')
  return m ? `https://github.com/${m[1]}/${m[2]}/settings/access` : null
}

/** "https://github.com/a/rescue-animals" -> { name: 'rescue-animals', owner: 'a' }; a path -> its folder. */
export function repoLabel(repo: string | null): { name: string; owner: string | null } {
  const gh = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(repo ?? '')
  if (gh) return { name: gh[2]!, owner: gh[1]! }
  const last = (repo ?? '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? ''
  return { name: last.replace(/\.git$/i, '') || 'project', owner: null }
}
