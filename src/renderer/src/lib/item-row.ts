/**
 * When a row of the chat can skip drawing. The chat object is new on every streamed event, so a
 * plain memo would never skip: each kind of row is compared only on the parts of the chat it uses.
 */
import type { Chat, TimelineItem } from '../types'

export interface ItemRowProps {
  item: TimelineItem
  prev: TimelineItem | undefined
  isLast: boolean
  live: boolean
  chat: Chat
  toolsOpen: boolean
  latestPlan: boolean
  reveal: boolean
  activityRows?: boolean | undefined
  activityPaused?: boolean | undefined
  dotConversation?: boolean | undefined
  /** A finished turn's "Worked for": the notes and steps folded under it. */
  folded?: readonly TimelineItem[] | undefined
  /** One part of a very long answer: its text, and which part. */
  part?: string | undefined
  partIndex?: number | undefined
  /** On the tools row holding the turn's newest code card: that step's id. */
  newestCode?: string | null | undefined
}

/** Rows drawn from their item alone. A new kind is not listed, so it simply redraws with the chat. */
const NO_CHAT: ReadonlySet<TimelineItem['kind']> = new Set<TimelineItem['kind']>([
  'text',
  'error',
  'stopped',
  'marker',
  'goal-reached',
  'help',
  'sources',
  'generated-image',
  'computer-setup',
  'screen',
  'together-note',
  'worked'
])

export function sameItemRow(a: ItemRowProps, b: ItemRowProps): boolean {
  if (a.item !== b.item || a.prev?.kind !== b.prev?.kind || a.part !== b.part) return false
  if (a.isLast !== b.isLast || a.live !== b.live || a.toolsOpen !== b.toolsOpen || a.latestPlan !== b.latestPlan || a.reveal !== b.reveal || (a.newestCode ?? null) !== (b.newestCode ?? null)) return false
  if (a.activityRows !== b.activityRows || a.activityPaused !== b.activityPaused || a.dotConversation !== b.dotConversation) return false
  if (!sameItems(a.folded, b.folded)) return false
  if (NO_CHAT.has(a.item.kind)) return true
  if (a.item.kind === 'tools') return a.chat.id === b.chat.id && a.chat.running === b.chat.running
  if (a.item.kind === 'approval') return a.chat.id === b.chat.id && a.chat.brain === b.chat.brain
  return a.chat === b.chat
}

function sameItems(a: readonly TimelineItem[] | undefined, b: readonly TimelineItem[] | undefined): boolean {
  if (a === b) return true
  if (!a || !b || a.length !== b.length) return false
  return a.every((item, i) => item === b[i])
}
