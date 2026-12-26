/**
 * The sections layout's floating dock: a rounded pill a
 * little in from the window's left edge. New chat, Home, the areas the user pinned, "..." with every area
 * (pin or unpin each, drag to reorder: `settings.sidebar`, the same list as Edit sidebar menu),
 * then Usage, Settings and the user's avatar. Every area is one click away; ⌘3-5 work from here.
 */
import { WorkspaceAreasMenu } from './WorkspaceAreasMenu'
import { WorkspaceUsagePanel } from './WorkspaceUsagePanel'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { dockAvatar, type DockItemIcon, type DockView } from '@shared/dock-float'
import { Bot, Gauge, GripVertical, House, Inbox, LayoutGrid, MoreHorizontal, Pin, PinOff, Plus, Search, Settings } from 'lucide-react'
import { RiAppsFill, RiApps2Line, RiCollapseVerticalLine, RiHomeSmile2Fill, RiHomeSmile2Line, RiMoreLine, RiNavigationFill, RiNavigationLine, RiWindowLine } from '@remixicon/react'
import { DOTS_ENABLED, DOT_NAME } from '@shared/edition'
import type { NavItemId } from '@shared/settings'
import { useController } from '../../state/controller'
import { useTogether } from '../../features/together/api'
import { needsYouChats } from '../../state/store'
import { NAV_INFO, navLayout } from '../../features/nav'
import { useOpenPage } from '../../features/open'
import { useNavAction, useNavShortcuts } from '../sidebar/SidebarNav'
import { SidebarFooter } from '../sidebar/SidebarFooter'
import { DotFace } from '../ui/DotFace'
import { Menu } from '../ui/Menu'
import { Tooltip } from '../ui/Tooltip'
import { cx } from '../ui/cx'
import { useDesktopMode } from './mode'
import { UsagePanel, useRailArea } from './Rail'
import { NAVIGATE_EVENT } from '../../lib/keys'
import { workspaceLook } from '../../lib/workspace-look'
import { keyHint } from '../../lib/keys'

const ICON = { size: 17, strokeWidth: 1.5 } as const

export function Dock() {
  const { state } = useController()
  return workspaceLook(state.settings.appearance) ? <WorkspaceRail /> : <SectionsDock />
}

const RAIL_ICON = { size: 16 } as const
const RAIL_SPLIT_KEY = 'helm.rail.split'

/** The rail's two halves apart (the account pill at the window's foot) or joined: remembered on this Mac. */
function useRailSplit(): [boolean, (split: boolean) => void] {
  const [split, setSplit] = useState(() => {
    try { return localStorage.getItem(RAIL_SPLIT_KEY) === '1' } catch { return false }
  })
  return [split, (next) => {
    setSplit(next)
    try { localStorage.setItem(RAIL_SPLIT_KEY, next ? '1' : '0') } catch { /* private mode: this session only */ }
  }]
}

/**
 * Helm's workspace rail: a pill of areas (Home, Dots, Needs you, Extensions, the pinned
 * areas, "..." with every area to open or pin) and under it Usage and the account. A click on the
 * line between them parts the two: the account pill glides to the window's foot, a dotted guide
 * joins them, and its grip brings them back together.
 */
function WorkspaceRail() {
  const { state, ui, setUi, dispatch } = useController()
  useNavShortcuts()
  const openPage = useOpenPage()
  const act = useNavAction()
  const { mode, setMode, openHome } = useDesktopMode()
  const area = useRailArea()
  const pinned = state.settings.sidebar.rail.map((id) => NAV_INFO[id]).filter((item) => !!item)
  const moreRef = useRef<HTMLButtonElement | null>(null)
  const usageRef = useRef<HTMLButtonElement | null>(null)
  const [more, setMore] = useState(false)
  const [usage, setUsage] = useState(false)
  const [split, setSplit] = useRailSplit()
  // Set by the first join or split of this session: only then does the dividing line wait for the halves to meet.
  const [moved, setMoved] = useState(false)
  const unread = Object.values(state.chats).some((c) => c.needsYou && c.id !== state.selectedChatId) || needsYouChats(state).length > 0
  const settings = !!state.settingsPage
  const dots = DOTS_ENABLED && mode === 'dots'
  const onDots = dots && !settings && !ui.inbox && (area === 'home' || area === 'dots')
  const onStrip = area === 'skills' || pinned.some((item) => item.page === area)
  // What opened the page is lit: the task list's own Automations row belongs to home; an area that is
  // not on the strip came from All areas. What's new comes from the account menu and lights neither.
  const fromList = area === 'automations' && !onStrip && ui.sidebarOpen
  const home = ((area === 'home' && !dots) || fromList) && !settings && !ui.inbox
  const fromMore = !['home', 'whats-new', 'dots'].includes(area) && !fromList && !onStrip && !settings && !ui.inbox
  // The green circle sits under the chosen area; it glides there from the last one.
  const capsule = useRef<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    const glide = capsule.current?.querySelector<HTMLElement>('[data-rail-glide]')
    if (!glide) return
    const item = capsule.current!.querySelector<HTMLElement>('[aria-current="page"]')
    if (item) glide.style.transform = `translateY(${item.offsetTop}px)`
    glide.hidden = !item
  })
  const leave = () => { if (settings) dispatch({ type: 'settings/open', page: null }) }
  // The shortcuts that are true for this rail: ⌘1 / ⌘2 switch Code and Dots, ⌘3-5 open the third to fifth shown area.
  const shownAreas = navLayout(state.settings.sidebar).shown.filter((i) => i.kind !== 'soon')
  const areaHint = (id: NavItemId): string | undefined => {
    const n = shownAreas.findIndex((i) => i.id === id) + 1
    return n >= 3 && n <= 5 ? keyHint(`⌘${n}`) : undefined
  }
  return (
    <nav aria-label="Tinihero areas" data-dock data-workspace-rail className="relative h-full shrink-0">
      <div className="workspace-rail-sections" data-joined={!split} data-rail-moved={moved || undefined} data-rail-sections>
        <div className="workspace-rail-surface" data-rail-capsule ref={capsule}>
          <span aria-hidden className="workspace-rail-glide" data-rail-glide hidden />
          <RailItem label="Home" hint={DOTS_ENABLED ? keyHint('⌘1') : undefined} selected={home} onClick={() => { if (dots) setMode('code'); else openHome() }} data-dock-item="home" data-rail-item="home">
            {home ? <RiHomeSmile2Fill {...RAIL_ICON} /> : <RiHomeSmile2Line {...RAIL_ICON} />}
          </RailItem>
          {DOTS_ENABLED && (
            <RailItem label={DOT_NAME.Dots} hint={keyHint('⌘2')} selected={onDots} onClick={() => { leave(); setMode('dots') }} data-rail-item="dots">
              <DotFace {...RAIL_ICON} filled={onDots} />
            </RailItem>
          )}
          <RailItem label="Needs you" selected={ui.inbox && !settings} onClick={() => {
            leave()
            if (dots) setMode('code')
            setUi({ page: null, pageProject: null, inbox: true })
          }} data-rail-item="inbox">
            {ui.inbox && !settings ? <RiNavigationFill {...RAIL_ICON} /> : <RiNavigationLine {...RAIL_ICON} />}
            {unread && <span aria-label="Unread answers" data-rail-unread className="workspace-rail-dot" />}
          </RailItem>
          <RailItem label="Extensions" hint={areaHint('skills')} selected={area === 'skills' && !settings} onClick={() => openPage('skills')} data-dock-item="skills" data-rail-item="skills">
            {area === 'skills' && !settings ? <RiAppsFill {...RAIL_ICON} /> : <RiApps2Line {...RAIL_ICON} />}
          </RailItem>
          <span aria-hidden className="workspace-rail-sep" />
          {pinned.map((item) => (
            <RailItem
              key={item.id}
              label={item.label}
              hint={areaHint(item.id)}
              selected={!!item.page && area === item.page && !settings}
              disabled={item.kind === 'soon'}
              onClick={() => (item.page ? openPage(item.page) : act(item))}
              data-dock-item={item.id}
              data-rail-item={item.id}
            >
              <RailAreaIcon id={item.id} fallback={item.icon} />
            </RailItem>
          ))}
          <RailItem ref={moreRef} label="All areas" selected={fromMore} open={more} onClick={() => setMore((o) => !o)} aria-haspopup="menu" aria-expanded={more} data-dock-item="more" data-rail-item="more">
            <RiMoreLine {...RAIL_ICON} />
          </RailItem>
          <WorkspaceAreasMenu open={more} anchor={moreRef} onClose={() => setMore(false)} />
        </div>
        <div className="workspace-rail-connector" data-rail-connector>
          <span aria-hidden className="workspace-rail-neck" />
          <svg aria-hidden className="workspace-rail-guide" width="1">
            <line x1="0.5" x2="0.5" y1="0" y2="100%" stroke="currentColor" strokeWidth="1" strokeDasharray="3.5 6.59" strokeDashoffset="-1.75" />
          </svg>
          <button
            type="button"
            aria-label={split ? 'Join the two parts of the rail' : 'Move the account to the bottom'}
            aria-pressed={split}
            className="own-hover workspace-rail-grip no-drag"
            onClick={() => { setMoved(true); setSplit(!split) }}
            data-rail-grip
          >
            {split ? <RiCollapseVerticalLine size={12} aria-hidden /> : <span aria-hidden />}
          </button>
        </div>
        <div className="workspace-rail-surface" data-rail-account>
          <RailItem ref={usageRef} label="Usage" open={usage} onClick={() => setUsage((o) => !o)} aria-haspopup="dialog" aria-expanded={usage} data-rail-item="usage">
            <UsageRing />
          </RailItem>
          <div className="workspace-rail-account">
            <SidebarFooter variant="rail" workspace onUsage={() => setUsage(true)} />
          </div>
          <WorkspaceUsagePanel open={usage} onClose={() => setUsage(false)} anchor={usageRef} />
        </div>
      </div>
    </nav>
  )
}

/** The rail's own drawings for its areas (the open Remix set); other areas keep their own icon. */
function RailAreaIcon({ id, fallback: Fallback }: { id: NavItemId; fallback: React.ComponentType<{ size?: number | string; strokeWidth?: number | string }> }) {
  if (id === 'sites') return <RiWindowLine {...RAIL_ICON} />
  return <Fallback size={15} strokeWidth={1.6} />
}

/** Usage on the rail: an open ring, the same in every state. */
function UsageRing() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
      <circle cx="8" cy="8" r="6.25" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeDasharray="32.7 6.57" transform="rotate(120 8 8)" opacity="0.46" />
    </svg>
  )
}

const RailItem = ({ ref, label, hint, selected, open, children, ...rest }: {
  ref?: React.Ref<HTMLButtonElement>
  label: string
  /** Its shortcut, beside the name in the tip. */
  hint?: string | undefined
  selected?: boolean
  open?: boolean
  children: ReactNode
} & React.ButtonHTMLAttributes<HTMLButtonElement> & Record<`data-${string}`, unknown>) => (
  // The design's tip is there with the pointer (no wait) and fades away in under a tenth of a second.
  <Tooltip label={label} side="right" delay={0} outMs={90} className="workspace-rail-tip" {...(hint ? { hint } : {})}>
    <button
      ref={ref}
      type="button"
      aria-label={label}
      aria-current={selected ? 'page' : undefined}
      className={cx('workspace-rail-item no-drag disabled:opacity-40', open && 'is-open')}
      {...rest}
    >
      {children}
    </button>
  </Tooltip>
)

function SectionsDock() {
  const { state, ui, setUi, dispatch } = useController()
  useNavShortcuts()
  const openPage = useOpenPage()
  const act = useNavAction()
  const { mode, openHome } = useDesktopMode()
  const area = useRailArea()
  const workspace = workspaceLook(state.settings.appearance)
  const workspaceSidebar = workspace && mode === 'code' && area === 'home' && ui.sidebarOpen && !state.settingsPage
  const { shown } = navLayout(state.settings.sidebar)
  const moreRef = useRef<HTMLButtonElement | null>(null)
  const usageRef = useRef<HTMLButtonElement | null>(null)
  const accountRef = useRef<HTMLDivElement | null>(null)
  const [more, setMore] = useState(false)
  const [usage, setUsage] = useState(false)
  const unread = Object.values(state.chats).some((c) => c.needsYou && c.id !== state.selectedChatId) || needsYouChats(state).length > 0
  const home = area === 'home' && !state.settingsPage
  return (
    <nav aria-label="Tinihero areas" data-dock className="relative flex h-full w-[56px] shrink-0 flex-col items-center justify-center bg-frame">
      <div className="helm-dock flex flex-col items-center gap-[3px] rounded-[22px] px-[5px] py-[6px]">
        {!workspaceSidebar && <DockButton
          label="New chat"
          onClick={() => {
            setUi({ sidebarMode: 'all', query: '', inbox: false, page: null })
            dispatch({ type: 'task/new' })
          }}
          primary
          data-dock-item="new"
        >
          <Plus size={17} strokeWidth={1.9} />
        </DockButton>}
        <DockButton label="Home" selected={home && !ui.inbox} onClick={openHome} data-dock-item="home" data-rail-item="home">
          <House {...ICON} />
          {!workspace && unread && <span aria-label="Unread answers" data-rail-unread className="absolute top-[4px] right-[4px] size-[7px] rounded-full bg-unread" />}
        </DockButton>
        {workspace && (
          <DockButton label="Needs you" selected={ui.inbox && !state.settingsPage} onClick={() => {
            if (state.settingsPage) dispatch({ type: 'settings/open', page: null })
            setUi({ page: null, pageProject: null, inbox: true })
          }} data-rail-item="inbox">
            <Inbox {...ICON} />
            {unread && <span aria-label="Unread answers" data-rail-unread className="absolute top-[4px] right-[4px] size-[7px] rounded-full bg-unread" />}
          </DockButton>
        )}
        {workspace ? (
          <>
            <DockButton label="Extensions" selected={area === 'skills' && !state.settingsPage} onClick={() => openPage('skills')} data-dock-item="skills" data-rail-item="skills">
              <LayoutGrid {...ICON} />
            </DockButton>
            {!workspaceSidebar && <DockButton label="Search" onClick={() => setUi({ sidebarMode: 'search', query: '' })} data-dock-item="search">
              <Search {...ICON} />
            </DockButton>}
          </>
        ) : shown.map((item) => (
          <DockButton
            key={item.id}
            label={item.label}
            selected={!!item.page && area === item.page && !state.settingsPage}
            disabled={item.kind === 'soon'}
            onClick={() => (item.page ? openPage(item.page) : act(item))}
            data-dock-item={item.id}
            data-rail-item={item.id}
          >
            <item.icon {...ICON} />
          </DockButton>
        ))}
        {!workspace && <DockButton ref={moreRef} label="All areas" open={more} onClick={() => setMore((o) => !o)} aria-haspopup="menu" aria-expanded={more} data-dock-item="more" data-rail-item="more">
          <MoreHorizontal {...ICON} />
        </DockButton>}
        {!workspace && <AreasMenu open={more} anchor={moreRef} onClose={() => setMore(false)} />}
        <div aria-hidden className="workspace-rail-divider my-[3px] h-px w-[20px] bg-line2" />
        {!workspace && <DockButton ref={usageRef} label="Usage" open={usage} onClick={() => setUsage((o) => !o)} aria-haspopup="dialog" aria-expanded={usage} data-dock-item="usage" data-rail-usage>
          <Gauge {...ICON} />
        </DockButton>}
        {(usage || !workspace) && <UsagePanel open={usage} onClose={() => setUsage(false)} anchor={workspace ? accountRef : usageRef} side="right" />}
        <DockButton label="Settings" selected={!!state.settingsPage} onClick={() => dispatch({ type: 'settings/open', page: state.settingsPage ?? 'general' })} data-dock-item="settings" data-open-settings>
          <Settings {...ICON} />
        </DockButton>
        <div ref={accountRef} className="mt-[2px]">
          <SidebarFooter variant="rail" {...(workspace ? { onUsage: () => setUsage(true) } : {})} />
        </div>
      </div>
    </nav>
  )
}

/** Every area: click opens it, the pin puts it on the dock, the grip drags it into another place. */
function AreasMenu({ open, anchor, onClose, point }: { open: boolean; anchor: React.RefObject<HTMLElement | null>; onClose: () => void; point?: { x: number; y: number } | null }) {
  const { state, dispatch } = useController()
  const openPage = useOpenPage()
  const act = useNavAction()
  const sidebar = state.settings.sidebar
  // The workspace rail has its own pins; the other looks pin by showing an area in the sidebar.
  const railPins = workspaceLook(state.settings.appearance)
  const [dragging, setDragging] = useState<NavItemId | null>(null)
  const save = (patch: Partial<typeof sidebar>) => dispatch({ type: 'settings/set', settings: { ...state.settings, sidebar: { ...sidebar, ...patch } } })
  const moveTo = (over: NavItemId) => {
    if (!dragging || dragging === over) return
    const order = sidebar.order.filter((x) => x !== dragging)
    order.splice(sidebar.order.indexOf(over), 0, dragging)
    save({ order })
  }
  return (
    <Menu open={open} onClose={onClose} anchor={anchor} point={point ?? null} side="right" width={236} label="All areas" interactive>
      <div className="flex flex-col p-[2px]" data-areas-menu>
        {sidebar.order.map((id) => {
          const item = NAV_INFO[id]
          if (!item) return null
          const pinned = railPins ? sidebar.rail.includes(id) : !sidebar.hidden.includes(id)
          return (
            <div
              key={id}
              role="menuitem"
              tabIndex={-1}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = 'move'
                e.dataTransfer.setData('text/plain', id)
                setDragging(id)
              }}
              onDragOver={(e) => {
                if (!dragging) return
                e.preventDefault()
                moveTo(id)
              }}
              onDragEnd={() => setDragging(null)}
              onClick={() => {
                if (item.kind === 'soon') return
                onClose()
                if (item.page) openPage(item.page)
                else act(item)
              }}
              className={cx('sidebar-hover-row sidebar-hover-hold group flex h-[32px] cursor-default items-center gap-[7px] rounded-[7px] pr-[4px] pl-[2px] text-[13px] text-fg2 hover:text-fg', dragging === id && 'opacity-50')}
              data-area-row={id}
            >
              <GripVertical size={13} strokeWidth={1.5} className="shrink-0 cursor-grab text-fg5 group-hover:text-fg4" aria-hidden />
              <item.icon size={15} strokeWidth={1.5} className="shrink-0" />
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              <button
                type="button"
                aria-label={pinned ? `Unpin ${item.label}` : `Pin ${item.label}`}
                aria-pressed={pinned}
                onClick={(e) => {
                  e.stopPropagation()
                  if (railPins) save({ rail: pinned ? sidebar.rail.filter((r) => r !== id) : sidebar.order.filter((o) => o === id || sidebar.rail.includes(o)) })
                  else save({ hidden: pinned ? [...sidebar.hidden, id] : sidebar.hidden.filter((h) => h !== id) })
                }}
                className={cx('grid size-[24px] place-items-center rounded-[6px]', pinned ? 'text-fg' : 'text-fg5 hover:text-fg3')}
                data-area-pin={id}
              >
                {pinned ? <Pin size={13} strokeWidth={1.8} className="fill-current" /> : <PinOff size={13} strokeWidth={1.5} />}
              </button>
            </div>
          )
        })}
      </div>
    </Menu>
  )
}

const DockButton = ({ ref, label, selected, open, primary, children, ...rest }: {
  ref?: React.Ref<HTMLButtonElement>
  label: string
  /** The open area. */
  selected?: boolean
  /** Its menu or panel is open: a quiet tint. */
  open?: boolean
  primary?: boolean
  children: ReactNode
} & React.ButtonHTMLAttributes<HTMLButtonElement> & Record<`data-${string}`, unknown>) => (
  <Tooltip label={label} side="right">
    <button
      ref={ref}
      type="button"
      aria-label={label}
      aria-current={selected ? 'page' : undefined}
      className={cx(
        'no-drag sidebar-hover-row grid size-[34px] shrink-0 place-items-center rounded-full disabled:opacity-40',
        primary ? 'dock-primary' : selected ? 'text-fg' : open ? 'text-fg' : 'text-fg3 enabled:hover:text-fg'
      )}
      {...rest}
    >
      {children}
    </button>
  </Tooltip>
)

/**
 * The app window's side of the floating dock (src/main/dock-window.ts): publishes what the dock
 * shows (the same items as <Dock>) and does what was clicked there. Menus ("..." and Usage) open
 * here, at the window's left edge beside the button.
 */
export function FloatingDockBridge({ enabled }: { enabled: boolean }) {
  const { state, ui, setUi, dispatch } = useController()
  const openPage = useOpenPage()
  const act = useNavAction()
  const { openHome } = useDesktopMode()
  const area = useRailArea()
  const { shown } = navLayout(state.settings.sidebar)
  const anchor = useRef<HTMLSpanElement | null>(null)
  const [menu, setMenu] = useState<{ kind: 'more' | 'usage'; y: number } | null>(null)
  const unread = Object.values(state.chats).some((c) => c.needsYou && c.id !== state.selectedChatId) || needsYouChats(state).length > 0
  const home = area === 'home' && !state.settingsPage
  const a = state.settings.appearance
  const { meId } = useTogether()
  const view: DockView | null = enabled
    ? {
        theme: document.documentElement.dataset.theme === 'light' ? 'light' : 'dark',
        layout: a.layout,
        reduceMotion: a.reduceMotion,
        ...(a.layout === 'codex' ? { colorway: a.colorway } : {}),
        ...(document.documentElement.dataset.identity ? { identity: document.documentElement.dataset.identity } : {}),
        vars: Object.fromEntries([...document.documentElement.style].filter((k) => k.startsWith('--')).map((k) => [k, document.documentElement.style.getPropertyValue(k)])),
        items: [
          { id: 'new', label: 'New chat', icon: 'new', primary: true },
          { id: 'home', label: 'Home', icon: 'home', selected: home && !ui.inbox },
          ...shown.map((it) => ({ id: it.id, label: it.label, icon: it.id as DockItemIcon, selected: !!it.page && area === it.page && !state.settingsPage, disabled: it.kind === 'soon' })),
          { id: 'more', label: 'All areas', icon: 'more', open: menu?.kind === 'more' },
          { id: 'usage', label: 'Usage', icon: 'usage', open: menu?.kind === 'usage' },
          { id: 'settings', label: 'Settings', icon: 'settings', selected: !!state.settingsPage }
        ],
        unread,
        avatar: dockAvatar(state.settings.profile, meId)
      }
    : null
  const json = JSON.stringify(view)
  useEffect(() => {
    window.helmDock?.publish(view)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [json])
  useEffect(() => () => window.helmDock?.publish(null), [])
  useEffect(() => {
    if (!window.helmDock) return
    return window.helmDock.onRun(({ id, windowY }) => {
      // This comes from another BrowserWindow. The app never gets its pointer down.
      window.dispatchEvent(new Event(NAVIGATE_EVENT))
      if (id === 'new') {
        setUi({ sidebarMode: 'all', query: '', inbox: false, page: null })
        dispatch({ type: 'task/new' })
      } else if (id === 'home') openHome()
      else if (id === 'more' || id === 'usage') setMenu(menu?.kind === id ? null : { kind: id, y: windowY })
      else if (id === 'settings') dispatch({ type: 'settings/open', page: state.settingsPage ?? 'general' })
      else if (id === 'profile') dispatch({ type: 'settings/open', page: 'profile' })
      else {
        const item = shown.find((s) => s.id === id)
        if (item) item.page ? openPage(item.page) : act(item)
      }
    })
  }, [setUi, dispatch, openHome, openPage, act, shown, state.settingsPage, menu?.kind])
  if (!enabled) return null
  const point = menu ? { x: 6, y: Math.max(8, menu.y - 20) } : null
  return (
    <>
      <span ref={anchor} aria-hidden className="pointer-events-none fixed top-0 left-0 size-0" />
      <AreasMenu open={menu?.kind === 'more'} anchor={anchor} point={point} onClose={() => setMenu(null)} />
      <UsagePanel open={menu?.kind === 'usage'} onClose={() => setMenu(null)} anchor={anchor} point={point} side="right" />
    </>
  )
}

/** ⌘3-5 while the dock floats outside (the in-window <Dock> registers them otherwise; never both). */
export function DockShortcuts() {
  useNavShortcuts()
  return null
}
