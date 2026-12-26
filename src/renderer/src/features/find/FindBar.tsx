/** The small find bar at the top of a chat: search box, "3 of 12", up, down, close. */
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react'
import { IconButton } from '../../components/ui/IconButton'
import type { FindState } from './use-find'

const ICON = { size: 14, strokeWidth: 1.6 } as const

export function FindBar({ find }: { find: FindState }) {
  if (!find.open) return null
  const none = find.total === 0
  return (
    <div
      role="search"
      aria-label="Find in this task"
      data-find-bar
      className="pop-in absolute top-[8px] right-[20px] z-20 flex h-[38px] w-[min(372px,calc(100%-40px))] origin-top-right items-center gap-[2px] rounded-[10px] border border-line3 bg-pop pr-[5px] pl-[11px] transition-[border-color] duration-150 focus-within:border-focus"
    >
      <Search {...ICON} className="shrink-0 text-fg3" aria-hidden />
      <input
        ref={find.inputRef}
        value={find.query}
        onChange={(e) => find.setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault()
            if (e.shiftKey) find.prev()
            else find.next()
          } else if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            find.close()
          }
        }}
        placeholder="Find in this task"
        aria-label="Find in this task"
        spellCheck={false}
        data-find-input
        className="ml-[7px] h-full min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-fg4"
      />
      <span data-find-count aria-live="polite" className="shrink-0 px-[8px] text-[12px] text-fg3 tabular-nums">
        {find.status === 'hits' ? `${find.position + 1} of ${find.total}` : find.status === 'none' ? 'No results' : ''}
      </span>
      <span className="mx-[3px] h-[16px] w-px shrink-0 bg-line2" aria-hidden />
      <IconButton label="Previous match" size="sm" disabled={none} onClick={find.prev} data-find-prev>
        <ChevronUp {...ICON} />
      </IconButton>
      <IconButton label="Next match" size="sm" disabled={none} onClick={find.next} data-find-next>
        <ChevronDown {...ICON} />
      </IconButton>
      <IconButton label="Close" size="sm" onClick={find.close} data-find-close>
        <X {...ICON} />
      </IconButton>
    </div>
  )
}
