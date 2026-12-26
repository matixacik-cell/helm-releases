/**
 * Repo Wiki planner: turns the scanned files into a page tree. Pure code, no
 * AI (fast, free, testable): the AI only writes the pages.
 *
 *   Overview (what this project is)
 *   How to run it
 *   Architecture
 *     one page per main folder (up to MAX_MODULES)
 *   Data and APIs        (only when the project has any)
 *   Glossary
 *   Recent changes       (git repos with commits)
 *
 * Each page gets the few files a writer should read first (`sources`, ranked
 * and capped by count and bytes so a page stays a small, cheap job).
 */
import type { WikiLanguage, WikiPage } from '@shared/wiki'
import type { ScannedFile } from './scanner'

export const MAX_MODULES = 8
export const MAX_SOURCES = 10
/** Bytes of sources a writer is pointed at (it may read more on its own). */
export const SOURCE_BUDGET = 90 * 1024

const CODE_EXT = /\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|swift|rb|java|kt|kts|cs|lua|luau|php|c|cc|cpp|h|hpp|m|mm|dart|ex|exs|scala|vue|svelte|astro|sql|prisma|graphql|proto|sh|ps1)$/i
const TEST = /(^|\/)(__tests__|__fixtures__|tests?|spec|fixtures|e2e|__mocks__)(\/|$)|\.(test|spec)\.[a-z]+$|_test\.(go|py)$/i
const ENTRY = /(^|\/)(index|main|app|server|cli|mod|lib|__init__|program|entry|router|routes)\.[a-z]+$/i
const MANIFEST = /(^|\/)(package\.json|pyproject\.toml|setup\.py|setup\.cfg|requirements[\w.-]*\.txt|Cargo\.toml|go\.mod|Gemfile|composer\.json|Package\.swift|pubspec\.yaml|build\.gradle(\.kts)?|pom\.xml|[^/]+\.csproj|deno\.json|default\.project\.json|rojo\.json|wally\.toml)$/i
const RUN_FILE = /(^|\/)(Makefile|Justfile|Procfile|Dockerfile|docker-compose[\w.-]*\.ya?ml|compose\.ya?ml|vercel\.json|netlify\.toml|fly\.toml|render\.yaml|\.nvmrc|\.node-version|\.python-version|\.tool-versions|electron-builder\.ya?ml|vite\.config\.[a-z]+|next\.config\.[a-z]+|electron\.vite\.config\.[a-z]+|tsconfig\.json|[^/]*\.(sh|ps1|command))$/i
const README = /(^|\/)(readme|claude|agents|contributing|getting[-_ ]started|setup|install)(\.[a-z]+)?$/i
const DATA = /(^|\/)(api|apis|routes?|endpoints?|schemas?|models?|db|database|migrations?|types|ipc|graphql|prisma|openapi|swagger|supabase|store|stores|entities|dto|contracts?)(\/|\.|$)|\.(sql|prisma|graphql|gql|proto)$|(^|\/)openapi\.(ya?ml|json)$/i
const LOW_VALUE_DIRS = new Set(['docs', 'doc', 'test', 'tests', '__tests__', 'spec', 'fixtures', 'examples', 'example', 'assets', 'public', 'static', 'images', 'img', 'media', 'screenshots', '.github', '.claude'])

const TITLES: Record<WikiLanguage, Record<'overview' | 'run' | 'architecture' | 'data' | 'glossary' | 'recent', string>> = {
  en: {
    overview: 'Overview',
    run: 'How to run it',
    architecture: 'Architecture',
    data: 'Data and APIs',
    glossary: 'Glossary',
    recent: 'Recent changes'
  },
  sk: {
    overview: 'Prehľad',
    run: 'Ako to spustiť',
    architecture: 'Architektúra',
    data: 'Dáta a API',
    glossary: 'Slovník pojmov',
    recent: 'Posledné zmeny'
  }
}

/** Higher = read it first. */
export function rank(path: string, bytes: number): number {
  let s = 0
  const depth = path.split('/').length - 1
  if (README.test(path)) s += 6
  if (MANIFEST.test(path)) s += 4
  if (ENTRY.test(path)) s += 3
  if (CODE_EXT.test(path)) s += 2
  if (TEST.test(path)) s -= 6
  if (/\.(md|mdx|txt|rst)$/i.test(path) && !README.test(path)) s -= 1
  if (/\.(json|ya?ml|toml|lock|csv|xml)$/i.test(path) && !MANIFEST.test(path)) s -= 1
  if (/\.d\.ts$|generated|\.gen\./i.test(path)) s -= 3
  if (bytes < 120) s -= 2
  if (bytes > 120 * 1024) s -= 2
  s -= Math.min(depth, 4) * 0.5
  return s
}

/** The best files of a list, within the count and byte budget. */
export function pickSources(files: readonly ScannedFile[], max = MAX_SOURCES, budget = SOURCE_BUDGET): string[] {
  const ranked = [...files].sort((a, b) => rank(b.path, b.bytes) - rank(a.path, a.bytes) || a.path.localeCompare(b.path))
  const out: string[] = []
  let used = 0
  for (const f of ranked) {
    if (out.length >= max) break
    if (used + f.bytes > budget && out.length > 0) continue
    out.push(f.path)
    used += f.bytes
  }
  return out
}

export interface Module {
  /** Folder, workspace-relative ("src/main"). */
  path: string
  files: ScannedFile[]
}

const top = (path: string, depth: number) => path.split('/').slice(0, depth).join('/')

/**
 * The main folders: start at the top; while one folder holds most (>= 60%) of
 * the code and has sub-folders of its own, look one level inside it.
 */
export function findModules(files: readonly ScannedFile[], max = MAX_MODULES): Module[] {
  const inDirs = files.filter((f) => f.path.includes('/'))
  let prefix = ''
  let pool = inDirs
  for (let level = 0; level < 3; level++) {
    const depth = prefix ? prefix.split('/').length + 1 : 1
    const groups = groupBy(pool, (f) => top(f.path, depth))
    const sorted = [...groups.entries()].sort((a, b) => b[1].length - a[1].length)
    const [biggest] = sorted
    if (!biggest || biggest[1].length < pool.length * 0.6) break
    const deeper = biggest[1].filter((f) => f.path.split('/').length > depth + 1)
    const subGroups = groupBy(deeper, (f) => top(f.path, depth + 1))
    if (subGroups.size < 2) break
    prefix = biggest[0]
    pool = biggest[1]
  }
  const depth = prefix ? prefix.split('/').length + 1 : 1
  // Folders at the chosen level, plus the other top-level folders (smaller ones).
  const groups = new Map<string, ScannedFile[]>()
  for (const f of inDirs) {
    const parts = f.path.split('/')
    const key = prefix && f.path.startsWith(`${prefix}/`) ? (parts.length > depth ? top(f.path, depth) : null) : parts.length > 1 ? parts[0]! : null
    if (!key || (prefix && key === prefix)) continue
    const list = groups.get(key) ?? []
    list.push(f)
    groups.set(key, list)
  }
  const codeCount = (fs: ScannedFile[]) => fs.filter((f) => CODE_EXT.test(f.path) && !TEST.test(f.path)).length
  const candidates = [...groups.entries()]
    .map(([path, fs]) => ({ path, files: fs, code: codeCount(fs) }))
    .filter((m) => m.files.length >= 2)
  const valuable = candidates.filter((m) => !LOW_VALUE_DIRS.has(m.path.split('/').pop() ?? '') && m.code > 0)
  const chosen = (valuable.length ? valuable : candidates).sort((a, b) => b.code - a.code || b.files.length - a.files.length || a.path.localeCompare(b.path)).slice(0, max)
  return chosen.sort((a, b) => a.path.localeCompare(b.path)).map(({ path, files }) => ({ path, files }))
}

function groupBy<T>(items: readonly T[], key: (t: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>()
  for (const it of items) {
    const k = key(it)
    const list = m.get(k)
    if (list) list.push(it)
    else m.set(k, [it])
  }
  return m
}

export function moduleId(path: string): string {
  return `module-${path.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'root'}`
}

export interface PlanInput {
  files: readonly ScannedFile[]
  language: WikiLanguage
  /** A git repo with at least one commit (Recent changes needs history). */
  hasHistory: boolean
  name: string
}

export function planWiki(input: PlanInput): WikiPage[] {
  const { files, language } = input
  const T = TITLES[language]
  const page = (id: string, title: string, goal: string, sources: string[], parent?: string): WikiPage => ({
    id,
    title,
    goal,
    sources,
    cites: [...sources],
    status: 'planned',
    ...(parent ? { parent } : {})
  })
  const rootFiles = files.filter((f) => !f.path.includes('/'))
  const modules = findModules(files)
  const pages: WikiPage[] = []

  pages.push(
    page(
      'overview',
      T.overview,
      `What "${input.name}" is, who it is for, what it does for them, and what the main parts are. A newcomer should understand the project after this page.`,
      pickSources([...rootFiles, ...files.filter((f) => README.test(f.path) && f.path.split('/').length <= 2)], 8)
    )
  )

  const runFiles = files.filter((f) => (MANIFEST.test(f.path) || RUN_FILE.test(f.path) || README.test(f.path)) && f.path.split('/').length <= 3)
  pages.push(
    page(
      'how-to-run',
      T.run,
      'How to install what it needs, start it on this computer, run its tests, build it and (if it has one) put it live. Exact commands, in order, with what each one does.',
      pickSources(runFiles.length ? runFiles : rootFiles, 8)
    )
  )

  const entryOfEach = modules.flatMap((m) => pickSources(m.files, 2, 40 * 1024))
  pages.push(
    page(
      'architecture',
      T.architecture,
      'How the parts fit together: the main folders, what each one is responsible for, how a typical request or action flows through them, and the big design choices.',
      dedupe([...pickSources(rootFiles.filter((f) => MANIFEST.test(f.path) || README.test(f.path)), 3), ...entryOfEach]).slice(0, MAX_SOURCES + 4)
    )
  )
  for (const m of modules) {
    pages.push(
      page(
        moduleId(m.path),
        m.path,
        `The ${m.path} folder: what it is for, its important files and what each does, how it talks to the rest of the project, and things to be careful about when changing it.`,
        pickSources(m.files),
        'architecture'
      )
    )
  }

  const dataFiles = files.filter((f) => DATA.test(f.path) && !TEST.test(f.path))
  if (dataFiles.length > 0) {
    pages.push(
      page(
        'data-and-apis',
        T.data,
        'What data the project keeps and where (files, databases, local storage), its shapes, and the interfaces between parts or to the outside world (HTTP routes, IPC messages, external services and their keys - names only, never values).',
        pickSources(dataFiles)
      )
    )
  }

  pages.push(
    page(
      'glossary',
      T.glossary,
      'The words, names and abbreviations a newcomer meets in this project, each explained in one or two plain sentences, alphabetically.',
      dedupe([...pickSources(rootFiles.filter((f) => README.test(f.path)), 2), ...modules.flatMap((m) => pickSources(m.files, 1, 30 * 1024))]).slice(0, MAX_SOURCES)
    )
  )

  if (input.hasHistory) {
    pages.push(page('recent-changes', T.recent, 'What changed lately, grouped into a few themes, newest first, based on the commit history below.', []))
  }
  return pages
}

function dedupe(list: string[]): string[] {
  return [...new Set(list)]
}

/** Rough tokens + minutes for the estimate line. */
export function estimateRun(pages: readonly WikiPage[], files: readonly ScannedFile[], parallel: number): { tokens: number; minutes: number } {
  const size = new Map(files.map((f) => [f.path, f.bytes]))
  let tokens = 0
  for (const p of pages) {
    const read = p.sources.reduce((n, s) => n + (size.get(s) ?? 0), 0)
    // Instructions + its reading (~3.5 bytes a token, plus a little looking around) + the page it writes.
    tokens += 2500 + Math.round((read * 1.3) / 3.5) + 1800
  }
  const rounds = Math.ceil(pages.length / Math.max(1, parallel))
  return { tokens, minutes: Math.max(1, Math.round(rounds * 1.5)) }
}
