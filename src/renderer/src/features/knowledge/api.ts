/**
 * The renderer's view of knowledge bases: `window.helm.knowledge` in the app,
 * a fake in screenshot scenarios. One small store (the list, kept fresh by the
 * main process's `changed` push) shared by the page, the composer and chips.
 */
import { useEffect, useSyncExternalStore } from 'react'
import { knowledgeMentions, type HelmKnowledgeApi, type KnowledgeBaseInfo } from '@shared/knowledge'

let override: HelmKnowledgeApi | null = null

/** Screenshot scenarios swap in a fake (never the user's real ~/Helm/Knowledge). */
export function setKnowledgeApi(api: HelmKnowledgeApi | null): void {
  override = api
  bases = null
  loading = null
}

export function knowledgeApi(): HelmKnowledgeApi | null {
  return override ?? (typeof window !== 'undefined' ? ((window as { helm?: { knowledge?: HelmKnowledgeApi } }).helm?.knowledge ?? null) : null)
}

let bases: KnowledgeBaseInfo[] | null = null
let loading: Promise<void> | null = null
const listeners = new Set<() => void>()
let unsubscribe: (() => void) | null = null

function set(next: KnowledgeBaseInfo[]): void {
  bases = next
  for (const l of listeners) l()
}

/** Ask main for the list again (after an action that does not push, or on open). */
export function refreshBases(): Promise<void> {
  const api = knowledgeApi()
  if (!api) return Promise.resolve()
  loading = api
    .list()
    .then(set)
    .catch(() => set(bases ?? []))
  return loading
}

function subscribe(l: () => void): () => void {
  listeners.add(l)
  if (!unsubscribe) {
    const api = knowledgeApi()
    if (api) unsubscribe = api.onChanged(set)
  }
  if (bases === null && !loading) void refreshBases()
  return () => listeners.delete(l)
}

const EMPTY: KnowledgeBaseInfo[] = []

/** Every knowledge base (null while the first list loads). */
export function useKnowledgeBases(): KnowledgeBaseInfo[] | null {
  const list = useSyncExternalStore(subscribe, () => bases)
  useEffect(() => {
    if (bases === null) void refreshBases()
  }, [])
  return list
}

export function useKnowledgeList(): KnowledgeBaseInfo[] {
  return useKnowledgeBases() ?? EMPTY
}

/** For tests. */
export function resetKnowledgeStore(): void {
  bases = null
  loading = null
  unsubscribe?.()
  unsubscribe = null
}

// ------------------------------------------------------------ the new-task draft

/** Bases picked in the home screen's composer before the chat exists (attached on its first send). */
let draft: string[] = []
const draftListeners = new Set<() => void>()

export function draftBases(): string[] {
  return draft
}

/** The bases a Tell Helm message is for: the draft's, or (edit and resend) the ones this chat has attached itself. */
export function tellBaseNames(chatId: string): string[] {
  const picked = draft.map((id) => bases?.find((b) => b.id === id)?.name).filter((n): n is string => !!n)
  return picked.length ? picked : (bases ?? []).filter((b) => b.chats.includes(chatId)).map((b) => b.name)
}

export function setDraftBases(ids: string[]): void {
  draft = ids
  for (const l of draftListeners) l()
}

export function useDraftBases(): string[] {
  return useSyncExternalStore(
    (l) => {
      draftListeners.add(l)
      return () => draftListeners.delete(l)
    },
    () => draft
  )
}

/** Normalised path compare (Windows is case-insensitive, trailing slashes ignored). */
export function samePath(a: string, b: string): boolean {
  const n = (p: string) => {
    const s = p.replace(/[\\/]+$/, '').replace(/\\/g, '/')
    return /^[a-z]:\//i.test(s) ? s.toLowerCase() : s
  }
  return n(a) === n(b)
}

/** `dir` is the workspace folder or inside it. */
export function inWorkspace(ws: string, dir: string | undefined): boolean {
  if (!dir) return false
  if (samePath(ws, dir)) return true
  const w = ws.replace(/[\\/]+$/, '').replace(/\\/g, '/')
  const d = dir.replace(/\\/g, '/')
  return /^[a-z]:\//i.test(w) ? d.toLowerCase().startsWith(`${w.toLowerCase()}/`) : d.startsWith(`${w}/`)
}

/** The bases a chat can search (attached to it, or to its workspace). */
export function basesForChat(all: readonly KnowledgeBaseInfo[], chatId: string | null, dir: string | undefined): KnowledgeBaseInfo[] {
  return all.filter((b) => (chatId !== null && b.chats.includes(chatId)) || b.workspaces.some((w) => inWorkspace(w, dir)))
}

/**
 * Right before a message goes out: attach the bases picked on the home screen
 * (a new chat) and every "@Base name" in the text. ChatManager then restarts the
 * brain with the knowledge tools if its bases changed.
 */
export async function attachBeforeSend(chatId: string, text: string, isNewChat: boolean): Promise<void> {
  const api = knowledgeApi()
  if (!api) return
  const all = bases ?? (await api.list().catch(() => []))
  const ids = new Set<string>(isNewChat ? draft : [])
  const named = knowledgeMentions(text, all.map((b) => b.name))
  for (const b of all) if (named.includes(b.name)) ids.add(b.id)
  if (isNewChat && draft.length) setDraftBases([])
  for (const id of ids) {
    const b = all.find((x) => x.id === id)
    if (b && !b.chats.includes(chatId)) await api.attachChat(id, chatId, true).catch(() => undefined)
  }
}
