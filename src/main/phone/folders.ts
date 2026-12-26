/**
 * The user's Mac's folders, for "make a project from the phone": where to start (the user's common folders that
 * exist, and Helm's own Projects folder), the folders inside one, and a new empty project folder in
 * Helm's Projects. The phone only ever sees `~/...`: everything stays under the user's home, no hidden
 * folder, no link that points elsewhere. Electron-free, unit-tested (folders.test.ts).
 */
import { execFile } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

export interface MacFolder {
  name: string
  /** `~/...` */
  path: string
  /** The real path, for the window only (never sent to a phone). */
  abs: string
  git: boolean
}

export interface FolderList {
  path: string
  up?: string
  folders: MacFolder[]
}

/** Where people keep code on a Mac, in this order (the ones that exist are shown). */
const COMMON = ['Desktop', 'Documents', 'Developer', 'Projects', 'projects', 'Code', 'code', 'dev', 'src', 'repos', 'GitHub', 'Sites', 'Downloads']
const MAX = 300

const tilde = (home: string, abs: string): string => {
  const rel = relative(home, abs)
  return rel ? `~/${rel.split(sep).join('/')}` : '~'
}

/** A `~/...` path from a phone, as a real folder under `home`, or null. */
export function resolveFolder(home: string, path: string): string | null {
  if (path !== '~' && !path.startsWith('~/')) return null
  const parts = path.slice(1).split('/').filter(Boolean)
  if (parts.some((p) => p === '..' || p === '.' || p.startsWith('.'))) return null
  const abs = join(home, ...parts)
  try {
    if (!statSync(abs).isDirectory()) return null
    const real = realpathSync(abs)
    const realHome = realpathSync(home)
    if (real !== realHome && !real.startsWith(realHome + sep)) return null
    return abs
  } catch {
    return null
  }
}

function folder(home: string, abs: string, name = abs.slice(abs.lastIndexOf(sep) + 1)): MacFolder {
  return { name, path: tilde(home, abs), abs, git: existsSync(join(abs, '.git')) }
}

/** The folders inside `path` (`''` = where to start). */
export function listFolders(home: string, path: string, projectsDir: string): FolderList | { why: string } {
  if (path === '') {
    const starts: MacFolder[] = []
    const seen = new Set<string>()
    const add = (abs: string, name?: string): void => {
      if (seen.has(abs) || !resolveFolder(home, tilde(home, abs))) return
      seen.add(abs)
      starts.push(folder(home, abs, name))
    }
    add(projectsDir, 'Tinihero Projects')
    for (const c of COMMON) add(join(home, c))
    return { path: '', folders: starts }
  }
  const abs = resolveFolder(home, path)
  if (!abs) return { why: 'That folder is not on this Mac.' }
  let names: string[]
  try {
    names = readdirSync(abs)
  } catch {
    return { why: 'Tinihero cannot read that folder.' }
  }
  const out: { f: MacFolder; at: number }[] = []
  for (const name of names) {
    if (name.startsWith('.') || name.endsWith('.app')) continue
    const child = join(abs, name)
    try {
      const st = lstatSync(child)
      if (!st.isDirectory()) continue
      out.push({ f: folder(home, child, name), at: st.mtimeMs })
    } catch {
      continue
    }
  }
  // Projects (git) first, then the newest.
  out.sort((a, b) => Number(b.f.git) - Number(a.f.git) || b.at - a.at)
  // Up: the folder above, or back to where it started from a folder right in the user's home.
  const parent = join(abs, '..')
  const up = abs === home || parent === home || abs === projectsDir ? '' : tilde(home, parent)
  return { path: tilde(home, abs), up, folders: out.slice(0, MAX).map((x) => x.f) }
}

/** A folder name the user typed, made safe: no slashes, no leading dot, at most 60 characters. */
export function folderName(name: string): string {
  return name
    .replace(/[/\\:\0]/g, '-')
    .replace(/^[.\s]+/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60)
}

/** A new, empty, git-initialised project folder in Helm's Projects (`name 2` if taken). */
export async function newProjectFolder(projectsDir: string, name: string, git = 'git'): Promise<{ abs: string } | { why: string }> {
  const base = folderName(name)
  if (!base) return { why: 'Give the project a name.' }
  mkdirSync(projectsDir, { recursive: true })
  let abs = join(projectsDir, base)
  for (let n = 2; existsSync(abs); n++) {
    if (n > 99) return { why: 'That name is taken.' }
    abs = join(projectsDir, `${base} ${n}`)
  }
  mkdirSync(abs)
  // Like a No folder chat's folder: git from the start, so save points and Undo work.
  await new Promise<void>((done) => execFile(git, ['init', '-q'], { cwd: abs, timeout: 15_000 }, () => done()))
  return { abs }
}
