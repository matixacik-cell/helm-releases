/**
 * The skill market (Skills > Browse): skills from a few public GitHub repos (`skill-sources.ts`),
 * installed into `~/Helm/Skills/<name>/` with a `source.json`. Contract between main and the
 * screen, plus the pure rules (unit-tested in skill-market.test.ts).
 */
import { quotedPath, MISSING_PROGRAMS_NOTE } from './starter-skills'

/** "Use in every chat" (the AI's short list, like the built-ins) or "Only when I pick it" (the / menu). */
export type MarketMode = 'every-chat' | 'when-picked'
/** New installs start lean. */
export const DEFAULT_MARKET_MODE: MarketMode = 'when-picked'

export interface SkillSource {
  /** "owner/name" on GitHub. */
  repo: string
  by: string
  shelf: 'anthropic' | 'picked' | 'link'
  /** Installed skills from here update by themselves. */
  trusted: boolean
  folders?: readonly string[]
  skip?: readonly string[]
}

/** One skill on the Browse page (from the cached tarball of its repo at `commit`). */
export interface MarketSkill {
  /** "owner/repo/folder" (unique). */
  id: string
  /** From SKILL.md's `name:`, else the folder name. */
  name: string
  description: string
  repo: string
  folder: string
  commit: string
  by: string
  shelf: SkillSource['shelf']
  trusted: boolean
  /** "MIT", "Apache-2.0", ... or "" = no licence found. */
  license: string
  /** Paths inside the skill folder of files the AI may run. */
  scripts: string[]
  /** "Python", "Node", "a shell" ... what those scripts need. */
  programs: string[]
  /** Number of files in the folder. */
  files: number
  example: string
  /** SKILL.md without its frontmatter (capped). */
  body: string
  /** The name of Helm's built-in skill that IS this one: not offered again. */
  builtIn?: string
  /** The source repo's GitHub stars (Popular). */
  stars: number
  /** ISO date of the newest commit that touched the folder (Newest); missing until Helm has asked. */
  updated?: string
  /** A company (shows its logo) or a person (shows GitHub's logo). */
  ownerKind: OwnerKind
  /** Content hash of the folder (keeps `updated` when a new repo commit did not touch it). */
  hash?: string
}

export type OwnerKind = 'company' | 'person'

export interface MarketCatalog {
  skills: MarketSkill[]
  /** When the newest repo was read (ms), null = never. */
  fetchedAt: number | null
  /** A plain sentence when some or all sources could not be read (the cache is shown). */
  error?: string
  /** A background refresh is running (the list stays; "Updating…" shows by Refresh). */
  refreshing?: boolean
}

export interface SkillChange {
  from: string
  to: string
  /** The newest commit message that touched the folder (first line). */
  message: string
  /** ISO date it was applied. */
  at: string
  files: { added: string[]; changed: string[]; removed: string[] }
}

/** `~/Helm/Skills/<name>/source.json`. */
export interface SourceJson {
  name: string
  repo: string
  folder: string
  commit: string
  /** ISO date. */
  installedAt: string
  mode: MarketMode
  by?: string
  license?: string
  /** ISO date of the last update applied. */
  updatedAt?: string
  lastChange?: SkillChange
  /** The newest commit that touched the folder, when Helm learned it (same files as `commit`). */
  folderCommit?: string
  /** The publisher: a company or a person (their logo). */
  ownerKind?: OwnerKind
  /** 'folder' = added from a folder on this computer (no source to update from). */
  origin?: 'github' | 'folder'
}

export interface PendingUpdate {
  commit: string
  message: string
  date?: string
}

/** An installed market skill as the screen sees it. */
export interface InstalledSkill extends SourceJson {
  dir: string
  /** Its SKILL.md. */
  path: string
  description: string
  trusted: boolean
  scripts: string[]
  programs: string[]
  /** A newer version that waits for an Update click (untrusted sources only). */
  update?: PendingUpdate
}

export interface MarketInstalled {
  skills: InstalledSkill[]
  /** Where they live (`~/Helm/Skills`). */
  dir: string
  lastCheck: number | null
  checking: boolean
}

export const SKILL_MARKET_IPC = {
  /** invoke({ refresh?, cached? }) -> MarketCatalog (cached; read again when older than a day or `refresh`; `cached` = never download) */
  catalog: 'helm:skill-market:catalog',
  /** invoke() -> MarketInstalled */
  installed: 'helm:skill-market:installed',
  /** invoke({ id, mode }) -> InstalledSkill */
  install: 'helm:skill-market:install',
  /** invoke(name) -> void (deletes ~/Helm/Skills/<name>) */
  remove: 'helm:skill-market:remove',
  /** invoke({ name, mode }) -> void */
  setMode: 'helm:skill-market:set-mode',
  /** invoke(name) -> InstalledSkill (applies the waiting update) */
  update: 'helm:skill-market:update',
  /** invoke() -> MarketInstalled (checks every installed skill's source now) */
  check: 'helm:skill-market:check',
  /** invoke(owner) -> string | null (the GitHub owner's avatar as a data: URL: the publisher logo) */
  avatar: 'helm:skill-market:avatar',
  /** invoke(link) -> MarketSkill[] (Add skill from a GitHub link: the skills found there, ready for the install card) */
  lookup: 'helm:skill-market:lookup',
  /** invoke({ mode }) -> InstalledSkill | null (Add skill from a folder: Helm asks which folder; null = cancelled) */
  installFolder: 'helm:skill-market:install-folder',
  /** send() main -> screen: installed list changed (an update applied itself, a check finished) */
  changed: 'helm:skill-market:changed'
} as const

export interface SkillMarketApi {
  catalog(opts?: { refresh?: boolean; cached?: boolean }): Promise<MarketCatalog>
  installed(): Promise<MarketInstalled>
  install(req: { id: string; mode: MarketMode }): Promise<InstalledSkill>
  remove(name: string): Promise<void>
  setMode(req: { name: string; mode: MarketMode }): Promise<void>
  update(name: string): Promise<InstalledSkill>
  check(): Promise<MarketInstalled>
  avatar(owner: string): Promise<string | null>
  lookup(link: string): Promise<MarketSkill[]>
  installFolder(req: { mode: MarketMode }): Promise<InstalledSkill | null>
  onChanged(listener: () => void): () => void
}

/* ---------------------------------------------------------------- pure rules */

/** Its name in `settings.commands.disabledSkills` ("/" is never in a skill name, so no clash with plugins). */
export const marketSettingName = (name: string): string => `market/${name}`

export const isMarketMode = (v: unknown): v is MarketMode => v === 'every-chat' || v === 'when-picked'

const SCRIPT_EXT: Record<string, string> = { py: 'Python', js: 'Node', mjs: 'Node', cjs: 'Node', ts: 'Node', sh: 'a shell', bash: 'a shell', zsh: 'a shell', ps1: 'PowerShell', rb: 'Ruby', pl: 'Perl' }
const extOf = (p: string) => (/\.([A-Za-z0-9]+)$/.exec(p)?.[1] ?? '').toLowerCase()

/** Files the AI may run: by extension, anywhere in the folder. */
export function scriptsIn(paths: readonly string[]): string[] {
  return paths.filter((p) => SCRIPT_EXT[extOf(p)]).sort()
}

/** What the scripts need, once each, in a stable order. */
export function programsFor(scripts: readonly string[]): string[] {
  return [...new Set(scripts.map((s) => SCRIPT_EXT[extOf(s)]!))].sort()
}

/** A licence file's text -> a short name. "" when nothing was found. */
export function licenseName(text: string | undefined): string {
  if (!text || !text.trim()) return ''
  const t = text.slice(0, 4000)
  if (/\bMIT License\b|Permission is hereby granted, free of charge/i.test(t)) return 'MIT'
  if (/Apache License,?\s+Version 2\.0/i.test(t)) return 'Apache-2.0'
  if (/GNU AFFERO GENERAL PUBLIC LICENSE/i.test(t)) return 'AGPL-3.0'
  if (/GNU LESSER GENERAL PUBLIC LICENSE/i.test(t)) return 'LGPL'
  if (/GNU GENERAL PUBLIC LICENSE/i.test(t)) return /Version 2/i.test(t) ? 'GPL-2.0' : 'GPL-3.0'
  if (/Mozilla Public License,? (v\. |Version )?2\.0/i.test(t)) return 'MPL-2.0'
  if (/ISC License/i.test(t)) return 'ISC'
  if (/Redistribution and use in source and binary forms/i.test(t)) return 'BSD'
  if (/This is free and unencumbered software released into the public domain/i.test(t)) return 'Unlicense'
  if (/Creative Commons/i.test(t)) return 'Creative Commons'
  return 'Own licence'
}

/** Is this file a licence file? */
export const isLicenseFile = (name: string): boolean => /^(LICEN[CS]E|COPYING)(\.(md|txt))?$/i.test(name)

/**
 * The skill folders of one repo, from every file path in it ("skills/pdf/SKILL.md" -> "skills/pdf").
 * Only under `folders`, never under `skip`, never the repo's own template, never inside another skill.
 */
export function skillFolders(paths: readonly string[], src: Pick<SkillSource, 'folders' | 'skip'>): string[] {
  const dirs = paths
    .filter((p) => /(^|\/)SKILL\.md$/.test(p))
    .map((p) => p.replace(/\/?SKILL\.md$/, ''))
    .filter((d) => d !== '' && !d.split('/').some((part) => part === 'node_modules' || part === '.git'))
    .filter((d) => !src.folders?.length || src.folders.some((f) => `${d}/`.startsWith(f)))
    .filter((d) => !src.skip?.some((s) => `${d}/`.startsWith(s.endsWith('/') ? s : `${s}/`)))
    .filter((d) => !/^(template|templates|template-skill)$/i.test(d.split('/').pop() ?? ''))
    .sort()
  return dirs.filter((d) => !dirs.some((o) => o !== d && d.startsWith(`${o}/`)))
}

/** A name for `~/Helm/Skills/<name>` that nothing else uses: the skill's own, else `<name>-<owner>`, `-2`... */
export function installName(wanted: string, owner: string, taken: ReadonlySet<string>): string {
  const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9_.-]+/g, '-').replace(/^[-.]+|-+$/g, '') || 'skill'
  const base = clean(wanted)
  if (!taken.has(base)) return base
  const withOwner = `${base}-${clean(owner)}`
  if (!taken.has(withOwner)) return withOwner
  for (let i = 2; ; i++) if (!taken.has(`${withOwner}-${i}`)) return `${withOwner}-${i}`
}

/** "Try typing" text. */
export function exampleFor(name: string, examples: Readonly<Record<string, string>>): string {
  const e = examples[name]
  return e ? `/${name} ${e}` : `/${name} then say what you want, in your own words`
}

/** One line for the AI's list: the description, short. */
export function whenLine(description: string): string {
  const t = description.replace(/\s+/g, ' ').trim()
  const cut = t.length > 180 ? `${t.slice(0, 179).trimEnd()}…` : t
  return cut.replace(/[.\s]+$/, '') || 'when the person asks for it'
}

/** The lines added after the built-ins' note for "Use in every chat" skills. Empty list = nothing. */
export function marketSkillsNote(list: readonly { name: string; description: string; path: string; programs?: readonly string[] }[], withMissingLine: boolean): string {
  if (list.length === 0) return ''
  return [
    'Skills the person added from the skill market. Same rule: when the job fits one, first open its SKILL.md with your file-reading tool (no permission needed) and follow it:',
    ...list.map((s) => `- ${s.name}: ${whenLine(s.description)}. ${quotedPath(s.path)}`),
    ...(withMissingLine && list.some((s) => s.programs?.length) ? [MISSING_PROGRAMS_NOTE] : [])
  ].join('\n')
}

/** Which files differ between two folders, given each one's path -> content hash. */
export function diffFiles(before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>): SkillChange['files'] {
  const added: string[] = []
  const changed: string[] = []
  const removed: string[] = []
  for (const [p, h] of after) {
    if (!before.has(p)) added.push(p)
    else if (before.get(p) !== h) changed.push(p)
  }
  for (const p of before.keys()) if (!after.has(p)) removed.push(p)
  return { added: added.sort(), changed: changed.sort(), removed: removed.sort() }
}

/** "3 files changed" style summary for the Yours card. */
export function changeSummary(files: SkillChange['files']): string {
  const n = files.added.length + files.changed.length + files.removed.length
  return n === 0 ? 'No file changes' : n === 1 ? '1 file changed' : `${n} files changed`
}

/** Is a repo still a trusted source (in the list and marked trusted)? */
export function isTrustedRepo(repo: string, sources: readonly SkillSource[]): boolean {
  return sources.some((s) => s.repo.toLowerCase() === repo.toLowerCase() && s.trusted)
}

/** A day between catalog reads and update checks. */
export const MARKET_TTL_MS = 24 * 60 * 60 * 1000

/** "github.com/o/r", "https://github.com/o/r/tree/main/skills/x", ".../blob/main/x/SKILL.md", "o/r" -> its parts. */
export function parseGithubLink(link: string): { repo: string; ref?: string; path: string } | null {
  const t = link.trim().replace(/^git\+/, '').replace(/\.git$/, '').replace(/\/+$/, '')
  const m = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)(?:\/(?:tree|blob)\/([^/]+)(?:\/(.+))?)?$/i.exec(t) ?? /^([\w.-]+)\/([\w.-]+)$/.exec(t)
  if (!m) return null
  const path = (m[4] ?? '').replace(/\/?SKILL\.md$/i, '').replace(/^\/+|\/+$/g, '')
  if (path.split('/').includes('..')) return null
  return { repo: `${m[1]}/${m[2]}`, ...(m[3] ? { ref: m[3] } : {}), path }
}

/** Popular = the repo's stars, Newest = the folder's newest commit (unknown last); ties by name. */
export function sortSkills<T extends Pick<MarketSkill, 'name' | 'stars' | 'updated'>>(list: readonly T[], by: 'popular' | 'newest'): T[] {
  return [...list].sort((a, b) => {
    const d = by === 'popular' ? b.stars - a.stars : (b.updated ?? '').localeCompare(a.updated ?? '')
    return d || a.name.localeCompare(b.name)
  })
}
