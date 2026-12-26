/** Which items a /clear put away, and which answers are worth parsing before a chat is opened. */
import { isTurnStart } from './timeline'
import { answerParts } from './virtual-rows'
import type { Chat, TimelineItem } from '../types'

/** How many of the first items /clear put off the screen (0 = none, also when its divider has since been cut). */
export function hiddenCount(chat: Pick<Chat, 'timeline' | 'hiddenThrough'>): number {
  if (!chat.hiddenThrough) return 0
  return chat.timeline.findIndex((i) => i.id === chat.hiddenThrough) + 1
}

/** The items after a /clear: what the chat and its task monitor are about. */
export function visibleItems(chat: Pick<Chat, 'timeline' | 'hiddenThrough'>): readonly TimelineItem[] {
  const n = hiddenCount(chat)
  return n ? chat.timeline.slice(n) : chat.timeline
}

/** A chat up to this long is parsed whole ahead of time. */
export const WINDOW_ALL = 150
/** Otherwise about this many of the latest items. */
export const WINDOW = 100

/**
 * Index of the first of the latest items: 0 for a short chat, else WINDOW items back
 * from `end` (default: the end), moved back to the start of that turn so a
 * turn is never cut in half. A small remainder (< WINDOW / 2) is drawn too.
 */
export function windowStart(timeline: readonly TimelineItem[], end = timeline.length): number {
  if (end <= 0 || timeline.length <= WINDOW_ALL) return 0
  let i = Math.max(0, end - WINDOW)
  if (i < WINDOW / 2) return 0
  while (i > 0 && !isTurnStart(timeline[i] as TimelineItem)) i--
  return i
}

const RECENT_CHATS = 8
const MAX_ANSWERS = 240

/** The finished answers that opening the most recent chats would draw, newest chat first. */
export function recentAnswers(chats: Readonly<Record<string, Chat>>): string[] {
  const recent = Object.values(chats)
    .filter((c) => c.archivedAt === undefined)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, RECENT_CHATS)
  const out: string[] = []
  for (const chat of recent) {
    const from = windowStart(chat.timeline)
    for (let i = chat.timeline.length - 1; i >= from && out.length < MAX_ANSWERS; i--) {
      const item = chat.timeline[i] as TimelineItem
      if (item.kind === 'text' && item.done) out.push(...(answerParts(item) ?? [item.text]))
    }
  }
  return out
}
