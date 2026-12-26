/**
 * Pictures ChatGPT makes each stand in the chat. A turn shows the first few, and its last one carries the others behind
 * one row, like any other files a turn makes (@shared/artifacts). Worked out when a chat is drawn, never saved.
 */
import { MAX_TURN_CARDS } from '@shared/artifacts'
import type { TimelineItem } from '../types'
import { isTurnStart } from './rewind'

type Generated = Extract<TimelineItem, { kind: 'generated-image' }>
/** One object for as long as the same pictures are behind it, so the row does not redraw for nothing. */
const folded = new WeakMap<Generated, Generated>()

export function foldTurnPictures(items: TimelineItem[]): TimelineItem[] {
  if (items.reduce((n, item) => n + (item.kind === 'generated-image' ? 1 : 0), 0) <= MAX_TURN_CARDS) return items
  const out: TimelineItem[] = []
  const behind = new Map<number, Generated[]>()
  let count = 0
  let last = -1
  for (const item of items) {
    if (isTurnStart(item)) count = 0
    if (item.kind === 'generated-image' && ++count > MAX_TURN_CARDS) {
      const more = behind.get(last)
      if (more) more.push(item)
      else behind.set(last, [item])
      continue
    }
    if (item.kind === 'generated-image') last = out.length
    out.push(item)
  }
  for (const [at, more] of behind) {
    const item = out[at] as Generated
    const hit = folded.get(item)
    const same = hit?.more?.length === more.length && more.every((picture, i) => picture === hit.more![i])
    const drawn = same ? hit! : { ...item, more }
    folded.set(item, drawn)
    out[at] = drawn
  }
  return out
}
