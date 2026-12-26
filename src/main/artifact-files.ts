import { lstat, readdir, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { artifactFormat, isArtifactChange, isInternalArtifactPath, type ArtifactPath } from '@shared/artifacts'
import type { FileChange } from '@shared/engine'

const inside = (root: string, path: string): boolean => {
  const child = relative(root, path)
  return !!child && !isAbsolute(child) && child !== '..' && !child.startsWith('..' + sep)
}

/** Recheck the real path and file type each time a card opens, previews or reveals it. */
export async function resolveArtifact({ dir, name }: ArtifactPath): Promise<{ path: string; size: number }> {
  if (!isAbsolute(dir) || !artifactFormat(name) || name.includes('\0') || /^(?:[a-z]:|[/\\])/i.test(name) ||
      name.split(/[/\\]/).some((part) => part === '..' || part === '.git' || (process.platform === 'win32' && part.includes(':')))) {
    throw new Error('That file is outside the working folder.')
  }
  const root = await realpath(dir)
  const candidate = join(root, name)
  const path = await realpath(candidate)
  const info = await lstat(candidate)
  if (!inside(root, path) || isInternalArtifactPath(candidate) || isInternalArtifactPath(path) ||
      !info.isFile() || !artifactFormat(path)) throw new Error('That file is outside the working folder.')
  return { path, size: info.size }
}

interface Fingerprint {
  size: number
  mtimeMs: number
  ctimeMs: number
  ino: number
}

/**
 * Folders without Git have no tree to compare. Capture document metadata only, without
 * reading their contents or following directory links. An inaccessible folder is skipped.
 */
export async function snapshotArtifacts(dir: string, skip: ReadonlySet<string>): Promise<Map<string, Fingerprint>> {
  const files = new Map<string, Fingerprint>()
  const dirs = ['']
  while (dirs.length) {
    const subdir = dirs.pop()!
    const entries = await readdir(join(dir, subdir), { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      const name = subdir ? subdir + '/' + entry.name : entry.name
      if (entry.isDirectory()) {
        if (!entry.name.startsWith('.') && !skip.has(entry.name.toLowerCase())) dirs.push(name)
      } else if (entry.isFile() && artifactFormat(name) && !entry.name.startsWith('.')) {
        const info = await lstat(join(dir, name)).catch(() => null)
        if (info?.isFile()) {
          const { size, mtimeMs, ctimeMs, ino } = info
          files.set(name, { size, mtimeMs, ctimeMs, ino })
        }
      }
    }
  }
  return files
}

export function artifactChanges(before: ReadonlyMap<string, Fingerprint>, after: ReadonlyMap<string, Fingerprint>): FileChange[] {
  const files: FileChange[] = []
  for (const [name, now] of after) {
    const was = before.get(name)
    if (was && was.size === now.size && was.mtimeMs === now.mtimeMs && was.ctimeMs === now.ctimeMs && was.ino === now.ino) continue
    files.push({ path: name, name, status: was ? 'modified' : 'added', adds: 0, dels: 0, bytes: now.size })
  }
  return files
}

export async function artifactSizes(dir: string, files: FileChange[]): Promise<FileChange[]> {
  const result = []
  // Git can report thousands of paths. Bound the number of simultaneous filesystem calls.
  for (let i = 0; i < files.length; i += 32) {
    result.push(...await Promise.all(files.slice(i, i + 32).map(async (file) => {
      if (!isArtifactChange(file)) return file
      const info = await lstat(join(dir, file.name)).catch(() => null)
      return info?.isFile() ? { ...file, bytes: info.size } : file
    })))
  }
  return result
}
