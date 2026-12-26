/**
 * Left sidebar: New Task / Needs you / Search, the
 * "Workspaces" (project folders with their chats nested under each), "Recent
 * tasks" (chats without a folder), and the footer with the user's avatar + settings.
 * Recent tasks fills the space down to the bottom nav, a workspace shows 5; then
 * "Show more" (lib/sidebar-cap.ts).
 *
 * Status: running = a small accent matrix; finished and unread =
 * a brighter, semibold title; waiting on the user's OK = a plain amber "Needs you".
 */
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { SidebarNav, useNavShortcuts } from './sidebar/SidebarNav'
import { SidebarFooter } from './sidebar/SidebarFooter'
import { Archive, CalendarClock, ChevronDown, ChevronRight, ChevronUp, FolderPlus, MoreHorizontal, Navigation, Pin, PinOff, Plus, Search, SquarePen, X } from 'lucide-react'
import { useController } from '../state/controller'
import { setDraggedChat } from '../state/chat-drag'
import { SettingsNav } from './settings/SettingsNav'
import { WorkspaceGlyph, WorkspaceMenu } from './WorkspaceIcon'
import { SharedAvatars } from './together/SharedAvatars'
import { FriendRows } from '../features/friend-chat/SidebarFriends'
import { SidebarDots } from '../features/dots/SidebarDots'
import { useDots, waitingAsks } from '../features/dots/store'
import { ChatMenu } from './ChatMenu'
import { automationChats, canArchive, chatWorkState, chatsOf, groupOf, isArchived, isDotChat, needsYouChats, recentChats } from '../state/store'
import { useSidebarSoft, useSidebarLook } from './sidebar/look'
import { useChatDrop } from './sidebar/sections'
import { useRowReorder } from './sidebar/reorder'
import { ChatPreview, TIP_MS, useHoverPreview, useMenuTip } from './codex/ChatPreview'
import { waitingApproval } from '../lib/timeline'
import type { Chat, Project } from '../types'
import { IconButton } from './ui/IconButton'
import { ChatRunningGlyph } from './RunningGlyph'
import { cx } from './ui/cx'
import { MarqueeText, reduceMotionOn, useRowHover } from './ui/MarqueeText'
import { shortcut } from '../lib/keys'
import { useOpenPage } from '../features/open'
import { Collapse } from './ui/Collapse'
import { capRows, fillCap, fillSlots, hiddenCount, openedOf, RECENT_CAP, setOpened, WORKSPACE_CAP } from '../lib/sidebar-cap'
import { CHAT_DRAG_TYPE, paneCount, paneOfChat } from '../lib/split-layout'
import { workspaceLook } from '../lib/workspace-look'

const ICON = { size: 16, strokeWidth: 1.5 } as const

export function Sidebar(_props: { appVersion: string; fakeEngine: boolean }) {
  const ctl = useController()
  const { state, ui, setUi, dispatch } = ctl
  const waiting = needsYouChats(state)
  // Dots (design preview): their asks wait in Needs you too.
  const dots = useDots()
  const dotAsks = dots.preview ? waitingAsks(dots).length : 0
  const query = ui.query.trim().toLowerCase()
  // Every Recent task (Show more reveals older ones; Search finds them all).
  const recent = recentChats(state, Infinity)
  const isHome = state.selectedChatId === null
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const fillBlock = useRef<HTMLDivElement | null>(null)
  // Measured here, in the parent: its layout effect runs after every ref below is attached.
  const slots = useFillSlots(scrollRef, contentRef, fillBlock, recent.length)
  const fill = useMemo(() => ({ scroll: scrollRef, block: fillBlock, slots }), [slots])
  // Leaving Settings is an instant swap (no sliding back to the app).
  useNavShortcuts()

  if (state.settingsPage) {
    return (
      <aside className="flex h-full w-full flex-col bg-frame">
        <div className="drag h-[50px] shrink-0" />
        <div className="nav-in-left flex min-h-0 flex-1 flex-col">
          <SettingsNav />
        </div>
      </aside>
    )
  }

  return (
    <aside className="flex h-full w-full flex-col bg-frame">
      {/* Title-bar strip: traffic lights + window controls sit here (see WindowChrome). */}
      <div className="drag h-[50px] shrink-0" />

      <nav className="flex shrink-0 flex-col px-[9px]">
        <NavRow
          icon={<SquarePen {...ICON} />}
          label="New Task"
          shortcut="⌘N"
          selected={isHome && ui.sidebarMode === 'all' && !ui.inbox && !ui.page}
          onClick={() => {
            setUi({ sidebarMode: 'all', query: '', inbox: false, page: null })
            dispatch({ type: 'task/new' })
          }}
        />
        <NavRow
          icon={<Navigation {...ICON} className="-scale-x-100" />}
          label="Needs you"
          selected={ui.inbox}
          onClick={() => {
            // No chat is on screen while the inbox shows, so chats finishing now count as unread.
            // (Split view keeps its panes: they come back when the user opens a chat.)
            setUi({ inbox: true, sidebarMode: 'all', query: '', page: null })
            if (paneCount(state.panes) === 1) dispatch({ type: 'task/new' })
          }}
          trailing={waiting.length + dotAsks > 0 ? <span className="text-[12px] font-semibold text-fg tabular-nums">{waiting.length + dotAsks}</span> : null}
        />
        {ui.sidebarMode === 'search' ? (
          <SearchField value={ui.query} onChange={(q) => setUi({ query: q })} onClose={() => setUi({ sidebarMode: 'all', query: '' })} />
        ) : (
          <NavRow icon={<Search {...ICON} />} label="Search" shortcut="⌘K" onClick={() => setUi({ sidebarMode: 'search', query: '' })} />
        )}
      </nav>

      <div ref={scrollRef} className="scroll-quiet min-h-0 flex-1 overflow-y-auto px-[9px] pb-[12px]" data-sidebar-scroll>
        {/* flow-root: the sections' margins stay inside, so the fill measurement is exact. */}
        <div ref={contentRef} className="flow-root">
        {ui.sidebarMode === 'needs' ? (
          <Section title="Needs you">
            {waiting.length === 0 ? <Muted>Nothing is waiting on you :)</Muted> : waiting.map((c) => <ChatRow key={c.id} chat={c} />)}
          </Section>
        ) : ui.sidebarMode === 'search' && query ? (
          <SearchResults query={query} />
        ) : (
          <>
            <SidebarDots />
            <Section
              title="Workspaces"
              action={
                <IconButton label="Add workspace" size="sm" className="opacity-0 group-hover/section:opacity-100 focus-visible:opacity-100" onClick={() => ctl.openAddWorkspace()}>
                  <FolderPlus size={15} strokeWidth={1.5} />
                </IconButton>
              }
            >
              {state.projects.length === 0 ? (
                <button
                  type="button"
                  onClick={() => ctl.openAddWorkspace()}
                  className="sidebar-hover-row flex h-[30px] w-full items-center gap-[7px] rounded-[6px] pl-[8px] text-left text-[13.5px] text-fg4 hover:text-fg2"
                >
                  <FolderPlus size={15} strokeWidth={1.5} />
                  Add workspace
                </button>
              ) : (
                state.projects.map((p) => <ProjectRows key={p.id} project={p} />)
              )}
            </Section>
            {recent.length > 0 && (
              <Section
                title="Recent tasks"
                action={
                  <IconButton
                    label="New task"
                    size="sm"
                    className="opacity-0 group-hover/section:opacity-100 focus-visible:opacity-100"
                    onClick={() => {
                      setUi({ sidebarMode: 'all', query: '', inbox: false, page: null })
                      dispatch({ type: 'task/new', projectId: null })
                    }}
                  >
                    <Plus size={15} strokeWidth={1.5} />
                  </IconButton>
                }
              >
                <CappedChats list="recent" chats={recent} base={RECENT_CAP} fill={fill} />
              </Section>
            )}
            <AutomationsGroup />
          </>
        )}
        </div>
      </div>

      <SidebarNav />
      <SidebarFooter />
    </aside>
  )
}

/** "Automations": the latest automation runs (each a normal task); the label opens the Automations page. */
export function AutomationsGroup() {
  const { state, ui } = useController()
  const openPage = useOpenPage()
  const runs = automationChats(state)
  if (runs.length === 0) return null
  const open = () => openPage('automations')
  return (
    <Section
      title="Automations"
      action={
        <IconButton label="Open Automations" size="sm" active={ui.page === 'automations'} onClick={open}>
          <CalendarClock size={14} strokeWidth={1.5} />
        </IconButton>
      }
    >
      {runs.map((c) => (
        <ChatRow key={c.id} chat={c} />
      ))}
      <button
        type="button"
        onClick={open}
        className="sidebar-hover-row flex h-[28px] w-full items-center gap-[4px] rounded-[6px] pl-[8px] text-left text-[12.5px] text-fg4 hover:text-fg2"
      >
        All automations
        <ChevronRight size={13} strokeWidth={1.6} />
      </button>
    </Section>
  )
}

const projectName = (ps: Project[], id: string | null) => (id ? (ps.find((p) => p.id === id)?.name ?? '') : '')

function NavRow(props: {
  icon: ReactNode
  label: string
  onClick: () => void
  selected?: boolean
  trailing?: ReactNode
  shortcut?: string
}) {
  return (
    <button
      type="button"
      onClick={props.onClick}
      aria-pressed={props.selected}
      className={cx(
        'sidebar-hover-row sidebar-hover-press group flex h-[30px] w-full items-center gap-[9px] rounded-[6px] pr-[10px] pl-[7px] text-left text-[13.5px] text-fg',
        props.selected ? 'bg-(--dock-selected)' : ''
      )}
    >
      <span className="flex w-[16px] justify-center text-fg2">{props.icon}</span>
      <span className="flex-1 truncate">{props.label}</span>
      {props.trailing}
      {props.shortcut && !props.trailing && (
        <span className="sidebar-hover-affordance text-[11.5px] text-fg4 opacity-0 group-hover:opacity-100">{shortcut(props.shortcut)}</span>
      )}
    </button>
  )
}

export function SearchField({ value, onChange, onClose }: { value: string; onChange: (v: string) => void; onClose: () => void }) {
  return (
    <div className="sidebar-hover-row flex h-[30px] items-center gap-[9px] rounded-[6px] border border-line3 bg-app pr-[6px] pl-[7px]">
      <Search {...ICON} className="text-fg2" />
      <input
        autoFocus
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => e.key === 'Escape' && onClose()}
        placeholder="Search tasks"
        aria-label="Search tasks"
        className="min-w-0 flex-1 bg-transparent text-[13.5px] text-fg placeholder:text-fg4"
      />
      <button type="button" aria-label="Close search" onClick={onClose} className="rounded-[4px] p-[2px] text-fg3 hover:text-fg">
        <X size={14} />
      </button>
    </div>
  )
}

export function SearchResults({ query }: { query: string }) {
  const { state } = useController()
  const hits = Object.values(state.chats)
    .filter((c) => !isArchived(c) && !isDotChat(c) && (c.title.toLowerCase().includes(query) || projectName(state.projects, c.projectId).toLowerCase().includes(query)))
    .sort((a, b) => b.updatedAt - a.updatedAt)
  return (
    <Section title="Results">
      {hits.length === 0 ? <Muted>No tasks match “{query}”</Muted> : hits.map((c) => <ChatRow key={c.id} chat={c} />)}
    </Section>
  )
}

export function Section({ title, action, children }: { title: ReactNode; action?: ReactNode; children: ReactNode }) {
  const codex = useSidebarLook() === 'codex'
  return (
    <section className={cx('group/section', codex ? 'mt-[11px]' : 'mt-[6px]')}>
      <div className={cx('flex items-center justify-between pr-[4px] pl-[8px]', codex ? 'mb-[3px] h-[31px]' : 'h-[28px]')}>
        <h2 className={cx(codex ? 'text-[15px] text-fg4' : 'text-[13px] text-fg4')}>{title}</h2>
        {action}
      </div>
      <div className="flex flex-col">{children}</div>
    </section>
  )
}

export function Muted({ children, indent }: { children: ReactNode; indent?: boolean }) {
  const codex = useSidebarLook() === 'codex'
  return <div data-sidebar-muted className={cx('flex items-center', codex ? 'h-[31px] text-[15px] text-fg5' : 'h-[30px] text-[13.5px] text-fg4', indent ? 'pl-[28px]' : 'pl-[8px]')}>{children}</div>
}

function SoftProjectSection({ project, menu, setMenu, renaming, setRenaming, more, newTask }: {
  project: Project
  menu: { point: { x: number; y: number } | null } | null
  setMenu: (m: { point: { x: number; y: number } | null } | null | ((m: { point: { x: number; y: number } | null } | null) => { point: { x: number; y: number } | null } | null)) => void
  renaming: boolean
  setRenaming: (on: boolean) => void
  more: React.RefObject<HTMLButtonElement | null>
  newTask: () => void
}) {
  const { state, dispatch } = useController()
  // Pinned chats live in the Pinned section instead.
  const chats = chatsOf(state, project.id).filter((c) => !groupOf(state, c) && !c.pinned)
  const drop = useChatDrop((chat, s) => chat.projectId === project.id && !!groupOf(s, chat), (chat) => dispatch({ type: 'chat/move-group', id: chat.id, groupId: null }))
  return (
    <section className={cx('mb-[2px] rounded-[10px]', drop.over && 'section-drop')} aria-label={project.name} data-workspace={project.name} {...drop.props}>
        <div
          className={cx('sidebar-hover-row group flex h-[30px] items-center rounded-[inherit] pr-[8px] pl-[17px]', menu && 'is-menu')}
          onContextMenu={(e) => {
            e.preventDefault()
            setMenu({ point: { x: e.clientX, y: e.clientY } })
          }}
        >
          {renaming ? (
            <input
              autoFocus
              defaultValue={project.name}
              aria-label="Folder name"
              onFocus={(e) => e.currentTarget.select()}
              onBlur={(e) => {
                dispatch({ type: 'project/rename', id: project.id, name: e.currentTarget.value })
                setRenaming(false)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur()
                if (e.key === 'Escape') {
                  e.currentTarget.value = project.name
                  e.currentTarget.blur()
                }
              }}
              className="dots-name-field h-[22px] min-w-0 flex-1 rounded-[6px] px-[6px] text-[12.5px] text-fg outline-none"
            />
          ) : (
            <button
              type="button"
              onClick={() => dispatch({ type: 'project/toggle', id: project.id })}
              aria-expanded={!project.collapsed}
              title={project.path}
              className="dots-section-title flex h-full min-w-0 flex-1 items-center gap-[7px] text-left text-[12px]"
              data-section-toggle
            >
              <WorkspaceGlyph project={project} size={14} />
              <span className="truncate">{project.name}</span>
              <SharedAvatars dir={project.path} className="shrink-0" />
              <ChevronRight size={12} strokeWidth={1.8} className={cx('shrink-0 transition-transform duration-150', project.collapsed ? '' : 'rotate-90 opacity-0 group-hover:opacity-100')} />
            </button>
          )}
          <span className={cx('sidebar-hover-affordance flex shrink-0 items-center gap-[1px]', menu ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 has-[:focus-visible]:opacity-100')}>
            <IconButton ref={more} label={`${project.name} options`} size="sm" active={!!menu} onClick={() => setMenu((m) => (m ? null : { point: null }))}>
              <MoreHorizontal size={14} strokeWidth={1.5} />
            </IconButton>
            <IconButton label={`New task in ${project.name}`} size="sm" onClick={newTask}>
              <Plus size={14} strokeWidth={1.5} />
            </IconButton>
          </span>
        </div>
        <WorkspaceMenu project={project} open={!!menu} point={menu?.point ?? null} anchor={more} onClose={() => setMenu(null)} onRename={() => setRenaming(true)} />
        <Collapse open={!project.collapsed}>
          <div className="flex flex-col gap-[2px] px-[8px]">
            {chats.length === 0 ? <Muted indent>No tasks yet :)</Muted> : <CappedChats list={`ws:${project.id}`} chats={chats} base={WORKSPACE_CAP} />}
            <FriendRows project={project} />
          </div>
        </Collapse>
      </section>
  )
}

export function ProjectRows({ project }: { project: Project }) {
  const codex = useSidebarLook() === 'codex'
  const { state, dispatch, setUi, flags } = useController()
  const chats = chatsOf(state, project.id)
  const [menu, setMenu] = useState<{ point: { x: number; y: number } | null } | null>(
    flags.workspaceMenu === project.id ? { point: null } : null
  )
  const [renaming, setRenaming] = useState(false)
  const more = useRef<HTMLButtonElement | null>(null)
  const soft = useSidebarSoft()
  const newTask = () => {
    setUi({ sidebarMode: 'all', query: '', inbox: false, page: null })
    dispatch({ type: 'task/new', projectId: project.id })
  }
  if (soft) {
    // A folder project's section: its tinted folder and name (click folds it), its chats (minus the
    // ones moved into a sidebar project). A chat of this folder dragged back here comes home.
    return (
      <SoftProjectSection project={project} menu={menu} setMenu={setMenu} renaming={renaming} setRenaming={setRenaming} more={more} newTask={newTask} />
    )
  }
  return (
    <div className="mb-[4px]">
      <div
        className={cx('sidebar-hover-row group flex h-[var(--row-h)] items-center pr-[4px]', codex ? 'rounded-[10px]' : 'rounded-[6px]', menu && 'is-menu')}
        onContextMenu={(e) => {
          e.preventDefault()
          setMenu({ point: { x: e.clientX, y: e.clientY } })
        }}
        data-workspace={project.name}
      >
        {renaming ? (
          <div className="flex h-full min-w-0 flex-1 items-center gap-[7px] pl-[8px]">
            <WorkspaceGlyph project={project} />
            <input
              autoFocus
              defaultValue={project.name}
              aria-label="Folder name"
              onFocus={(e) => e.currentTarget.select()}
              onBlur={(e) => {
                dispatch({ type: 'project/rename', id: project.id, name: e.currentTarget.value })
                setRenaming(false)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur()
                if (e.key === 'Escape') {
                  e.currentTarget.value = project.name
                  e.currentTarget.blur()
                }
              }}
              className="h-[24px] min-w-0 flex-1 rounded-[5px] border border-line3 bg-app px-[6px] text-[13.5px] text-fg"
            />
          </div>
        ) : (
          <button
            type="button"
            onClick={() => dispatch({ type: 'project/toggle', id: project.id })}
            aria-expanded={!project.collapsed}
            title={project.path}
            className="flex h-full min-w-0 flex-1 items-center gap-[7px] pl-[8px] text-left"
          >
            <WorkspaceGlyph project={project} />
            <span className={cx('truncate text-fg', codex ? 'text-[15px]' : 'text-[13.5px]')}>{project.name}</span>
            <SharedAvatars dir={project.path} className="ml-[2px] shrink-0" />
          </button>
        )}
        <IconButton
          ref={more}
          label={`${project.name} options`}
          size="sm"
          active={!!menu}
          className={cx('sidebar-hover-affordance opacity-0 group-hover:opacity-100 focus-visible:opacity-100', menu && 'opacity-100')}
          onClick={() => setMenu((m) => (m ? null : { point: null }))}
        >
          <MoreHorizontal size={14} strokeWidth={1.5} />
        </IconButton>
        <IconButton
          label={`New task in ${project.name}`}
          size="sm"
          className="sidebar-hover-affordance opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
          onClick={() => {
            setUi({ sidebarMode: 'all', query: '', inbox: false, page: null })
            dispatch({ type: 'task/new', projectId: project.id })
          }}
        >
          <Plus size={14} strokeWidth={1.5} />
        </IconButton>
      </div>
      <WorkspaceMenu
        project={project}
        open={!!menu}
        point={menu?.point ?? null}
        anchor={more}
        onClose={() => setMenu(null)}
        onRename={() => setRenaming(true)}
      />
      <Collapse open={!project.collapsed}>
        {chats.length === 0 ? <Muted indent>No tasks yet :)</Muted> : <CappedChats list={`ws:${project.id}`} chats={chats} base={WORKSPACE_CAP} indent />}
        <FriendRows project={project} />
      </Collapse>
    </div>
  )
}

/**
 * A capped chat list: the newest
 * `base` rows, then "Show more" (15 at a time, each batch opening with a short height
 * transition) and "Show less". Pinned chats and the ones that matter now (selected,
 * running, waiting for him, unread) always show in place.
 */
export function CappedChats({ list, chats, base, indent, fill }: { list: string; chats: Chat[]; base: number; indent?: boolean; fill?: FillRefs }) {
  const { state, ui } = useController()
  const codex = useSidebarLook() === 'codex'
  const [opened, setOpenedNow] = useState(() => openedOf(list))
  const slots = fill?.slots ?? Infinity
  const open = (n: number) => {
    setOpened(list, n)
    setOpenedNow(n)
    // Show less snaps back to the fill-the-space view, from the top.
    if (n === 0 && fill) fill.scroll.current?.scrollTo({ top: 0 })
  }
  const capped = useMemo(() => {
    const matters = (c: Chat) => (!!paneOfChat(state.panes, c.id) && !ui.inbox) || c.running || c.needsYou || waitingApproval(c)
    const pinned = (c: Chat) => !!c.pinned
    return fill ? fillCap(chats, { slots, pinned, keep: matters }) : capRows(chats, { base, pinned, keep: matters })
  }, [chats, base, state, ui.inbox, fill, slots])
  // Runs of rows: kept rows stand alone; the rest of a batch share one Collapse.
  const runs: { key: string; chunk: number; chats: Chat[] }[] = []
  for (const r of capped.rows) {
    const chunk = r.keep ? 0 : r.chunk
    const last = runs.at(-1)
    if (last && last.chunk === chunk) last.chats.push(r.item)
    else runs.push({ key: `${chunk}:${r.item.id}`, chunk, chats: [r.item] })
  }
  const hidden = hiddenCount(capped, opened)
  const rows = (cs: Chat[]) => cs.map((c) => <ChatRow key={c.id} chat={c} {...(indent ? { indent } : {})} />)
  const body = (
    <>
      {runs.map((run) => {
        if (codex && run.chunk > opened) return null
        if (codex || run.chunk === 0) return rows(run.chats)
        return (
          <Collapse key={run.key} open={run.chunk <= opened} className="flex flex-col">
            {rows(run.chats)}
          </Collapse>
        )
      })}
      {hidden > 0 && <MoreRow kind="more" count={hidden} indent={indent} onClick={() => open(opened + 1)} list={list} />}
      {opened > 0 && <MoreRow kind="less" indent={indent} onClick={() => open(0)} list={list} />}
    </>
  )
  return fill ? (
    <div ref={fill.block} data-fill-list={list}>
      {body}
    </div>
  ) : (
    body
  )
}

export type FillRefs = { scroll: React.RefObject<HTMLDivElement | null>; block: React.RefObject<HTMLDivElement | null>; slots: number }

/**
 * Recent tasks fills the sidebar down to the bottom nav, with Show more as its last
 * row. Measures the room left for this list (the scroll area minus
 * everything else in it) before paint and again whenever anything resizes
 * (window, workspaces opening, pins, the Needs you count), so it never flickers.
 */
export function useFillSlots(
  scrollRef: React.RefObject<HTMLDivElement | null>,
  contentRef: React.RefObject<HTMLDivElement | null>,
  blockRef: React.RefObject<HTMLDivElement | null>,
  totalRows: number
): number {
  const [room, setRoom] = useState<{ available: number; row: number } | null>(null)
  useLayoutEffect(() => {
    const measure = () => {
      const scroll = scrollRef.current
      const content = contentRef.current
      const own = blockRef.current
      if (!scroll || !content || !own) return
      const pad = parseFloat(getComputedStyle(scroll).paddingBottom) || 0
      const others = content.offsetHeight - own.offsetHeight
      const row = own.querySelector<HTMLElement>('[data-chat-row]')?.offsetHeight || 30
      const available = scroll.clientHeight - pad - others
      setRoom((cur) => cur?.available === available && cur.row === row ? cur : { available, row })
    }
    measure()
    const ro = new ResizeObserver(measure)
    if (scrollRef.current) ro.observe(scrollRef.current)
    if (contentRef.current) ro.observe(contentRef.current)
    return () => ro.disconnect()
  }, [scrollRef, contentRef, blockRef])
  return room ? fillSlots(room.available, room.row, totalRows) : RECENT_CAP
}

/** "Show more (24)" / "Show less": a quiet row with a chat row's height and hover. */
function MoreRow(props: { kind: 'more' | 'less'; count?: number; indent?: boolean; list: string; onClick: () => void }) {
  const codex = useSidebarLook() === 'codex'
  const Chevron = props.kind === 'more' ? ChevronDown : ChevronUp
  return (
    <button
      type="button"
      onClick={props.onClick}
      {...(props.kind === 'more' ? { 'data-show-more': props.list } : { 'data-show-less': props.list })}
      className={cx(
        'sidebar-hover-row sidebar-hover-press sidebar-hover-focus flex h-[var(--row-h)] w-full shrink-0 items-center gap-[5px] text-left text-fg3 hover:text-fg2',
        codex ? 'rounded-[10px] text-[15px] text-fg4' : 'rounded-[6px] text-[13px]',
        props.indent ? 'pl-[28px]' : 'pl-[8px]'
      )}
    >
      {props.kind === 'more' ? 'Show more' : 'Show less'}
      {props.count !== undefined && <span className="text-fg4 tabular-nums">({props.count})</span>}
      <Chevron size={13} strokeWidth={1.6} className="text-fg4" />
    </button>
  )
}

const PAD = ['pl-[8px]', 'pl-[28px]', 'pl-[48px]'] as const
const SIDEBAR_RUNNING_CENTER = 'translate-y-[0.45px]'

/** When the sidebar first drew: rows that appear later (a new task) slide in. */
const SIDEBAR_START = typeof performance !== 'undefined' ? performance.now() : 0

type RowMenu = { point: { x: number; y: number } | null; confirm?: boolean }

/**
 * One task in the sidebar. Click/Enter opens it; right-click (two-finger click)
 * or the hover "..." opens the task menu; double-click or F2 renames it in
 * place (Enter saves, Esc cancels); Delete/Backspace asks to delete it.
 */
/**
 * A long chat name on hover: it loops smoothly while the pointer is on the row (components/ui/MarqueeText.tsx),
 * readable left of the hover buttons. Reduce Motion: the name as a tooltip instead.
 */
function useRowMarquee(reduceSetting: boolean) {
  const actions = useRef<HTMLSpanElement | null>(null)
  const hover = useRowHover()
  return {
    actions,
    hover,
    /** How much of the right the hover buttons cover. */
    reserve: () => Math.max(0, (actions.current?.offsetWidth ?? 0) - 14),
    reduce: reduceMotionOn(reduceSetting)
  }
}

export function ChatRow({ chat, indent, level }: { chat: Chat; indent?: boolean; level?: 1 | 2 }) {
  const ctl = useController()
  const { state, ui, openChat, dispatch, flags } = ctl
  const codex = useSidebarLook() === 'codex'
  const preview = useHoverPreview(codex && !menu0(flags.chatMenu, chat.id))
  const [fresh] = useState(() => performance.now() - SIDEBAR_START > 1500 && Date.now() - chat.createdAt < 3000)
  const [menu, setMenu] = useState<RowMenu | null>(flags.chatMenu === chat.id ? { point: null } : null)
  const [renaming, setRenaming] = useState(false)
  const more = useRef<HTMLButtonElement | null>(null)
  const row = useRef<HTMLButtonElement | null>(null)
  // A friend's chat fills the main area: then none of the user's own is the one on screen.
  // In Helm's workspace the list stays beside every page, and only what opened the page is lit.
  const pageOver = ui.inbox || ui.page === 'friend-chat' || ui.page === 'dots' || (!!ui.page && workspaceLook(state.settings.appearance))
  const selected = state.selectedChatId === chat.id && !pageOver
  /** Split view: open in another pane (a quieter mark than the focused chat's). */
  const inPane = !selected && !pageOver && paneCount(state.panes) > 1 && !!paneOfChat(state.panes, chat.id)
  // Search opens over the page: until it closes, its own row is the one that is lit.
  const under = ui.sidebarMode === 'search' && workspaceLook(state.settings.appearance)
  const here = selected && !under
  const work = chatWorkState(state, chat)
  const unread = chat.needsYou && !selected
  const pad = PAD[level ?? (indent ? 1 : 0)]
  /** Hide inactive marks without taking away their reserved space. */
  const markOff = menu ? 'invisible' : 'group-hover:invisible group-has-[:focus-visible]:invisible'
  const glyphOff = menu ? 'hidden' : 'group-hover:hidden group-has-[:focus-visible]:hidden'
  const archivable = canArchive(chat)
  const marquee = useRowMarquee(state.settings.appearance.reduceMotion)
  const doneRenaming = (title: string | null) => {
    if (title !== null) dispatch({ type: 'chat/rename', id: chat.id, title })
    setRenaming(false)
    requestAnimationFrame(() => row.current?.focus({ preventScroll: true }))
  }
  // The sections layout: one sleek 30 pt line: the title (a long one
  // scrolls into view on hover) and the unread / running mark (the AI shows only in the model picker). The hover
  // actions overlay the title. The mark keeps its own slot in every state.
  // The text ink sits slightly below its line centre. Split the optical correction between
  // the title's bottom padding and the running glyph so the status slot stays centred.
  const soft = useSidebarSoft() && !level
  // Helm's workspace: a name too long for the row ends in "...", the whole name waits in a tip beside it.
  const workspaceRow = soft && workspaceLook(state.settings.appearance)
  const tip = useHoverPreview(workspaceRow && !menu && !renaming, TIP_MS)
  const menuTip = useMenuTip(workspaceRow && !!menu && !renaming, row)
  // In Recent tasks a drag also puts the chat in a new place (sidebar/reorder.tsx).
  const reorder = useRowReorder(chat.id, soft && !renaming)
  if (soft) {
    return (
      <div
        data-chat-row={chat.id}
        data-in-pane={inPane || undefined}
        data-sidebar-menu-open={!!menu || undefined}
        draggable={!renaming}
        {...reorder?.attrs}
        {...reorder?.props}
        onDragStart={(e) => {
          e.dataTransfer.setData(CHAT_DRAG_TYPE, chat.id)
          e.dataTransfer.effectAllowed = 'move'
          setDraggedChat(chat.id)
          tip.cancel()
          reorder?.start(e)
        }}
        onDragEnd={() => {
          setDraggedChat(null)
          reorder?.end()
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          preview.cancel()
          if (!renaming) setMenu({ point: { x: e.clientX, y: e.clientY } })
        }}
        onMouseEnter={(e) => { marquee.hover.enter(); tip.handlers.onMouseEnter?.(e) }}
        onMouseLeave={() => { marquee.hover.leave(); tip.handlers.onMouseLeave?.() }}
        className={cx('dots-row sidebar-hover-row group flex h-[30px] w-full shrink-0 items-center rounded-[8px]', fresh && 'row-in', here && 'is-selected', (menu || (inPane && !under)) && 'is-menu', unread && 'is-unread')}
      >
        <button
          ref={row}
          type="button"
          onClick={() => { tip.cancel(); openChat(chat.id) }}
          onDoubleClick={() => setRenaming(true)}
          onKeyDown={(e) => {
            if (e.key === 'F2') {
              e.preventDefault()
              setRenaming(true)
            } else if ((e.key === 'Delete' || e.key === 'Backspace') && !e.metaKey && !e.ctrlKey) {
              e.preventDefault()
              setMenu({ point: null, confirm: true })
            }
          }}
          aria-current={here ? 'page' : undefined}
          aria-label={chat.title}
          title={marquee.reduce && !workspaceRow ? chat.title : undefined}
          className="row-main flex h-full min-w-0 flex-1 items-center gap-[7px] pr-[9px] pl-[10px] text-left"
        >
          {chat.pinned && <Pin size={10} strokeWidth={2} aria-label="Pinned" data-pinned className="dots-row-name shrink-0 -rotate-45 opacity-60" />}
          {renaming ? (
            <RowRename initial={chat.title} onDone={doneRenaming} />
          ) : workspaceRow ? (
            <span className="row-title dots-row-name min-w-0 flex-1 truncate pb-px text-[13px] leading-[18px]">{chat.title}</span>
          ) : (
            <MarqueeText text={chat.title} hover={marquee.hover} reduce={marquee.reduce} reserve={marquee.reserve} clipClassName="row-title-clip min-w-0 flex-1" className="row-title dots-row-name pb-px text-[13px] leading-[18px]" />
          )}
          <span data-chat-status-slot className={cx('grid size-[13px] shrink-0 place-items-center', work !== 'running' && markOff)}>
            {work === 'waiting' ? (
              <span aria-label="Needs you" className="dots-status-dot size-[7px] rounded-full" data-state="waiting" />
            ) : work === 'running' ? (
              <ChatRunningGlyph className={SIDEBAR_RUNNING_CENTER} />
            ) : unread ? (
              <span aria-label="Unread" data-unread-dot className="dots-status-dot size-[7px] rounded-full" data-state="unread" />
            ) : null}
          </span>
        </button>
        {workspaceRow ? (
          <span className="row-actions sidebar-hover-actions sidebar-hover-affordance absolute inset-y-0 right-[3px] flex items-center" data-row-more>
            {/* No tooltip and no tile of its own: the row's one-line tip is the hover card here, as in the reference. */}
            <button ref={more} type="button" aria-label="Task options" aria-haspopup="menu" aria-expanded={!!menu} className="no-drag inline-flex h-[24px] w-[24px] shrink-0 items-center justify-center rounded-[6px]" onClick={() => { tip.cancel(); setMenu(menu ? null : { point: null }) }}>
              <MoreHorizontal size={13} strokeWidth={1.6} />
            </button>
          </span>
        ) : <span ref={marquee.actions} className="row-actions sidebar-hover-actions sidebar-hover-affordance absolute inset-y-0 right-[24px] flex items-center gap-[1px]">
          <IconButton label={chat.pinned ? 'Unpin' : 'Pin to top'} size="sm" onClick={() => dispatch({ type: 'chat/pin', id: chat.id, pinned: !chat.pinned })}>
            {chat.pinned ? <PinOff size={13} strokeWidth={1.5} /> : <Pin size={13} strokeWidth={1.5} />}
          </IconButton>
          {archivable ? (
            <IconButton label="Archive" size="sm" onClick={() => ctl.archiveChat(chat.id)}>
              <Archive size={13} strokeWidth={1.5} />
            </IconButton>
          ) : <span aria-hidden className="size-[24px]" />}
        </span>}
        <ChatMenu chat={chat} open={!!menu} point={menu?.point ?? null} confirmFirst={!!menu?.confirm} anchor={workspaceRow ? more : row} align="end" onClose={() => setMenu(null)} onRename={() => setRenaming(true)} openToSide look="soft" />
        {(tip.open || menuTip) && <ChatPreview chat={chat} anchor={tip.open ? tip.anchor : menuTip} compact />}
        {reorder?.edge && <span aria-hidden className="row-drop-line" data-drop-line={reorder.edge} />}
      </div>
    )
  }
  // Keep space for the status mark at the same right edge when the actions appear.
  const actionWidth = codex ? 50 : 24
  const actionInset = codex ? (work === 'waiting' ? 6 : 27) : work === 'running' ? 27 : 4
  const textGap = codex && work !== 'waiting' ? 4 : 10
  const actionStyle = {
    '--sidebar-action-inset': `${actionInset}px`,
    '--sidebar-action-padding': `${actionWidth + actionInset + textGap}px`
  } as CSSProperties
  return (
    <div
      data-chat-row={chat.id}
      data-in-pane={inPane || undefined}
      data-sidebar-hover-static={selected || inPane || undefined}
      data-sidebar-menu-open={!!menu || undefined}
      style={actionStyle}
      // Drag a chat onto the chat area to split it there.
      draggable={!renaming}
      onDragStart={(e) => {
        e.dataTransfer.setData(CHAT_DRAG_TYPE, chat.id)
        e.dataTransfer.effectAllowed = 'move'
        setDraggedChat(chat.id)
      }}
      onDragEnd={() => setDraggedChat(null)}
      onContextMenu={(e) => {
        e.preventDefault()
        preview.cancel()
        if (!renaming) setMenu({ point: { x: e.clientX, y: e.clientY } })
      }}
      onMouseEnter={e => { marquee.hover.enter(); preview.handlers.onMouseEnter?.(e) }}
      onMouseLeave={() => { marquee.hover.leave(); preview.handlers.onMouseLeave?.() }}
      // Only a hover fades in; selecting (New chat, a switch) changes in the same frame as the chat
      // area (the old row fading out after the switch read as a second change).
      className={cx(
        'sidebar-hover-row group flex h-[var(--row-h)] w-full shrink-0 items-center',
        codex ? 'rounded-[10px]' : 'rounded-[6px]',
        fresh && 'row-in',
        selected ? 'bg-(--dock-selected)' : inPane ? 'bg-ink/[0.06]' : menu ? 'is-menu' : undefined
      )}
    >
      {renaming ? (
        <div className={cx('flex h-full min-w-0 flex-1 items-center pr-[6px]', pad)}>
          <RowRename initial={chat.title} onDone={doneRenaming} />
        </div>
      ) : (
        <button
          ref={row}
          type="button"
          onClick={() => {
            preview.cancel()
            openChat(chat.id)
          }}
          onDoubleClick={() => setRenaming(true)}
          onKeyDown={(e) => {
            if (e.key === 'F2') {
              e.preventDefault()
              setRenaming(true)
            } else if ((e.key === 'Delete' || e.key === 'Backspace') && !e.metaKey && !e.ctrlKey) {
              e.preventDefault()
              setMenu({ point: null, confirm: true })
            }
          }}
          aria-current={selected ? 'page' : undefined}
          title={chat.title}
          className={cx(
            'flex h-full min-w-0 flex-1 items-center gap-[6px] text-left group-hover:pr-[var(--sidebar-action-padding)] group-has-[:focus-visible]:pr-[var(--sidebar-action-padding)]',
            menu ? 'pr-[var(--sidebar-action-padding)]' : work !== 'waiting' ? 'pr-[29px]' : 'pr-[10px]',
            pad,
            codex ? cx('rounded-[10px]', level ? 'text-[14px]' : 'text-[15px]') : cx('rounded-[6px]', level ? 'text-[13px]' : 'text-[13.5px]'),
            codex
              ? selected ? 'text-fg' : 'text-fg2 group-hover:text-fg'
              : selected ? 'text-fg' : unread ? 'font-semibold text-fg' : inPane ? 'text-fg2' : 'text-fg3 group-hover:text-fg2'
          )}
        >
          {chat.pinned && <Pin size={11} strokeWidth={1.75} aria-label="Pinned" data-pinned className="shrink-0 -rotate-45 text-fg4" />}
          <MarqueeText text={chat.title} hover={marquee.hover} reduce={marquee.reduce} clipClassName={cx('min-w-0 flex-1', codex && 'pb-px')} />
          {work === 'waiting' ? (
            <span className={cx('shrink-0 text-[11.5px] font-medium text-amber', glyphOff)}>Needs you</span>
          ) : (
            <span data-chat-status-slot className={cx('pointer-events-none absolute inset-y-0 right-[10px] my-auto grid size-[13px] place-items-center', work !== 'running' && markOff)}>
              {work === 'running' ? <ChatRunningGlyph className={codex ? SIDEBAR_RUNNING_CENTER : undefined} /> : codex && unread && (
                <span aria-label="Unread" data-unread-dot className="size-[8px] rounded-full bg-unread" />
              )}
            </span>
          )}
        </button>
      )}
      {!renaming && codex && (
        // Keep Pin and Archive to the left of the fixed status slot when it is present.
        <span className="sidebar-hover-actions sidebar-hover-affordance absolute inset-y-0 right-[var(--sidebar-action-inset)] flex items-center gap-[2px]">
          <IconButton label={chat.pinned ? 'Unpin' : 'Pin to top'} size="sm" onClick={() => dispatch({ type: 'chat/pin', id: chat.id, pinned: !chat.pinned })}>
            {chat.pinned ? <PinOff size={15} strokeWidth={1.5} /> : <Pin size={15} strokeWidth={1.5} />}
          </IconButton>
          {archivable ? (
            <IconButton label="Archive" size="sm" onClick={() => ctl.archiveChat(chat.id)}>
              <Archive size={15} strokeWidth={1.5} />
            </IconButton>
          ) : <span aria-hidden className="size-[24px]" />}
        </span>
      )}
      {!renaming && !codex && (
        <span className="sidebar-hover-actions sidebar-hover-affordance absolute inset-y-0 right-[var(--sidebar-action-inset)] flex items-center">
          <IconButton ref={more} label={`${chat.title} options`} size="sm" active={!!menu} onClick={() => setMenu((m) => (m ? null : { point: null }))}>
            <MoreHorizontal size={14} strokeWidth={1.5} />
          </IconButton>
        </span>
      )}
      <ChatMenu
        chat={chat}
        open={!!menu}
        point={menu?.point ?? null}
        confirmFirst={!!menu?.confirm}
        anchor={codex ? row : more}
        align="end"
        onClose={() => setMenu(null)}
        onRename={() => setRenaming(true)}
        openToSide
      />
      {preview.open && <ChatPreview chat={chat} anchor={preview.anchor} />}
    </div>
  )
}

const menu0 = (flag: string | undefined, id: string) => flag === id

function RowRename({ initial, onDone }: { initial: string; onDone: (title: string | null) => void }) {
  const done = useRef(false)
  const finish = (title: string | null) => {
    if (done.current) return
    done.current = true
    onDone(title)
  }
  return (
    <input
      autoFocus
      defaultValue={initial}
      aria-label="Task name"
      onFocus={(e) => e.currentTarget.select()}
      onBlur={(e) => finish(e.currentTarget.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') finish(e.currentTarget.value)
        if (e.key === 'Escape') finish(null)
      }}
      className="h-[24px] min-w-0 flex-1 rounded-[5px] border border-line3 bg-app px-[6px] text-[13.5px] text-fg"
    />
  )
}
