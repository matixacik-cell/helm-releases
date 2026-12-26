/**
 * WikiService: generate, update, read and search a workspace's Repo Wiki.
 * Electron-free (unit-tested with a fake writer and scratch git repos).
 *
 * Generate = scan (scanner.ts) -> plan (planner.ts) -> write the pages side by
 * side, at most WRITERS at once, each by its own
 * read-only writer chat (writers.ts) -> save markdown -> knowledge search
 * (Citation) -> export (Auto Export). Progress goes out as `state` events.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { WikiBrain, WikiEstimate, WikiEvent, WikiGenerateRequest, WikiLanguage, WikiListItem, WikiMeta, WikiOptions, WikiPage, WikiRun, WikiRunKind, WikiSearchHit, WikiState, WikiUpdateResult } from '@shared/wiki'
import { DEFAULT_WIKI_OPTIONS, pageFile } from '@shared/wiki'
import type { WikiKnowledge } from './knowledge-adapter'
import { estimateRun, planWiki } from './planner'
import { outlineOf, parseWrittenPage, writerTask } from './prompts'
import { changedSince, headCommit, recentCommits, scanWorkspace, type ScanResult } from './scanner'
import { WikiStore, wikiId } from './store'
import { exportWiki, pagesToUpdate } from './update'
import { WriterError, type WikiWriter } from './writers'

/** Pages written at once. */
const WRITERS = 3

export interface WikiServiceOptions {
  /** ~/Helm/Wiki (HELM_HOME moves it in tests). */
  root: () => string
  writer: WikiWriter
  knowledge: WikiKnowledge
  emit: (e: WikiEvent) => void
  now?: () => number
}

interface Active {
  run: WikiRun
  /** Writer keys in flight (to stop them). */
  keys: Set<string>
  stopped: boolean
  done: Promise<void>
}

let seq = 0

export class WikiService {
  readonly store: WikiStore
  private readonly active = new Map<string, Active>()
  private readonly notes = new Map<string, string>()
  private readonly indexed = new Map<string, boolean>()
  private readonly repos = new Map<string, boolean>()
  private readonly now: () => number

  constructor(private readonly o: WikiServiceOptions) {
    this.store = new WikiStore(o.root)
    this.now = o.now ?? Date.now
  }

  /* ------------------------------------------------------------ reading */

  async get(dir: string): Promise<WikiState> {
    if (!this.repos.has(dir) && existsSync(dir)) {
      const scan = await scanWorkspace(dir).catch(() => null)
      this.repos.set(dir, !!scan?.isRepo)
    }
    return this.state(dir)
  }

  private state(dir: string): WikiState {
    const note = this.notes.get(dir)
    return {
      folder: this.store.folder(dir),
      wiki: this.store.read(dir),
      run: this.active.get(dir)?.run ?? null,
      ...(note ? { lastNote: note } : {}),
      isRepo: this.repos.get(dir) ?? false,
      indexed: this.indexed.get(dir) ?? false
    }
  }

  list(): WikiListItem[] {
    return this.store.all().map((m) => ({
      dir: m.dir,
      name: m.name,
      id: m.id,
      language: m.language,
      pages: m.pages.length,
      done: m.pages.filter((p) => p.status === 'done').length,
      ...(m.generatedAt ? { generatedAt: m.generatedAt } : {}),
      running: this.active.has(m.dir)
    }))
  }

  page(dir: string, pageId: string): string {
    const md = this.store.readPage(dir, pageId)
    if (md === null) throw new Error('This page has not been written yet.')
    return md
  }

  search(dir: string, query: string): WikiSearchHit[] {
    const q = query.trim().toLowerCase()
    const meta = this.store.read(dir)
    if (!q || !meta) return []
    const hits: (WikiSearchHit & { score: number })[] = []
    for (const p of meta.pages) {
      const md = this.store.readPage(dir, p.id) ?? ''
      const plain = md.replace(/```[\s\S]*?```/g, ' ').replace(/[#*_`>|[\]]/g, '').replace(/\(([^)\s]+)\)/g, '').replace(/\s+/g, ' ')
      const inTitle = p.title.toLowerCase().includes(q)
      const at = plain.toLowerCase().indexOf(q)
      if (!inTitle && at < 0) continue
      const count = at < 0 ? 0 : plain.toLowerCase().split(q).length - 1
      const from = Math.max(0, at - 50)
      const snippet = at < 0 ? plain.slice(0, 110).trim() : `${from > 0 ? '…' : ''}${plain.slice(from, at + q.length + 70).trim()}…`
      hits.push({ pageId: p.id, title: p.title, snippet, score: (inTitle ? 10 : 0) + count })
    }
    return hits.sort((a, b) => b.score - a.score).map(({ score: _s, ...h }) => h)
  }

  async estimate(dir: string, language: WikiLanguage = 'en'): Promise<WikiEstimate> {
    const scan = await scanWorkspace(dir)
    this.repos.set(dir, scan.isRepo)
    const pages = planWiki({ files: scan.files, language, hasHistory: !!scan.commit, name: nameOf(dir) })
    const { tokens, minutes } = estimateRun(pages, scan.files, WRITERS)
    const depth = (p: WikiPage) => (p.parent ? 1 : 0)
    return {
      files: scan.files.length,
      bytes: scan.files.reduce((n, f) => n + f.bytes, 0),
      pages: pages.map((p) => ({ title: p.title, depth: depth(p) })),
      tokens,
      minutes,
      isRepo: scan.isRepo,
      skipped: scan.skipped
    }
  }

  /* ------------------------------------------------------------ the buttons */

  /** Plan and write the whole wiki (replaces an old one). Returns at once; progress comes as events. */
  async generate(req: WikiGenerateRequest): Promise<WikiState> {
    const dir = req.dir
    if (this.active.has(dir)) throw new Error('The Repo Wiki is already being written. Wait, or Stop it first.')
    if (!existsSync(dir)) throw new Error(`The folder ${dir} is gone.`)
    const old = this.store.read(dir)
    const meta: WikiMeta = {
      version: 1,
      id: wikiId(dir),
      dir,
      name: nameOf(dir),
      language: req.language,
      options: { ...DEFAULT_WIKI_OPTIONS, ...req.options },
      brain: req.brain,
      commit: null,
      pages: [],
      ...(old?.generatedAt ? { generatedAt: old.generatedAt } : {})
    }
    this.start(dir, 'generate', 0, async (a) => {
      const scan = await scanWorkspace(dir)
      this.repos.set(dir, scan.isRepo)
      meta.pages = planWiki({ files: scan.files, language: req.language, hasHistory: !!scan.commit, name: meta.name })
      meta.commit = scan.commit
      if (scan.branch) meta.branch = scan.branch
      this.store.clearPages(dir)
      this.store.write(meta)
      a.run = { ...a.run, total: meta.pages.length, phase: 'writing' }
      this.changed(dir)
      await this.writePages(dir, meta, meta.pages, scan, a)
      if (!a.stopped) meta.generatedAt = this.now()
      return meta
    })
    return this.state(dir)
  }

  /** Rewrite one page with the wiki's brain (or a new one). */
  async regeneratePage(dir: string, pageId: string, brain?: WikiBrain): Promise<WikiState> {
    if (this.active.has(dir)) throw new Error('The Repo Wiki is already being written. Wait for it to finish.')
    const meta = this.require(dir)
    const page = meta.pages.find((p) => p.id === pageId)
    if (!page) throw new Error('That page is not in this wiki.')
    if (brain) meta.brain = brain
    this.start(dir, 'page', 1, async (a) => {
      const scan = await scanWorkspace(dir)
      a.run = { ...a.run, phase: 'writing' }
      await this.writePages(dir, meta, [page], scan, a)
      return meta
    })
    return this.state(dir)
  }

  /**
   * After new commits: rewrite only the pages whose cited files changed.
   * Waits for the rewrite (Auto Update runs it in the background).
   */
  async update(dir: string, opts: { auto?: boolean } = {}): Promise<WikiUpdateResult> {
    if (this.active.has(dir)) return { updated: [], note: 'The wiki is being written right now.' }
    const meta = this.store.read(dir)
    if (!meta || !meta.pages.some((p) => p.status === 'done')) return { updated: [], note: 'Generate the wiki first.' }
    const head = await headCommit(dir)
    if (!head) return { updated: [], note: 'Auto Update needs a git repo with commits.' }
    if (head === meta.commit) return { updated: [], note: 'No new commits since the last update.' }
    const changed = meta.commit ? await changedSince(dir, meta.commit, head) : null
    const targets = pagesToUpdate(meta.pages, changed)
    if (targets.length === 0) {
      meta.commit = head
      this.store.write(meta)
      this.changed(dir)
      return { updated: [], note: 'The new commits did not touch any page’s files.' }
    }
    let updated: string[] = []
    const a = this.start(dir, 'update', targets.length, async (act) => {
      const scan = await scanWorkspace(dir)
      act.run = { ...act.run, phase: 'writing' }
      updated = await this.writePages(dir, meta, targets, scan, act)
      if (!act.stopped) meta.commit = head
      return meta
    })
    await a.done
    if (opts.auto && updated.length > 0) this.o.emit({ type: 'auto-updated', dir, name: meta.name, updated })
    return { updated }
  }

  async cancel(dir: string): Promise<void> {
    const a = this.active.get(dir)
    if (!a) return
    a.stopped = true
    await Promise.all([...a.keys].map((k) => this.o.writer.cancel(k)))
    await a.done
  }

  async setOptions(dir: string, options: Partial<WikiOptions>): Promise<WikiState> {
    const meta = this.require(dir)
    const before = meta.options
    meta.options = { ...before, ...pickOptions(options) }
    this.store.write(meta)
    if (before.citation !== meta.options.citation) await this.syncKnowledge(meta)
    if (!before.autoExport && meta.options.autoExport && !this.active.has(dir)) this.exportNow(dir)
    this.changed(dir)
    return this.state(dir)
  }

  /** Copy the wiki into <project>/.helm/wiki/ (returns that folder). */
  exportNow(dir: string): string {
    const meta = this.require(dir)
    return exportWiki(meta, (id) => this.store.readPage(dir, id))
  }

  /** Auto Update's tick: every wiki with Auto Update on gets an update (one at a time). */
  async autoTick(): Promise<void> {
    for (const meta of this.store.all()) {
      if (!meta.options.autoUpdate || this.active.has(meta.dir) || !existsSync(meta.dir)) continue
      try {
        await this.update(meta.dir, { auto: true })
      } catch {
        // a broken repo must not stop the others
      }
    }
  }

  /** Wait for every run (tests, quit). */
  async idle(): Promise<void> {
    await Promise.all([...this.active.values()].map((a) => a.done))
  }

  stopAll(): Promise<void[]> {
    return Promise.all([...this.active.keys()].map((d) => this.cancel(d)))
  }

  /* ------------------------------------------------------------ internals */

  private require(dir: string): WikiMeta {
    const meta = this.store.read(dir)
    if (!meta) throw new Error('This workspace has no Repo Wiki yet.')
    return meta
  }

  private changed(dir: string): void {
    this.o.emit({ type: 'state', dir, state: this.state(dir) })
  }

  /** Run `body` as this workspace's one active run; afterwards: save, index, export, note. */
  private start(dir: string, kind: WikiRunKind, total: number, body: (a: Active) => Promise<WikiMeta>): Active {
    const a: Active = {
      run: { kind, startedAt: this.now(), total, done: 0, failed: 0, writing: [], phase: 'scanning' },
      keys: new Set(),
      stopped: false,
      done: Promise.resolve()
    }
    this.active.set(dir, a)
    this.notes.delete(dir)
    this.changed(dir)
    a.done = (async () => {
      let note: string
      try {
        const meta = await body(a)
        a.run = { ...a.run, phase: 'finishing', writing: [] }
        this.changed(dir)
        meta.updatedAt = this.now()
        this.store.write(meta)
        await this.syncKnowledge(meta)
        if (meta.options.autoExport) {
          try {
            exportWiki(meta, (id) => this.store.readPage(dir, id))
          } catch {
            // export is a copy; the wiki itself is safe in ~/Helm/Wiki
          }
        }
        note = runNote(kind, a)
      } catch (err) {
        note = `Tinihero could not write the wiki: ${err instanceof Error ? err.message : String(err)}`
      } finally {
        this.active.delete(dir)
      }
      this.notes.set(dir, note)
      this.changed(dir)
    })()
    return a
  }

  /** Write pages side by side; returns the titles written. */
  private async writePages(dir: string, meta: WikiMeta, targets: WikiPage[], scan: ScanResult, a: Active): Promise<string[]> {
    const known = new Set(scan.files.map((f) => f.path))
    const outline = outlineOf(scan.files.map((f) => f.path))
    const commits = targets.some((p) => p.id === 'recent-changes') && scan.isRepo ? await recentCommits(dir) : []
    const brain = meta.brain ?? { brain: 'claude' as const }
    const queue = [...targets]
    const written: string[] = []
    const setPage = (id: string, patch: Partial<WikiPage>) => {
      meta.pages = meta.pages.map((p) => (p.id === id ? { ...p, ...patch } : p))
      this.store.write(meta)
    }
    const worker = async () => {
      for (;;) {
        if (a.stopped) return
        const page = queue.shift()
        if (!page) return
        const sources = page.sources.filter((s) => known.has(s))
        const current = { ...page, sources }
        setPage(page.id, { status: 'writing', sources })
        a.run = { ...a.run, writing: [...a.run.writing, page.title] }
        this.changed(dir)
        const key = `wiki_${meta.id}_${page.id}_${(++seq).toString(36)}`.slice(0, 120)
        a.keys.add(key)
        try {
          const raw = await this.o.writer.write({
            key,
            dir,
            brain,
            title: page.title,
            task: writerTask(current, { name: meta.name, language: meta.language, pages: meta.pages, outline, ...(page.id === 'recent-changes' ? { commits } : {}) })
          })
          const parsed = parseWrittenPage(raw, known)
          this.store.writePage(meta, page.id, parsed.markdown)
          const title = page.parent === 'architecture' && parsed.title ? parsed.title : page.title
          const cites = [...new Set([...sources, ...parsed.cites])].sort()
          const { error: _e, ...rest } = meta.pages.find((p) => p.id === page.id) ?? current
          meta.pages = meta.pages.map((p) => (p.id === page.id ? { ...rest, title, cites, status: 'done' as const, updatedAt: this.now() } : p))
          this.store.write(meta)
          a.run = { ...a.run, done: a.run.done + 1 }
          written.push(title)
        } catch (err) {
          const stopped = a.stopped || (err instanceof WriterError && err.stopped)
          const hadPage = this.store.readPage(dir, page.id) !== null
          setPage(page.id, stopped ? { status: hadPage ? 'done' : 'planned' } : { status: 'failed', error: err instanceof Error ? err.message : String(err) })
          if (!stopped) a.run = { ...a.run, failed: a.run.failed + 1 }
        } finally {
          a.keys.delete(key)
          a.run = { ...a.run, writing: a.run.writing.filter((t) => t !== page.title) }
          this.changed(dir)
        }
      }
    }
    const n = Math.max(1, Math.min(WRITERS, targets.length))
    await Promise.all(Array.from({ length: n }, worker))
    return written
  }

  private async syncKnowledge(meta: WikiMeta): Promise<void> {
    try {
      if (meta.options.citation) {
        const pages = meta.pages.filter((p) => p.status === 'done').map((p) => ({ id: p.id, title: p.title, file: join(this.store.folder(meta.dir), pageFile(p.id)) }))
        const r = await this.o.knowledge.publish({ wikiId: meta.id, title: `Repo Wiki: ${meta.name}`, workspaceDir: meta.dir, pagesDir: this.store.pagesDir(meta.dir), pages })
        this.indexed.set(meta.dir, r.indexed)
      } else {
        await this.o.knowledge.unpublish({ wikiId: meta.id, workspaceDir: meta.dir })
        this.indexed.set(meta.dir, false)
      }
    } catch {
      this.indexed.set(meta.dir, false)
    }
  }
}

function nameOf(dir: string): string {
  return dir.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || dir
}

function pickOptions(o: Partial<WikiOptions>): Partial<WikiOptions> {
  const out: Partial<WikiOptions> = {}
  for (const k of ['autoUpdate', 'autoExport', 'citation'] as const) if (typeof o[k] === 'boolean') out[k] = o[k]
  return out
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

/** One quiet line about a finished run. */
export function runNote(kind: WikiRunKind, a: { stopped: boolean; run: WikiRun }): string {
  const { done, failed, total } = a.run
  if (a.stopped) return `Stopped: ${done} of ${plural(total, 'page')} written.`
  const fail = failed ? ` ${plural(failed, 'page')} failed (Regenerate this page to try again).` : ''
  if (kind === 'update') return `Updated ${plural(done, 'page')}.${fail}`
  if (kind === 'page') return failed ? 'Tinihero could not rewrite this page. Try again.' : 'Page rewritten.'
  return `Wrote ${done} of ${plural(total, 'page')}.${fail}`
}
