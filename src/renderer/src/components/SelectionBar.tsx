/**
 * Select-and-ask: select text in a chat message
 * and a small bar appears above it with "Copy" and "Ask". Ask puts the text in
 * this chat's composer as a quote chip and moves focus there.
 *
 * Lean on purpose: it listens on the chat scroller (+ selectionchange while a
 * keyboard selection settles) and keeps its own state, so the message list
 * never re-renders for a selection. Selections that span two messages get Copy
 * only; selections in the composer, settings or sidebar never get the bar.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Check, Copy, MessageSquareQuote } from 'lucide-react'
import { useController } from '../state/controller'
import { addQuote } from '../state/quotes'
import { focusComposer } from '../state/composer-extras'
import { shortcut } from '../lib/keys'
import { cx } from './ui/cx'

/** A keyboard selection (Shift+arrows) shows the bar once it has been still this long. */
export const SETTLE_MS = 150
const GAP = 8
const PAD = 8

interface BarState {
  text: string
  /** The selection spans two messages: Copy only. */
  copyOnly: boolean
  /** Center x of the bar, and its top edge (window coordinates). */
  x: number
  top: number
  below: boolean
}

/** The message (timeline item) a node sits in, or null outside messages. */
function itemOf(node: Node | null, scroller: HTMLElement): Element | null {
  const el = node instanceof Element ? node : node?.parentElement
  const item = el?.closest('[data-item]') ?? null
  return item && scroller.contains(item) ? item : null
}

/** What the bar should show for the current selection in this scroller, or null for nothing. */
export function readSelection(scroller: HTMLElement, barHeight = 36): BarState | null {
  const sel = window.getSelection()
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null
  // A selection inside a text field (editing a message) is the field's own business.
  const active = document.activeElement
  if (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement || (active as HTMLElement | null)?.isContentEditable) return null
  const text = sel.toString()
  if (!text.trim()) return null
  const range = sel.getRangeAt(0)
  const a = itemOf(range.startContainer, scroller)
  const b = itemOf(range.endContainer, scroller)
  if (!a || !b) return null
  const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0)
  const box = scroller.getBoundingClientRect()
  const first = rects[0] ?? range.getBoundingClientRect()
  const last = rects.at(-1) ?? first
  // Above the first line; below the last line when there is no room above (top of the chat).
  const below = first.top - barHeight - GAP < box.top
  const anchor = below ? last : first
  const x = Math.min(Math.max(anchor.left + anchor.width / 2, box.left + PAD), box.right - PAD)
  const top = below ? Math.min(anchor.bottom + GAP, box.bottom - barHeight - PAD) : first.top - GAP - barHeight
  // Two rows can be parts of one very long answer.
  return { text, copyOnly: a.getAttribute('data-item') !== b.getAttribute('data-item'), x, top, below }
}

export function SelectionBar({ chatId, scroller }: { chatId: string; scroller: RefObject<HTMLDivElement | null> }) {
  const { host, showToast } = useController()
  const [bar, setBar] = useState<BarState | null>(null)
  const [copied, setCopied] = useState(false)
  const ref = useRef<HTMLDivElement | null>(null)
  /** The text the open bar is for ('' = closed). Read by the listeners without re-subscribing. */
  const shown = useRef('')
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const hide = useCallback(() => {
    clearTimeout(copiedTimer.current)
    if (!shown.current) return
    shown.current = ''
    setBar(null)
    setCopied(false)
  }, [])

  const check = useCallback(() => {
    const el = scroller.current
    const next = el ? readSelection(el, ref.current?.offsetHeight || undefined) : null
    if (!next) return hide()
    clearTimeout(copiedTimer.current)
    shown.current = next.text
    setCopied(false)
    setBar(next)
  }, [scroller, hide])
  useEffect(() => () => clearTimeout(copiedTimer.current), [])

  // Centered on the selection, kept inside the window, before the first paint.
  useLayoutEffect(() => {
    const el = ref.current
    if (!bar || !el) return
    const w = el.offsetWidth
    const left = Math.min(Math.max(bar.x - w / 2, PAD), window.innerWidth - w - PAD)
    el.style.left = `${left}px`
  }, [bar])

  useEffect(() => {
    const el = scroller.current
    if (!el) return
    let pointer = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return
      pointer = true
      clearTimeout(timer)
      hide()
      // Released anywhere (even outside the chat): the selection is final, show the bar.
      window.addEventListener('pointerup', onUp, { once: true })
    }
    const onUp = () => {
      pointer = false
      // A plain click collapses the selection a tick later: read it after that.
      requestAnimationFrame(check)
    }
    const onSelection = () => {
      if (pointer) return
      const sel = window.getSelection()
      clearTimeout(timer)
      // Collapsed or moved out of this chat: hide now. A keyboard selection: show once it settles.
      if (!sel || sel.isCollapsed || !el.contains(sel.anchorNode)) return hide()
      // The late selectionchange after a mouse-up: same text, the bar stays put.
      if (shown.current && sel.toString() === shown.current) return
      hide()
      timer = setTimeout(check, SETTLE_MS)
    }
    const onScroll = () => hide()
    el.addEventListener('pointerdown', onDown)
    el.addEventListener('scroll', onScroll, { passive: true })
    document.addEventListener('selectionchange', onSelection)
    return () => {
      clearTimeout(timer)
      el.removeEventListener('pointerdown', onDown)
      el.removeEventListener('scroll', onScroll)
      window.removeEventListener('pointerup', onUp)
      document.removeEventListener('selectionchange', onSelection)
    }
  }, [scroller, check, hide])

  // While open: Escape and clicks elsewhere close it (Cmd/Ctrl+C keeps copying normally: not touched).
  useEffect(() => {
    if (!bar) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      hide()
    }
    const onDown = (e: PointerEvent) => {
      if (ref.current?.contains(e.target as Node)) return
      hide()
    }
    const onResize = () => hide()
    document.addEventListener('keydown', onKey, true)
    document.addEventListener('pointerdown', onDown, true)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      document.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('resize', onResize)
    }
  }, [bar, hide])

  if (!bar) return null

  const copy = async () => {
    try {
      if (host.copyText) await host.copyText(bar.text)
      else await navigator.clipboard.writeText(bar.text)
      setCopied(true)
      clearTimeout(copiedTimer.current)
      copiedTimer.current = setTimeout(hide, 1100)
    } catch {
      showToast('Tinihero could not copy that.')
    }
  }
  const ask = () => {
    addQuote(chatId, bar.text)
    hide()
    window.getSelection()?.removeAllRanges()
    focusComposer()
  }

  return createPortal(
    <div
      ref={ref}
      role="toolbar"
      aria-label="Selected text"
      data-selection-bar
      data-copy-only={bar.copyOnly || undefined}
      // Pressing a button must not clear the selection under it.
      onMouseDown={(e) => e.preventDefault()}
      className="pop-in fixed z-[80] flex items-center gap-[2px] rounded-[9px] border border-line3 bg-pop p-[3px]"
      style={{
        left: bar.x,
        top: bar.top,
        transformOrigin: bar.below ? 'top center' : 'bottom center',
        ['--pop-from' as string]: bar.below ? '-4px' : '4px'
      }}
    >
      <BarButton label={copied ? 'Copied' : 'Copy'} title={shortcut('Copy (⌘C)')} onClick={() => void copy()} data="copy">
        {copied ? <Check size={14} strokeWidth={1.8} /> : <Copy size={14} strokeWidth={1.6} />}
      </BarButton>
      {!bar.copyOnly && (
        <BarButton label="Ask" title="Quote this in your message" onClick={ask} data="ask">
          <MessageSquareQuote size={14} strokeWidth={1.6} />
        </BarButton>
      )}
    </div>,
    document.body
  )
}

function BarButton(props: { label: string; title: string; onClick: () => void; data: string; children: React.ReactNode }) {
  return (
    <button
      type="button"
      title={props.title}
      onClick={props.onClick}
      data-selection-action={props.data}
      className={cx(
        'flex h-[28px] items-center gap-[6px] rounded-[6px] px-[9px] text-[12.5px] whitespace-nowrap text-fg2',
        'hover:text-fg focus-visible:bg-ink/[0.07] focus-visible:text-fg'
      )}
    >
      {props.children}
      {props.label}
    </button>
  )
}
