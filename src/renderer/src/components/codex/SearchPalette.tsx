/**
 * The Codex layout's search: a palette over the
 * sidebar instead of a field inside it. One box, "Quick actions", "Chats" and "Projects", and
 * Codex's tabs at the bottom to show one kind only. Arrow keys move, Enter opens, Esc closes.
 * Opened by the sidebar's search icon and ⌘K (both set `ui.sidebarMode = 'search'`).
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Bell, FolderOpen, MessageCircle, Settings, SquarePen } from 'lucide-react'
import { DOTS_ENABLED } from '@shared/edition'
import { useController } from '../../state/controller'
import { isArchived, isDotChat, needsYouChats } from '../../state/store'
import { WorkspaceGlyph } from '../WorkspaceIcon'
import { shortcut } from '../../lib/keys'
import { cx } from '../ui/cx'
import { useCodexWidths } from './widths'
import { FEATURE_INFO, NAV_INFO } from '../../features/nav'
import { useOpenPage } from '../../features/open'
import { useNavAction } from '../sidebar/SidebarNav'
import { workspaceLook } from '../../lib/workspace-look'

type Tab = 'all' | 'actions' | 'chats' | 'projects'
const TABS: { id: Tab; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'actions', label: 'Actions' },
  { id: 'chats', label: 'Chats' },
  { id: 'projects', label: 'Projects' }
]

interface Row {
  key: string
  group: 'Quick actions' | 'Tinihero areas' | 'Chats' | 'Projects'
  icon: ReactNode
  label: string
  right?: ReactNode
  run: () => void
}

/** Left edge over the sidebar (its palette starts 75pt into the sidebar). */
const INTO_SIDEBAR = 75
const TOP = 142
const MAX_W = 766

export function SearchPalette() {
  const ctl = useController()
  const { state, ui, setUi, dispatch } = ctl
  const workspace = workspaceLook(state.settings.appearance)
  const openPage = useOpenPage()
  const runNav = useNavAction()
  const open = ui.sidebarMode === 'search'
  const [tab, setTab] = useState<Tab>('all')
  const [active, setActive] = useState(0)
  const [pointerSelection, setPointerSelection] = useState(false)
  const input = useRef<HTMLInputElement | null>(null)
  const list = useRef<HTMLDivElement | null>(null)
  const q = ui.query.trim().toLowerCase()
  const { rail } = useCodexWidths()

  useEffect(() => {
    if (!open) return
    setTab('all')
    setActive(0)
    requestAnimationFrame(() => input.current?.focus())
  }, [open])
  useEffect(() => {
    setActive(0)
    setPointerSelection(false)
  }, [open, q, tab])

  const close = () => setUi({ sidebarMode: 'all', query: '' })
  const go = (fn: () => void) => () => {
    close()
    fn()
  }

  const rows = useMemo<Row[]>(() => {
    if (!open) return []
    const waiting = needsYouChats(state).length
    const actions: Row[] = ([
      { key: 'a:new', group: 'Quick actions', icon: <SquarePen size={17} strokeWidth={1.5} />, label: 'New chat', right: <Keys k="⌘N" />, run: go(() => {
        setUi({ page: null, pageProject: null, inbox: false })
        dispatch({ type: 'task/new' })
      }) },
      { key: 'a:folder', group: 'Quick actions', icon: <FolderOpen size={17} strokeWidth={1.5} />, label: 'Open folder', right: <Keys k="⌘O" />, run: go(() => void ctl.chooseFolder()) },
      {
        key: 'a:needs',
        group: 'Quick actions',
        icon: <Bell size={17} strokeWidth={1.5} />,
        label: 'Needs you',
        right: waiting ? <span className="text-[13px] text-fg4">{waiting}</span> : undefined,
        run: go(() => {
          if (state.settingsPage) dispatch({ type: 'settings/open', page: null })
          setUi({ inbox: true, page: null, pageProject: null })
        })
      },
      { key: 'a:settings', group: 'Quick actions', icon: <Settings size={17} strokeWidth={1.5} />, label: 'Settings', right: <Keys k="⌘," />, run: go(() => dispatch({ type: 'settings/open', page: state.settingsPage ?? 'general' })) }
    ] as Row[]).filter((r) => !q || r.label.toLowerCase().includes(q))
    const areas: Row[] = workspace && (q || tab === 'actions')
      ? Object.values(NAV_INFO).filter((item) => item.kind !== 'soon').map((item) => ({
          key: `a:${item.id}`,
          group: 'Tinihero areas',
          icon: <item.icon size={17} strokeWidth={1.5} />,
          label: item.label,
          run: go(() => item.page ? openPage(item.page) : runNav(item))
        }))
      : []
    if (workspace && DOTS_ENABLED && (q || tab === 'actions')) {
      const { icon: Icon, title } = FEATURE_INFO.dots
      areas.push({ key: 'a:dots', group: 'Tinihero areas', icon: <Icon size={17} strokeWidth={1.5} />, label: title, run: go(() => openPage('dots')) })
    }
    const matchingAreas = areas.filter((r) => r.label.toLowerCase().includes(q) || (r.key === 'a:dots' && /^dots?$/.test(q))) // Heroes were called Dots
    const chats: Row[] = Object.values(state.chats)
      .filter((c) => !isArchived(c) && !isDotChat(c))
      .filter((c) => !q || c.title.toLowerCase().includes(q))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, q ? 30 : 5)
      .map((c) => ({
        key: `c:${c.id}`,
        group: 'Chats' as const,
        icon: c.needsYou ? <span data-unread-dot className="mx-[4.5px] h-[8px] w-[8px] rounded-full bg-unread" /> : <MessageCircle size={17} strokeWidth={1.5} />,
        label: c.title,
        right: c.projectId ? <span className="max-w-[160px] truncate text-[13px] text-fg4">{state.projects.find((p) => p.id === c.projectId)?.name}</span> : undefined,
        run: go(() => ctl.openChat(c.id))
      }))
    const projects: Row[] = state.projects
      .filter((p) => !q || p.name.toLowerCase().includes(q))
      .slice(0, q ? 20 : 3)
      .map((p) => ({
        key: `p:${p.id}`,
        group: 'Projects' as const,
        icon: <WorkspaceGlyph project={p} />,
        label: p.name,
        right: <span className="max-w-[260px] truncate text-[13px] text-fg4">{p.path}</span>,
        run: go(() => {
          setUi({ page: null, pageProject: null, inbox: false })
          dispatch({ type: 'task/new', projectId: p.id })
        })
      }))
    if (tab === 'actions') return [...actions, ...matchingAreas]
    if (tab === 'chats') return chats
    if (tab === 'projects') return projects
    return [...actions, ...matchingAreas, ...chats, ...projects]
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, state, q, tab, workspace, ui.page, ui.pageProject, ui.inbox])

  useEffect(() => {
    list.current?.querySelector(`[data-palette-row="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [active])

  if (!open) return null
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      close()
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      setPointerSelection(false)
      setActive((a) => Math.min(rows.length - 1, a + 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setPointerSelection(false)
      setActive((a) => Math.max(0, a - 1))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      rows[active]?.run()
    } else if (e.key === 'Tab') {
      e.preventDefault()
      const i = TABS.findIndex((t) => t.id === tab)
      setTab(TABS[(i + (e.shiftKey ? TABS.length - 1 : 1)) % TABS.length]!.id)
    }
  }

  return createPortal(
    <>
      <div className="fixed inset-0 z-[88]" onMouseDown={close} data-palette-scrim />
      <div
        role="dialog"
        aria-label="Search"
        onKeyDown={onKey}
        className="pop-in fixed z-[89] flex max-h-[calc(100vh-170px)] flex-col overflow-hidden rounded-[14px] border border-line2 bg-pop"
        style={workspace ? undefined : { left: rail + INTO_SIDEBAR, top: TOP, width: `min(${MAX_W}px, calc(100vw - ${rail + INTO_SIDEBAR + 24}px))` }}
        data-search-palette
      >
        <input
          ref={input}
          value={ui.query}
          onChange={(e) => setUi({ query: e.target.value })}
          placeholder={workspace ? 'Search chats, projects and actions' : 'Search Tinihero'}
          aria-label="Search Tinihero"
          className="h-[50px] shrink-0 border-b border-line2 bg-transparent px-[16px] text-[16px] text-fg outline-none placeholder:text-fg4"
        />
        <div ref={list} className="scroll-quiet min-h-0 flex-1 overflow-y-auto px-[4px] pt-[6px] pb-[4px]" role="listbox">
          {rows.length === 0 && <div className="px-[12px] py-[14px] text-[14px] text-fg4">Nothing matches “{ui.query}”</div>}
          {rows.map((r, i) => (
            <div key={r.key}>
              {(i === 0 || rows[i - 1]!.group !== r.group) && <div className="px-[12px] pt-[6px] pb-[4px] text-[13.5px] text-fg4">{r.group}</div>}
              <div
                role="option"
                aria-selected={i === active}
                data-palette-row={i}
                data-sidebar-hover-static={i === active && !pointerSelection ? '' : undefined}
                onMouseMove={() => {
                  if (!pointerSelection) setPointerSelection(true)
                  if (i !== active) setActive(i)
                }}
                onClick={r.run}
                className={cx('sidebar-hover-row flex h-[35px] cursor-default items-center gap-[10px] rounded-[10px] px-[12px] text-[15px] text-fg',
                  i === active && !pointerSelection && 'bg-ink/[0.07]')}
              >
                <span className="flex w-[18px] shrink-0 items-center justify-center text-fg2">{r.icon}</span>
                <span className="min-w-0 flex-1 truncate">{r.label}</span>
                {r.right}
              </div>
            </div>
          ))}
        </div>
        <div className="flex h-[42px] shrink-0 items-center gap-[4px] border-t border-line2 px-[6px]" role="tablist" aria-label="Show">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setTab(t.id)}
              className={cx(
                'h-[30px] rounded-[9px] px-[11px] text-[14.5px]',
                tab === t.id ? 'bg-ink/[0.1] text-fg' : 'text-fg4 hover:text-fg2'
              )}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>
    </>,
    document.body
  )
}

function Keys({ k }: { k: string }) {
  return <span className="shrink-0 text-[13px] text-fg4">{shortcut(k)}</span>
}
