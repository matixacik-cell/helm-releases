/** Under the avatars: what the other people's Helms are doing right now ("Parker's Helm: making the boss slower · 1 min ago"). */
import { cx } from '../ui/cx'
import { useNow } from './Avatars'
import { activityLines, type Person } from './people'

export function ActivityLines({ people, className }: { people: readonly Person[]; className?: string }) {
  const now = useNow()
  const lines = activityLines(people, now)
  if (lines.length === 0) return null
  return (
    <ul className={cx('flex flex-col gap-[3px]', className)} data-activity>
      {lines.map((l) => (
        <li key={l.id} className="truncate text-[12.5px] leading-[18px] text-fg3" title={l.text}>
          {l.text}
        </li>
      ))}
    </ul>
  )
}
