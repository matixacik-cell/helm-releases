/**
 * A turn's list of changed files, kept to a size the screen and the saved state can carry.
 *
 * One `npm install` or a toolchain unpacked inside the folder (not ignored by git) puts thousands
 * of files in one turn. Listing them all made the task monitor draw 150,000 elements, and the
 * saved chat 1.5 MB of file names, so every turn after it stalled. The real edits are kept: files
 * are taken from the smallest top-level folders first, so the big dump is what gets cut, and what
 * was cut still counts (`omitted`: how many, and their +/-).
 */
import type { FileChange } from './engine'

/** Files one turn keeps listed. Undo and Review read the save points themselves, never this list. */
export const MAX_TURN_FILES = 500

export interface OmittedChanges {
  files: number
  adds: number
  dels: number
}

export interface CappedChanges {
  files: FileChange[]
  /** What was left out (missing = nothing). */
  omitted?: OmittedChanges
}

const topOf = (path: string): string => {
  const i = path.search(/[\\/]/)
  return i < 0 ? path : path.slice(0, i)
}

/** At most `max` files, the original order kept, the smallest top-level folders listed first. */
export function capFileChanges(files: readonly FileChange[], max = MAX_TURN_FILES): CappedChanges {
  if (files.length <= max) return { files: files as FileChange[] }
  const groups = new Map<string, FileChange[]>()
  for (const f of files) {
    const top = topOf(f.path)
    const g = groups.get(top)
    if (g) g.push(f)
    else groups.set(top, [f])
  }
  const kept = new Set<FileChange>()
  for (const g of [...groups.values()].sort((a, b) => a.length - b.length)) {
    for (const f of g) {
      if (kept.size >= max) break
      kept.add(f)
    }
    if (kept.size >= max) break
  }
  const omitted: OmittedChanges = { files: 0, adds: 0, dels: 0 }
  const listed: FileChange[] = []
  for (const f of files) {
    if (kept.has(f)) listed.push(f)
    else {
      omitted.files++
      omitted.adds += f.adds
      omitted.dels += f.dels
    }
  }
  return { files: listed, omitted }
}

/** How many files the turn changed, listed or not. */
export const fileCount = (x: { files: readonly unknown[]; omitted?: OmittedChanges | undefined }): number => x.files.length + (x.omitted?.files ?? 0)

/** The turn's +/-, the files left out of the list included. */
export function changesTotals(x: { files: readonly FileChange[]; omitted?: OmittedChanges | undefined }): { adds: number; dels: number } {
  let adds = x.omitted?.adds ?? 0
  let dels = x.omitted?.dels ?? 0
  for (const f of x.files) {
    adds += f.adds
    dels += f.dels
  }
  return { adds, dels }
}
