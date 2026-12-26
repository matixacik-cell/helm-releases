/**
 * What a sync never shares on its own, as pure rules (no git, no disk):
 *
 * - Tool leftovers (`isJunk`): browser profiles, the taste skill's `.taste-skill/` scratch folder, caches.
 *   They stay on this computer without a question, like secrets do. A whole Chrome profile is found by its
 *   shape (`profileRoots`), wherever a tool put it and whatever it called the folder.
 * - A flood (`splitFlood`): more new files, or more new data, in one sync than `FLOOD_MAX_FILES` /
 *   `FLOOD_MAX_BYTES`. The heavy folders are held and the user is asked; everything else still syncs.
 *
 * Why this exists: a skill once wrote a 130 MB Chrome profile (2,263 files) into a shared project. Helm
 * committed it, and the push never finished, so nothing reached the friend for 30 hours.
 */
import { FLOOD_MAX_BYTES, FLOOD_MAX_FILES } from '@shared/together'

const slash = (p: string): string => p.replace(/\\/g, '/')

/** Folders that only ever hold a tool's cache. A file under one of them is never shared on its own. */
const CACHE_DIRS = new Set(['__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.cache', '.parcel-cache', '.turbo', '.sass-cache', '.gradle'])

/** Folder names only a Chromium profile has. One of them in a path means the path is inside a profile. */
const CHROME_DIRS = new Set(
  [
    'GrShaderCache',
    'GraphiteDawnCache',
    'ShaderCache',
    'GPUCache',
    'DawnCache',
    'DawnGraphiteCache',
    'DawnWebGPUCache',
    'Code Cache',
    'component_crx_cache',
    'extensions_crx_cache',
    'Crashpad',
    'Safe Browsing',
    'OptimizationHints',
    'optimization_guide_model_store',
    'segmentation_platform',
    'BrowserMetrics',
    'WidevineCdm',
    'OnDeviceHeadSuggestModel',
    'Subresource Filter',
    'CertificateRevocation',
    'PKIMetadata',
    'ZxcvbnData',
    'hyphen-data'
  ].map((n) => n.toLowerCase())
)

/** The taste skill's own two small settings files: the only things in `.taste-skill/` worth sharing. */
const TASTE_KEEP = new Set(['waivers.json', 'build.json'])

/** Files that sit at the top of every Chromium profile, next to `Local State`. */
const PROFILE_MARKS = new Set(['first run', 'devtoolsactiveport', 'last version', 'variations', 'chrome_shutdown_ms.txt'])

/**
 * The Chrome profile folders among these paths (each ends with "/"): a folder holding `Local State` and
 * one more thing every profile has (a `Default/` folder, `First Run`, `DevToolsActivePort`...).
 */
export function profileRoots(paths: readonly string[]): string[] {
  const state = new Set<string>()
  const marked = new Set<string>()
  for (const raw of paths) {
    const p = slash(raw)
    const cut = p.lastIndexOf('/')
    const dir = cut < 0 ? '' : p.slice(0, cut + 1)
    const base = (cut < 0 ? p : p.slice(cut + 1)).toLowerCase()
    if (base === 'local state') state.add(dir)
    else if (PROFILE_MARKS.has(base)) marked.add(dir)
    // "<root>/Default/..." marks <root>.
    const at = p.toLowerCase().indexOf('/default/')
    if (at >= 0) marked.add(p.slice(0, at + 1))
    else if (p.toLowerCase().startsWith('default/')) marked.add('')
  }
  // The project's own top folder is never a profile (dir ''): a repo that IS a profile is someone's choice.
  return [...state].filter((d) => d !== '' && marked.has(d))
}

/** A tool's leftovers: never shared on its own, never asked about. `roots` = `profileRoots` of the same list. */
export function isJunk(path: string, roots: readonly string[] = []): boolean {
  const p = slash(path)
  const parts = p.split('/')
  const base = parts[parts.length - 1] ?? ''
  const taste = parts.indexOf('.taste-skill')
  if (taste >= 0 && !(taste === parts.length - 2 && TASTE_KEEP.has(base))) return true
  for (let i = 0; i < parts.length - 1; i++) {
    const dir = parts[i]!
    if (CACHE_DIRS.has(dir) || CHROME_DIRS.has(dir.toLowerCase())) return true
  }
  if (base === '.eslintcache' || base.endsWith('.pyc')) return true
  return roots.some((r) => p.startsWith(r))
}

export interface NewFile {
  /** From the repo's top folder, forward slashes. */
  path: string
  size: number
}

export interface Flood {
  /** Every held file. */
  files: string[]
  count: number
  bytes: number
  /** What is held, heaviest first: a folder ("a/b/"), the loose files in the project's top folder ("*"), or one file. */
  prefixes: string[]
}

export interface FloodLimits {
  maxFiles: number
  maxBytes: number
}

export const FLOOD_LIMITS: FloodLimits = { maxFiles: FLOOD_MAX_FILES, maxBytes: FLOOD_MAX_BYTES }

/** Is this path covered by a held / allowed prefix (see `Flood.prefixes`)? */
export function under(path: string, prefix: string): boolean {
  if (prefix.endsWith('/')) return path.startsWith(prefix)
  if (prefix.endsWith('*')) {
    const dir = prefix.slice(0, -1)
    return path.startsWith(dir) && !path.slice(dir.length).includes('/')
  }
  return path === prefix
}

/** A prefix as people read it: "shots/", "the top folder", "big.zip". */
export function whereWords(prefix: string): string {
  if (prefix === '*') return 'the top folder'
  return prefix.endsWith('*') ? prefix.slice(0, -1) : prefix
}

/** How far over the limits a set of files is: 1 = exactly at a limit. */
function weight(files: readonly NewFile[], lim: FloodLimits): number {
  let bytes = 0
  for (const f of files) bytes += f.size
  return Math.max(files.length / lim.maxFiles, bytes / lim.maxBytes)
}

/**
 * The one folder (or file) that carries the flood: walk down from the top into the heaviest entry for as long
 * as it holds nearly all (90%) of what is around it. So `.taste-skill/chrome/run-1/` is named, not `.taste-skill/`
 * with the user's two settings files in it, and not one of a hundred cache folders inside the profile.
 */
function heaviest(files: readonly NewFile[], lim: FloodLimits): string {
  let prefix = ''
  let inside = files
  for (;;) {
    const groups = new Map<string, NewFile[]>()
    for (const f of inside) {
      const rest = f.path.slice(prefix.length)
      const cut = rest.indexOf('/')
      // The loose files right here count as one group: 500 pictures in one folder are one thing to hold, not 500.
      const key = cut < 0 ? '*' : rest.slice(0, cut + 1)
      const g = groups.get(key)
      if (g) g.push(f)
      else groups.set(key, [f])
    }
    let best: [string, NewFile[]] | null = null
    let bestWeight = -1
    for (const entry of groups) {
      const w = weight(entry[1], lim)
      if (w > bestWeight) {
        best = entry
        bestWeight = w
      }
    }
    if (!best) return prefix
    if (prefix !== '' && bestWeight < 0.9 * weight(inside, lim)) return prefix
    // Loose files carry it: one big file is named itself, many are held as their folder (at the very top: "*", the loose files only).
    if (best[0] === '*') return best[1].length === 1 ? best[1][0]!.path : prefix || '*'
    prefix += best[0]
    inside = best[1]
  }
}

/**
 * Splits new files into what a sync shares and what it holds for the user's answer. Under the limits: all shared.
 * Over: the heaviest folders are held, one at a time, until the rest fits. Files under `allowed` (folders the user
 * already said yes to) are always shared and do not count.
 */
export function splitFlood(files: readonly NewFile[], allowed: readonly string[] = [], lim: FloodLimits = FLOOD_LIMITS): { share: string[]; flood: Flood | null } {
  const share: string[] = []
  let rest: NewFile[] = []
  for (const f of files) {
    const file = { path: slash(f.path), size: f.size }
    if (allowed.some((a) => under(file.path, a))) share.push(f.path)
    else rest.push(file)
  }
  const held: NewFile[] = []
  const prefixes: string[] = []
  while (rest.length > 0 && weight(rest, lim) > 1) {
    const p = heaviest(rest, lim)
    const next: NewFile[] = []
    for (const f of rest) (under(f.path, p) ? held : next).push(f)
    if (next.length === rest.length) break // cannot happen: `heaviest` names something that is there
    prefixes.push(p)
    rest = next
  }
  for (const f of rest) share.push(f.path)
  if (held.length === 0) return { share, flood: null }
  return { share, flood: { files: held.map((f) => f.path), count: held.length, bytes: held.reduce((n, f) => n + f.size, 0), prefixes } }
}

/** Two floods as one (what is already saved, plus what is new). */
export function mergeFloods(a: Flood | null, b: Flood | null): Flood | null {
  if (!a || !b) return a ?? b
  return { files: [...a.files, ...b.files], count: a.count + b.count, bytes: a.bytes + b.bytes, prefixes: [...new Set([...a.prefixes, ...b.prefixes])] }
}

/**
 * One line for git's own ignore file (`.git/info/exclude`: never shared, never committed) that hides exactly
 * this folder or file from the top of the repo. Characters git reads as patterns are escaped.
 */
export function excludeLine(prefix: string): string {
  const body = slash(prefix).replace(/([\\*?[\]])/g, '\\$1').replace(/ +$/, (m) => m.replace(/ /g, '\\ '))
  return `/${body}`
}

/** How long a push of this size may take: a minute to connect and talk, plus the data at 100 KB a second (a slow upload), half an hour at most. */
export function pushLimitMs(bytes: number): number {
  const SLOW_BYTES_PER_S = 100 * 1024
  return Math.min(30 * 60_000, 60_000 + Math.round((Math.max(0, bytes) / SLOW_BYTES_PER_S) * 1000))
}
