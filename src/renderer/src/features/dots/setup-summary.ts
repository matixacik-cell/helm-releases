/**
 * When a dot hears the user's answers to its setup cards. The cards of every set it proposed that is not
 * reported yet are answered: then ONE quiet message tells it all of them (never one per set: a set
 * reported mid-way started a turn and locked the cards still open). Pure, so it is tested.
 */
import { DOT_SETUP_OPEN } from '@shared/dot-words'
import { describeSchedule } from '@shared/automations'
import { watchWords } from '@shared/dots'
import type { TimelineItem } from '../../types'

export type SetupItem = Extract<TimelineItem, { kind: 'dot-setup' }>

const confirmsOf = (item: SetupItem) => item.proposal.cards.map((c, i) => ({ c, i })).filter(({ c }) => c.kind !== 'question')

/** The user's answers to one set, in words for the dot (one line per card). */
export function answerLines(item: SetupItem): string[] {
  return confirmsOf(item).map(({ c, i }) => {
    const a = item.answers?.[i]
    const what =
      c.kind === 'job'
        ? 'Your job'
        : c.kind === 'app'
          ? `App ${c.app}`
          : c.kind === 'schedule'
            ? `Schedule "${describeSchedule(c.schedule)}: ${c.task}"`
            : c.kind === 'watch'
              ? `Watcher "${watchWords({ kind: c.watch, target: c.target })}"`
              : c.kind === 'ai'
                ? 'The AI'
                : 'Setup'
    const said = a === 'yes' ? (c.kind === 'done' ? 'finished' : 'confirmed and saved') : a === 'missing' ? 'not added to Tinihero yet (the user can add it in Extensions > Connectors later; carry on without it)' : a?.startsWith('say:') ? `not saved; the user wrote: "${a.slice(4)}"` : 'not now'
    return `- ${what}: ${said}`
  })
}

export interface SetupSummary {
  /** The sets this reports (all get `sent`). */
  itemIds: string[]
  /** What the dot hears; null = nothing to tell it (the user only pressed Start working). */
  text: string | null
  label: string
}

/** A card still waits for the user in this chat (a setup question, or an Allow / Deny ask). */
export function hasOpenCard(timeline: TimelineItem[]): boolean {
  return timeline.some((x) => (x.kind === 'dot-setup' && x.proposal.cards.some((_, i) => x.answers?.[i] === undefined)) || (x.kind === 'approval' && x.state === 'waiting'))
}

/** The sets waiting to be reported, oldest first. */
export const openSets = (timeline: TimelineItem[]): SetupItem[] =>
  timeline.filter((x): x is SetupItem => x.kind === 'dot-setup' && !x.sent && confirmsOf(x).length > 0)

/** The summary to send now, or null while any open card still waits for the user. */
export function pendingSummary(timeline: TimelineItem[]): SetupSummary | null {
  const open = openSets(timeline)
  if (open.length === 0) return null
  if (open.some((x) => confirmsOf(x).some(({ i }) => x.answers?.[i] === undefined))) return null
  const all = open.flatMap((x) => confirmsOf(x).map(({ c, i }) => ({ c, a: x.answers?.[i] })))
  const saved = all.filter(({ c, a }) => c.kind !== 'done' && a === 'yes').length
  const asked = all.filter(({ c }) => c.kind !== 'done').length
  const done = all.some(({ c, a }) => c.kind === 'done' && a === 'yes')
  return {
    itemIds: open.map((x) => x.id),
    text: done && saved === 0 ? null : `${DOT_SETUP_OPEN} the user answered your cards.)\n${open.flatMap(answerLines).join('\n')}`,
    label: saved ? `You confirmed ${saved} of ${asked}` : 'You said not now'
  }
}
