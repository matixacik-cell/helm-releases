/**
 * Repo Wiki scanner: which files of a workspace the page writers may read.
 * Electron-free (unit-tested on fixture folders).
 *
 * - A git repo: git's own list (tracked + new, minus .gitignore), so the user's
 *   ignore rules are respected exactly. Not a repo: a plain walk.
 * - Always skipped, whatever .gitignore says: dependency folders
 *   (node_modules, vendor, .venv...), build output (dist, build, out, .next,
 *   target, coverage...), Helm's own export (.helm/wiki), secrets (.env*,
 *   keys, certificates), lock files, binaries (by extension or a zero byte
 *   in the first 8 KB) and anything over MAX_FILE_BYTES.
 */
import { createReadStream, existsSync, lstatSync, readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { git } from '../checkpoints'
import { nativeMin, runHelmTools } from '../native-tools'

export const MAX_FILE_BYTES = 400 * 1024
/** A workspace bigger than this is cut (the plan still covers its main folders). */
export const MAX_FILES = 6000

const SKIP_DIRS = new Set([
  'node_modules',
  'bower_components',
  'jspm_packages',
  'vendor',
  '.venv',
  'venv',
  'env',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.tox',
  'site-packages',
  'dist',
  'build',
  'out',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.output',
  '.vercel',
  '.netlify',
  '.turbo',
  '.parcel-cache',
  '.cache',
  '.gradle',
  'target',
  'coverage',
  '.nyc_output',
  'DerivedData',
  'Pods',
  '.build',
  '.git',
  '.hg',
  '.svn',
  '.idea',
  '.vscode',
  '.DS_Store',
  'tmp',
  'temp',
  'logs'
])

const BINARY_EXT = new Set(
  (
    'png jpg jpeg gif webp avif bmp ico icns tif tiff psd heic svgz ' +
    'mp3 mp4 m4a m4v mov avi mkv webm wav flac ogg aac ' +
    'zip gz tgz bz2 xz 7z rar tar dmg pkg iso exe dll so dylib a o obj class jar war wasm node pyc pyo ' +
    'pdf doc docx xls xlsx ppt pptx key pages numbers ' +
    'ttf otf woff woff2 eot ' +
    'sqlite sqlite3 db mdb rbxl rbxm blend fbx glb gltf usdz car asar bin dat lock'
  ).split(' ')
)

const LOCK_FILES = new Set(['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', 'Cargo.lock', 'poetry.lock', 'Gemfile.lock', 'composer.lock', 'Podfile.lock', 'go.sum', 'uv.lock'])

/** Secrets never reach a page writer, even when committed. */
const SECRET_NAME = /^(\.env(\..*)?|\.envrc|.*\.(pem|key|p12|pfx|keystore|jks|mobileprovision|cer|crt|der|kdbx)|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|\.npmrc|\.pypirc|\.netrc|credentials(\.json)?|secrets?\.(json|ya?ml|toml)|service-account.*\.json)$/i

/** Why a path is skipped (undefined = keep). `path` is workspace-relative with forward slashes. */
export function skipReason(path: string): 'dependency-or-build' | 'secret' | 'binary' | 'lock' | 'helm' | undefined {
  const parts = path.split('/')
  const name = parts[parts.length - 1] ?? ''
  if (parts[0] === '.helm') return 'helm'
  for (const p of parts.slice(0, -1)) if (SKIP_DIRS.has(p) || p.endsWith('.egg-info') || p.endsWith('.xcassets') || p.endsWith('.app')) return 'dependency-or-build'
  if (SECRET_NAME.test(name)) return 'secret'
  if (LOCK_FILES.has(name)) return 'lock'
  if (name === '.DS_Store' || name === 'Thumbs.db') return 'binary'
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
  if (BINARY_EXT.has(ext)) return 'binary'
  if (/\.min\.(js|css)$/i.test(name) || /\.map$/i.test(name)) return 'dependency-or-build'
  return undefined
}

export interface ScannedFile {
  /** Workspace-relative, forward slashes. */
  path: string
  bytes: number
}

export interface ScanResult {
  files: ScannedFile[]
  /** Files left out by the rules above. */
  skipped: number
  isRepo: boolean
  /** HEAD (null = not a repo or no commits yet). */
  commit: string | null
  branch?: string
}

/** First 8 KB holds a zero byte = binary. */
async function looksBinary(abs: string): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createReadStream(abs, { start: 0, end: 8191 })
    let bin = false
    s.on('data', (chunk) => {
      if ((chunk as Buffer).includes(0)) bin = true
    })
    s.on('error', () => resolve(true))
    s.on('close', () => resolve(bin))
  })
}

function walk(root: string, rel = '', out: string[] = []): string[] {
  if (out.length > MAX_FILES * 2) return out
  let names: string[]
  try {
    names = readdirSync(join(root, rel))
  } catch {
    return out
  }
  for (const n of names.sort()) {
    const r = rel ? `${rel}/${n}` : n
    let st
    try {
      st = lstatSync(join(root, r))
    } catch {
      continue
    }
    if (st.isSymbolicLink()) continue
    if (st.isDirectory()) {
      if (SKIP_DIRS.has(n) || (rel === '' && n === '.helm')) continue
      walk(root, r, out)
    } else if (st.isFile()) out.push(r)
  }
  return out
}

/** The same list as walk(), without blocking this thread. Null = use walk(). */
async function nativeWalk(dir: string): Promise<string[] | null> {
  const out = await runHelmTools(['walk-files', dir, String(MAX_FILES * 2), [...SKIP_DIRS].join(',')])
  return out ? (JSON.parse(out.toString('utf8')) as string[]) : null
}

/** Size and "first 8 KB holds a zero byte" of each path, read in parallel off this thread. Null = read them here. */
async function nativeProbe(dir: string, paths: string[]): Promise<Map<string, [number, boolean] | null> | null> {
  if (paths.length < nativeMin(64)) return null
  const out = await runHelmTools(['probe-files', dir, String(MAX_FILE_BYTES)], paths.join('\0'))
  if (!out) return null
  const rows = JSON.parse(out.toString('utf8')) as ([number, boolean] | null)[]
  return rows.length === paths.length ? new Map(paths.map((p, i) => [p, rows[i]!])) : null
}

/** The workspace's files a writer may read, plus git facts. */
export async function scanWorkspace(dir: string): Promise<ScanResult> {
  if (!existsSync(dir)) throw new Error(`The folder ${dir} is gone.`)
  const inside = await git(dir, ['rev-parse', '--is-inside-work-tree'])
  const isRepo = inside.code === 0 && inside.stdout.trim() === 'true'
  let paths: string[]
  if (isRepo) {
    const r = await git(dir, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '.'])
    paths = r.stdout.split('\0').filter(Boolean)
  } else {
    paths = (await nativeWalk(dir)) ?? walk(dir)
  }
  paths = [...new Set(paths.map((p) => p.split(sep).join('/')))].sort()
  const probes = await nativeProbe(dir, paths.filter((p) => !skipReason(p)))
  const files: ScannedFile[] = []
  let skipped = 0
  for (const path of paths) {
    if (skipReason(path)) {
      skipped++
      continue
    }
    const abs = join(dir, path)
    const probe = probes?.get(path)
    let size: number
    if (probes) {
      if (!probe) continue // not a file, or deleted but still in the index
      size = probe[0]
    } else {
      try {
        const st = statSync(abs)
        if (!st.isFile()) continue
        size = st.size
      } catch {
        continue // deleted but still in the index
      }
    }
    if (size > MAX_FILE_BYTES || (probe ? probe[1] : await looksBinary(abs))) {
      skipped++
      continue
    }
    if (files.length >= MAX_FILES) {
      skipped++
      continue
    }
    files.push({ path, bytes: size })
  }
  let commit: string | null = null
  let branch: string | undefined
  if (isRepo) {
    const head = await git(dir, ['rev-parse', '--verify', '-q', 'HEAD'])
    commit = head.code === 0 ? head.stdout.trim() || null : null
    const b = (await git(dir, ['symbolic-ref', '--short', '-q', 'HEAD'])).stdout.trim()
    if (b) branch = b
  }
  return { files, skipped, isRepo, commit, ...(branch ? { branch } : {}) }
}

/** `git log` lines for the Recent changes page (newest first). */
export async function recentCommits(dir: string, max = 40): Promise<string[]> {
  const r = await git(dir, ['log', `-n${max}`, '--date=short', '--pretty=format:%h %ad %s', '--', '.'])
  return r.code === 0 ? r.stdout.split('\n').filter(Boolean) : []
}

/** Workspace-relative files changed between two commits (null = git could not tell: rewrite everything). */
export async function changedSince(dir: string, from: string, to: string): Promise<string[] | null> {
  const r = await git(dir, ['diff', '--name-only', '--relative', '-z', from, to, '--', '.'])
  if (r.code !== 0) return null
  return r.stdout.split('\0').filter(Boolean)
}

/** Current HEAD (null = none). */
export async function headCommit(dir: string): Promise<string | null> {
  const r = await git(dir, ['rev-parse', '--verify', '-q', 'HEAD'])
  return r.code === 0 ? r.stdout.trim() || null : null
}

/** Is `rel` a path inside the workspace (no ../ escapes)? */
export function insideWorkspace(dir: string, rel: string): boolean {
  const r = relative(dir, join(dir, rel))
  return !!r && !r.startsWith('..') && !r.includes(`..${sep}`)
}
