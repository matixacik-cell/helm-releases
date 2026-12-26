/**
 * KnowledgeStore: knowledge bases as plain folders under ~/Helm/Knowledge
 * (Electron-free, unit-tested on scratch folders):
 *
 *   ~/Helm/Knowledge/
 *     .index.sqlite            the search index (a cache; rebuilt from the files)
 *     Bakery handbook/
 *       knowledge.json         name, icon, where it is attached, the source list
 *       files/                 copies of the files and folders the user added
 *       web/<page>.md          web pages, saved as readable text
 *       notes/<note>.md        pasted notes
 *       text/<source id>.md    extracted text of PDFs, Word, Excel, PowerPoint, HTML
 *
 * The user can open it in Finder: editing a file there is picked up by the next rescan,
 * and a file dropped into files/, web/ or notes/ becomes a new source.
 */
import { randomBytes } from 'node:crypto'
import { copyFile } from 'node:fs/promises'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  KNOWLEDGE_ICONS,
  MAX_FOLDER_FILES,
  PREVIEW_MAX_CHARS,
  type AddResult,
  type KnowledgeBaseInfo,
  type KnowledgeHit,
  type KnowledgeIcon,
  type KnowledgeSource,
  type SourceKind,
  type SourcePreview
} from '@shared/knowledge'
import { chunkText, type Chunk } from './chunk'
import { nativeChunks, nativeHtml, nativeIndexCommand, nativeIndexFile } from './native-text'
import { ExtractError, extractFile, htmlToMarkdown, isPlainText, kindOfFile, sizeLimit } from './extract'
import { KnowledgeIndex } from './index-db'

export class KnowledgeError extends Error {}

export interface FetchedPage {
  /** After redirects. */
  url: string
  contentType: string
  body: Buffer
}

export interface KnowledgeStoreOptions {
  /** ~/Helm/Knowledge */
  root: string
  /** Fetch a web page (tests pass a fake). Default: global fetch, 20 s, 10 MB. */
  fetchPage?: (url: string) => Promise<FetchedPage>
  now?: () => number
  /** bin/index-worker.mjs: big imports are written to the index on its thread. Without it they are written here. */
  workerFile?: string
}

/** knowledge.json */
interface BaseFile {
  version: 1
  id: string
  name: string
  icon: KnowledgeIcon
  createdAt: number
  updatedAt: number
  workspaces: string[]
  chats: string[]
  sources: KnowledgeSource[]
}

const META = 'knowledge.json'
const AREAS = ['files', 'web', 'notes'] as const
const SKIP_DIRS = new Set(['node_modules', '.git', '.svn', '.hg', '__pycache__', '.venv', 'venv', 'dist', 'build', 'out', '.next', '.cache', 'target'])
const MAX_READ_CHARS = 24_000
const MAX_PAGE_BYTES = 10 * 1024 * 1024

const newId = (p: string) => `${p}_${randomBytes(4).toString('hex')}`
const posix = (p: string) => p.split(sep).join('/')

/** A folder name that works on Mac and Windows. */
export function safeName(name: string, fallback = 'Untitled'): string {
  const s = name
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '')
    .slice(0, 80)
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s) || !s ? fallback : s
}

/** Paths compare equal across platforms (Windows is case-insensitive). */
export function samePath(a: string, b: string): boolean {
  const n = (p: string) => {
    const r = resolve(p).replace(/[\\/]+$/, '')
    return process.platform === 'win32' ? r.toLowerCase() : r
  }
  return n(a) === n(b)
}

/** `dir` is `ws` or inside it. */
export function within(ws: string, dir: string): boolean {
  if (samePath(ws, dir)) return true
  const rel = relative(resolve(ws), resolve(dir))
  return !!rel && !rel.startsWith('..') && !isAbsolute(rel)
}

async function defaultFetch(url: string): Promise<FetchedPage> {
  const res = await fetch(url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(20_000),
    headers: { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36', accept: 'text/html,application/xhtml+xml,text/plain,application/pdf;q=0.9,*/*;q=0.5' }
  })
  if (!res.ok) throw new KnowledgeError(`The page answered ${res.status} ${res.statusText}.`)
  const len = Number(res.headers.get('content-length') ?? 0)
  if (len > MAX_PAGE_BYTES) throw new KnowledgeError('That page is too big (over 10 MB).')
  const body = Buffer.from(await res.arrayBuffer())
  if (body.length > MAX_PAGE_BYTES) throw new KnowledgeError('That page is too big (over 10 MB).')
  return { url: res.url || url, contentType: res.headers.get('content-type') ?? '', body }
}

export class KnowledgeStore {
  readonly root: string
  private readonly index: KnowledgeIndex
  private readonly fetchPage: (url: string) => Promise<FetchedPage>
  private readonly now: () => number
  /** id -> folder name */
  private dirs = new Map<string, string>()
  /** folder -> its parsed knowledge.json and the file state it was read from */
  private readonly metaCache = new Map<string, { mtimeMs: number; size: number; meta: BaseFile }>()
  /** Base id -> its adds so far (they run one after another). */
  private readonly addQueues = new Map<string, Promise<unknown>>()

  constructor(o: KnowledgeStoreOptions) {
    this.root = o.root
    mkdirSync(this.root, { recursive: true })
    const workerFile = o.workerFile ?? process.env.HELM_KNOWLEDGE_WORKER
    this.index = new KnowledgeIndex(join(this.root, '.index.sqlite'), workerFile ? { workerFile } : {})
    this.fetchPage = o.fetchPage ?? defaultFetch
    this.now = o.now ?? Date.now
    this.load()
  }

  close(): void {
    this.index.close()
  }

  // ------------------------------------------------------------ reading the folders

  private load(): void {
    this.dirs.clear()
    let names: string[] = []
    try {
      names = readdirSync(this.root, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
        .map((d) => d.name)
    } catch {
      return
    }
    for (const name of names) {
      const meta = this.readMeta(name)
      if (meta && !this.dirs.has(meta.id)) this.dirs.set(meta.id, name)
    }
  }

  /**
   * A base's knowledge.json, parsed once and kept until the file changes. A stat per call, no read
   * or parse: this runs on every send and tool call, and the user can still edit the folders by hand.
   * The result is shared: read it only. `meta()` is the copy to change.
   */
  private readMeta(folder: string): BaseFile | null {
    const file = join(this.root, folder, META)
    let st: { mtimeMs: number; size: number }
    try {
      st = statSync(file)
    } catch {
      this.metaCache.delete(folder)
      return null
    }
    const hit = this.metaCache.get(folder)
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.meta
    const meta = this.parseMeta(file)
    if (meta) this.metaCache.set(folder, { mtimeMs: st.mtimeMs, size: st.size, meta })
    else this.metaCache.delete(folder)
    return meta
  }

  private parseMeta(file: string): BaseFile | null {
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<BaseFile>
      if (typeof raw.id !== 'string' || typeof raw.name !== 'string') return null
      return {
        version: 1,
        id: raw.id,
        name: raw.name,
        icon: KNOWLEDGE_ICONS.includes(raw.icon as KnowledgeIcon) ? (raw.icon as KnowledgeIcon) : 'book',
        createdAt: Number(raw.createdAt) || 0,
        updatedAt: Number(raw.updatedAt) || 0,
        workspaces: Array.isArray(raw.workspaces) ? raw.workspaces.filter((w): w is string => typeof w === 'string') : [],
        chats: Array.isArray(raw.chats) ? raw.chats.filter((c): c is string => typeof c === 'string') : [],
        sources: Array.isArray(raw.sources) ? raw.sources.filter((s) => s && typeof s.id === 'string' && typeof s.path === 'string') : []
      }
    } catch {
      return null
    }
  }

  private dirOf(id: string): string {
    const folder = this.dirs.get(id)
    if (!folder) throw new KnowledgeError('That knowledge base does not exist any more.')
    return join(this.root, folder)
  }

  private meta(id: string): BaseFile {
    const folder = this.dirs.get(id)
    const m = folder ? this.readMeta(folder) : null
    if (!m) throw new KnowledgeError('That knowledge base does not exist any more.')
    return structuredClone(m)
  }

  private save(m: BaseFile): void {
    const file = join(this.dirOf(m.id), META)
    writeFileSync(`${file}.tmp`, JSON.stringify(m, null, 2))
    renameSync(`${file}.tmp`, file)
    const st = statSync(file)
    this.metaCache.set(this.dirs.get(m.id)!, { mtimeMs: st.mtimeMs, size: st.size, meta: structuredClone(m) })
  }

  private info(m: BaseFile): KnowledgeBaseInfo {
    return {
      id: m.id,
      name: m.name,
      icon: m.icon,
      dir: this.dirOf(m.id),
      workspaces: [...m.workspaces],
      chats: [...m.chats],
      sources: m.sources.map((s) => ({ ...s })),
      bytes: m.sources.reduce((n, s) => n + (s.bytes || 0), 0),
      createdAt: m.createdAt,
      updatedAt: m.updatedAt
    }
  }

  list(): KnowledgeBaseInfo[] {
    this.load()
    return [...this.dirs.keys()]
      .map((id) => this.readMeta(this.dirs.get(id)!))
      .filter((m): m is BaseFile => m !== null)
      .map((m) => this.info(m))
      .sort((a, b) => b.updatedAt - a.updatedAt)
  }

  get(id: string): KnowledgeBaseInfo {
    return this.info(this.meta(id))
  }

  // ------------------------------------------------------------ bases

  private freeFolder(name: string, except?: string): string {
    const base = safeName(name)
    let folder = base
    for (let n = 2; existsSync(join(this.root, folder)) && folder !== except; n++) folder = `${base} ${n}`
    return folder
  }

  private checkName(name: string, exceptId?: string): string {
    const clean = name.replace(/\s+/g, ' ').trim()
    if (!clean) throw new KnowledgeError('Give the knowledge base a name.')
    if (clean.length > 80) throw new KnowledgeError('That name is too long (80 characters at most).')
    if (this.list().some((b) => b.id !== exceptId && b.name.toLowerCase() === clean.toLowerCase())) {
      throw new KnowledgeError(`There is already a knowledge base called "${clean}".`)
    }
    return clean
  }

  create(name: string, icon: KnowledgeIcon = 'book', id?: string): KnowledgeBaseInfo {
    if (id !== undefined && (!/^[\w.-]{1,64}$/.test(id) || this.dirs.has(id))) throw new KnowledgeError(`Bad or taken knowledge base id "${id}".`)
    const clean = this.checkName(name)
    const folder = this.freeFolder(clean)
    const dir = join(this.root, folder)
    mkdirSync(join(dir, 'files'), { recursive: true })
    const at = this.now()
    const m: BaseFile = {
      version: 1,
      id: id ?? newId('kb'),
      name: clean,
      icon: KNOWLEDGE_ICONS.includes(icon) ? icon : 'book',
      createdAt: at,
      updatedAt: at,
      workspaces: [],
      chats: [],
      sources: []
    }
    this.dirs.set(m.id, folder)
    this.save(m)
    return this.info(m)
  }

  update(id: string, patch: { name?: string; icon?: KnowledgeIcon }): KnowledgeBaseInfo {
    const m = this.meta(id)
    if (patch.icon && KNOWLEDGE_ICONS.includes(patch.icon)) m.icon = patch.icon
    if (patch.name !== undefined && patch.name.trim() !== m.name) {
      m.name = this.checkName(patch.name, id)
      const old = this.dirs.get(id)!
      const folder = this.freeFolder(m.name, old)
      if (folder !== old) {
        renameSync(join(this.root, old), join(this.root, folder))
        this.dirs.set(id, folder)
      }
    }
    m.updatedAt = this.now()
    this.save(m)
    return this.info(m)
  }

  /** Deletes the base's folder (the user's copies; the originals the user added from are never touched). */
  remove(id: string): void {
    const dir = this.dirOf(id)
    if (!within(this.root, dir) || samePath(this.root, dir)) throw new KnowledgeError('Refusing to delete outside the Knowledge folder.')
    this.index.removeBase(id)
    rmSync(dir, { recursive: true, force: true })
    this.dirs.delete(id)
  }

  // ------------------------------------------------------------ attachments

  attachWorkspace(id: string, dir: string, on: boolean): KnowledgeBaseInfo {
    const m = this.meta(id)
    const rest = m.workspaces.filter((w) => !samePath(w, dir))
    m.workspaces = on ? [...rest, resolve(dir)] : rest
    this.save(m)
    return this.info(m)
  }

  attachChat(id: string, chatId: string, on: boolean): KnowledgeBaseInfo {
    const m = this.meta(id)
    const rest = m.chats.filter((c) => c !== chatId)
    m.chats = on ? [...rest, chatId] : rest
    this.save(m)
    return this.info(m)
  }

  /** A deleted chat: forget it everywhere. */
  forgetChat(chatId: string): void {
    for (const b of this.list()) if (b.chats.includes(chatId)) this.attachChat(b.id, chatId, false)
  }

  /** The bases a chat can search: attached to it, or to its workspace folder (or a folder above it). */
  basesFor(chatId: string, dir: string | undefined): KnowledgeBaseInfo[] {
    return this.list().filter((b) => b.chats.includes(chatId) || (dir !== undefined && b.workspaces.some((w) => within(w, dir))))
  }

  // ------------------------------------------------------------ adding sources

  private addSource(m: BaseFile, src: Omit<KnowledgeSource, 'id' | 'chunks' | 'addedAt'>): KnowledgeSource {
    const old = m.sources.find((s) => s.path === src.path)
    const s: KnowledgeSource = { ...src, id: old?.id ?? newId('s'), addedAt: this.now(), chunks: 0 }
    m.sources = [...m.sources.filter((x) => x.path !== src.path), s]
    return s
  }

  /** Read, chunk and index one source; records its chunk count or error on it. */
  private async indexSource(m: BaseFile, s: KnowledgeSource): Promise<void> {
    const dir = this.dirOf(m.id)
    const file = join(dir, ...s.path.split('/'))
    delete s.error
    try {
      const st = statSync(file)
      s.bytes = st.size
      const table = s.kind === 'csv'
      const header = `<!-- Text of ${s.path}, made by Tinihero for search. Edits here are overwritten. -->\n\n`
      const textFile = isPlainText(s.kind) ? undefined : join(dir, 'text', `${s.id}.md`)
      const request = { file, kind: s.kind, size: st.size, table, makeDir: () => mkdirSync(join(dir, 'text'), { recursive: true }), ...(textFile ? { textFile, header } : {}) }
      // Best: the binary feeds the index's writer thread directly. Nothing about this file's text happens on this thread.
      const command = this.index.canOffload ? nativeIndexCommand(request) : null
      const direct = command ? await this.index.indexFile({ base: m.id, source: s.id, title: s.title, stamp: stampOf(st), ...command }) : null
      if (direct) {
        if (textFile && direct.hasText) s.textPath = `text/${s.id}.md`
        s.chunks = direct.count
        return
      }
      let chunks: Chunk[]
      // One pass in the native binary when it can: the text never comes through here at all.
      const native = await nativeIndexFile(request)
      if (native) {
        if (textFile && native.hasText) s.textPath = `text/${s.id}.md`
        chunks = native.chunks
      } else {
        const text = await extractFile(file, s.kind)
        if (textFile && text) {
          mkdirSync(join(dir, 'text'), { recursive: true })
          s.textPath = `text/${s.id}.md`
          writeFileSync(textFile, `${header}${text}\n`)
        }
        chunks = text ? ((await nativeChunks(text, table)) ?? chunkText(text, { table })) : []
      }
      await this.index.replaceInTurn(m.id, s.id, s.title, chunks, stampOf(st))
      s.chunks = chunks.length
    } catch (err) {
      this.index.removeSource(m.id, s.id)
      s.chunks = 0
      s.error = err instanceof ExtractError || err instanceof KnowledgeError ? err.message : `Could not read it (${err instanceof Error ? err.message : String(err)}).`
    }
  }

  /**
   * An add can take minutes. Keep what the person changed while it worked (an attachment, a new name
   * or icon, a source they removed) instead of writing back the copy read at the start.
   */
  private saveAdded(m: BaseFile, before: ReadonlySet<string>): BaseFile {
    const now = this.meta(m.id)
    const merged: BaseFile = {
      ...m,
      name: now.name,
      icon: now.icon,
      workspaces: now.workspaces,
      chats: now.chats,
      sources: m.sources.filter((s) => !before.has(s.id) || now.sources.some((x) => x.id === s.id)),
      updatedAt: this.now()
    }
    this.save(merged)
    return merged
  }

  /** One add at a time per base: each reads knowledge.json, works, then writes it back whole. */
  private inTurn<T>(id: string, work: () => Promise<T>): Promise<T> {
    const next = (this.addQueues.get(id) ?? Promise.resolve()).then(work)
    this.addQueues.set(id, next.catch(() => undefined))
    return next
  }

  /** Copy files and folders in (a file added again replaces its old copy). `refuse` = why a file may not be added (talking only). */
  addPaths(id: string, paths: readonly string[], opts: { refuse?: (file: string) => string | undefined } = {}): Promise<AddResult> {
    return this.inTurn(id, () => this.addPathsNow(id, paths, opts))
  }

  private async addPathsNow(id: string, paths: readonly string[], opts: { refuse?: (file: string) => string | undefined }): Promise<AddResult> {
    const m = this.meta(id)
    const before = new Set(m.sources.map((s) => s.id))
    const dir = this.dirOf(id)
    const skipped: string[] = []
    const jobs: { from: string; rel: string; group?: string }[] = []
    for (const p of paths) {
      let st
      try {
        st = statSync(p)
      } catch {
        skipped.push(`${basename(p)}: not found`)
        continue
      }
      if (within(this.root, p)) {
        skipped.push(`${basename(p)}: already inside the Knowledge folder`)
        continue
      }
      if (st.isDirectory()) {
        const group = safeName(basename(p), 'Folder')
        const files = walk(p, skipped)
        if (files.length === 0) skipped.push(`${basename(p)}: no files Tinihero can read inside`)
        for (const f of files) jobs.push({ from: f, rel: `${group}/${posix(relative(p, f))}`, group })
      } else {
        jobs.push({ from: p, rel: safeName(basename(p), 'file') })
      }
    }
    let added = 0
    for (const j of jobs) {
      const refused = opts.refuse?.(j.from)
      if (refused) {
        skipped.push(`${basename(j.from)}: ${refused}`)
        continue
      }
      const kind = kindOfFile(j.from)
      if (!kind) {
        skipped.push(`${basename(j.from)}: this kind of file is not supported`)
        continue
      }
      const size = statSync(j.from).size
      if (size > sizeLimit(kind)) {
        skipped.push(`${basename(j.from)}: too big (limit ${Math.round(sizeLimit(kind) / 1024 / 1024)} MB)`)
        continue
      }
      const rel = `files/${j.rel}`
      const dest = join(dir, ...rel.split('/'))
      mkdirSync(dirname(dest), { recursive: true })
      try {
        await copyFile(j.from, dest)
      } catch (err) {
        skipped.push(`${basename(j.from)}: could not be read (${err instanceof Error ? err.message : String(err)})`)
        continue
      }
      const s = this.addSource(m, { kind, title: basename(j.from), path: rel, ...(j.group ? { group: j.group } : {}), bytes: size })
      await this.indexSource(m, s)
      added++
    }
    return { base: this.info(this.saveAdded(m, before)), added, skipped }
  }

  /** Fetch a web page and keep its readable text (PDF links are kept as PDFs). */
  addUrl(id: string, raw: string): Promise<AddResult> {
    return this.inTurn(id, () => this.addUrlNow(id, raw))
  }

  private async addUrlNow(id: string, raw: string): Promise<AddResult> {
    const m = this.meta(id)
    const before = new Set(m.sources.map((s) => s.id))
    const dir = this.dirOf(id)
    let url: URL
    try {
      url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`)
    } catch {
      throw new KnowledgeError('That does not look like a web address.')
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new KnowledgeError('Only http and https pages can be added.')
    let page: FetchedPage
    try {
      page = await this.fetchPage(url.href)
    } catch (err) {
      throw err instanceof KnowledgeError ? err : new KnowledgeError(`Could not load that page (${err instanceof Error ? err.message : String(err)}).`)
    }
    const type = page.contentType.toLowerCase()
    if (type.includes('application/pdf') || page.body.subarray(0, 5).toString('latin1') === '%PDF-') {
      const name = safeName(decodeURIComponent(basename(new URL(page.url).pathname)) || url.hostname, 'page').replace(/(\.pdf)?$/i, '.pdf')
      const rel = `files/${name}`
      mkdirSync(join(dir, 'files'), { recursive: true })
      writeFileSync(join(dir, ...rel.split('/')), page.body)
      const s = this.addSource(m, { kind: 'pdf', title: name, path: rel, url: page.url, bytes: page.body.length })
      await this.indexSource(m, s)
      return { base: this.info(this.saveAdded(m, before)), added: 1, skipped: [] }
    }
    let title: string
    let text: string
    if (type.includes('html') || /^\s*<(!doctype|html)/i.test(page.body.subarray(0, 200).toString('utf8'))) {
      const r = (await nativeHtml(page.body)) ?? htmlToMarkdown(page.body.toString('utf8'))
      title = r.title
      text = r.markdown
    } else if (type.startsWith('text/') || type.includes('json') || type.includes('markdown') || type === '') {
      title = ''
      text = page.body.toString('utf8')
    } else {
      throw new KnowledgeError(`That address is not a page Tinihero can read (${type.split(';')[0]}).`)
    }
    if (!text.trim()) throw new KnowledgeError('That page has no readable text (it may need JavaScript to show anything).')
    title = title || url.hostname + url.pathname.replace(/\/$/, '')
    const existing = m.sources.find((s) => s.kind === 'web' && s.url === page.url)
    const rel = existing?.path ?? this.freeRel(m, 'web', `${safeName(title, 'page')}.md`)
    mkdirSync(join(dir, 'web'), { recursive: true })
    writeFileSync(join(dir, ...rel.split('/')), `# ${title}\n\nSource: ${page.url}\n\n${text}\n`)
    const s = this.addSource(m, { kind: 'web', title, path: rel, url: page.url, bytes: 0 })
    await this.indexSource(m, s)
    return { base: this.info(this.saveAdded(m, before)), added: 1, skipped: [] }
  }

  addNote(id: string, title: string, text: string): Promise<AddResult> {
    return this.inTurn(id, () => this.addNoteNow(id, title, text))
  }

  private async addNoteNow(id: string, title: string, text: string): Promise<AddResult> {
    const m = this.meta(id)
    const t = title.replace(/\s+/g, ' ').trim() || text.trim().split('\n')[0]!.replace(/^#+\s*/, '').slice(0, 60).trim() || 'Note'
    if (!text.trim()) throw new KnowledgeError('The note is empty.')
    const rel = this.freeRel(m, 'notes', `${safeName(t, 'Note')}.md`)
    mkdirSync(join(this.dirOf(id), 'notes'), { recursive: true })
    const body = /^#\s/.test(text.trim()) ? text.trim() : `# ${t}\n\n${text.trim()}`
    writeFileSync(join(this.dirOf(id), ...rel.split('/')), `${body}\n`)
    const s = this.addSource(m, { kind: 'note', title: t, path: rel, bytes: 0 })
    await this.indexSource(m, s)
    m.updatedAt = this.now()
    this.save(m)
    return { base: this.info(m), added: 1, skipped: [] }
  }

  /** "web/Page.md", or "web/Page 2.md" when taken. */
  private freeRel(m: BaseFile, area: string, file: string): string {
    const ext = extname(file)
    const stem = file.slice(0, file.length - ext.length)
    let rel = `${area}/${file}`
    for (let n = 2; m.sources.some((s) => s.path === rel) || existsSync(join(this.dirOf(m.id), area, basename(rel))); n++) rel = `${area}/${stem} ${n}${ext}`
    return rel
  }

  removeSource(id: string, sourceId: string): KnowledgeBaseInfo {
    const m = this.meta(id)
    const s = m.sources.find((x) => x.id === sourceId)
    if (!s) return this.info(m)
    const dir = this.dirOf(id)
    rmSync(join(dir, ...s.path.split('/')), { force: true })
    if (s.textPath) rmSync(join(dir, ...s.textPath.split('/')), { force: true })
    // Remove folders the source leaves empty (files/Recipes/...).
    let d = dirname(join(dir, ...s.path.split('/')))
    while (within(join(dir, 'files'), d) && !samePath(join(dir, 'files'), d)) {
      try {
        if (readdirSync(d).length) break
        rmSync(d, { recursive: true })
      } catch {
        break
      }
      d = dirname(d)
    }
    this.index.removeSource(id, sourceId)
    m.sources = m.sources.filter((x) => x.id !== sourceId)
    m.updatedAt = this.now()
    this.save(m)
    return this.info(m)
  }

  // ------------------------------------------------------------ mirrored folders (API for other features)

  /**
   * A knowledge base that mirrors a folder of markdown (the Repo Wiki uses this).
   * First call: creates the base with this `id` (its name made unique if taken).
   * Later calls: refresh it: new or changed .md/.txt files are copied in and
   * re-indexed, files gone from the folder are removed, its name follows `name`.
   * `workspaceDir` = also attach it to that workspace (so its chats can search it).
   */
  async syncFolder(o: { id: string; name: string; dir: string; workspaceDir?: string; icon?: KnowledgeIcon }): Promise<KnowledgeBaseInfo> {
    if (!this.dirs.has(o.id)) {
      let name = o.name.trim() || o.id
      for (let n = 2; this.list().some((b) => b.name.toLowerCase() === name.toLowerCase()); n++) name = `${o.name.trim() || o.id} ${n}`
      this.create(name, o.icon ?? 'book', o.id)
    } else if (o.name.trim() && this.get(o.id).name !== o.name.trim()) {
      try {
        this.update(o.id, { name: o.name })
      } catch {
        // the name is taken by another base: keep the old one
      }
    }
    const m = this.meta(o.id)
    const base = this.dirOf(o.id)
    const files = existsSync(o.dir) ? walk(o.dir, []).filter((f) => ['.md', '.markdown', '.txt'].includes(extname(f).toLowerCase())) : []
    const wanted = new Set<string>()
    for (const f of files) {
      const rel = `files/${posix(relative(o.dir, f))}`
      wanted.add(rel)
      const dest = join(base, ...rel.split('/'))
      const fresh = readFileSync(f)
      const old = existsSync(dest) ? readFileSync(dest) : null
      const known = m.sources.find((s) => s.path === rel)
      if (known && old && old.equals(fresh)) continue
      mkdirSync(dirname(dest), { recursive: true })
      writeFileSync(dest, fresh)
      const parts = rel.split('/')
      const s = this.addSource(m, {
        kind: extname(f).toLowerCase() === '.txt' ? 'text' : 'markdown',
        title: firstHeading(fresh.toString('utf8')) ?? basename(f, extname(f)),
        path: rel,
        ...(parts.length > 2 ? { group: parts[1]! } : {}),
        bytes: fresh.length
      })
      await this.indexSource(m, s)
    }
    for (const s of [...m.sources]) {
      if (wanted.has(s.path)) continue
      rmSync(join(base, ...s.path.split('/')), { force: true })
      this.index.removeSource(o.id, s.id)
      m.sources = m.sources.filter((x) => x.id !== s.id)
    }
    if (o.workspaceDir && !m.workspaces.some((w) => samePath(w, o.workspaceDir!))) m.workspaces.push(resolve(o.workspaceDir))
    m.updatedAt = this.now()
    this.save(m)
    return this.info(m)
  }

  // ------------------------------------------------------------ rescans (edits made in Finder)

  /**
   * Bring the index in line with the files: re-index edited sources, drop
   * deleted ones, and add files the user dropped into files/, web/ or notes/ themselves.
   * Returns true when anything changed.
   */
  async rescan(id: string): Promise<boolean> {
    const m = this.meta(id)
    const dir = this.dirOf(id)
    let changed = false
    for (const s of [...m.sources]) {
      const file = join(dir, ...s.path.split('/'))
      let st
      try {
        st = statSync(file)
      } catch {
        this.index.removeSource(id, s.id)
        if (s.textPath) rmSync(join(dir, ...s.textPath.split('/')), { force: true })
        m.sources = m.sources.filter((x) => x.id !== s.id)
        changed = true
        continue
      }
      if (this.index.stamp(id, s.id) !== stampOf(st) && !s.error) {
        await this.indexSource(m, s)
        changed = true
      }
    }
    const known = new Set(m.sources.map((s) => s.path))
    for (const area of AREAS) {
      const top = join(dir, area)
      if (!existsSync(top)) continue
      for (const f of walk(top, [])) {
        const rel = `${area}/${posix(relative(top, f))}`
        if (known.has(rel)) continue
        const kind = area === 'files' ? kindOfFile(f) : extname(f).toLowerCase() === '.md' ? (area === 'web' ? 'web' : 'note') : null
        if (!kind) continue
        const parts = rel.split('/')
        const s = this.addSource(m, {
          kind,
          title: area === 'files' ? basename(f) : basename(f, '.md'),
          path: rel,
          ...(area === 'files' && parts.length > 2 ? { group: parts[1]! } : {}),
          bytes: statSync(f).size
        })
        await this.indexSource(m, s)
        changed = true
      }
    }
    if (changed) {
      m.updatedAt = this.now()
      this.save(m)
    }
    return changed
  }

  /** Rescan every base and drop index rows of bases that are gone. */
  async rescanAll(): Promise<boolean> {
    let changed = false
    for (const b of this.list()) changed = (await this.rescan(b.id).catch(() => false)) || changed
    const keep = new Map(this.list().map((b) => [b.id, new Set(b.sources.map((s) => s.id))]))
    this.index.prune(keep)
    return changed
  }

  // ------------------------------------------------------------ search + read

  search(query: string, ids: readonly string[], limit = 6): KnowledgeHit[] {
    const bases = new Map(this.list().filter((b) => ids.includes(b.id)).map((b) => [b.id, b]))
    return this.index.search(query, [...bases.keys()], limit).flatMap((h) => {
      const b = bases.get(h.base)
      const s = b?.sources.find((x) => x.id === h.source)
      if (!b || !s) return []
      return [{ baseId: b.id, baseName: b.name, sourceId: s.id, title: s.title, ref: `${b.name}/${s.path}`, kind: s.kind, line: h.line, text: clip(h.text, 900), rank: h.rank }]
    })
  }

  /** Find a source by "<Base name>/<path>" (or its bare path / title / id) within `ids`. */
  resolve(ref: string, ids: readonly string[]): { base: KnowledgeBaseInfo; source: KnowledgeSource } | null {
    const want = ref.trim().replace(/\\/g, '/').replace(/^\/+/, '')
    const bases = this.list().filter((b) => ids.includes(b.id))
    for (const b of [...bases].sort((x, y) => y.name.length - x.name.length)) {
      const prefix = `${b.name}/`
      if (want.toLowerCase().startsWith(prefix.toLowerCase())) {
        const rest = want.slice(prefix.length)
        const s = b.sources.find((x) => x.path === rest) ?? b.sources.find((x) => x.path.toLowerCase() === rest.toLowerCase())
        if (s) return { base: b, source: s }
      }
    }
    for (const b of bases) {
      const s =
        b.sources.find((x) => x.path === want || x.id === want) ??
        b.sources.find((x) => x.title.toLowerCase() === want.toLowerCase() || x.path.toLowerCase().endsWith(`/${want.toLowerCase()}`))
      if (s) return { base: b, source: s }
    }
    return null
  }

  /** The readable text of a source (from `offset` characters, clipped). */
  readText(base: KnowledgeBaseInfo, s: KnowledgeSource): string {
    const rel = isPlainText(s.kind) ? s.path : s.textPath
    if (!rel) return ''
    try {
      const text = readFileSync(join(base.dir, ...rel.split('/')), 'utf8')
      return isPlainText(s.kind) ? text : text.replace(/^<!--[\s\S]*?-->\n\n/, '')
    } catch {
      return ''
    }
  }

  /** What knowledge_read gives the AI. */
  read(ref: string, ids: readonly string[], offset = 0): { text: string; base: KnowledgeBaseInfo; source: KnowledgeSource } {
    const hit = this.resolve(ref, ids)
    if (!hit) throw new KnowledgeError(`No source "${ref}" in the knowledge bases of this chat. Use knowledge_search first; it gives each source's path.`)
    const { base, source } = hit
    const file = join(base.dir, ...source.path.split('/'))
    if (source.kind === 'image') {
      return { base, source, text: `"${source.title}" is an image (no text). Its file: ${file}\nLook at it with your file-reading tool if you need to see it.` }
    }
    const full = this.readText(base, source)
    if (!full) return { base, source, text: `"${source.title}" has no readable text${source.error ? `: ${source.error}` : '.'} Its file: ${file}` }
    const start = Math.max(0, Math.min(offset, full.length))
    const part = full.slice(start, start + MAX_READ_CHARS)
    const more = full.length - (start + part.length)
    const head = `${base.name}/${source.path}${source.url ? ` (from ${source.url})` : ''}\n\n`
    const tail = more > 0 ? `\n\n[... ${more} more characters. Read on with offset ${start + part.length}.]` : ''
    return { base, source, text: head + part + tail }
  }

  preview(id: string, sourceId: string): SourcePreview {
    const b = this.get(id)
    const s = b.sources.find((x) => x.id === sourceId)
    if (!s) throw new KnowledgeError('That source is gone.')
    const text = s.kind === 'image' ? '' : this.readText(b, s)
    return { title: s.title, kind: s.kind, text: text.slice(0, PREVIEW_MAX_CHARS), truncated: text.length > PREVIEW_MAX_CHARS, file: join(b.dir, ...s.path.split('/')) }
  }

  /** Absolute file of a source (for "open"). */
  fileOf(id: string, path: string): string | null {
    const b = this.get(id)
    const s = b.sources.find((x) => x.path === path || x.id === path)
    return s ? join(b.dir, ...s.path.split('/')) : null
  }
}

function firstHeading(md: string): string | undefined {
  return /^#\s+(.+)$/m.exec(md)?.[1]?.trim() || undefined
}

function stampOf(st: { size: number; mtimeMs: number }): string {
  return `${st.size}:${Math.round(st.mtimeMs)}`
}

function clip(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n).trimEnd()} …` : s
}

/** Every readable-looking file under a folder (skips hidden files, node_modules, .git, builds). */
function walk(top: string, skipped: string[]): string[] {
  const out: string[] = []
  const stack = [top]
  while (stack.length) {
    const d = stack.pop()!
    let entries
    try {
      entries = readdirSync(d, { withFileTypes: true })
    } catch {
      continue
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const e of entries) {
      if (e.name.startsWith('.')) continue
      const p = join(d, e.name)
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) stack.push(p)
      } else if (e.isFile()) {
        if (out.length >= MAX_FOLDER_FILES) {
          skipped.push(`${basename(top)}: only the first ${MAX_FOLDER_FILES} files were added`)
          return out
        }
        out.push(p)
      }
    }
  }
  return out.sort()
}
