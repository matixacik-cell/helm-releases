/**
 * The workspace rail's "..." list: every area with a grip and a pin. The first three always stay on the
 * rail, so their grip and pin are marks; the areas under the dashed line move by dragging and pin with a click.
 * Six rows show, the rest scroll.
 */
import { useState, type ComponentType, type ReactNode, type RefObject } from 'react'
import { RiApps2Line, RiArchiveLine, RiBookmarkLine, RiBookOpenLine, RiCalendarScheduleLine, RiDraggable, RiMindMap, RiNavigationLine, RiPushpinFill, RiPushpinLine, RiTeamLine, RiTerminalBoxLine, RiWindowLine } from '@remixicon/react'
import { NAV_ITEMS, type NavItemId } from '@shared/settings'
import { useOpenPage } from '../../features/open'
import { useNavAction } from '../sidebar/SidebarNav'
import { NAV_INFO } from '../../features/nav'
import { DOTS_ENABLED, DOT_NAME } from '@shared/edition'
import { useController } from '../../state/controller'
import { useDesktopMode } from './mode'
import { cx } from '../ui/cx'
import { DotFace } from '../ui/DotFace'
import { Menu } from '../ui/Menu'

/** The list's order until the user drags one: the areas that make things first. */
const FIRST_ORDER: readonly NavItemId[] = ['sites', 'knowledge', 'memory', 'wiki', 'automations', 'together', 'terminal', 'archive']

const ICONS: Partial<Record<NavItemId, ComponentType<{ size?: number | string }>>> = {
  sites: RiWindowLine,
  knowledge: RiBookOpenLine,
  memory: RiBookmarkLine,
  wiki: RiMindMap,
  automations: RiCalendarScheduleLine,
  together: RiTeamLine,
  terminal: RiTerminalBoxLine,
  archive: RiArchiveLine
}

export function WorkspaceAreasMenu({ open, anchor, onClose }: { open: boolean; anchor: RefObject<HTMLElement | null>; onClose: () => void }) {
  const { state, dispatch, setUi } = useController()
  const { mode, setMode } = useDesktopMode()
  const openPage = useOpenPage()
  const act = useNavAction()
  const sidebar = state.settings.sidebar
  const [dragging, setDragging] = useState<NavItemId | null>(null)
  const untouched = sidebar.order.every((id, i) => id === NAV_ITEMS[i])
  const order = (untouched ? FIRST_ORDER : sidebar.order).filter((id) => id !== 'skills' && NAV_INFO[id])
  const save = (patch: Partial<typeof sidebar>) => dispatch({ type: 'settings/set', settings: { ...state.settings, sidebar: { ...sidebar, ...patch } } })
  const moveTo = (over: NavItemId) => {
    if (!dragging || dragging === over) return
    const next = order.filter((x) => x !== dragging)
    next.splice(order.indexOf(over), 0, dragging)
    save({ order: [...next, 'skills'] })
  }
  const leave = () => { onClose(); if (state.settingsPage) dispatch({ type: 'settings/open', page: null }) }
  return (
    <Menu open={open} onClose={onClose} anchor={anchor} side="right" align="center" gap={8} width={200} exact label="All areas" interactive className="ws-areas-menu">
      <div data-areas-menu className="ws-areas-list">
        {DOTS_ENABLED && <AreaRow id="dots" icon={<DotFace size={14} />} label={DOT_NAME.Dots} onOpen={() => { leave(); setMode('dots') }} />}
        <AreaRow id="inbox" icon={<RiNavigationLine size={14} />} label="Needs you" onOpen={() => { leave(); if (mode === 'dots') setMode('code'); setUi({ page: null, pageProject: null, inbox: true }) }} />
        <AreaRow id="skills" icon={<RiApps2Line size={14} />} label="Extensions" onOpen={() => { onClose(); openPage('skills') }} />
        <div role="separator" className="ws-areas-sep" />
        {order.map((id) => {
          const item = NAV_INFO[id]
          const Icon = ICONS[id] ?? item.icon
          const pinned = sidebar.rail.includes(id)
          return (
            <AreaRow
              key={id}
              id={id}
              icon={<Icon size={14} />}
              label={id === 'knowledge' ? 'Knowledge base' : item.label}
              onOpen={() => { if (item.kind === 'soon') return; onClose(); if (item.page) openPage(item.page); else act(item) }}
              pinned={pinned}
              onPin={() => save({ rail: pinned ? sidebar.rail.filter((r) => r !== id) : order.filter((o) => o === id || sidebar.rail.includes(o)) })}
              dragged={dragging === id}
              drag={{ start: () => setDragging(id), over: () => moveTo(id), end: () => setDragging(null), active: !!dragging }}
            />
          )
        })}
      </div>
    </Menu>
  )
}

function AreaRow({ id, icon, label, onOpen, pinned = true, onPin, drag, dragged }: {
  id: string
  icon: ReactNode
  label: string
  onOpen: () => void
  pinned?: boolean
  /** Without it the area always stays on the rail. */
  onPin?: () => void
  drag?: { start: () => void; over: () => void; end: () => void; active: boolean }
  dragged?: boolean
}) {
  const pin = pinned ? <RiPushpinFill size={14} /> : <RiPushpinLine size={14} />
  return (
    <div
      role="menuitem"
      tabIndex={-1}
      draggable={!!drag}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move'
        e.dataTransfer.setData('text/plain', id)
        drag?.start()
      }}
      onDragOver={(e) => {
        if (!drag?.active) return
        e.preventDefault()
        drag.over()
      }}
      onDragEnd={drag?.end}
      onClick={onOpen}
      className={cx('sidebar-hover-row sidebar-hover-hold ws-areas-row', dragged && 'is-dragged')}
      data-area-row={id}
    >
      <span className="ws-areas-grip" data-fixed={!drag || undefined} aria-hidden><RiDraggable size={14} /></span>
      <span className="ws-areas-name">
        <span className="ws-areas-icon">{icon}</span>
        <span className="min-w-0 truncate">{label}</span>
      </span>
      {onPin ? (
        <button type="button" aria-label={pinned ? `Unpin ${label}` : `Pin ${label}`} aria-pressed={pinned} className="ws-areas-pin" onClick={(e) => { e.stopPropagation(); onPin() }} data-area-pin={id}>{pin}</button>
      ) : (
        <span className="ws-areas-pin" title="Always on the rail">{pin}</span>
      )}
    </div>
  )
}
