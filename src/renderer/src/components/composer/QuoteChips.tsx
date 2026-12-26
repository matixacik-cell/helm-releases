/**
 * Quote chips above the composer's text: one per "Ask" on selected chat text.
 * One line each, clipped (the full quote shows on hover), removable with x.
 */
import { Quote, X } from 'lucide-react'
import { removeQuote, type PendingQuote } from '../../state/quotes'
import { chipLabel, MAX_QUOTE } from '../../lib/quote'

export function QuoteChips({ chatKey, quotes }: { chatKey: string; quotes: readonly PendingQuote[] }) {
  return (
    <div className="flex flex-wrap gap-[6px] px-[14px] pt-[12px]" data-quote-chips>
      {quotes.map((q) => (
        <span
          key={q.id}
          className="pop-in inline-flex max-w-[360px] items-center gap-[6px] rounded-[6px] border border-line2 bg-raised py-[3px] pr-[3px] pl-[8px] text-[12.5px] text-fg"
          title={q.text.length > MAX_QUOTE ? `${q.text.slice(0, MAX_QUOTE)}...\n\n(Long quote: the first ${MAX_QUOTE.toLocaleString('en-US')} characters are sent.)` : q.text}
          data-quote-chip
        >
          <Quote size={12} strokeWidth={1.8} className="shrink-0 text-fg3" />
          <span className="truncate text-fg2">{chipLabel(q.text)}</span>
          <button
            type="button"
            aria-label="Remove quote"
            onClick={() => removeQuote(chatKey, q.id)}
            className="rounded-[5px] p-[2px] text-fg3 hover:text-fg"
          >
            <X size={12} />
          </button>
        </span>
      ))}
    </div>
  )
}
