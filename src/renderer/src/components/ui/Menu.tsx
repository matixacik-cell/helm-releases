/**
 * Popover menu (dropdowns for brain, access, "+", "...", settings, the gear).
 * Keyboard: arrows move, Enter picks, → opens a submenu, ← / Escape closes it,
 * Escape closes and returns focus. Closes on outside click. Rendered in a
 * portal, positioned from its anchor.
 *
 * The menu grows from its trigger, and can reverse smoothly if reopened while closing.
 */
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronRight } from 'lucide-react'
import { cx } from './cx'
import { keyCaps } from '../../lib/keys'
import { PopoverParent, usePopoverDismiss } from '../../lib/popover'

interface MenuProps {
  open: boolean
  onClose: () => void
  anchor: RefObject<HTMLElement | null>
  /** Use the actual toggle for dismissal and focus when positioning from another element. */
  trigger?: RefObject<HTMLElement | null>
  /** Open at this window point instead of under the anchor (right-click menus). */
  point?: { x: number; y: number } | null
  /** 'right' = a submenu beside its item. */
  side?: 'top' | 'bottom' | 'right'
  /** `center`: centred on its trigger. */
  align?: 'start' | 'end' | 'center'
  /** Preferred minimum width, in pixels. */
  width?: number
  height?: number
  className?: string
  label: string
  interactive?: boolean
  /** Exactly `width` wide, whatever is inside. */
  exact?: boolean
  /** Once open it stays on the side it opened on, so a menu whose rows come and go (a search) never jumps across its button. */
  keepSide?: boolean
  /** Pixels between the menu and its anchor (the workspace look; others keep 6). */
  gap?: number
  /** 'soft': the Dots menus (their own sizes and colours, no open or close motion). Submenus follow. */
  look?: 'soft'
  children: ReactNode
}

const MenuLook = createContext<'soft' | undefined>(undefined)
const EDGE_PADDING = 8
const CONTENT_WIDTH_CAP = 400

/**
 * Which side of its anchor a menu opens on and how tall it may be: the asked side when the menu
 * fits there, else the side with more room; `maxHeight` = that side's room (gap 6 + margin 8).
 */
export function placeVertical(anchor: { top: number; bottom: number }, viewportH: number, menuH: number, side: 'top' | 'bottom'): { side: 'top' | 'bottom'; maxHeight: number } {
  const above = Math.max(0, anchor.top - 6 - 8)
  const below = Math.max(0, viewportH - anchor.bottom - 6 - 8)
  const room = side === 'top' ? above : below
  const other = side === 'top' ? below : above
  const pick = menuH <= room || room >= other ? side : side === 'top' ? 'bottom' : 'top'
  return { side: pick, maxHeight: Math.floor(pick === side ? room : other) }
}

/** How long the closing fade keeps a menu on screen. The workspace look's menus go at once, as the design's do. */
const CLOSE_MS = 100

const inWorkspaceLook = () => document.documentElement.hasAttribute('data-workspace-look')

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
  return open || (shown && !inWorkspaceLook())
}

export function Menu({ open, onClose, anchor, trigger = anchor, point, side = 'bottom', align = 'start', width = 0, height, className, label, interactive = false, gap: gapProp, exact = false, keepSide = false, look: lookProp, children }: MenuProps) {
  const inherited = useContext(MenuLook)
  const look = lookProp ?? inherited
  const ref = useRef<HTMLDivElement | null>(null)
  const [style, setStyle] = useState<React.CSSProperties>({ left: -9999, top: -9999 })
  const mounted = useClosing(open)
  const openedOn = useRef<'top' | 'bottom' | null>(null)

  useLayoutEffect(() => {
    if (!open) return
    openedOn.current = null
    const place = () => {
      const pad = EDGE_PADDING
      const workspace = inWorkspaceLook()
      const gap = workspace ? (gapProp ?? 4) : 6
      const beside = workspace ? (gapProp ?? 0) : 4
      const menuWidth = ref.current?.offsetWidth ?? width
      const rightmost = window.innerWidth - menuWidth - pad
      const clampLeft = (left: number) => Math.max(pad, Math.min(left, rightmost))
      const h = height ?? ref.current?.offsetHeight ?? 0
      if (point) {
        setStyle({
          left: clampLeft(point.x),
          top: Math.max(pad, Math.min(point.y, window.innerHeight - h - pad)),
          transformOrigin: 'top left'
        })
        return
      }
      const a = anchor.current?.getBoundingClientRect()
      if (!a) return
      if (side === 'right') {
        const fits = a.right + beside <= rightmost
        const x = clampLeft(fits ? a.right + beside : a.left - menuWidth - beside)
        const y = Math.max(pad, Math.min(align === 'center' ? a.top + (a.height - h) / 2 : a.top - 5, window.innerHeight - h - pad))
        setStyle({ left: x, top: y, transformOrigin: fits ? 'top left' : 'top right' })
        return
      }
      const left = align === 'start' ? a.left : align === 'center' ? Math.round(a.left + (a.width - menuWidth) / 2) : a.right - menuWidth
      const x = clampLeft(left)
      const hx = align === 'start' ? 'left' : align === 'center' ? 'center' : 'right'
      // Never past the window's edge: the side with room (flip when the other has more), capped
      // at that room; a long menu scrolls inside.
      const v = placeVertical({ top: a.top, bottom: a.bottom }, window.innerHeight, openedOn.current ? 0 : h, openedOn.current ?? side)
      if (keepSide && h > 0) openedOn.current = v.side
      setStyle(
        v.side === 'top'
          ? { left: x, bottom: window.innerHeight - a.top + gap, maxHeight: v.maxHeight, transformOrigin: `bottom ${hx}` }
          : { left: x, top: a.bottom + gap, maxHeight: v.maxHeight, transformOrigin: `top ${hx}` }
      )
    }
    place()
    // Once drawn, its real height keeps a right-click menu or submenu inside the window.
    const raf = requestAnimationFrame(place)
    window.addEventListener('resize', place)
    // Items that arrive after it opened must not push it past the window's edge.
    const grew = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place)
    if (ref.current) grew?.observe(ref.current)
    if (!point && anchor.current) grew?.observe(anchor.current)
    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('resize', place)
      grew?.disconnect()
    }
  }, [open, anchor, point, side, align, width, height, gapProp, keepSide])

  // Only when it opens: a re-render while open (a switch flipped inside it) must not pull focus back to the first item.
  useEffect(() => {
    if (!open || (side === 'right' && !interactive)) return
    // The right-click menu opens with no row lit: the menu holds the keys until the user moves.
    if (interactive || (look === 'soft' && point)) {
      ;(ref.current?.querySelector<HTMLElement>('[data-autofocus]') ?? ref.current)?.focus({ preventScroll: true })
      return
    }
    // A menu with a search field starts there, so typing filters at once.
    ;(ref.current?.querySelector<HTMLElement>('[data-autofocus]') ??
      ref.current?.querySelector<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"], [inert] *)'))?.focus({ preventScroll: true })
  }, [open, side, interactive])

  usePopoverDismiss(open, ref, trigger, onClose, !point)

  if (!mounted) return null

  const onKeyDown = (e: React.KeyboardEvent) => {
    // A submenu's keys stay in the submenu (React bubbles portal events to the parent menu).
    e.stopPropagation()
    if (interactive) {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
        trigger.current?.focus()
      }
      return
    }
    const items = [...(ref.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"], [inert] *)') ?? [])]
    const i = items.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const next = e.key === 'ArrowDown' ? (i + 1) % items.length : i < 0 ? items.length - 1 : (i - 1 + items.length) % items.length
      items[next]?.focus()
    } else if (e.key === 'Escape' || (e.key === 'ArrowLeft' && side === 'right')) {
      e.preventDefault()
      onClose()
      trigger.current?.focus()
    } else if (e.key === 'Tab') {
      onClose()
    }
  }

  return createPortal(
    <div
      ref={ref}
      role={interactive ? "dialog" : "menu"}
      tabIndex={interactive || look === 'soft' ? -1 : undefined}
      aria-label={label}
      onKeyDown={onKeyDown}
      data-state={open ? 'open' : 'closed'}
      data-menu
      data-popover
      data-look={look}
      inert={!open}
      className={cx('fixed z-[90] flex flex-col overflow-x-hidden overflow-y-auto overscroll-contain rounded-[10px] border border-line3 bg-pop p-[4px] [overflow-wrap:anywhere]', (interactive || look === 'soft') && 'outline-none', 'menu-motion', className)}
      style={{
        ...style,
        width: 'max-content',
        minWidth: `min(${width}px, calc(100vw - ${EDGE_PADDING * 2}px))`,
        maxWidth: `min(${exact ? width : Math.max(width, CONTENT_WIDTH_CAP)}px, calc(100vw - ${EDGE_PADDING * 2}px))`,
        height,
        ['--pop-from' as string]: side === 'bottom' ? '-4px' : '4px'
      }}
    >
      <PopoverParent.Provider value={ref}><MenuLook.Provider value={look}>{children}</MenuLook.Provider></PopoverParent.Provider>
    </div>,
    document.body
  )
}

interface ItemProps {
  className?: string
  icon?: ReactNode
  label: ReactNode
  hint?: ReactNode
  /** Right side: a check when this option is the current one. */
  selected?: boolean
  expanded?: boolean
  danger?: boolean
  disabled?: boolean
  trailing?: ReactNode
  /** The hint on the same line, after the label (Codex's "+" menu: "Goal  Set a goal to keep pursuing"). */
  hintInline?: boolean
  onSelect?: () => void
}

const ITEM =
  'sidebar-hover-row sidebar-hover-focus flex items-start gap-[9px] rounded-[6px] px-[9px] py-[6px] outline-none'

export function MenuItem({ className, icon, label, hint, selected, expanded, danger, disabled, trailing, hintInline, onSelect }: ItemProps) {
  const isRadio = selected !== undefined
  return (
    <div
      role={isRadio ? 'menuitemradio' : 'menuitem'}
      aria-checked={isRadio ? selected : undefined}
      aria-expanded={expanded}
      aria-disabled={disabled || undefined}
      tabIndex={-1}
      data-menu-item
      onClick={() => !disabled && onSelect?.()}
      onKeyDown={(e) => {
        if ((e.key === 'Enter' || e.key === ' ') && !disabled) {
          e.preventDefault()
          onSelect?.()
        }
      }}
      onMouseMove={(e) => {
        if (!disabled && document.activeElement !== e.currentTarget) e.currentTarget.focus({ preventScroll: true })
      }}
      className={cx(ITEM, disabled ? 'opacity-45' : '', danger ? 'text-red' : 'text-fg', className)}
    >
      {icon && <span data-menu-icon className={cx('mt-[1px] flex h-[16px] w-[16px] shrink-0 items-center justify-center', danger ? 'text-red' : 'text-fg2')}>{icon}</span>}
      <span className={cx('min-w-0 flex-1', hintInline && 'flex items-baseline gap-[8px]')}>
        <span data-menu-label className={cx('block truncate text-[13px] leading-[19px]', hintInline && 'min-w-0')}>{label}</span>
        {hint && <span data-menu-hint className={cx('block text-[12px] leading-[16px] [contain:inline-size]', hintInline ? 'min-w-0 flex-1 truncate' : 'mt-[1px]', danger ? 'text-red/80' : 'text-fg3')}>{hint}</span>}
      </span>
      {trailing}
      {isRadio && (
        <Check size={14} strokeWidth={1.5} className={cx('mt-[2px] shrink-0 text-fg transition-opacity duration-100', selected ? 'opacity-100' : 'opacity-0')} />
      )}
    </div>
  )
}

/**
 * An item that opens a submenu to its right (the gear menu's "Appearance >"): on
 * hover, Enter or →. Leaving it for another item closes the submenu.
 */
export function MenuSub({ icon, label, width = 220, className, children }: { icon?: ReactNode; label: string; width?: number; className?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const item = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!open) return
    const onFocus = (e: FocusEvent) => {
      const t = e.target as Element | null
      if (!t || t === item.current) return
      if (t.closest?.('[data-submenu-of]')?.getAttribute('data-submenu-of') === label) return
      setOpen(false)
    }
    document.addEventListener('focusin', onFocus)
    return () => document.removeEventListener('focusin', onFocus)
  }, [open, label])
  const openAndFocus = () => {
    setOpen(true)
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(`[data-submenu-of="${label}"] [role^="menuitem"]:not([aria-disabled="true"])`)?.focus({ preventScroll: true })
    )
  }
  return (
    <>
      <div
        ref={item}
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={open}
        tabIndex={-1}
        onClick={() => setOpen(true)}
        onMouseEnter={() => { setOpen(true) }}
        onMouseMove={(e) => {
          if (document.activeElement !== e.currentTarget && !open) e.currentTarget.focus({ preventScroll: true })
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowRight') {
            e.preventDefault()
            e.stopPropagation()
            openAndFocus()
          }
        }}
        data-menu-item
        className={cx(ITEM, 'text-fg')}
      >
        {icon && <span data-menu-icon className="mt-[1px] flex h-[16px] w-[16px] shrink-0 items-center justify-center text-fg2">{icon}</span>}
        <span data-menu-label className="min-w-0 flex-1 truncate text-[13px] leading-[19px]">{label}</span>
        <ChevronRight size={14} strokeWidth={1.5} className="mt-[2px] shrink-0 text-fg3" data-menu-chevron />
      </div>
      <SubmenuPortal open={open} anchor={item} width={width} className={className} label={label} onClose={() => setOpen(false)}>
        {children}
      </SubmenuPortal>
    </>
  )
}

function SubmenuPortal(props: { open: boolean; anchor: RefObject<HTMLElement | null>; width: number; className: string | undefined; label: string; onClose: () => void; children: ReactNode }) {
  return (
    <Menu open={props.open} onClose={props.onClose} anchor={props.anchor} side="right" width={props.width} className={props.className} label={props.label}>
      <div data-submenu-of={props.label} className="contents">
        {props.children}
      </div>
    </Menu>
  )
}

export function MenuSeparator() {
  return <div role="separator" data-menu-sep className="mx-[6px] my-[5px] h-px bg-line" />
}

export function MenuLabel({ children, icon }: { children: ReactNode; icon?: ReactNode }) {
  return (
    <div data-menu-heading className={cx('px-[9px] pt-[6px] pb-[4px] text-[12px] text-fg4', icon ? 'flex items-center gap-[6px]' : '')}>
      {icon}
      {children}
    </div>
  )
}

/** A keyboard hint on the right of a menu item ("⌘ ,"). */
export function MenuKeys({ keys }: { keys: string[] }) {
  return (
    <span className="ml-[8px] flex shrink-0 items-center gap-[3px]">
      {keyCaps(keys).map((k) => (
        <kbd key={k} data-menu-kbd className="grid h-[19px] min-w-[19px] place-items-center rounded-[4px] bg-ink/[0.07] px-[4px] font-sans text-[11px] text-fg3">
          {k}
        </kbd>
      ))}
    </span>
  )
}
