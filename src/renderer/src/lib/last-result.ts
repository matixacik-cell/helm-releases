/** A chat's latest turn in numbers (Needs you inbox, the Dynamic Island). */
import { changesTotals, fileCount } from '@shared/file-changes'
import type { Chat } from '../types'

/** The latest turn's "Worked for" and changed files of a chat. */
export function lastResult(chat: Chat): { workedMs?: number; files: number; adds: number; dels: number } {
  let workedMs: number | undefined
  let changes: Extract<Chat['timeline'][number], { kind: 'changes' }> | undefined
  for (let i = chat.timeline.length - 1; i >= 0; i--) {
    const it = chat.timeline[i]!
    if (it.kind === 'user' && !it.steer) break
    if (it.kind === 'worked' && workedMs === undefined) workedMs = it.ms
    if (it.kind === 'changes' && !changes && !it.undone && it.files.length > 0) changes = it
  }
  const t = changes ? changesTotals(changes) : { adds: 0, dels: 0 }
  return { ...(workedMs !== undefined ? { workedMs } : {}), files: changes ? fileCount(changes) : 0, ...t }
}
