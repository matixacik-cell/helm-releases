/**
 * Repo Wiki: the contract between main, preload and the renderer.
 *
 * Helm reads a workspace (the user's project folder), plans a tree of pages
 * (Overview, How to run it, Architecture + one page per main folder, Data and
 * APIs, Glossary, Recent changes) and has the chat's brain write each page in
 * plain English first, with a "For builders" part below and the files it
 * cites. Pages are markdown files under ~/Helm/Wiki/<wiki-id>/.
 *
 * Pure types + constants (no imports beyond types), so every process can import it.
 */
import type { BrainId } from './engine'

export const WIKI_IPC = {
  /** invoke(WikiTarget) -> WikiState (null wiki = never generated) */
  get: 'helm:wiki:get',
  /** invoke() -> WikiListItem[] (every wiki Helm has made, for the workspace list) */
  list: 'helm:wiki:list',
  /** invoke(WikiTarget) -> WikiEstimate (what Generate would do: pages, files, rough size) */
  estimate: 'helm:wiki:estimate',
  /** invoke(WikiGenerateRequest) -> WikiState (starts; progress comes as events) */
  generate: 'helm:wiki:generate',
  /** invoke({ dir, pageId }) -> WikiState (rewrite one page) */
  regeneratePage: 'helm:wiki:regenerate-page',
  /** invoke({ dir }) -> WikiUpdateResult (Auto Update's work, on demand: only pages whose cited files changed) */
  update: 'helm:wiki:update',
  /** invoke({ dir }) -> void (stop a running generation; pages already written stay) */
  cancel: 'helm:wiki:cancel',
  /** invoke({ dir, pageId }) -> string (the page's markdown) */
  page: 'helm:wiki:page',
  /** invoke({ dir, options }) -> WikiState (Auto Update / Auto Export / Citation switches) */
  setOptions: 'helm:wiki:set-options',
  /** invoke({ dir, query }) -> WikiSearchHit[] (titles + text of this wiki's pages) */
  search: 'helm:wiki:search',
  /** invoke({ dir }) -> string (exported folder: <project>/.helm/wiki) */
  exportNow: 'helm:wiki:export',
  /** invoke({ dir, path }) -> void (show a cited file in Finder / Explorer; path from the workspace) */
  revealFile: 'helm:wiki:reveal-file',
  /** invoke({ dir }) -> void (Helm's own copy of the wiki in Finder) */
  revealWiki: 'helm:wiki:reveal-wiki',
  /** push: WikiEvent */
  event: 'helm:wiki:event'
} as const

export type WikiLanguage = 'en' | 'sk'

export const WIKI_LANGUAGES: readonly { id: WikiLanguage; label: string; promptName: string }[] = [
  { id: 'en', label: 'English', promptName: 'English' },
  { id: 'sk', label: 'Slovenčina', promptName: 'Slovak (slovenčina)' }
]

export interface WikiOptions {
  /** After new git commits, rewrite only the pages whose cited files changed. Off by default. */
  autoUpdate: boolean
  /** Copy the wiki into <project>/.helm/wiki/ after each generation or update. Off by default (it writes into the user's
* project). */
  autoExport: boolean
  /** The workspace's chats can look things up in the wiki (knowledge search; never dumped into context). On by default. */
  citation: boolean
}

export const DEFAULT_WIKI_OPTIONS: WikiOptions = { autoUpdate: false, autoExport: false, citation: true }

/** Which wiki: the workspace folder (absolute). */
export interface WikiTarget {
  dir: string
}

export type WikiPageStatus = 'planned' | 'writing' | 'done' | 'failed'

export interface WikiPage {
  /** Stable, file-name safe ("overview", "module-src-main"). */
  id: string
  title: string
  /** Parent page id (module pages sit under Architecture). */
  parent?: string
  /** What the page must explain (part of the writer's task). */
  goal: string
  /** Files the planner picked for it (workspace-relative, forward slashes). */
  sources: string[]
  /** Files the page cites (sources + any file path the writer named that exists). */
  cites: string[]
  status: WikiPageStatus
  updatedAt?: number
  error?: string
}

export interface WikiBrain {
  brain: BrainId
  model?: string
  effort?: string
}

export interface WikiMeta {
  version: 1
  /** Folder name under ~/Helm/Wiki ("<name>-<hash>"). */
  id: string
  /** The workspace folder. */
  dir: string
  /** Its folder name. */
  name: string
  language: WikiLanguage
  options: WikiOptions
  /** Brain the pages were last written with. */
  brain?: WikiBrain
  /** HEAD when the pages were last written (null = not a git repo). */
  commit: string | null
  /** Branch at that time (shown in the overview). */
  branch?: string
  generatedAt?: number
  updatedAt?: number
  pages: WikiPage[]
}

export type WikiRunKind = 'generate' | 'update' | 'page'

/** A generation / update in flight. */
export interface WikiRun {
  kind: WikiRunKind
  startedAt: number
  total: number
  done: number
  failed: number
  /** Pages being written right now (titles, for the shimmer line). */
  writing: string[]
  /** What it is doing before the writers start ("Reading the project…"). */
  phase: 'scanning' | 'writing' | 'finishing'
}

export interface WikiState {
  /** Where the wiki lives on disk (~/Helm/Wiki/<id>). */
  folder: string
  wiki: WikiMeta | null
  run: WikiRun | null
  /** Last finished run's one line ("Updated 2 pages", "Stopped: 3 of 9 pages written"). */
  lastNote?: string
  /** The workspace is a git repo (Auto Update needs one). */
  isRepo: boolean
  /** The knowledge search has this wiki (false while the knowledge engine is a stub). */
  indexed: boolean
}

export interface WikiListItem {
  dir: string
  name: string
  id: string
  language: WikiLanguage
  pages: number
  done: number
  generatedAt?: number
  running: boolean
}

export interface WikiEstimate {
  /** Files Helm will let the writers read (after ignores). */
  files: number
  /** Their total size in bytes. */
  bytes: number
  /** Planned pages (titles in order, with depth for the preview). */
  pages: { title: string; depth: number }[]
  /** Rough tokens the whole run reads + writes. */
  tokens: number
  /** Rough minutes, with pages written side by side. */
  minutes: number
  isRepo: boolean
  /** Files skipped by the rules (node_modules, build output, binaries, .env*). */
  skipped: number
}

export interface WikiGenerateRequest extends WikiTarget {
  language: WikiLanguage
  options: WikiOptions
  brain: WikiBrain
}

export interface WikiUpdateResult {
  /** Titles of rewritten pages. */
  updated: string[]
  /** Why nothing happened ("No new commits", "Not a git repo"). */
  note?: string
}

export interface WikiSearchHit {
  pageId: string
  title: string
  /** A short line around the match (plain text). */
  snippet: string
}

export type WikiEvent =
  /** Anything about this wiki changed (pages, run progress, options). */
  | { type: 'state'; dir: string; state: WikiState }
  /** Auto Update rewrote pages in the background ("Updated 2 pages"). */
  | { type: 'auto-updated'; dir: string; name: string; updated: string[] }

export interface WikiApi {
  get(dir: string): Promise<WikiState>
  list(): Promise<WikiListItem[]>
  estimate(dir: string): Promise<WikiEstimate>
  generate(req: WikiGenerateRequest): Promise<WikiState>
  regeneratePage(dir: string, pageId: string): Promise<WikiState>
  update(dir: string): Promise<WikiUpdateResult>
  cancel(dir: string): Promise<void>
  page(dir: string, pageId: string): Promise<string>
  setOptions(dir: string, options: Partial<WikiOptions>): Promise<WikiState>
  search(dir: string, query: string): Promise<WikiSearchHit[]>
  exportNow(dir: string): Promise<string>
  revealFile(dir: string, path: string): Promise<void>
  revealWiki(dir: string): Promise<void>
  onEvent(listener: (e: WikiEvent) => void): () => void
}

/** Page file name inside the wiki folder. */
export const pageFile = (id: string): string => `pages/${id}.md`
