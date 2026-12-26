/**
 * Finds web projects: a folder with a package.json that has a dev/start script
 * for a web framework, or a plain index.html. Looks in each given folder and one
 * level below it (chat folders often hold `my-site/` that the AI made).
 * All of it waits on the disk off the main thread: a project on a slow or network drive must not freeze Helm.
 * Electron-free (unit-tested on fixture folders).
 */
import { realpathSync } from 'node:fs'
import { access, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import type { PackageManager, SiteFramework, SiteInfo } from '../../shared/sites'

interface PackageJson {
  name?: unknown
  scripts?: Record<string, unknown>
  dependencies?: Record<string, unknown>
  devDependencies?: Record<string, unknown>
}

/** Folders never looked into. */
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'out', '.next', '.nuxt', '.svelte-kit', '.git', 'coverage', 'vendor', 'target', 'Pods'])

/** Not a website even though it has a dev script (desktop / mobile apps). */
const NOT_WEB = ['electron', 'react-native', 'expo', '@capacitor/core', '@tauri-apps/api']

/** A Node project counts as a site only if it serves pages. */
const NODE_SERVERS = ['express', 'fastify', 'koa', 'hono', '@hono/node-server', 'http-server', 'serve', 'live-server', 'lite-server', 'browser-sync']

const SCRIPT_ORDER = ['dev', 'start', 'serve']

async function readJson(path: string): Promise<PackageJson | null> {
  try {
    const v: unknown = JSON.parse(await readFile(path, 'utf8'))
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as PackageJson) : null
  } catch {
    return null
  }
}

async function isDir(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

function deps(pkg: PackageJson): Set<string> {
  return new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})])
}

/** Which framework a package.json is, from its dependencies and the script text. */
export function frameworkOf(pkg: PackageJson, script: string): SiteFramework | null {
  const d = deps(pkg)
  const has = (n: string) => d.has(n)
  if (NOT_WEB.some(has)) return null
  if (has('next') || /\bnext\b/.test(script)) return 'next'
  if (has('@sveltejs/kit')) return 'sveltekit'
  if (has('astro') || /\bastro\b/.test(script)) return 'astro'
  if (has('nuxt') || has('nuxt3') || /\bnuxt\b/.test(script)) return 'nuxt'
  if (has('@remix-run/dev') || has('@react-router/dev')) return 'remix'
  if (has('gatsby')) return 'gatsby'
  if (has('react-scripts')) return 'cra'
  if (has('@angular/core') || /\bng serve\b/.test(script)) return 'angular'
  if (has('@vue/cli-service')) return 'vue-cli'
  if (has('vite') || /\bvite\b/.test(script)) return 'vite'
  if (has('parcel') || /\bparcel\b/.test(script)) return 'parcel'
  if (NODE_SERVERS.some(has) || /\b(http-server|live-server|serve)\b/.test(script)) return 'node'
  return null
}

export async function packageManagerOf(dir: string): Promise<PackageManager> {
  if (await exists(join(dir, 'pnpm-lock.yaml'))) return 'pnpm'
  if (await exists(join(dir, 'yarn.lock'))) return 'yarn'
  if ((await exists(join(dir, 'bun.lockb'))) || (await exists(join(dir, 'bun.lock')))) return 'bun'
  return 'npm'
}

const FAVICONS = [
  'public/favicon.svg',
  'public/favicon.png',
  'public/favicon.ico',
  'app/icon.svg',
  'app/icon.png',
  'app/favicon.ico',
  'src/app/icon.svg',
  'src/app/icon.png',
  'src/app/favicon.ico',
  'static/favicon.svg',
  'static/favicon.png',
  'static/favicon.ico',
  'src/favicon.svg',
  'src/favicon.ico',
  'favicon.svg',
  'favicon.png',
  'favicon.ico',
  'assets/favicon.png',
  'images/favicon.png'
]
const MIME: Record<string, string> = { '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' }
const MAX_FAVICON = 96 * 1024

/** The project's own icon as a small data: URL (null = none, or too big). */
export async function faviconOf(dir: string): Promise<string | null> {
  for (const rel of FAVICONS) {
    const p = join(dir, rel)
    try {
      const st = await stat(p)
      if (!st.isFile() || st.size === 0 || st.size > MAX_FAVICON) continue
      return `data:${MIME[extname(p)] ?? 'application/octet-stream'};base64,${(await readFile(p)).toString('base64')}`
    } catch {
      // next
    }
  }
  return null
}

/**
 * A site's id: its real path, so the same folder reached two ways (a symlink, /var vs
 * /private/var on a Mac, a different drive-letter case on Windows) is one site.
 */
export function siteKey(dir: string): string {
  try {
    return realpathSync.native(dir)
  } catch {
    return dir
  }
}

/** The same id, without waiting on the disk here. */
async function siteKeyOf(dir: string): Promise<string> {
  try {
    return await realpath(dir)
  } catch {
    return dir
  }
}

/** Enough files to know when a project changed, without walking a huge folder. */
const MAX_LOOKED_AT = 800

/** When a file of this project last changed (ms): its own files, nearest folders first, never packages, builds or logs. */
export async function changedAt(dir: string): Promise<number> {
  let newest = 0
  let left = MAX_LOOKED_AT
  let folders = [dir]
  while (folders.length && left > 0) {
    const next: string[] = []
    for (const folder of folders) {
      if (left <= 0) break
      const entries = await readdir(folder, { withFileTypes: true }).catch(() => [])
      const found = entries.filter((e) => !e.name.startsWith('.') && !e.name.endsWith('.log')).slice(0, left)
      left -= found.length
      for (const e of found) if (e.isDirectory() && !SKIP_DIRS.has(e.name)) next.push(join(folder, e.name))
      const times = await Promise.all(found.filter((e) => e.isFile()).map((e) => stat(join(folder, e.name)).then((st) => st.mtimeMs, () => 0)))
      newest = Math.max(newest, ...times)
    }
    folders = next
  }
  return Math.round(newest)
}

/** One folder: a site, or null. */
export async function detectSite(dir: string, root: string = dir): Promise<SiteInfo | null> {
  if (!(await isDir(dir))) return null
  const pkg = await readJson(join(dir, 'package.json'))
  const hasIndex = await exists(join(dir, 'index.html'))
  if (pkg) {
    const scripts = pkg.scripts ?? {}
    const script = SCRIPT_ORDER.find((s) => typeof scripts[s] === 'string' && (scripts[s] as string).trim())
    const framework = script ? frameworkOf(pkg, String(scripts[script])) : null
    if (script && framework) {
      return {
        id: await siteKeyOf(dir),
        dir,
        name: typeof pkg.name === 'string' && pkg.name.trim() ? pkg.name.trim() : basename(dir),
        framework,
        script,
        packageManager: await packageManagerOf(dir),
        ...((await isDir(join(dir, 'node_modules'))) ? {} : { needsInstall: true }),
        favicon: await faviconOf(dir),
        root
      }
    }
    // A package.json with no web dev script (e.g. a desktop app): only its index.html counts.
    if (NOT_WEB.some((n) => deps(pkg).has(n))) return null
  }
  if (hasIndex) {
    return { id: await siteKeyOf(dir), dir, name: basename(dir), framework: 'static', favicon: await faviconOf(dir), root }
  }
  return null
}

/** Every site in these folders (each folder, then its direct subfolders). No duplicates. */
export async function findSites(dirs: readonly string[]): Promise<SiteInfo[]> {
  const seen = new Set<string>()
  const out: SiteInfo[] = []
  const add = (s: SiteInfo | null) => {
    if (!s || seen.has(s.id)) return
    seen.add(s.id)
    out.push(s)
  }
  for (const root of dirs) {
    if (!root || seen.has(root)) continue
    const self = await detectSite(root, root)
    add(self)
    // A framework app at the root is the site; a static root (index.html) does not hide a real app inside it.
    if (self && self.framework !== 'static') continue
    let entries: string[] = []
    try {
      entries = await readdir(root)
    } catch {
      continue
    }
    // Looked at side by side; added in name order, as before.
    const subs = entries.sort().filter((name) => !name.startsWith('.') && !SKIP_DIRS.has(name))
    for (const site of await Promise.all(subs.map((name) => detectSite(join(root, name), root)))) add(site)
  }
  return Promise.all(out.map(async (site) => ({ ...site, updatedAt: await changedAt(site.dir) })))
}

/**
 * The site an AI means when it says "start the site" from `cwd`: the site AT cwd,
 * else the nearest folder above it that is one (up to `stop`), else the only site
 * directly inside cwd. null = none (or several inside: it must name one).
 */
export async function siteForCwd(cwd: string, stopAt?: string): Promise<{ site: SiteInfo | null; candidates: SiteInfo[] }> {
  let dir = cwd
  for (let i = 0; i < 6; i++) {
    const s = await detectSite(dir)
    if (s) return { site: s, candidates: [s] }
    if (stopAt && dir === stopAt) break
    const parent = join(dir, '..')
    if (parent === dir) break
    dir = parent
  }
  const inside = (await findSites([cwd])).filter((s) => s.dir !== cwd)
  return { site: inside.length === 1 ? (inside[0] ?? null) : null, candidates: inside }
}
