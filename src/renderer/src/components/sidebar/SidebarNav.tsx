/**
 * The sidebar's bottom navigation: a hairline, then rows
 * (Automations, Sites, Knowledge, Skills by default) and "More", whose menu
 * holds the rest (Terminal, Repo map) and "Edit sidebar menu" (a small sheet
 * to pick which rows show and in what order; saved in settings.sidebar).
 * A page row opens its full page in the main area (features/registry.tsx);
 * ⌘1..⌘5 (Ctrl on Windows) open the first five rows.
 */
import { useEffect, useRef, useState, type DragEvent } from 'react'
import { createPortal } from 'react-dom'
import { GripVertical, MoreHorizontal, SquarePen, X } from 'lucide-react'
import { RAIL_DEFAULT, NAV_DEFAULT_HIDDEN, type NavItemId } from '@shared/settings'
import { useController } from '../../state/controller'
import { Menu, MenuItem, MenuSeparator } from '../ui/Menu'
import { cx } from '../ui/cx'
import { moveNavItem, navLayout, NAV_INFO, type NavInfo } from '../../features/nav'
import { TOGGLE_TERMINAL_EVENT } from '../../features/keys'
import { useOpenPage } from '../../features/open'
import { Switch } from '../settings/ui'
import { modHeld, shortcut } from '../../lib/keys'
import { isWin } from '../../lib/platform'

const ICON = { size: 16, strokeWidth: 1.5 } as const

/** Run what a nav item does: open its page (or close it when it is already open), toggle the terminal. */
export function useNavAction(): (item: NavInfo) => void {
  const openPage = useOpenPage()
  return (item: NavInfo) => {
    if (item.kind === 'terminal') {
      window.dispatchEvent(new CustomEvent(TOGGLE_TERMINAL_EVENT))
      return
    }
    if (item.kind === 'page' && item.page) openPage(item.page, { toggle: true })
  }
}

/** ⌘1..⌘5: the first five sidebar rows. */
export function useNavShortcuts(): void {
  const { state } = useController()
  const act = useNavAction()
  const ref = useRef({ act, sidebar: state.settings.sidebar, layout: state.settings.appearance.layout })
  ref.current = { act, sidebar: state.settings.sidebar, layout: state.settings.appearance.layout }
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (!modHeld(e) || e.altKey || e.shiftKey || (isWin() ? e.metaKey : e.ctrlKey)) return
      const n = Number(e.key)
      if (!Number.isInteger(n) || n < 1 || n > 5 || (ref.current.layout === 'codex' && n <= 2)) return
      const item = navLayout(ref.current.sidebar).shown.filter((i) => i.kind !== 'soon')[n - 1]
      if (!item) return
      e.preventDefault()
      ref.current.act(item)
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [])
}

export function SidebarNav() {
  const { state, ui } = useController()
  const { shown, more } = navLayout(state.settings.sidebar)
  const act = useNavAction()
  const [menu, setMenu] = useState(false)
  const [editing, setEditing] = useState(false)
  const moreRef = useRef<HTMLButtonElement | null>(null)
  let n = 0
  return (
    <nav aria-label="Tinihero pages" className="shrink-0 px-[9px] pb-[4px]" data-sidebar-nav>
      <div className="mx-[7px] mb-[6px] h-px bg-line" />
      {shown.map((item) => {
        const index = item.kind === 'soon' ? 0 : ++n
        return (
          <NavButton
            key={item.id}
            item={item}
            selected={!!item.page && ui.page === item.page && !state.settingsPage}
            {...(index > 0 && index <= 5 ? { keys: `⌘${index}` } : {})}
            onClick={() => act(item)}
          />
        )
      })}
      <button
        ref={moreRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={menu}
        onClick={() => setMenu((o) => !o)}
        data-nav-item="more"
        className={cx(
          'sidebar-hover-row sidebar-hover-press flex h-[30px] w-full items-center gap-[9px] rounded-[6px] pr-[10px] pl-[7px] text-left text-[13.5px] text-fg'
        )}
      >
        <span className="flex w-[16px] justify-center text-fg2">
          <MoreHorizontal {...ICON} />
        </span>
        <span className="flex-1 truncate">More</span>
      </button>
      <Menu open={menu} onClose={() => setMenu(false)} anchor={moreRef} side="right" width={214} label="More">
        {more.map((item) => (
          <MenuItem
            key={item.id}
            icon={<item.icon size={15} strokeWidth={1.5} />}
            label={item.label}
            disabled={item.kind === 'soon'}
            {...(item.kind === 'soon' ? { trailing: <span className="mt-[1px] text-[11.5px] text-fg4">Soon</span> } : {})}
            onSelect={() => {
              setMenu(false)
              act(item)
            }}
          />
        ))}
        {more.length > 0 && <MenuSeparator />}
        <MenuItem
          icon={<SquarePen size={15} strokeWidth={1.5} />}
          label="Edit sidebar menu"
          onSelect={() => {
            setMenu(false)
            setEditing(true)
          }}
        />
      </Menu>
      <EditSidebarSheet open={editing} onClose={() => setEditing(false)} />
    </nav>
  )
}

function NavButton({ item, selected, keys, onClick }: { item: NavInfo; selected: boolean; keys?: string; onClick: () => void }) {
  const soon = item.kind === 'soon'
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={soon}
      aria-current={selected ? 'page' : undefined}
      data-nav-item={item.id}
      title={soon ? `${item.label}: coming soon` : undefined}
      className={cx(
        'sidebar-hover-row sidebar-hover-press group flex h-[30px] w-full items-center gap-[9px] rounded-[6px] pr-[10px] pl-[7px] text-left text-[13.5px]',
        soon ? 'text-fg4' : selected ? 'bg-(--dock-selected) text-fg' : 'text-fg'
      )}
    >
      <span className={cx('flex w-[16px] justify-center', soon ? 'text-fg4' : 'text-fg2')}>
        <item.icon {...ICON} />
      </span>
      <span className="flex-1 truncate">{item.label}</span>
      {soon ? (
        <span className="text-[11.5px] text-fg4">Soon</span>
      ) : (
        keys && <span className="sidebar-hover-affordance text-[11.5px] text-fg4 opacity-0 group-hover:opacity-100">{shortcut(keys)}</span>
      )}
    </button>
  )
}

/**
 * "Edit sidebar menu": every nav item with a switch (on = in the sidebar, off =
 * in More) and a grip to drag it into a new order (Alt+↑/↓ moves the focused row).
 * Changes save at once.
 */
export function EditSidebarSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { state, dispatch } = useController()
  const sidebar = state.settings.sidebar
  const [dragging, setDragging] = useState<NavItemId | null>(null)
  const [shown, setShown] = useState(open)
  useEffect(() => {
    if (open) setShown(true)
    else {
      const t = setTimeout(() => setShown(false), 140)
      return () => clearTimeout(t)
    }
  }, [open])
  useEffect(() => {
    if (!open) return
    const on = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', on, true)
    return () => window.removeEventListener('keydown', on, true)
  }, [open, onClose])
  if (!shown) return null

  const save = (patch: Partial<typeof sidebar>) => dispatch({ type: 'settings/set', settings: { ...state.settings, sidebar: { ...sidebar, ...patch } } })
  const setVisible = (id: NavItemId, visible: boolean) =>
    save({ hidden: visible ? sidebar.hidden.filter((h) => h !== id) : [...sidebar.hidden.filter((h) => h !== id), id] })
  const onDragOver = (e: DragEvent, over: NavItemId) => {
    if (!dragging || dragging === over) return
    e.preventDefault()
    const from = sidebar.order.indexOf(dragging)
    const to = sidebar.order.indexOf(over)
    const order = sidebar.order.filter((x) => x !== dragging)
    order.splice(to, 0, dragging)
    if (from !== to) save({ order })
  }
  const reset = () => dispatch({ type: 'settings/set', settings: { ...state.settings, sidebar: { order: [], hidden: [...NAV_DEFAULT_HIDDEN], rail: [...RAIL_DEFAULT] } } })

  return createPortal(
    <div className="fixed inset-0 z-[85] flex items-center justify-center" data-state={open ? 'open' : 'closed'}>
      <div className={cx('absolute inset-0 bg-shade/40', open ? 'fade-in' : 'ux-fade-out')} onMouseDown={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Edit sidebar menu"
        data-edit-sidebar
        className={cx('relative w-[380px] rounded-[14px] border border-line3 bg-pop p-[6px]', open ? 'ux-sheet-in' : 'ux-sheet-out')}
      >
        <div className="flex items-center justify-between py-[8px] pr-[4px] pl-[12px]">
          <div>
            <h2 className="text-[14.5px] leading-[20px] font-medium text-fg">Edit sidebar menu</h2>
            <p className="mt-[2px] text-[12.5px] leading-[18px] text-fg3">Pick what shows in the sidebar. The rest stay in More.</p>
          </div>
          <button type="button" aria-label="Close" onClick={onClose} className="self-start rounded-[6px] p-[5px] text-fg3 hover:text-fg">
            <X size={15} strokeWidth={1.6} />
          </button>
        </div>
        <ul className="mt-[2px] flex flex-col" aria-label="Sidebar items">
          {sidebar.order.map((id) => {
            const item = NAV_INFO[id]
            const visible = !sidebar.hidden.includes(id)
            return (
              <li
                key={id}
                draggable
                tabIndex={0}
                data-edit-item={id}
                onDragStart={(e) => {
                  setDragging(id)
                  e.dataTransfer.effectAllowed = 'move'
                }}
                onDragEnd={() => setDragging(null)}
                onDragOver={(e) => onDragOver(e, id)}
                onKeyDown={(e) => {
                  if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
                  e.preventDefault()
                  save({ order: moveNavItem(sidebar.order, id, e.key === 'ArrowUp' ? -1 : 1) })
                  const el = e.currentTarget
                  requestAnimationFrame(() => (el.parentElement?.querySelector(`[data-edit-item="${id}"]`) as HTMLElement | null)?.focus())
                }}
                className={cx(
                  'sidebar-hover-row sidebar-hover-hold sidebar-hover-focus group flex h-[40px] cursor-grab items-center gap-[10px] rounded-[8px] pr-[10px] pl-[6px] outline-none active:cursor-grabbing',
                  dragging === id && 'bg-ink/[0.08] opacity-80'
                )}
              >
                <GripVertical size={14} strokeWidth={1.5} className="shrink-0 text-fg4 group-hover:text-fg3" />
                <span className={cx('grid h-[26px] w-[26px] shrink-0 place-items-center rounded-[7px] border border-line2 bg-app', visible ? 'text-fg2' : 'text-fg4')}>
                  <item.icon size={14} strokeWidth={1.5} />
                </span>
                <span className={cx('flex-1 truncate text-[13.5px]', visible ? 'text-fg' : 'text-fg3')}>{item.label}</span>
                {item.kind === 'soon' && <span className="text-[11.5px] text-fg4">Soon</span>}
                <Switch label={`Show ${item.label} in the sidebar`} checked={visible} onChange={(v) => setVisible(id, v)} />
              </li>
            )
          })}
        </ul>
        <div className="mt-[4px] flex items-center justify-between border-t border-line px-[12px] pt-[9px] pb-[5px]">
          <span className="text-[12px] text-fg4">Drag to reorder · {shortcut('⌥')}↑↓ moves the focused row</span>
          <button type="button" onClick={reset} className="rounded-[6px] px-[8px] py-[4px] text-[12.5px] text-fg3 hover:text-fg">
            Reset
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
