/** Settings > Profile > Activity: a year of chats, a square per day (it was on the home page until the home card). */
import { useMemo } from 'react'
import { dayKey } from '../../lib/stats'
import type { Chat } from '../../types'

const WEEKS = 53

export function ChatActivity({ chats }: { chats: Record<string, Chat> }) {
  const activity = useMemo(() => {
    const today = new Date()
    const first = new Date(today)
    first.setHours(0, 0, 0, 0)
    first.setDate(first.getDate() - ((today.getDay() + 6) % 7) - (WEEKS - 1) * 7)
    const from = first.getTime()
    const through = today.getTime()
    const counts = new Map<string, number>()
    let total = 0
    for (const chat of Object.values(chats)) {
      if (chat.createdAt < from || chat.createdAt > through) continue
      const day = dayKey(chat.createdAt)
      counts.set(day, (counts.get(day) ?? 0) + 1)
      total++
    }
    const date = new Date(first)
    const activityDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
    const days = []
    for (let i = 0; i < WEEKS * 7; i++) {
      const day = dayKey(date.getTime())
      days.push({ day, label: activityDate.format(date), count: counts.get(day) ?? 0, future: date > today })
      date.setDate(date.getDate() + 1)
    }
    return { days, total }
  }, [chats])

  const months = useMemo(() => {
    const fmt = new Intl.DateTimeFormat(undefined, { month: 'short' })
    const out: { col: number; label: string }[] = []
    let last = -1
    activity.days.forEach((d, i) => {
      if (i % 7) return
      const month = Number(d.day.slice(5, 7))
      if (month !== last) {
        last = month
        const col = i / 7
        if (col < WEEKS - 2 && (!out.length || col - out[out.length - 1]!.col > 2)) out.push({ col, label: fmt.format(new Date(Number(d.day.slice(0, 4)), month - 1, 1)) })
      }
    })
    return out
  }, [activity])

  return (
    <section className="workspace-activity" aria-label="Recent chat activity">
      <div className="workspace-activity-head">
        <span className="workspace-activity-tab">Chats</span>
        <span className="workspace-activity-total">{activity.total} {activity.total === 1 ? 'chat' : 'chats'} in the past year</span>
      </div>
      <div className="workspace-activity-grid" aria-hidden="true">
        {activity.days.map(({ day, label, count, future }) => (
          <span key={day} data-level={future ? 'future' : Math.min(count, 4)} title={future ? undefined : `${label} · ${count} ${count === 1 ? 'chat' : 'chats'}`} />
        ))}
      </div>
      <div className="workspace-activity-months" aria-hidden="true">
        {months.map((m) => <span key={m.col} style={{ gridColumnStart: m.col + 1 }}>{m.label}</span>)}
      </div>
    </section>
  )
}
