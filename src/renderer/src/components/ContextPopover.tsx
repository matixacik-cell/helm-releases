/**
 * The context meter under the composer and its popover (the "Context
 * window" card): clicking "3%" opens a flat card anchored to it with the
 * percent, a one-line explanation, a thin bar split by what fills the context,
 * the breakdown rows, and "Compress context" (runs /compact).
 *
 * Numbers: lib/context-breakdown.ts (real engine usage; estimates say "about").
 * Motion: grows out of the meter like the menus (.pop-in / .pop-out).
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { Minimize2 } from 'lucide-react'
import { cx } from './ui/cx'
import { Tooltip } from './ui/Tooltip'
import { ActivityShimmer } from './ui/ActivityShimmer'
import { COMPACTING_LABEL } from '../lib/live-status'
import { contextBreakdown, type RowKey } from '../lib/context-breakdown'
import { contextMeter, formatTokens } from '../lib/meter'
import { usePopoverDismiss } from '../lib/popover'
import type { Chat } from '../types'

/** Each row's tint (a small square in the list, its slice of the bar). Theme tokens only. */
export const ROW_TINT: Record<RowKey, string> = {
  instructions: 'bg-fg3',
  tools: 'bg-brand-deepseek',
  skills: 'bg-amber',
  messages: 'bg-action',
  attachments: 'bg-brand-claude'
}

const WIDTH = 312
const CLOSE_MS = 100

/** `inline` = in the Codex composer's row, right after Bypass permissions (no push to the right). */
export function ContextMeter({ chat, onCompress, inline }: { chat: Chat | null; onCompress: () => void; inline?: boolean }) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement | null>(null)
  const m = contextMeter(chat?.usage)
  const close = useCallback(() => setOpen(false), [])

  const meter = (
    <button
      ref={anchor}
      type="button"
      data-context-meter
      data-compacting={chat?.compacting ? '' : undefined}
      aria-label={chat?.compacting ? 'Compacting the conversation' : `Context ${m.label} full`}
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={() => setOpen((o) => !o)}
      className={cx(
        !inline && 'ml-auto',
        'flex h-[26px] items-center gap-[7px] rounded-[6px] pl-[8px] pr-[6px] text-[12.5px] text-fg3 hover:text-fg2',
        open && 'text-fg2'
      )}
    >
      {!chat?.compacting && (
        <span aria-hidden className="meter-rest relative h-[6px] w-[48px] overflow-hidden rounded-[2px] border border-line2">
          <span
            className={cx('absolute inset-y-0 left-0 transition-[width] duration-500 ease-out', m.tone === 'full' ? 'bg-red' : m.tone === 'warn' ? 'bg-amber' : 'bg-action')}
            style={{ width: `${m.fill * 100}%` }}
          />
        </span>
      )}
      <span data-meter-label className="min-w-[28px] text-left tabular-nums">
        {chat?.compacting ? <ActivityShimmer text={COMPACTING_LABEL} /> : m.label}
      </span>
    </button>
  )

  return (
    <>
      <Tooltip label={open ? 'What fills the AI’s memory' : `${m.hint}. Click for details.`} side="top">
        {meter}
      </Tooltip>
      <ContextPopover
        open={open}
        onClose={close}
        anchor={anchor}
        chat={chat}
        onCompress={() => {
          // The card steps aside: the meter says "Compacting…" and the chat shows the result.
          close()
          onCompress()
        }}
      />
    </>
  )
}

interface PopoverProps {
  open: boolean
  onClose: () => void
  anchor: React.RefObject<HTMLElement | null>
  chat: Chat | null
  onCompress: () => void
}

function useClosing(open: boolean): boolean {
  const [shown, setShown] = useState(open)
  useEffect(() => {
    if (open) {
      setShown(true)
      return
    }
    const t = setTimeout(() => setShown(false), CLOSE_MS)
    return () => clearTimeout(t)
  }, [open])
  return open || shown
}

function ContextPopover({ open, onClose, anchor, chat, onCompress }: PopoverProps) {
  const ref = useRef<HTMLDivElement | null>(null)
  const mounted = useClosing(open)
  const [style, setStyle] = useState<CSSProperties>({ left: -9999, bottom: -9999 })

  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      const a = anchor.current?.getBoundingClientRect()
      if (!a) return
      const pad = 8
      const left = Math.min(Math.max(pad, a.right - WIDTH), window.innerWidth - WIDTH - pad)
      setStyle({ left, bottom: window.innerHeight - a.top + 6, width: WIDTH, transformOrigin: 'bottom right' })
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [open, anchor])

  useEffect(() => {
    if (open) ref.current?.focus({ preventScroll: true })
  }, [open])
  usePopoverDismiss(open, ref, anchor, onClose)

  if (!mounted) return null
  const { meter, usedTokens, limitTokens, rows, compress } = contextBreakdown({ chat })
  const total = Math.max(1, limitTokens)

  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label="Context window"
      tabIndex={-1}
      data-context-popover
      data-popover
      data-state={open ? 'open' : 'closed'}
      inert={!open}
      className={cx('fixed z-[90] rounded-[10px] border border-line3 bg-pop px-[14px] pb-[12px] pt-[12px] outline-none', open ? 'pop-in' : 'pop-out pointer-events-none')}
      style={{ ...style, ['--pop-from' as string]: '4px' }}
    >
      <div className="flex items-baseline justify-between gap-[12px]">
        <span className="text-[13.5px] font-medium text-fg">Context window</span>
        <span className={cx('text-[13px] tabular-nums', meter.tone === 'full' ? 'text-red' : meter.tone === 'warn' ? 'text-amber' : 'text-fg2')}>{meter.label}</span>
      </div>
      <p className="mt-[3px] text-[12px] leading-[17px] text-fg3">
        {limitTokens > 0
          ? `How much the AI keeps in mind for this task: ${formatTokens(usedTokens)} of ${formatTokens(limitTokens)} tokens.`
          : 'How much the AI keeps in mind for this task. It fills as you talk.'}
      </p>

      {/* The thin bar: one slice per row, in the row's tint. */}
      <div className="mt-[10px] flex h-[4px] gap-[1px] overflow-hidden rounded-[2px] bg-ink/[0.08]" aria-hidden>
        {rows
          .filter((r) => r.tokens > 0)
          .map((r) => (
            <span key={r.key} data-slice={r.key} className={cx('h-full transition-[width] duration-500 ease-out', ROW_TINT[r.key])} style={{ width: `${Math.max(0.6, (r.tokens / total) * 100)}%` }} />
          ))}
      </div>

      <ul className="mt-[8px] flex flex-col" aria-label="What fills the context">
        {rows.map((r) => (
          <li key={r.key} data-row={r.key} className="flex h-[26px] items-center gap-[9px]" title={r.hint}>
            <span className={cx('h-[8px] w-[8px] shrink-0 rounded-[2px]', ROW_TINT[r.key])} aria-hidden />
            <span className="min-w-0 flex-1 truncate text-[13px] text-fg">{r.label}</span>
            <span className="shrink-0 text-[12px] tabular-nums text-fg2" data-row-value>
              {r.value}
            </span>
          </li>
        ))}
      </ul>

      <div className="mt-[8px] border-t border-line pt-[10px]">
        <button
          type="button"
          data-compress
          disabled={!compress.enabled}
          onClick={onCompress}
          className={cx(
            'flex h-[30px] w-full items-center justify-center gap-[7px] rounded-[7px] border border-line2 bg-btn text-[13px] text-fg transition-[background-color,transform] duration-150',
            'disabled:opacity-50'
          )}
        >
          <Minimize2 size={14} strokeWidth={1.6} />
          {compress.busy ? 'Compressing…' : 'Compress context'}
        </button>
        <p className="mt-[6px] text-center text-[11.5px] leading-[15px] text-fg3" data-compress-note>
          {compress.enabled ? 'Shrinks the conversation into a short summary. Your files stay.' : compress.reason}
        </p>
      </div>
    </div>,
    document.body
  )
}
