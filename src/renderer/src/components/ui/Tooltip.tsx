/**
 * Small native-style tooltip. Appears after a short hover (or on keyboard
 * focus), rendered in a portal so nothing clips it.
 */
import { cx } from './cx'
import { cloneElement, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { createPortal } from 'react-dom'

type Side = 'top' | 'bottom' | 'right'

export function Tooltip(props: {
  label: string
  side?: Side
  children: ReactElement<Record<string, unknown>>
  delay?: number
  /** One line, never wrapped (a model name like "DeepSeek-V4.1-Flash"). */
  nowrap?: boolean
  /** A shortcut after the label, quieter ('⌘+1'). */
  hint?: string
  /** It fades out over this many ms when the pointer leaves, instead of going at once. */
  outMs?: number
  /** Shown while true, without a hover. */
  pinned?: boolean | undefined
  className?: string
}) {
  const { label, side = 'bottom', delay = 450, nowrap = false, hint, outMs = 0, pinned = false, className } = props
  const [hovered, setOpen] = useState(false)
  const open = hovered || pinned
  const [closing, setClosing] = useState(false)
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null)
  const anchor = useRef<HTMLElement | null>(null)
  const tip = useRef<HTMLDivElement | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const show = useCallback(
    (now = false) => {
      clearTimeout(timer.current)
      setClosing(false)
      if (now || delay <= 0) setOpen(true)
      else timer.current = setTimeout(() => setOpen(true), delay)
    },
    [delay]
  )
  const hide = useCallback(() => {
    clearTimeout(timer.current)
    if (outMs <= 0) {
      setOpen(false)
      return
    }
    setClosing(true)
    timer.current = setTimeout(() => {
      setOpen(false)
      setClosing(false)
    }, outMs)
  }, [outMs])
  useEffect(() => () => clearTimeout(timer.current), [])

  useLayoutEffect(() => {
    if (!open || !anchor.current || !tip.current) return
    const r = anchor.current.getBoundingClientRect()
    const t = tip.current.getBoundingClientRect()
    const pad = 8
    let x: number
    let y: number
    if (side === 'right') {
      x = r.right + 8
      y = r.top + r.height / 2 - t.height / 2
    } else {
      x = r.left + r.width / 2 - t.width / 2
      y = side === 'top' ? r.top - t.height - 7 : r.bottom + 7
    }
    x = Math.min(Math.max(pad, x), window.innerWidth - t.width - pad)
    y = Math.min(Math.max(pad, y), window.innerHeight - t.height - pad)
    setPos({ x, y })
  }, [open, side, label, hint])

  const child = props.children
  const childProps = child.props as Record<string, ((e: unknown) => void) | undefined>
  const trigger = cloneElement(child, {
    ref: (el: HTMLElement | null) => {
      anchor.current = el
      // Keep the child's own ref working too (React 19 passes ref as a prop).
      const own = (child.props as { ref?: unknown }).ref
      if (typeof own === 'function') own(el)
      else if (own && typeof own === 'object') (own as { current: HTMLElement | null }).current = el
    },
    onMouseEnter: (e: unknown) => {
      childProps.onMouseEnter?.(e)
      show()
    },
    onMouseLeave: (e: unknown) => {
      childProps.onMouseLeave?.(e)
      hide()
    },
    onMouseDown: (e: unknown) => {
      childProps.onMouseDown?.(e)
      hide()
    },
    onFocus: (e: unknown) => {
      childProps.onFocus?.(e)
      if ((e as { target: Element }).target.matches(':focus-visible')) show(true)
    },
    onBlur: (e: unknown) => {
      childProps.onBlur?.(e)
      hide()
    }
  })

  return (
    <>
      {trigger}
      {open &&
        createPortal(
          <div
            ref={tip}
            role="tooltip"
            data-closing={closing || undefined}
            className={cx('pointer-events-none fixed z-[100] rounded-[6px] border border-line2 bg-pop px-2 py-[5px] text-[12px] leading-[1.35] text-fg pop-in', nowrap || hint ? 'whitespace-nowrap' : 'max-w-[260px]', className)}
            style={{ left: pos?.x ?? -9999, top: pos?.y ?? -9999, ['--pop-from' as string]: side === 'top' ? '3px' : '-3px' }}
          >
            {label}
            {hint && <span data-tooltip-hint>{hint}</span>}
          </div>,
          document.body
        )}
    </>
  )
}
