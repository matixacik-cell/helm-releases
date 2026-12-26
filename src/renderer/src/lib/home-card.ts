/**
 * What the home card says (components/codex/HomeCard.tsx): one true number a day, and the buddy's pose for the moment.
 */
import type { Chat } from '../types'
import { computeStats } from './stats'
import { isTurnStart } from './timeline'

const FRESH_MS = 10 * 60_000
const DAY_MS = 86_400_000

export interface HomeFact {
  value: string
  /** Two captions. The postmark covers what goes past about nine letters. */
  lines: [string, string]
  /** The same in one sentence, for a screen reader. */
  label: string
}

/** Another fact each day, out of those with a number; today's date when there is none. */
export function homeFact(chats: readonly Chat[], now: Date): HomeFact {
  const year = new Date(now.getFullYear(), 0, 1).getTime()
  const week = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7)).getTime()
  const since = (from: number) => chats.filter((c) => c.createdAt >= from && c.createdAt <= now.getTime()).length
  const count = (n: number, when: string): HomeFact[] => {
    if (!n) return []
    const value = n.toLocaleString('en-US')
    const word = n === 1 ? 'Chat' : 'Chats'
    return [{ value, lines: [word, when], label: `${value} ${word.toLowerCase()} ${when.toLowerCase()}` }]
  }
  const streak = computeStats(chats, now.getTime()).streak
  const facts: HomeFact[] = [
    ...count(since(year), 'This year'),
    ...count(since(week), 'This week'),
    ...(streak > 1 ? [{ value: String(streak), lines: ['Days', 'In a row'], label: `${streak} days in a row with a chat` } satisfies HomeFact] : [])
  ]
  const day = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / DAY_MS
  return facts[day % facts.length] ?? today(now)
}

function today(now: Date): HomeFact {
  const part = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', options).format(now)
  const value = part({ month: 'short', day: 'numeric' })
  const lines: HomeFact['lines'] = [part({ weekday: 'long' }), String(now.getFullYear())]
  return { value, lines, label: `${lines[0]}, ${value}, ${lines[1]}` }
}

/** When the chat's last turn finished: its start plus the time it worked. A stopped or failed turn did not finish. */
function finishedAt(chat: Chat): number | undefined {
  for (let i = chat.timeline.length - 1, ms: number | undefined; i >= 0; i--) {
    const item = chat.timeline[i]!
    if (item.kind === 'worked') ms ??= item.ms
    if (isTurnStart(item)) return ms !== undefined && item.kind === 'user' && item.at ? item.at + ms : undefined
  }
  return undefined
}

export type HomePose = 'trophy' | 'terminal' | 'coffee' | 'sleep' | 'hello'

export function homePose(chats: readonly Chat[], now: Date): HomePose {
  const from = now.getTime() - FRESH_MS
  // A finished turn moves its chat's updatedAt, so older chats need no look at their messages.
  if (chats.some((c) => !c.running && c.updatedAt >= from && (finishedAt(c) ?? 0) >= from)) return 'trophy'
  if (chats.some((c) => c.running)) return 'terminal'
  const hour = now.getHours()
  if (hour >= 23 || hour < 6) return 'sleep'
  return hour < 10 ? 'coffee' : 'hello'
}
