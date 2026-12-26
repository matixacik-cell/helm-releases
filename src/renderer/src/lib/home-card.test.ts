import { expect, it } from 'vitest'
import type { Chat, TimelineItem } from '../types'
import { homeFact, homePose } from './home-card'

const MIN = 60_000
const at = (day: number, hour = 12, minute = 0) => new Date(2026, 11, day, hour, minute)
let n = 0
/** A chat of one message; `ms` = the turn finished after that long. */
const chat = (created: Date, more: Partial<Chat> = {}, ms?: number): Chat => {
  const t = created.getTime()
  const timeline: TimelineItem[] = [{ kind: 'user', id: 'u', text: 'ZZ-TEST', at: t }, ...(ms === undefined ? [] : [{ kind: 'worked' as const, id: 'w', ms }])]
  return { id: `zz${++n}`, title: 'ZZ-TEST', projectId: null, brain: 'claude', access: 'full', running: false, needsYou: false, createdAt: t, updatedAt: t + (ms ?? 0), timeline, ...more }
}

it('says another true number each day', () => {
  // A chat every day from Sunday the 20th to Thursday the 24th, one in February. Last year does not count.
  const chats = [...[20, 21, 22, 23, 24].map((day) => chat(at(day, 9))), chat(new Date(2026, 1, 3)), chat(new Date(2025, 11, 31))]
  const said = [22, 23, 24].map((day) => homeFact(chats, at(day)))
  // By Tuesday four this year, two this week (from Monday), three days in a row, then one more of each a day.
  expect(said.map((f) => f.lines[1]).sort()).toEqual(['In a row', 'This week', 'This year'])
  const on = (line: string) => said.findIndex((f) => f.lines[1] === line)
  expect(said[on('This year')]).toMatchObject({ value: String(4 + on('This year')), label: `${4 + on('This year')} chats this year` })
  expect(said[on('This week')]).toMatchObject({ value: String(2 + on('This week')), lines: ['Chats', 'This week'] })
  expect(said[on('In a row')]).toMatchObject({ value: String(3 + on('In a row')), label: `${3 + on('In a row')} days in a row with a chat` })
})

it('leaves out what has no number, and shows the date when nothing has one', () => {
  const old = [chat(new Date(2026, 1, 3))]
  for (const day of [22, 23, 24]) expect(homeFact(old, at(day))).toMatchObject({ value: '1', lines: ['Chat', 'This year'] })
  expect(homeFact([], at(22))).toEqual({ value: 'Dec 22', lines: ['Tuesday', '2026'], label: 'Tuesday, Dec 22, 2026' })
})

it('picks the pose by the clock', () => {
  const poses = [0, 5, 6, 9, 10, 22, 23].map((hour) => homePose([], at(22, hour)))
  expect(poses).toEqual(['sleep', 'sleep', 'coffee', 'coffee', 'hello', 'hello', 'sleep'])
})

it('holds the trophy for ten minutes after a finished task, then works or rests', () => {
  const done = chat(at(22, 12), {}, 5 * MIN)
  const running = chat(at(22, 12), { running: true })
  expect(homePose([done, running], at(22, 12, 14))).toBe('trophy')
  expect(homePose([done, running], at(22, 12, 16))).toBe('terminal')
  expect(homePose([done], at(22, 12, 16))).toBe('hello')
})

it('gives no trophy for a stopped turn or a running one', () => {
  const now = at(22, 12, 1)
  const stopped = chat(at(22, 12))
  // Asked again: the "worked" line belongs to the turn before.
  const again = chat(at(22, 11), {}, MIN)
  again.timeline.push({ kind: 'user', id: 'u2', text: 'ZZ-TEST', at: at(22, 12).getTime() })
  again.updatedAt = now.getTime()
  expect(homePose([stopped, again], now)).toBe('hello')
})
