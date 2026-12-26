/**
 * What the Dots sidebar lists: pinned dots big at the top, then one
 * section per group ("Agency"...) in the order its first dot was made, then Unassigned. Hidden dots
 * only show while searching. Pure, so it is tested without a window.
 */
import { cleanDotTimeline } from '../../lib/dot-messages'
import { visibleItems } from '../../lib/chat-window'
import type { Chat } from '../../types'
import type { Dot } from './data'

export const UNASSIGNED = 'Unassigned'

export interface DotSection {
  /** The group's name; '' = Unassigned. */
  group: string
  title: string
  dots: Dot[]
}

export interface DotList {
  pinned: Dot[]
  sections: DotSection[]
}

/** Every group a dot sits in, in the order they first appear. */
export function dotGroups(dots: readonly Dot[]): string[] {
  const out: string[] = []
  for (const d of dots) if (d.group && !out.includes(d.group)) out.push(d.group)
  return out
}

export function dotList(dots: readonly Dot[], query = ''): DotList {
  const q = query.trim().toLowerCase()
  if (q) {
    // Searching: every dot whose name or group matches, hidden ones too, in one plain list.
    const hits = dots.filter((d) => d.name.toLowerCase().includes(q) || (d.group ?? '').toLowerCase().includes(q))
    return { pinned: [], sections: hits.length ? [{ group: '', title: 'Results', dots: hits }] : [] }
  }
  const shown = dots.filter((d) => !d.hidden)
  const pinned = shown.filter((d) => d.pinned)
  const rest = shown.filter((d) => !d.pinned)
  const sections: DotSection[] = dotGroups(rest).map((g) => ({ group: g, title: g, dots: rest.filter((d) => d.group === g) }))
  const loose = rest.filter((d) => !d.group)
  if (loose.length) sections.push({ group: '', title: UNASSIGNED, dots: loose })
  return { pinned, sections }
}

/** One line under a dot's name: its last words in the chat (the user's or its), else what it is doing. */
export function dotPreview(dot: Pick<Dot, 'doing'>, chat: Pick<Chat, 'timeline' | 'hiddenThrough'> | undefined): string {
  return lastDotMessage(chat) || oneLine(dot.doing)
}

export function lastDotMessage(chat: Pick<Chat, 'timeline' | 'hiddenThrough'> | undefined): string {
  const items = chat ? cleanDotTimeline(visibleItems(chat)) : []
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]
    if (!it) continue
    const text = it.kind === 'text' || (it.kind === 'user' && !it.trigger && !it.goalTurn) ? it.text : ''
    const line = oneLine(text)
    if (line) return line
  }
  return ''
}

function oneLine(text: string): string {
  return text
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/[*_`#>]+/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}
