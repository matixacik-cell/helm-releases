/**
 * The small card over the home headline: the buddy in a pose for the moment, one true number and a postmark.
 * Sizes and places are the design's (workspace.css, "Home card"); everything in it is Helm's own.
 */
import { useEffect, useId, useMemo, useState } from 'react'
import { EDITION } from '@shared/edition'
import { useController } from '../../state/controller'
import { homeFact, homePose } from '../../lib/home-card'
import { dayKey } from '../../lib/stats'
import { BuddyPicture } from '../BuddyPicture'
import { AppMark } from '../ui/EditionBrand'

/** The time, once a minute: the pose follows the clock and the last finished task. */
function useMinute(): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60_000)
    return () => window.clearInterval(timer)
  }, [])
  return now
}

export function HomeCard() {
  const { chats } = useController().state
  const now = useMinute()
  const list = Object.values(chats)
  // The number reads every chat, so only for a new day or a new chat, not for each word of a running one.
  const fact = useMemo(() => homeFact(list, now), [dayKey(now.getTime()), list.length])
  return (
    <div className="home-card" role="img" aria-label={fact.label} data-home-card>
      <div className="home-card-tile">
        <BuddyPicture place="home" pose={homePose(list, now)} tile>
          <AppMark size={40} />
        </BuddyPicture>
      </div>
      <span className="home-card-number">{fact.value}</span>
      <span className="home-card-line">{fact.lines[0]}</span>
      <span className="home-card-line">{fact.lines[1]}</span>
      <Postmark year={now.getFullYear()} />
    </div>
  )
}

function Postmark({ year }: { year: number }) {
  const id = useId()
  return (
    <span className="home-card-stamp">
      <svg viewBox="0 0 52 52" fill="none" stroke="currentColor">
        <circle cx="27" cy="26" r="22.7" />
        <circle cx="27" cy="26" r="14.5" strokeWidth="0.6" />
        <path id={`${id}-top`} d="M10.2 26a16.8 16.8 0 0 1 33.6 0" stroke="none" />
        <path id={`${id}-foot`} d="M6.5 26a20.5 20.5 0 0 0 41 0" stroke="none" />
        <text><textPath href={`#${id}-top`} startOffset="50%">{EDITION.name.toUpperCase()}</textPath></text>
        <text><textPath href={`#${id}-foot`} startOffset="50%">{year}</textPath></text>
      </svg>
      <AppMark size={17} />
    </span>
  )
}
