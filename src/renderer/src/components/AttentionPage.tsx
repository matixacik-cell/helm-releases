/**
 * "Needs you" in the workspace look: two quiet lines (how much waits, how much the user
 * handled today), Now and History, and a search. The lists themselves come from NeedsYouView.
 */
import { useMemo, useRef, useState, type ReactNode } from 'react'
import { RiCloseLine, RiSearchLine } from '@remixicon/react'
import { useController } from '../state/controller'
import { handledChats } from '../state/store'
import { ago } from './codex/ChatPreview'
import { isWin } from '../lib/platform'
import { BuddyPicture } from './BuddyPicture'
import type { BuddyPlace } from './buddy/places'
import { Avatar } from './Avatar'
import { IconButton } from './ui/IconButton'
import { Underlined } from './ui/Underlined'
import { cx } from './ui/cx'

const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString()

export function AttentionPage({ empty, waiting, children }: { empty: boolean; waiting: number; children: ReactNode }) {
  const { state, openChat } = useController()
  const [tab, setTab] = useState<'now' | 'history'>('now')
  const [searching, setSearching] = useState(false)
  const [query, setQuery] = useState('')
  const field = useRef<HTMLInputElement | null>(null)
  const handled = useMemo(() => handledChats(state), [state.chats])
  const today = handled.filter((c) => sameDay(c.handledAt!, Date.now())).length
  const q = query.trim().toLowerCase()
  // A search looks through what the user already handled; what waits now is always on show.
  const history = tab === 'history' || searching
  const found = q ? handled.filter((c) => c.title.toLowerCase().includes(q)) : handled
  const stopSearch = () => { setSearching(false); setQuery('') }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto" data-inbox>
      <div className="attention-tools no-drag" data-windows={isWin() || undefined}>
        {searching && (
          <input
            ref={field}
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); stopSearch() } }}
            placeholder="Search handled tasks"
            aria-label="Search handled tasks"
          />
        )}
        <IconButton label={searching ? 'Close search' : 'Search handled tasks'} onClick={() => (searching ? stopSearch() : setSearching(true))} data-attention-search>
          {searching ? <RiCloseLine size={16} /> : <RiSearchLine size={16} />}
        </IconButton>
      </div>
      <div className="attention-page" data-inbox-column>
        <header className="attention-head">
          <h1 data-inbox-title>
            {empty ? 'Nothing needs your ' : `${waiting} ${waiting === 1 ? 'thing needs' : 'things need'} your `}
            <Underlined again>attention</Underlined>
          </h1>
          <p>
            {today > 0 ? <>Handled <HandledCount n={today} /> today, enjoy the magic of completion</> : 'Finished tasks and questions land here'}
          </p>
        </header>
        <div role="tablist" aria-label="Needs you" className="attention-tabs">
          {(['now', 'history'] as const).map((id) => (
            <button key={id} type="button" role="tab" aria-selected={history ? id === 'history' : id === 'now'} onClick={() => { stopSearch(); setTab(id) }}>
              {id === 'now' ? 'Now' : 'History'}
            </button>
          ))}
        </div>
        {history ? (
          found.length ? (
            <ul className="attention-history" data-attention-history>
              {found.map((c) => (
                <li key={c.id}>
                  <button type="button" onClick={() => openChat(c.id)} className="attention-row sidebar-hover-row">
                    <span>{c.title}</span>
                    <time>{ago(c.handledAt!)}</time>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <Empty place={q ? 'needs-you.search' : 'needs-you.history'} title={q ? 'No task with that name' : 'Nothing handled yet'} />
          )
        ) : empty ? (
          <Empty place="needs-you.now" title="Nothing needs your attention" />
        ) : (
          children
        )}
      </div>
    </div>
  )
}

function Empty({ place, title }: { place: BuddyPlace; title: string }) {
  return (
    <div className="attention-empty" data-attention-empty>
      <BuddyPicture place={place}><span aria-hidden><Avatar size={76} radius={20} /></span></BuddyPicture>
      <h2>{title}</h2>
    </div>
  )
}

function HandledCount({ n }: { n: number }) {
  return (
    <span className="attention-count" role="img" aria-label={String(n)} data-handled={n}>
      <span className={cx('attention-count-face', n > 99 && 'is-long')}>{n}</span>
    </span>
  )
}
