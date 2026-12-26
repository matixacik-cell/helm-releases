import type { TimelineItem } from '../types'

const GAP_MS = 30 * 60_000
const day = (date: Date) => date.toDateString()
const clock = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' })
const shortDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })

export function dotTimeLabel(at: number, now = Date.now()): string {
  const date = new Date(at)
  const yesterday = new Date(now)
  yesterday.setDate(yesterday.getDate() - 1)
  const when = day(date) === day(new Date(now)) ? 'Today' : day(date) === day(yesterday) ? 'Yesterday' : shortDate.format(date)
  return `${when} ${clock.format(date)}`
}

export function dotTimeGroups(items: readonly TimelineItem[], start: number): Map<string, number> {
  const groups = new Map<string, number>()
  let previous: number | undefined
  for (let index = start; index < items.length; index += 1) {
    const item = items[index]
    // A turn a schedule or a watcher started counts too.
    if (item?.kind !== 'user' || item.goalTurn || item.steer) continue
    const at = item.at
    if (at === undefined || !Number.isFinite(new Date(at).getTime())) continue
    if (previous === undefined || at - previous >= GAP_MS || day(new Date(previous)) !== day(new Date(at))) groups.set(item.id, at)
    previous = at
  }
  return groups
}
