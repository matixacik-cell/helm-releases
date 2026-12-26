/** Long lists of files, pages and steps: the first rows, then a button for the next page. */
import { useState } from 'react'

/** Rows a list shows before "Show more": a long task changes hundreds of files, and every row costs the whole app. */
export const LIST_SHOWN = 30
/** Rows each "Show more" adds. */
const LIST_PAGE = 100
const numberFormat = new Intl.NumberFormat('en-US')
export const fmt = (n: number) => numberFormat.format(n)

/** "Show N more": the next page of a long list. */
export function ShowMore({ hidden, onClick, label = 'more' }: { hidden: number; onClick: () => void; label?: string }) {
  if (hidden <= 0) return null
  return (
    <button type="button" onClick={onClick} className="mx-[6px] flex h-[26px] items-center rounded-[6px] [--hover-inset:0_-6px] text-[12.5px] text-fg3 hover:text-fg" data-show-more={hidden}>
      Show {fmt(Math.min(hidden, LIST_PAGE))} {label}
      {hidden > LIST_PAGE ? ` of ${fmt(hidden)}` : ''}
    </button>
  )
}

/** The first rows of a long list, with the button that shows the next page. */
export function useListLimit(total: number, first = LIST_SHOWN): { limit: number; more: () => void; hidden: number } {
  const [extra, setExtra] = useState(0)
  const limit = Math.min(first, LIST_SHOWN) + extra
  return { limit, more: () => setExtra((l) => l + LIST_PAGE), hidden: Math.max(0, total - limit) }
}
