/**
 * Helm Helpers are gone. A chat saved by an older version may still be a helper's
 * (`parentId`) or list helpers it started. Nothing of it is lost: a helper's chat becomes a normal chat, and
 * where changes were never applied, both chats say in which folder and git branch they still are.
 * Read only: Tinihero never touches those folders and branches any more.
 */
import type { Chat, TimelineItem } from '../types'

/** What an older version saved about a helper (the parts still needed). */
export interface OldHelper {
  id: string
  name: string
  status: string
  /** It worked in its own copy of the project, `dir`, on the branch helm/helper/<id>. */
  canEdit?: boolean
  dir: string
  changes?: { files: readonly unknown[]; state: string }
}
type OldChat = Chat & { parentId?: string }
type OldItem = { kind: string; id: string }

const place = (h: OldHelper) => `${h.dir} (git branch helm/helper/${h.id})`
const settled = (h: OldHelper | undefined) => h?.changes?.state === 'applied' || h?.changes?.state === 'discarded'
const count = (h: OldHelper) => `${h.changes!.files.length} ${h.changes!.files.length === 1 ? 'file' : 'files'}`
const note = (id: string, message: string): TimelineItem => ({ kind: 'computer-note', id: `old-helper-${id}`, message })

/** The line in the helper's own chat, or none: it only read, or its work is settled. */
function ownNote(h: OldHelper | undefined): TimelineItem | null {
  if (!h?.canEdit || settled(h)) return null
  if (h.changes?.files.length) return note(h.id, `This was a helper. It worked in its own copy of the project, and its changes to ${count(h)} were never applied. They are still in ${place(h)}.`)
  // Done without changes: its copy holds nothing new. Cut off in the middle: it may.
  return h.status === 'done' ? null : note(h.id, `This was a helper. It worked in its own copy of the project and did not finish. The copy is still in ${place(h)}.`)
}

export function withoutHelpers(chats: Record<string, Chat>, saved: Record<string, OldHelper> = {}): Record<string, Chat> {
  const out: Record<string, Chat> = {}
  for (const [id, chat] of Object.entries(chats)) {
    const { parentId, ...own } = chat as OldChat
    let next: Chat = parentId === undefined ? chat : own
    if (next.timeline.some((i) => (i as OldItem).kind === 'helper' || (i as OldItem).kind === 'helper-changes')) {
      next = {
        ...next,
        timeline: next.timeline.flatMap((item): TimelineItem[] => {
          const { kind, id: helperId } = item as OldItem
          if (kind === 'helper') return []
          if (kind !== 'helper-changes') return [item]
          const h = saved[helperId]
          return h?.changes && !settled(h) ? [note(h.id, `Helper “${h.name}” changed ${count(h)}. The changes were never applied. They are still in ${place(h)}.`)] : []
        })
      }
    }
    if (parentId !== undefined) {
      const h = saved[id]
      const parent = chats[parentId]
      const line = ownNote(h)
      next = {
        ...next,
        ...(line ? { timeline: [...next.timeline, line] } : {}),
        // It lived under its task: it is listed, and hidden, where that task is.
        ...(parent?.groupId ? { groupId: parent.groupId } : {}),
        ...(parent?.archivedAt !== undefined ? { archivedAt: parent.archivedAt } : {}),
        ...(parent?.chatSearch === false ? { chatSearch: false } : {}),
        // Its copy went when its changes were settled: a chat without a project goes on in the task's folder.
        ...(settled(h) && parent?.dir ? { dir: parent.dir } : {})
      }
    }
    out[id] = next
  }
  return out
}
