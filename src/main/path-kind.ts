import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import type { PathKind } from '@shared/ipc'

/** What is at a path from the renderer (a dropped item). Only an absolute path is looked at. */
export async function pathKind(path: unknown): Promise<PathKind> {
  if (typeof path !== 'string' || !isAbsolute(path)) return 'missing'
  try {
    return (await stat(path)).isDirectory() ? 'folder' : 'file'
  } catch {
    return 'missing'
  }
}
