/**
 * Knowledge bases: the contract between main, preload and the renderer.
 *
 * A knowledge base is a named collection of sources (files and folders, web
 * pages, pasted notes) kept as plain files under ~/Helm/Knowledge/<name>/ and
 * searched with a local full-text index (SQLite FTS5, BM25; no cloud, no
 * embeddings). It is never dumped into a chat's context: a chat with a base
 * attached (through its workspace, or to the chat itself) gets two tools,
 * knowledge_search and knowledge_read, and the sources it used show as small
 * citation chips under the answer.
 *
 * Pure types + constants, so every process can import it.
 */

export const KNOWLEDGE_IPC = {
  /** invoke() -> KnowledgeBaseInfo[] */
  list: 'helm:knowledge:list',
  /** invoke({name, icon?}) -> KnowledgeBaseInfo */
  create: 'helm:knowledge:create',
  /** invoke({id, name?, icon?}) -> KnowledgeBaseInfo */
  update: 'helm:knowledge:update',
  /** invoke(id) -> void (deletes the folder: the user's copies of the sources, never the originals) */
  remove: 'helm:knowledge:remove',
  /** invoke({id, paths}) -> AddResult (files and folders, copied in) */
  addPaths: 'helm:knowledge:add-paths',
  /** invoke({id, url}) -> AddResult (fetched, readable text saved as .md) */
  addUrl: 'helm:knowledge:add-url',
  /** invoke({id, title, text}) -> AddResult */
  addNote: 'helm:knowledge:add-note',
  /** invoke({id, sourceId}) -> KnowledgeBaseInfo */
  removeSource: 'helm:knowledge:remove-source',
  /** invoke({id, sourceId}) -> SourcePreview */
  preview: 'helm:knowledge:preview',
  /** invoke({id, dir, on}) -> KnowledgeBaseInfo (attach to / detach from a workspace folder) */
  attachWorkspace: 'helm:knowledge:attach-workspace',
  /** invoke({id, chatId, on}) -> KnowledgeBaseInfo (attach to / detach from one chat) */
  attachChat: 'helm:knowledge:attach-chat',
  /** invoke({query, ids?}) -> KnowledgeHit[] (the page's own search box) */
  search: 'helm:knowledge:search',
  /** invoke({id, sourceId?}) -> void: show it in Finder / Explorer */
  reveal: 'helm:knowledge:reveal',
  /** invoke({base, path}) -> void: open a cited source with its own app */
  openSource: 'helm:knowledge:open-source',
  /** invoke('files' | 'folder') -> string[] (native picker; [] when cancelled) */
  pick: 'helm:knowledge:pick',
  /** push: KnowledgeBaseInfo[] (any base changed) */
  changed: 'helm:knowledge:changed'
} as const

/** What a source is; drives extraction and its icon. */
export type SourceKind = 'markdown' | 'text' | 'csv' | 'code' | 'html' | 'pdf' | 'docx' | 'xlsx' | 'pptx' | 'image' | 'web' | 'note'

export interface KnowledgeSource {
  /** Stable short id (inside its base). */
  id: string
  kind: SourceKind
  /** What the user sees: the file name, the page title, the note title. */
  title: string
  /** Where it lives, relative to the base folder (always with "/"), e.g. "files/handbook.pdf". */
  path: string
  /** The folder it came in with ("Recipes" for files/Recipes/...); groups the list. */
  group?: string
  /** Web pages: where it was fetched from. */
  url?: string
  /** Size of the stored file. */
  bytes: number
  addedAt: number
  /** Indexed chunks (0 = nothing searchable, e.g. an image). */
  chunks: number
  /** The extracted text cache, relative to the base folder ("text/<id>.md"), for kinds that are not text already. */
  textPath?: string
  /** It was stored but its text could not be read (plain English). */
  error?: string
}

/** One of the line icons a base can have (Lucide names, drawn by the renderer). */
export const KNOWLEDGE_ICONS = ['book', 'library', 'file-text', 'folder', 'globe', 'code', 'notebook', 'graduation', 'briefcase', 'flask'] as const
export type KnowledgeIcon = (typeof KNOWLEDGE_ICONS)[number]

export interface KnowledgeBaseInfo {
  id: string
  name: string
  icon: KnowledgeIcon
  /** Absolute folder (~/Helm/Knowledge/<name>). */
  dir: string
  /** Workspace folders it is attached to (absolute paths): every chat there can search it. */
  workspaces: string[]
  /** Chats it is attached to on their own (Helm chat ids). */
  chats: string[]
  sources: KnowledgeSource[]
  /** Total bytes of the stored sources. */
  bytes: number
  createdAt: number
  updatedAt: number
}

export interface AddResult {
  base: KnowledgeBaseInfo
  /** Sources added (or replaced: the same name added again). */
  added: number
  /** Plain-English reasons for files that were left out (unsupported, too big...). */
  skipped: string[]
}

export interface SourcePreview {
  title: string
  kind: SourceKind
  /** The readable text (markdown), clipped to PREVIEW_MAX_CHARS. Empty for images. */
  text: string
  truncated: boolean
  /** Absolute path of the stored file (images are shown from it). */
  file: string
}

export const PREVIEW_MAX_CHARS = 60_000

export interface KnowledgeHit {
  baseId: string
  baseName: string
  sourceId: string
  title: string
  /** "<Base name>/<path in base>": what the AI passes to knowledge_read. */
  ref: string
  kind: SourceKind
  /** First line of the chunk in the source's readable text (1-based). */
  line: number
  /** The chunk text (clipped). */
  text: string
  /** BM25 rank (lower = better, SQLite's convention). */
  rank: number
}

/** A source the AI used in a turn (citation chip under the answer). */
export interface KnowledgeCitation {
  baseId: string
  baseName: string
  sourceId: string
  title: string
  kind: SourceKind
  /** Path inside the base ("files/handbook.pdf"). */
  path: string
}

/** What a chat's engine needs to give its AI the knowledge tools. */
export interface KnowledgeAccess {
  /** Control API base URL, http://127.0.0.1:<port>. */
  url: string
  /** Bearer token (random per launch; never log it). */
  token: string
  /** Folder with `helm-knowledge` (CLI) and `helm-knowledge-mcp`. */
  binDir: string
  /** Node runtime for the tools (Helm's own Electron as Node). */
  nodePath: string
  /** The bases this chat can search (named in its starter note). Empty = no read tools, only saving. */
  bases: { id: string; name: string; items: number }[]
  /** The chat may save to knowledge bases when the person asks (knowledge_add). Never automation runs. */
  add?: boolean
}

/** Upload limits: documents 150 MB, images 20 MB, everything else 50 MB. */
export const SIZE_LIMITS = { document: 150 * 1024 * 1024, image: 20 * 1024 * 1024, other: 50 * 1024 * 1024 } as const
/** A folder adds at most this many files (node_modules, .git and hidden files are skipped). */
export const MAX_FOLDER_FILES = 2000

/** "@Bakery handbook" in a message attaches that base to the chat (case-insensitive, spaces allowed). */
export function knowledgeMentions(text: string, names: readonly string[]): string[] {
  const found = new Set<string>()
  const taken: [number, number][] = []
  // Longest names first, so "@Bakery handbook" never also counts as "@Bakery".
  const sorted = [...names].sort((a, b) => b.length - a.length)
  const lower = text.toLowerCase()
  for (const name of sorted) {
    const needle = `@${name.toLowerCase()}`
    for (let at = lower.indexOf(needle); at !== -1; at = lower.indexOf(needle, at + 1)) {
      const end = at + needle.length
      const before = at === 0 ? ' ' : lower[at - 1]!
      const after = lower[end] ?? ' '
      if (!/[\s([{"'“]/.test(before) || /[\p{L}\p{N}_-]/u.test(after)) continue
      if (taken.some(([a, b]) => at < b && end > a)) continue
      taken.push([at, end])
      found.add(name)
    }
  }
  return names.filter((n) => found.has(n))
}

/** "12 items", "1 item". */
export function itemCount(n: number): string {
  return `${n} ${n === 1 ? 'item' : 'items'}`
}

/** "1.4 MB", "820 KB", "<1 KB", "0 KB". */
export function formatBytes(n: number): string {
  if (n > 0 && n < 1024) return '<1 KB'
  if (n >= 1024 * 1024 * 1024) return `${(n / (1024 * 1024 * 1024)).toFixed(1)} GB`
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`
  return `${Math.round(n / 1024)} KB`
}

/** `window.helm.knowledge` (src/main/knowledge/preload-api.ts). */
export interface HelmKnowledgeApi {
  list(): Promise<KnowledgeBaseInfo[]>
  create(name: string, icon?: KnowledgeIcon): Promise<KnowledgeBaseInfo>
  update(id: string, patch: { name?: string; icon?: KnowledgeIcon }): Promise<KnowledgeBaseInfo>
  remove(id: string): Promise<void>
  addPaths(id: string, paths: string[]): Promise<AddResult>
  addUrl(id: string, url: string): Promise<AddResult>
  addNote(id: string, title: string, text: string): Promise<AddResult>
  removeSource(id: string, sourceId: string): Promise<KnowledgeBaseInfo>
  preview(id: string, sourceId: string): Promise<SourcePreview>
  attachWorkspace(id: string, dir: string, on: boolean): Promise<KnowledgeBaseInfo>
  attachChat(id: string, chatId: string, on: boolean): Promise<KnowledgeBaseInfo>
  search(query: string, ids?: string[]): Promise<KnowledgeHit[]>
  reveal(id: string, sourceId?: string): Promise<void>
  openSource(base: string, path: string): Promise<void>
  pick(mode: 'files' | 'folder'): Promise<string[]>
  onChanged(listener: (bases: KnowledgeBaseInfo[]) => void): () => void
}
