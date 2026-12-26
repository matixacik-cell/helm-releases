/**
 * The skill market's main-process side.
 *
 * - Browse: a snapshot shipped inside Helm shows at once; then, at most daily and in the background, per source
 *   repo its newest commit, its stars, one tree listing and each SKILL.md (raw.githubusercontent.com). Never a
 *   whole repo. The list is cached in `<userData>/skill-market/catalog.json`.
 * - Install: downloads only that skill's files at the shown commit into `~/Helm/Skills/<name>/` + `source.json`.
 *   Remove deletes that folder. Never writes ~/.claude or ~/.pi.
 * - Updates: once a day, the newest commit that touched each installed folder. Trusted sources
 *   apply themselves (with a "what changed" note in source.json); others wait for an Update click.
 *
 * No Electron imports: unit-tested against a fake GitHub (skill-market.test.ts).
 */
import { createHash, randomUUID } from 'node:crypto'
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import {
  diffFiles,
  exampleFor,
  installName,
  isLicenseFile,
  isMarketMode,
  isTrustedRepo,
  parseGithubLink,
  type OwnerKind,
  licenseName,
  MARKET_TTL_MS,
  programsFor,
  scriptsIn,
  skillFolders,
  type InstalledSkill,
  type MarketCatalog,
  type MarketInstalled,
  type MarketMode,
  type MarketSkill,
  type PendingUpdate,
  type SkillSource,
  type SourceJson
} from '@shared/skill-market'
import { BUILT_IN_UPSTREAMS, PUBLISHER_KINDS, SKILL_EXAMPLES } from '@shared/skill-sources'
import { commandName, parseFrontmatter } from '../helm-home'
import { folderCommit, GithubError, headCommit, ownerAvatar, pool, rawFile, refCommit, repoInfo, repoTree, type FolderCommit, type GithubEndpoints, type RepoInfo, type TreeEntry } from './github'

const SOURCE_FILE = 'source.json'
const MAX_BODY = 60_000

/** A skill as cached: what the screen sees, plus its file list (so Install needs no extra API call). */
type CachedSkill = MarketSkill & { paths?: string[]; execs?: string[] }
interface RepoCache {
  sha: string
  fetchedAt: number
  skills: CachedSkill[]
  stars?: number
  ownerKind?: OwnerKind
  /** From the snapshot shipped inside Helm (not read on this computer yet): always refreshed. */
  shipped?: boolean
}
export interface CatalogFile {
  repos: Record<string, RepoCache>
  /** When a source last failed to read (ms): not asked again for an hour, so a broken source cannot burn the API limit. */
  failed?: Record<string, number>
}
const RETRY_FAILED_MS = 60 * 60 * 1000
interface StateFile {
  lastCheck: number | null
  /** Waiting updates by installed name (untrusted sources). */
  updates: Record<string, PendingUpdate>
}

export interface SkillMarketOptions {
  /** `~/Helm/Skills`. */
  skillsDir: string
  /** `<userData>/skill-market`. */
  cacheDir: string
  sources: readonly SkillSource[]
  github: GithubEndpoints
  /** Names already in use by other skills (built-ins, the user's own): an install picks another. */
  takenNames: () => Iterable<string>
  /** Called after anything changed on disk (the screen reloads). */
  onChanged?: () => void
  /** The list shipped inside Helm (built at package time): shown at once until the first refresh lands. */
  snapshot?: string
  now?: () => number
  log?: (line: string) => void
}

/** Git's own id for a file's contents: the same as the blob sha in a GitHub tree, so a check needs no download. */
const blobId = (b: Buffer) => createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex')
interface FileData {
  path: string
  data: Buffer
  exec: boolean
}

/** A path that is safe to write under a folder: relative, no "..", no drive letters. */
export function safeRelPath(p: string): string | null {
  const parts = p.replace(/\\/g, '/').split('/').filter((x) => x && x !== '.')
  if (parts.length === 0 || parts.some((x) => x === '..' || /^[A-Za-z]:$/.test(x) || x.includes('\0'))) return null
  if (p.startsWith('/')) return null
  return parts.join('/')
}
const readJson = <T>(p: string): T | null => {
  try {
    return JSON.parse(readFileSync(p, 'utf8')) as T
  } catch {
    return null
  }
}
const writeJson = (p: string, v: unknown) => {
  mkdirSync(dirname(p), { recursive: true })
  const tmp = `${p}.${randomUUID().slice(0, 8)}.tmp`
  writeFileSync(tmp, `${JSON.stringify(v, null, 2)}\n`)
  renameSync(tmp, p)
}

/** Every file under `dir` -> sha256 (source.json left out). */
/** Made on this computer, never part of a skill's source: left out of lists, diffs and updates. */
const LOCAL_ONLY = /^(\.DS_Store|__pycache__|\.venv|venv|node_modules|\.git|Thumbs\.db)$|\.pyc$/

/**
 * Every file under `dir` (source.json and local-only files left out), never following links (a dangling or
 * looping link must not break the list). `hash` = also read each file's sha256 (only the update diff needs it).
 */
function walkTree(dir: string, hash: boolean): Map<string, string> {
  const out = new Map<string, string>()
  const walk = (d: string) => {
    let names: string[]
    try {
      names = readdirSync(d)
    } catch {
      return
    }
    for (const n of names) {
      if (LOCAL_ONLY.test(n)) continue
      const p = join(d, n)
      let st
      try {
        st = lstatSync(p)
      } catch {
        continue
      }
      if (st.isDirectory()) walk(p)
      else if (st.isFile()) {
        const rel = relative(dir, p).split(/[\\/]/).join('/')
        if (rel === SOURCE_FILE) continue
        try {
          out.set(rel, hash ? blobId(readFileSync(p)) : '')
        } catch {
          // unreadable: left out
        }
      }
    }
  }
  walk(dir)
  return out
}
const hashTree = (dir: string) => walkTree(dir, true)
const filesUnder = (dir: string): string[] => [...walkTree(dir, false).keys()].sort()

function writeFiles(dir: string, files: readonly FileData[]): void {
  for (const f of files) {
    const rel = safeRelPath(f.path)
    if (!rel) continue
    const p = join(dir, ...rel.split('/'))
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, f.data)
    if (f.exec) chmodSync(p, 0o755)
  }
}

/** Is `path` inside `folder` ("" = a skill at the repo's root: everything)? */
const inFolder = (path: string, folder: string): boolean => folder === '' || path.startsWith(`${folder}/`)

/** A repo path made relative to its skill folder. */
const relTo = (path: string, folder: string): string => (folder === '' ? path : path.slice(folder.length + 1))

function describe(text: string, folder: string): { name: string; description: string; body: string; license: string } {
  const { data, body } = parseFrontmatter(text)
  const name = commandName(data.name || folder.split('/').pop() || '') || 'skill'
  const description = (data.description || '').replace(/\s+/g, ' ').trim()
  return { name, description, body: body.trim().slice(0, MAX_BODY), license: data.license ?? '' }
}

export class SkillMarket {
  private refreshing: Promise<MarketCatalog> | null = null
  private checking: Promise<MarketInstalled> | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  private startTimer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly o: SkillMarketOptions) {}

  private now(): number {
    return this.o.now ? this.o.now() : Date.now()
  }
  private log(line: string): void {
    this.o.log?.(`[skill-market] ${line}`)
  }
  private get catalogPath() {
    return join(this.o.cacheDir, 'catalog.json')
  }
  private get statePath() {
    return join(this.o.cacheDir, 'state.json')
  }
  private snapshotFile: CatalogFile | null | undefined
  /** The cached list, with the shipped snapshot filling in sources never read on this computer. */
  private readCatalogFile(): CatalogFile {
    const file = readJson<CatalogFile>(this.catalogPath) ?? { repos: {} }
    if (this.snapshotFile === undefined) this.snapshotFile = this.o.snapshot ? readJson<CatalogFile>(this.o.snapshot) : null
    for (const [repo, c] of Object.entries(this.snapshotFile?.repos ?? {})) if (!file.repos[repo]) file.repos[repo] = { ...c, shipped: true }
    return file
  }
  private readState(): StateFile {
    const s = readJson<StateFile>(this.statePath)
    return { lastCheck: typeof s?.lastCheck === 'number' ? s.lastCheck : null, updates: s?.updates && typeof s.updates === 'object' ? s.updates : {} }
  }

  /* ------------------------------------------------------------ Browse */

  /**
   * The list, at once. When it is older than a day (or `refresh`), a refresh starts in the background and the
   * screen hears `onChanged` when it lands; only with nothing at all to show (no cache, no snapshot) does this
   * wait for it. `cached` = never start one. Never throws.
   */
  async catalog(opts: { refresh?: boolean; cached?: boolean } = {}): Promise<MarketCatalog> {
    const file = this.readCatalogFile()
    if (opts.cached && !opts.refresh) return this.view(file)
    const stale = this.o.sources.some((s) => {
      const failedAt = file.failed?.[s.repo]
      if (failedAt && this.now() - failedAt < RETRY_FAILED_MS) return false
      const c = file.repos[s.repo]
      return !c || c.shipped || this.now() - c.fetchedAt > MARKET_TTL_MS
    })
    if (!opts.refresh && !stale) return this.view(file)
    this.refreshing ??= this.refresh().finally(() => {
      this.refreshing = null
      this.o.onChanged?.()
    })
    if (this.o.sources.some((s) => file.repos[s.repo])) return this.view(file)
    return this.refreshing
  }

  /** The background refresh's result (tests, Refresh in scripts): waits for it, or reads now when none runs. */
  async refreshNow(): Promise<MarketCatalog> {
    this.refreshing ??= this.refresh().finally(() => {
      this.refreshing = null
      this.o.onChanged?.()
    })
    return this.refreshing
  }

  /** Resolves when no refresh or date fill is running. */
  async idle(): Promise<void> {
    while (this.refreshing || this.dating) await (this.refreshing ?? this.dating)
  }

  private view(file: CatalogFile, error?: string): MarketCatalog {
    const skills: MarketSkill[] = []
    let fetchedAt: number | null = null
    for (const s of this.o.sources) {
      const c = file.repos[s.repo]
      if (!c) continue
      fetchedAt = Math.max(fetchedAt ?? 0, c.fetchedAt)
      // The source list may have changed since: who made it and trust come from today's list.
      const kind = PUBLISHER_KINDS[s.repo.split('/')[0]!.toLowerCase()]
      skills.push(...c.skills.map((k) => ({ ...k, by: s.by, shelf: s.shelf, trusted: s.trusted, stars: k.stars ?? 0, ownerKind: kind ?? k.ownerKind ?? 'person' })))
    }
    return { skills: skills.map(({ paths: _p, execs: _e, ...k }: CachedSkill) => k), fetchedAt, ...(error ? { error } : {}), ...(this.refreshing ? { refreshing: true } : {}) }
  }

  private async refresh(): Promise<MarketCatalog> {
    const file = this.readCatalogFile()
    const errors: string[] = []
    await Promise.all(
      this.o.sources.map(async (src) => {
        try {
          file.repos[src.repo] = await this.readRepo(src, file.repos[src.repo])
          if (file.failed) delete file.failed[src.repo]
        } catch (err) {
          file.failed = { ...file.failed, [src.repo]: this.now() }
          this.log(`${src.repo}: ${err instanceof Error ? err.message : err}`)
          errors.push(err instanceof GithubError ? err.message : 'Tinihero could not read one of the skill sources.')
        }
      })
    )
    // Sources that left the list leave the cache too.
    for (const repo of Object.keys(file.repos)) if (!this.o.sources.some((s) => s.repo === repo)) delete file.repos[repo]
    // Older Helms kept whole repos here: gone.
    rmSync(join(this.o.cacheDir, 'repos'), { recursive: true, force: true })
    writeJson(this.catalogPath, file)
    // Newest: folder dates are asked for in the background (the screen reloads when they arrive).
    void this.fillDates()
    const error = errors.length === 0 ? undefined : errors.length === this.o.sources.length ? errors[0] : `Some skills could not be read. ${errors[0]}`
    this.refreshing = null
    return this.view(file, error)
  }

  /** Company or person: the curated list first, else GitHub's answer. */
  private async ownerOf(repo: string): Promise<RepoInfo> {
    const known = PUBLISHER_KINDS[repo.split('/')[0]!.toLowerCase()]
    try {
      const info = await repoInfo(this.o.github, repo)
      return { stars: info.stars, ownerKind: known ?? info.ownerKind }
    } catch (err) {
      if (known) return { stars: 0, ownerKind: known }
      throw err
    }
  }

  private async readRepo(src: SkillSource, cached: RepoCache | undefined): Promise<RepoCache> {
    const sha = await headCommit(this.o.github, src.repo)
    // Stars change daily; one call per repo per day.
    const info = await this.ownerOf(src.repo).catch(() => ({ stars: cached?.stars ?? 0, ownerKind: cached?.ownerKind ?? 'person' }) as RepoInfo)
    // The shipped index has no upstream prose, even when the commit is current.
    if (cached && !cached.shipped && cached.sha === sha) {
      return { ...cached, shipped: false, fetchedAt: this.now(), stars: info.stars, ownerKind: info.ownerKind, skills: cached.skills.map((k) => ({ ...k, stars: info.stars, ownerKind: info.ownerKind })) }
    }
    const skills = await this.readSkills(src, sha, info, (f) => skillFolders(f, src))
    // (A folder's hash is its git tree id: it only changes when something inside does.)
    // A folder whose files did not change keeps its date (no need to ask GitHub again).
    const before = new Map((cached?.skills ?? []).map((k) => [k.folder, k]))
    for (const k of skills) {
      const old = before.get(k.folder)
      if (old?.updated && old.hash === k.hash) k.updated = old.updated
    }
    this.log(`${src.repo}@${sha.slice(0, 7)}: ${skills.length} skills`)
    return { sha, fetchedAt: this.now(), stars: info.stars, ownerKind: info.ownerKind, skills }
  }

  /** One tree listing, then each SKILL.md and licence from raw files: never a whole repo. */
  private async readSkills(src: SkillSource, sha: string, info: RepoInfo, pick: (paths: string[]) => string[]): Promise<CachedSkill[]> {
    const tree = await repoTree(this.o.github, src.repo, sha)
    const blobs = tree.entries.filter((e) => e.type === 'blob')
    const folders = pick(blobs.map((e) => e.path))
    const folderSha = new Map(tree.entries.filter((e) => e.type === 'tree').map((e) => [e.path, e.sha]))
    const rootLicensePath = blobs.find((e) => !e.path.includes('/') && isLicenseFile(e.path))?.path
    const text = async (path: string | undefined) => (path ? (await rawFile(this.o.github, src.repo, sha, path).catch(() => null))?.toString('utf8') : undefined)
    const rootLicense = await text(rootLicensePath)
    const skills = await pool(folders, 6, async (folder): Promise<CachedSkill | null> => {
      const own = blobs.filter((e) => e.path !== `${folder}` && inFolder(e.path, folder))
      const rel = own.map((e) => relTo(e.path, folder))
      if (!rel.includes('SKILL.md')) return null
      const md = await text(folder ? `${folder}/SKILL.md` : 'SKILL.md')
      if (md === undefined) return null
      const d = describe(md, folder || src.repo.split('/')[1]!)
      const licPath = own.find((e) => !relTo(e.path, folder).includes('/') && isLicenseFile(relTo(e.path, folder)))?.path
      const lic = await text(licPath)
      const fmLicense = /^(MIT|Apache-2\.0|BSD[\w-]*|ISC|MPL-2\.0|GPL[\w.-]*|Unlicense|CC[\w.-]*)$/i.test(d.license.trim()) ? d.license.trim() : ''
      const scripts = scriptsIn(rel)
      const id = folder ? `${src.repo}/${folder}` : src.repo
      return {
        id,
        name: d.name,
        description: d.description,
        repo: src.repo,
        folder,
        commit: sha,
        by: src.by,
        shelf: src.shelf,
        trusted: src.trusted,
        license: licenseName(lic) || fmLicense || licenseName(rootLicense),
        scripts,
        programs: programsFor(scripts),
        files: rel.length,
        example: exampleFor(d.name, SKILL_EXAMPLES),
        body: d.body,
        stars: info.stars,
        ownerKind: info.ownerKind,
        hash: (folder ? folderSha.get(folder) : tree.root) ?? sha,
        paths: rel,
        execs: own.filter((e) => e.exec).map((e) => relTo(e.path, folder)),
        ...(BUILT_IN_UPSTREAMS[id] ? { builtIn: BUILT_IN_UPSTREAMS[id] } : {})
      }
    })
    return skills.filter((k): k is CachedSkill => !!k).sort((a, b) => a.name.localeCompare(b.name))
  }

  /** Only one skill folder's files at a commit (a tree listing when the file list is not known yet). */
  private async download(repo: string, sha: string, folder: string, known?: { paths?: string[]; execs?: string[] }): Promise<FileData[]> {
    let list: { path: string; exec: boolean }[]
    if (known?.paths?.length) list = known.paths.map((p) => ({ path: p, exec: !!known.execs?.includes(p) }))
    else list = (await this.folderFiles(repo, sha, folder)).map((e) => ({ path: relTo(e.path, folder), exec: e.exec }))
    list = list.filter((f) => !LOCAL_ONLY.test(f.path.split('/').pop() ?? '') && !f.path.split('/').some((x) => LOCAL_ONLY.test(x)))
    if (list.length > 5000) throw new Error('That skill has too many files.')
    let total = 0
    return pool(list, 8, async (f) => {
      const data = await rawFile(this.o.github, repo, sha, folder ? `${folder}/${f.path}` : f.path)
      total += data.length
      if (total > 100 * 1024 * 1024) throw new Error('That skill is too big to download (over 100 MB).')
      return { path: f.path, data, exec: f.exec }
    })
  }

  private async folderFiles(repo: string, sha: string, folder: string): Promise<TreeEntry[]> {
    const tree = await repoTree(this.o.github, repo, sha)
    return tree.entries.filter((e) => e.type === 'blob' && inFolder(e.path, folder))
  }

  /** Build the list shipped inside Helm (scripts/skill-market-snapshot.mjs at package time). */
  async buildSnapshot(): Promise<CatalogFile> {
    const file: CatalogFile = { repos: {} }
    for (const src of this.o.sources) file.repos[src.repo] = await this.readRepo(src, undefined)
    for (const c of Object.values(file.repos))
      for (const k of c.skills) {
        const fc = await folderCommit(this.o.github, k.repo, k.folder).catch(() => null)
        if (fc?.date) k.updated = fc.date
        // Keep the offline index useful without redistributing SKILL.md or extracted text.
        k.description = `By ${k.by} · ${k.files} ${k.files === 1 ? 'file' : 'files'}`
        k.example = `Use /${k.name} for this task.`
        k.body = 'Connect to the internet to load the instructions from the publisher.'
      }
    return file
  }

  /* ------------------------------------------------------------ Newest */

  private dating: Promise<void> | null = null

  /**
   * Newest needs each folder's newest commit: one API call per skill, so it is asked in the background,
   * at most `budget` a run, and kept until the folder's files change.
   */
  fillDates(budget = 25): Promise<void> {
    this.dating ??= (async () => {
      const file = this.readCatalogFile()
      let asked = 0
      let changed = false
      outer: for (const src of this.o.sources) {
        for (const k of file.repos[src.repo]?.skills ?? []) {
          if (k.updated) continue
          if (asked >= budget) break outer
          asked++
          try {
            const fc = await folderCommit(this.o.github, k.repo, k.folder)
            if (fc.date) {
              k.updated = fc.date
              changed = true
            }
          } catch (err) {
            if (err instanceof GithubError && err.status !== 404) break outer
          }
        }
      }
      if (changed) {
        // A refresh may have written a newer catalog while we asked: put the dates into that one.
        const fresh = this.readCatalogFile()
        const dates = new Map<string, { updated: string; hash?: string }>()
        for (const c of Object.values(file.repos)) for (const k of c.skills) if (k.updated) dates.set(k.id, { updated: k.updated, ...(k.hash ? { hash: k.hash } : {}) })
        for (const c of Object.values(fresh.repos))
          for (const k of c.skills) {
            const d = dates.get(k.id)
            if (!k.updated && d && d.hash === k.hash) k.updated = d.updated
          }
        writeJson(this.catalogPath, fresh)
        this.o.onChanged?.()
      }
    })().finally(() => (this.dating = null))
    return this.dating
  }

  /* ------------------------------------------------------------ Add skill */

  private found = new Map<string, CachedSkill>()

  /** Every listed skill as cached (with file lists), today's source list applied. */
  private cachedSkills(): CachedSkill[] {
    const file = this.readCatalogFile()
    return this.o.sources.flatMap((s) => (file.repos[s.repo]?.skills ?? []).map((k) => ({ ...k, by: s.by, shelf: s.shelf, trusted: s.trusted })))
  }

  /** Add skill > from a GitHub link: the skills in that repo (or under that folder), ready for the install card. */
  async lookup(link: string): Promise<MarketSkill[]> {
    const p = parseGithubLink(link)
    if (!p) throw new Error('That does not look like a GitHub link. Paste one like github.com/owner/repo/tree/main/skills/name.')
    const sha = p.ref ? await refCommit(this.o.github, p.repo, p.ref) : await headCommit(this.o.github, p.repo)
    const info = await this.ownerOf(p.repo)
    const listed = this.o.sources.find((s) => s.repo.toLowerCase() === p.repo.toLowerCase())
    const src: SkillSource = listed ?? { repo: p.repo, by: p.repo.split('/')[0]!, shelf: 'picked', trusted: false }
    const skills = await this.readSkills({ ...src, shelf: listed?.shelf ?? 'link' } as SkillSource, sha, info, (paths) =>
      p.path && paths.includes(`${p.path}/SKILL.md`) ? [p.path] : !p.path && paths.includes('SKILL.md') ? [''] : skillFolders(paths, { folders: p.path ? [`${p.path}/`] : [] })
    )
    if (skills.length === 0) throw new Error('Tinihero found no SKILL.md there.')
    // Its own id (with the commit), so a link to a listed repo at another branch or tag installs THAT version.
    const out = skills.map((k) => ({ ...k, id: `link:${k.id}@${sha}` }))
    for (const k of out) this.found.set(k.id, k)
    return out.map(({ paths: _p, execs: _e, ...k }) => k)
  }

  /** Add skill > from a folder on this computer: copied into ~/Helm/Skills (no updates: there is no source). */
  installFolder(dir: string, mode: MarketMode): InstalledSkill {
    if (!isMarketMode(mode)) throw new Error('Pick how chats should use it.')
    const root = existsSync(join(dir, 'SKILL.md')) ? dir : null
    if (!root) throw new Error('That folder has no SKILL.md.')
    const files: FileData[] = []
    let total = 0
    const walk = (d: string) => {
      for (const n of readdirSync(d)) {
        if (LOCAL_ONLY.test(n)) continue
        const full = join(d, n)
        const st = lstatSync(full) // links are skipped: never outside the folder, never a loop
        if (st.isDirectory()) walk(full)
        else if (st.isFile()) {
          total += st.size
          if (total > 50 * 1024 * 1024 || files.length >= 5000) throw new Error('That folder is too big for a skill (over 50 MB or 5,000 files).')
          files.push({ path: relative(root, full).split(/[\\/]/).join('/'), data: readFileSync(full), exec: (st.mode & 0o111) !== 0 })
        }
      }
    }
    walk(root)
    const d = describe(readFileSync(join(root, 'SKILL.md'), 'utf8'), root.split(/[\\/]/).pop() ?? 'skill')
    const taken = new Set<string>([...this.o.takenNames(), ...this.installed().skills.map((s) => s.name)])
    try {
      for (const n of readdirSync(this.o.skillsDir)) taken.add(n.toLowerCase())
    } catch {
      // first install
    }
    const name = installName(d.name, 'local', taken)
    this.place(name, files, { name, repo: '', folder: root, commit: '', installedAt: new Date(this.now()).toISOString(), mode, origin: 'folder' })
    this.log(`installed ${name} from the folder ${root} (${mode})`)
    this.o.onChanged?.()
    return this.find(name)
  }

  /* ------------------------------------------------------------ publisher logos */

  private avatars = new Map<string, Promise<string | null>>()

  /** The repo owner's avatar (the publisher logo) as a data: URL; cached on disk a week, misses a day. */
  avatar(owner: string): Promise<string | null> {
    const key = owner.toLowerCase()
    if (!/^[a-z0-9][a-z0-9-]{0,38}$/.test(key)) return Promise.resolve(null)
    let p = this.avatars.get(key)
    if (!p) {
      p = this.readAvatar(key)
      this.avatars.set(key, p)
    }
    return p
  }

  private async readAvatar(owner: string): Promise<string | null> {
    const file = join(this.o.cacheDir, 'avatars', `${owner}.txt`)
    try {
      const st = statSync(file)
      const text = readFileSync(file, 'utf8')
      const fresh = this.now() - st.mtimeMs < (text ? 7 : 1) * MARKET_TTL_MS
      if (fresh) return text || null
    } catch {
      // not cached yet
    }
    const url = await ownerAvatar(this.o.github, owner)
    try {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, url ?? '')
    } catch {
      // cache is optional
    }
    return url
  }

  /* ------------------------------------------------------------ Yours */

  installed(): MarketInstalled {
    const state = this.readState()
    const skills: InstalledSkill[] = []
    let names: string[] = []
    try {
      names = readdirSync(this.o.skillsDir).filter((n) => !n.startsWith('.')).sort()
    } catch {
      // nothing installed yet
    }
    for (const name of names) {
      const dir = join(this.o.skillsDir, name)
      const src = readJson<Partial<SourceJson>>(join(dir, SOURCE_FILE))
      const path = join(dir, 'SKILL.md')
      if (!src || typeof src.repo !== 'string' || typeof src.folder !== 'string' || typeof src.commit !== 'string' || !existsSync(path)) continue
      const fromFolder = src.origin === 'folder'
      let description = ''
      try {
        description = describe(readFileSync(path, 'utf8'), src.folder).description
      } catch {
        // unreadable: shown without one
      }
      const scripts = scriptsIn(filesUnder(dir))
      const update = state.updates[name]
      skills.push({
        name,
        repo: src.repo,
        folder: src.folder,
        commit: src.commit,
        installedAt: typeof src.installedAt === 'string' ? src.installedAt : '',
        mode: isMarketMode(src.mode) ? src.mode : 'when-picked',
        ...(src.by ? { by: src.by } : {}),
        ...(src.license ? { license: src.license } : {}),
        ...(src.updatedAt ? { updatedAt: src.updatedAt } : {}),
        ...(src.lastChange ? { lastChange: src.lastChange } : {}),
        ...(src.folderCommit ? { folderCommit: src.folderCommit } : {}),
        ...(src.ownerKind ? { ownerKind: src.ownerKind } : {}),
        ...(fromFolder ? { origin: 'folder' as const } : {}),
        dir,
        path,
        description,
        trusted: !fromFolder && isTrustedRepo(src.repo, this.o.sources),
        scripts,
        programs: programsFor(scripts),
        ...(update ? { update } : {})
      })
    }
    return { skills, dir: this.o.skillsDir, lastCheck: state.lastCheck, checking: !!this.checking }
  }

  private find(name: string): InstalledSkill {
    const s = this.installed().skills.find((k) => k.name === name)
    if (!s) throw new Error('That skill is not installed any more.')
    return s
  }

  async install(id: string, mode: MarketMode): Promise<InstalledSkill> {
    if (!isMarketMode(mode)) throw new Error('Pick how chats should use it.')
    // The cached list only: installing never waits for (or triggers) a download of every source.
    const skill: CachedSkill | undefined = this.found.get(id) ?? this.cachedSkills().find((s) => s.id === id)
    if (!skill) throw new Error('That skill is not in the market any more. Refresh and try again.')
    if (skill.builtIn) throw new Error(`Tinihero already has this one built in: /${skill.builtIn}.`)
    const mine = this.installed().skills
    if (mine.some((s) => s.repo === skill.repo && s.folder === skill.folder)) throw new Error('That skill is already installed.')
    // Only this skill's files, at the commit the install card showed.
    const files = await this.download(skill.repo, skill.commit, skill.folder, skill as CachedSkill)
    if (!files.some((f) => f.path === 'SKILL.md')) throw new Error('That skill has no SKILL.md at this version.')
    const taken = new Set<string>([...this.o.takenNames(), ...mine.map((s) => s.name)])
    try {
      for (const n of readdirSync(this.o.skillsDir)) taken.add(n.toLowerCase())
    } catch {
      // first install
    }
    const name = installName(skill.name, skill.repo.split('/')[0]!, taken)
    const source: SourceJson = {
      name,
      repo: skill.repo,
      folder: skill.folder,
      commit: skill.commit,
      installedAt: new Date(this.now()).toISOString(),
      mode,
      by: skill.by,
      ownerKind: skill.ownerKind,
      ...(skill.license ? { license: skill.license } : {})
    }
    this.place(name, files, source)
    this.log(`installed ${name} from ${skill.id}@${skill.commit.slice(0, 7)} (${mode})`)
    this.o.onChanged?.()
    return this.find(name)
  }

  /** Write a skill folder next to its final place, then swap it in (an old copy goes only after). */
  private place(name: string, files: readonly FileData[], source: SourceJson): void {
    mkdirSync(this.o.skillsDir, { recursive: true })
    const final = join(this.o.skillsDir, name)
    const tmp = join(this.o.skillsDir, `.${name}.new-${randomUUID().slice(0, 8)}`)
    writeFiles(tmp, files)
    writeJson(join(tmp, SOURCE_FILE), source)
    let old: string | null = null
    if (existsSync(final)) {
      old = join(this.o.skillsDir, `.${name}.old-${randomUUID().slice(0, 8)}`)
      renameSync(final, old)
    }
    try {
      renameSync(tmp, final)
    } catch (err) {
      if (old) renameSync(old, final)
      rmSync(tmp, { recursive: true, force: true })
      throw err
    }
    if (old) rmSync(old, { recursive: true, force: true })
  }

  remove(name: string): void {
    const s = this.find(name)
    rmSync(s.dir, { recursive: true, force: true })
    const state = this.readState()
    delete state.updates[name]
    writeJson(this.statePath, state)
    this.log(`removed ${name}`)
    this.o.onChanged?.()
  }

  setMode(name: string, mode: MarketMode): void {
    if (!isMarketMode(mode)) throw new Error('Pick how chats should use it.')
    const s = this.find(name)
    const file = join(s.dir, SOURCE_FILE)
    const src = readJson<SourceJson>(file)
    if (!src) throw new Error('That skill is not installed any more.')
    writeJson(file, { ...src, mode })
    this.o.onChanged?.()
  }

  /* ------------------------------------------------------------ updates */

  /** Apply a waiting update (the Update button). */
  async update(name: string): Promise<InstalledSkill> {
    const s = this.find(name)
    const fc = s.update ? { sha: s.update.commit, message: s.update.message, ...(s.update.date ? { date: s.update.date } : {}) } : await folderCommit(this.o.github, s.repo, s.folder)
    await this.apply(s, fc)
    const state = this.readState()
    delete state.updates[name]
    writeJson(this.statePath, state)
    this.o.onChanged?.()
    return this.find(name)
  }

  /** Download the folder at `fc`, swap it in, note what changed. Returns false when nothing did. */
  private async apply(s: InstalledSkill, fc: FolderCommit): Promise<boolean> {
    // Compare by git ids first (one tree listing): only a real change downloads anything.
    const entries = (await this.folderFiles(s.repo, fc.sha, s.folder)).filter((e) => !relTo(e.path, s.folder).split('/').some((x) => LOCAL_ONLY.test(x)))
    if (!entries.some((e) => relTo(e.path, s.folder) === 'SKILL.md')) throw new Error('The new version has no SKILL.md, so Tinihero kept the one you have.')
    const after = new Map(entries.map((e) => [relTo(e.path, s.folder), e.sha]))
    const changed = diffFiles(hashTree(s.dir), after)
    const src = readJson<SourceJson>(join(s.dir, SOURCE_FILE))!
    if (changed.added.length + changed.changed.length + changed.removed.length === 0) {
      // Same files at a newer folder commit: remember it, nothing to tell.
      writeJson(join(s.dir, SOURCE_FILE), { ...src, folderCommit: fc.sha })
      return false
    }
    const files = await this.download(s.repo, fc.sha, s.folder, { paths: [...after.keys()], execs: entries.filter((e) => e.exec).map((e) => relTo(e.path, s.folder)) })
    const at = new Date(this.now()).toISOString()
    this.place(s.name, files, { ...src, commit: fc.sha, folderCommit: fc.sha, updatedAt: at, lastChange: { from: s.commit, to: fc.sha, message: fc.message, at, files: changed } })
    this.log(`updated ${s.name} ${s.commit.slice(0, 7)} -> ${fc.sha.slice(0, 7)}`)
    return true
  }

  /** Check every installed skill's source folder now. Trusted ones update themselves. */
  check(): Promise<MarketInstalled> {
    this.checking ??= this.runCheck().finally(() => {
      this.checking = null
      this.o.onChanged?.()
    })
    return this.checking
  }

  private async runCheck(): Promise<MarketInstalled> {
    const state = this.readState()
    for (const s of this.installed().skills) {
      if (s.origin === 'folder') continue
      try {
        const fc = await folderCommit(this.o.github, s.repo, s.folder)
        if (fc.sha === s.commit || fc.sha === s.folderCommit) {
          delete state.updates[s.name]
          continue
        }
        if (s.trusted) {
          await this.apply(s, fc)
          delete state.updates[s.name]
        } else if (state.updates[s.name]?.commit !== fc.sha) {
          // Only offer an Update when files really differ.
          const differs = await this.differs(s, fc)
          if (differs) state.updates[s.name] = { commit: fc.sha, message: fc.message, ...(fc.date ? { date: fc.date } : {}) }
          else writeJson(join(s.dir, SOURCE_FILE), { ...readJson<SourceJson>(join(s.dir, SOURCE_FILE))!, folderCommit: fc.sha })
        }
      } catch (err) {
        this.log(`check ${s.name}: ${err instanceof Error ? err.message : err}`)
        if (err instanceof GithubError && (err.status === 403 || err.status === 429 || err.status === 0)) break
      }
    }
    state.lastCheck = this.now()
    writeJson(this.statePath, state)
    return { ...this.installed(), checking: false }
  }

  private async differs(s: InstalledSkill, fc: FolderCommit): Promise<boolean> {
    const entries = (await this.folderFiles(s.repo, fc.sha, s.folder)).filter((e) => !relTo(e.path, s.folder).split('/').some((x) => LOCAL_ONLY.test(x)))
    const after = new Map(entries.map((e) => [relTo(e.path, s.folder), e.sha]))
    const d = diffFiles(hashTree(s.dir), after)
    return d.added.length + d.changed.length + d.removed.length > 0
  }

  /** Daily checks while Helm runs: the first a little after start, then whenever a day has passed. */
  start(firstDelayMs = 60_000): void {
    const due = () => {
      const { lastCheck } = this.readState()
      if (this.installed().skills.length === 0) return
      if (lastCheck !== null && this.now() - lastCheck < MARKET_TTL_MS) return
      void this.check()
    }
    this.startTimer = setTimeout(due, firstDelayMs)
    this.timer = setInterval(due, 60 * 60 * 1000)
    this.startTimer.unref?.()
    this.timer.unref?.()
  }

  stop(): void {
    if (this.startTimer) clearTimeout(this.startTimer)
    if (this.timer) clearInterval(this.timer)
  }
}
