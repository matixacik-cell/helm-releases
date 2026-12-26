/** The rules for a folder he picks or drops, apart from the UI. */
import type { PathKind } from '@shared/ipc'

export const DROP_FILE_MESSAGE = "That's a file. Drop a folder instead."
export const DROP_UNREADABLE_MESSAGE = 'Tinihero could not read that. Drop a folder instead.'

export type DropResult = { path: string } | { error: string }

/** The first folder among dropped paths; otherwise what to say. Empty paths are items with no place on disk. */
export async function folderFromDrop(paths: string[], kindOf: (path: string) => Promise<PathKind>): Promise<DropResult> {
  let sawFile = false
  for (const path of paths) {
    if (!path) continue
    const kind = await kindOf(path).catch((): PathKind => 'missing')
    if (kind === 'folder') return { path }
    if (kind === 'file') sawFile = true
  }
  return { error: sawFile ? DROP_FILE_MESSAGE : DROP_UNREADABLE_MESSAGE }
}

const normal = (path: string): string => {
  const trimmed = path.replace(/[\\/]+$/, '')
  // Windows paths compare without regard to case or slash direction.
  return /^[a-zA-Z]:/.test(trimmed) ? trimmed.replace(/\//g, '\\').toLowerCase() : trimmed
}

/** The one in his list on this folder, if any. */
export function findWorkspace<T extends { path: string }>(projects: T[], path: string): T | undefined {
  const wanted = normal(path)
  return projects.find((p) => normal(p.path) === wanted)
}
