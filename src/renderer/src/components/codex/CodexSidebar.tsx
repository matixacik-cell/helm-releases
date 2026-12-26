import { DOTS_ENABLED } from '@shared/edition'
import { useMemo, useRef, useState, type ReactNode } from 'react'
import { CalendarCheck, ChevronDown, FolderPlus, ListFilter, Plus, Search, SquarePen, UsersRound, X } from 'lucide-react'
import { SessionList } from './SessionList'
import { RiAddLargeLine, RiCalendarScheduleLine, RiCloseLine, RiSearchLine } from '@remixicon/react'
import { useController } from '../../state/controller'
import { groupOf, needsYouChats, orderedRecentChats, pinnedChats, recentChats } from '../../state/store'
import { RecentReorder } from '../sidebar/reorder'
import { GroupRows, NewProjectRow, PinnedSection, useChatDrop, useRowGlide } from '../sidebar/sections'
import { SidebarSoftContext, SidebarLookContext } from '../sidebar/look'
import { useCodexWidths } from './widths'
import { CappedChats, Muted, ProjectRows, Section, useFillSlots } from '../Sidebar'
import { SettingsNav } from '../settings/SettingsNav'
import { IconButton } from '../ui/IconButton'
import { Menu, MenuItem, MenuSeparator } from '../ui/Menu'
import { cx } from '../ui/cx'
import { RECENT_CAP } from '../../lib/sidebar-cap'
import { paneCount } from '../../lib/split-layout'
import { FEATURE_INFO } from '../../features/nav'
import { useOpenPage } from '../../features/open'
import { LIST_BESIDE_PAGE, type FeatureKey } from '../../features/keys'
import { useAreaChoice } from './AreaSidebar'
import { useDesktopMode } from './mode'
import { useRailArea } from './Rail'
import { SidebarTitleButton } from './Controls'
import { workspaceLook } from '../../lib/workspace-look'
import { keyHint } from '../../lib/keys'

/** The areas the title's chevron lists, in the rail's order. */
const AREAS = ([
  { key: 'home', hint: 'Chats and projects' },
  { key: 'dots', hint: FEATURE_INFO.dots.subtitle },
  { key: 'automations', hint: FEATURE_INFO.automations.subtitle },
  { key: 'skills', hint: FEATURE_INFO.skills.subtitle },
  { key: 'sites', hint: FEATURE_INFO.sites.subtitle },
  { key: 'together', hint: FEATURE_INFO.together.subtitle },
  { key: 'knowledge', hint: FEATURE_INFO.knowledge.subtitle },
  { key: 'memory', hint: FEATURE_INFO.memory.subtitle }
] satisfies { key: 'home' | FeatureKey; hint: string }[]).filter(({ key }) => DOTS_ENABLED || key !== 'dots')

const areaTitle = (key: 'home' | FeatureKey) => (key === 'home' ? 'Home' : FEATURE_INFO[key].title)

export function CodexSidebar({ bodyRef, actionsRef }: {
  bodyRef: (node: HTMLDivElement | null) => void
  actionsRef: (node: HTMLDivElement | null) => void
}) {
  const { state, ui } = useController()
  const area = useRailArea()
  const { mode } = useDesktopMode()
  const { sections } = useCodexWidths()
  const workspace = workspaceLook(state.settings.appearance)
  // The rail groups a friend's chat under Together, but the chat opens from a task row.
  const codeHome = (area === 'home' && mode === 'code') || (workspace && ui.page !== null && LIST_BESIDE_PAGE[ui.page] === 'tasks')
  return (
    <SidebarLookContext.Provider value="codex">
    <SidebarSoftContext.Provider value={sections}>
      <aside className={cx('flex h-full w-full flex-col', sections ? 'dots-sidebar' : 'bg-frame')} style={{ ['--row-h' as string]: '31px' }} data-codex-sidebar data-code-sidebar={sections || undefined}>
        <div className={cx("drag shrink-0", workspace ? "h-[50px]" : state.settingsPage ? "h-[87px]" : "h-[52px]")} data-sidebar-drag />
        {state.settingsPage ? <SettingsNav /> : workspace && codeHome ? null : DOTS_ENABLED && sections && codeHome ? (
          <div aria-hidden className="h-[34px] shrink-0" />
        ) : (
          <TitleRow key={area} area={area} codeHome={codeHome} actionsRef={actionsRef} />
        )}
        <div ref={bodyRef} hidden={!!state.settingsPage || codeHome} className="min-h-0 flex-1 [&:not([hidden])]:flex [&:not([hidden])]:flex-col" />
        {!state.settingsPage && codeHome && (sections ? <OutlineCodeHome /> : <CodeHomeSidebar />)}
        {!state.settingsPage && !sections && <InviteButton />}
      </aside>
    </SidebarSoftContext.Provider>
    </SidebarLookContext.Provider>
  )
}

/**
 * The sections layout's Code list: New chat,
 * Automations and Search as rows; Projects (the user's sidebar projects, then the user's folders), each with its
 * chats; then Chats, the ones in no project. Drag a chat onto a project to move it there. Pinned
 * chats sit in their own Pinned section on top, nowhere else.
 */
function OutlineCodeHome() {
  const ctl = useController()
  const { state, ui, setUi, dispatch } = ctl
  const openPage = useOpenPage()
  const recent = orderedRecentChats(state).filter((c) => !groupOf(state, c) && !c.pinned)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const fillBlock = useRef<HTMLDivElement | null>(null)
  const fitSlots = useFillSlots(scrollRef, contentRef, fillBlock, recent.length)
  const workspace = workspaceLook(state.settings.appearance)
  // The workspace look's list scrolls: a long first page, then Show more.
  const slots = workspace ? Math.max(fitSlots, WORKSPACE_RECENT_ROWS) : fitSlots
  const fill = useMemo(() => ({ scroll: scrollRef, block: fillBlock, slots }), [slots])
  const searching = ui.sidebarMode === 'search'
  const [projectsOpen, setProjectsOpen] = useAreaChoice('home:workspaces', true)
  const [recentsOpen, setRecentsOpen] = useAreaChoice('home:recent-chats', true)
  // Pinning, and a chat dropped in a new place, glide the rows there.
  useRowGlide(contentRef, `${pinnedChats(state).map((c) => c.id).join(' ')}|${state.recentOrder.join(' ')}`)
  const recentIds = useMemo(() => recent.map((c) => c.id), [recent.map((c) => c.id).join(' ')]) // eslint-disable-line react-hooks/exhaustive-deps
  // Back to Chats: only a chat that has no folder project (a folder chat goes back to its folder's section).
  // A pinned chat dropped here is unpinned.
  const drop = useChatDrop(
    (chat, s) => !(chat.projectId && s.projects.some((p) => p.id === chat.projectId)) && (!!groupOf(s, chat) || !!chat.pinned),
    (chat) => {
      if (chat.pinned) dispatch({ type: 'chat/pin', id: chat.id, pinned: false })
      if (chat.groupId) dispatch({ type: 'chat/move-group', id: chat.id, groupId: null })
    }
  )
  const I = { size: 16, strokeWidth: 1.5 } as const
  return (
    <>
      <div className="flex shrink-0 flex-col gap-[1px] px-[8px] pb-[6px]" data-sidebar-actions>
        <ActionRow
          icon={workspace ? <RiAddLargeLine size={16} /> : <SquarePen {...I} />}
          label={workspace ? 'New Task' : 'New chat'}
          {...(workspace ? { hint: keyHint('⌘N') } : {})}
          onClick={() => {
            setUi({ sidebarMode: 'all', query: '', inbox: false, page: null })
            dispatch({ type: 'task/new' })
          }}
          data-code-new
        />
        <ActionRow icon={workspace ? <RiCalendarScheduleLine size={14} /> : <CalendarCheck {...I} />} label="Automations" active={workspace && ui.page === 'automations' && !ui.inbox && !searching} current onClick={() => openPage('automations')} />
        <ActionRow
          icon={workspace ? (searching ? <RiCloseLine size={14} /> : <RiSearchLine size={14} />) : searching ? <X {...I} /> : <Search {...I} />}
          label={searching ? 'Close search' : 'Search'}
          {...(workspace && !searching ? { hint: keyHint('⌘K') } : {})}
          active={searching}
          onClick={() => setUi(searching ? { sidebarMode: 'all', query: '' } : { sidebarOpen: true, sidebarMode: 'search', query: '' })}
          data-code-search
        />
      </div>
      <SessionList workspace={workspace} scrollRef={scrollRef}>
        <div ref={contentRef} className="flow-root">
          <PinnedSection renderChats={(chats, list, base) => <CappedChats list={list} chats={chats} base={base} />} />
          <section aria-label={workspace ? 'Workspaces' : 'Projects'} className="group/projects">
            <div className="flex h-[30px] items-center pr-[8px] pl-[17px]" data-workspace-section-head>
              <h3 className="dots-section-title min-w-0 flex-1 text-[12px] font-normal">
                {workspace ? <SectionToggle open={projectsOpen} onClick={() => setProjectsOpen(!projectsOpen)}>Workspaces</SectionToggle> : 'Projects'}
              </h3>
              <span className="flex opacity-0 group-hover/projects:opacity-100 has-[:focus-visible]:opacity-100" data-workspace-add>
                <IconButton label="Add workspace" size="sm" onClick={() => ctl.openAddWorkspace()}>
                  <FolderPlus size={14} strokeWidth={1.5} />
                </IconButton>
              </span>
            </div>
            {(!workspace || projectsOpen) && <>
              <NewProjectRow onAddFolder={() => ctl.openAddWorkspace()} />
              {state.groups.map((g) => (
                <GroupRows key={g.id} group={g} renderChats={(chats, list, base) => <CappedChats list={list} chats={chats} base={base} />} />
              ))}
              {state.projects.map((p) => <ProjectRows key={p.id} project={p} />)}
            </>}
          </section>
          <section aria-label={workspace ? 'Recent tasks' : 'Chats'} className={cx('mt-[6px] rounded-[10px]', drop.over && 'section-drop')} data-chats-section {...drop.props}>
            <div className="flex h-[30px] items-center pr-[8px] pl-[17px]" data-workspace-section-head>
              <h3 className="dots-section-title min-w-0 flex-1 text-[12px] font-normal">
                {workspace ? <SectionToggle open={recentsOpen} onClick={() => setRecentsOpen(!recentsOpen)}>Recent tasks</SectionToggle> : 'Chats'}
              </h3>
            </div>
            {(!workspace || recentsOpen) && (
              <div className="flex flex-col gap-[1px] px-[8px]">
                {recent.length ? <RecentReorder ids={recentIds}><CappedChats list="recent" chats={recent} base={RECENT_CAP} fill={fill} /></RecentReorder> : <Muted>{workspace ? 'No tasks yet :)' : 'No chats yet'}</Muted>}
              </div>
            )}
          </section>
        </div>
      </SessionList>
    </>
  )
}

function SectionToggle({ children, open, onClick }: { children: string; open: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-expanded={open} onClick={onClick} className="flex h-[28px] w-full items-center gap-[5px] rounded-[5px] text-left hover:text-fg">
      {children}
      <ChevronDown size={13} strokeWidth={1.6} aria-hidden className={cx(!open && '-rotate-90')} />
    </button>
  )
}

/** The workspace look's Recent tasks: this many rows before Show more (the list scrolls). */
const WORKSPACE_RECENT_ROWS = 40

/** One of the sidebar's top rows: an icon and a label. */
function ActionRow({ icon, label, hint, active, current, onClick, ...rest }: { icon: ReactNode; label: string; /** Its shortcut, shown at the right under the pointer. */ hint?: string; active?: boolean; /** It opens a page: `active` says that page is on screen. */ current?: boolean; onClick: () => void } & Record<`data-${string}`, unknown>) {
  return (
    <button
      type="button"
      onClick={onClick}
      {...(current ? { 'aria-current': active ? 'page' as const : undefined } : { 'aria-pressed': active })}
      className={cx('sidebar-action sidebar-hover-row no-drag flex h-[30px] items-center gap-[9px] rounded-[8px] pl-[10px] text-left text-[13px]', active && 'is-active')}
      {...rest}
    >
      <span className="grid w-[16px] shrink-0 place-items-center">{icon}</span>
      {label}
      {hint && <span aria-hidden data-action-hint>{hint}</span>}
    </button>
  )
}

function CodeHomeSidebar() {
  const ctl = useController()
  const { state, setUi, dispatch } = ctl
  const recent = recentChats(state, Infinity)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const fillBlock = useRef<HTMLDivElement | null>(null)
  const slots = useFillSlots(scrollRef, contentRef, fillBlock, recent.length)
  const fill = useMemo(() => ({ scroll: scrollRef, block: fillBlock, slots }), [slots])
  const [recentsOpen, setRecentsOpen] = useAreaChoice('home:recents', true)

  return (
    <>
      <nav className="mt-[5.5px] flex shrink-0 flex-col px-[8px]">
        <Row
          icon={<SquarePen size={18} strokeWidth={1.5} />}
          label="New chat"
          onClick={() => {
            setUi({ sidebarMode: 'all', query: '', inbox: false, page: null })
            dispatch({ type: 'task/new' })
          }}
        />
      </nav>

      <div ref={scrollRef} className="scroll-quiet min-h-0 flex-1 overflow-y-auto px-[8px] pb-[10px]" data-sidebar-scroll>
        <div ref={contentRef} className="flow-root">
          <Section
            title="Projects"
            action={
              <IconButton label="Add workspace" size="sm" className="opacity-0 group-hover/section:opacity-100 focus-visible:opacity-100" onClick={() => ctl.openAddWorkspace()}>
                <FolderPlus size={15} strokeWidth={1.5} />
              </IconButton>
            }
          >
            {state.projects.length === 0 ? <Muted>No projects</Muted> : state.projects.map((p) => <ProjectRows key={p.id} project={p} />)}
          </Section>
          {recent.length > 0 && (
            <div className="mt-[11px]">
              <Section
                title={
                  <button
                    type="button"
                    aria-expanded={recentsOpen}
                    onClick={() => setRecentsOpen(!recentsOpen)}
                    className="group/recents flex items-center gap-[6px] rounded-[6px] hover:text-fg2"
                  >
                    Recents
                    <ChevronDown
                      size={16}
                      strokeWidth={1.6}
                      className={cx(
                        recentsOpen ? 'opacity-0 group-hover/section:opacity-100' : '-rotate-90 opacity-100'
                      )}
                    />
                  </button>
                }
                action={
                  <IconButton
                    label="New chat"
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
                {recentsOpen ? <CappedChats list="recent" chats={recent} base={RECENT_CAP} fill={fill} /> : <div ref={fillBlock} />}
              </Section>
            </div>
          )}
        </div>
      </div>
    </>
  )
}

/** Home chooses the mode. Feature titles offer shortcuts to the shared areas. */
function TitleRow({ area, codeHome, actionsRef }: {
  area: ReturnType<typeof useRailArea>
  codeHome: boolean
  actionsRef: (node: HTMLDivElement | null) => void
}) {
  const { state, ui, setUi, dispatch } = useController()
  const openPage = useOpenPage()
  const { openHome } = useDesktopMode()
  const home = area === 'home'
  const [areas, setAreas] = useState(false)
  const [filter, setFilter] = useState(false)
  const areaRef = useRef<HTMLButtonElement | null>(null)
  const filterRef = useRef<HTMLButtonElement | null>(null)
  const waiting = needsYouChats(state).length
  // The sections layout: the dock already marks the open area, so no area title next to the Code switch.
  const { sections } = useCodexWidths()
  const workspace = workspaceLook(state.settings.appearance)
  return (
    <div className="flex h-[34px] shrink-0 items-center pr-[8px] pl-[14px]" data-area-title-row>
      {workspace && !home && <h2 className="workspace-area-title min-w-0 truncate">{areaTitle(area)}</h2>}
      {!workspace && ((!home && !sections) || !DOTS_ENABLED) && (
        <div className={cx("flex min-w-0", DOTS_ENABLED && "ml-[75px]")}>
          <SidebarTitleButton ref={areaRef} title={areaTitle(area)} open={areas} onClick={() => setAreas((o) => !o)} data-area-title />
          <Menu open={areas} onClose={() => setAreas(false)} anchor={areaRef} width={270} label="Tinihero areas">
            {AREAS.map((item) => (
              <MenuItem key={item.key} label={areaTitle(item.key)} hint={item.hint} selected={area === item.key} onSelect={() => {
                setAreas(false)
                if (item.key === 'home') openHome()
                else openPage(item.key)
              }} />
            ))}
          </Menu>
        </div>
      )}
      <div ref={actionsRef} className="ml-auto flex items-center gap-[5px]" />
      {codeHome && (
        <>
          <div className="flex items-center gap-[5px]">
            <IconButton ref={filterRef} label="Filter chats" active={filter || ui.inbox} onClick={() => setFilter((o) => !o)}>
              <ListFilter size={18} strokeWidth={1.5} />
            </IconButton>
            <IconButton
              label="Search chats"
              active={ui.sidebarMode === 'search'}
              onClick={() => setUi(ui.sidebarMode === 'search' ? { sidebarMode: 'all', query: '' } : { sidebarOpen: true, sidebarMode: 'search', query: '' })}
            >
              <Search size={18} strokeWidth={1.5} />
            </IconButton>
          </div>
          <Menu open={filter} onClose={() => setFilter(false)} anchor={filterRef} align="end" width={220} label="Filter chats">
            <MenuItem
              label="All chats"
              selected={!ui.inbox}
              onSelect={() => {
                setFilter(false)
                setUi({ inbox: false })
              }}
            />
            <MenuSeparator />
            <MenuItem
              label="Needs you"
              hint="Waiting on your OK or your answer"
              selected={ui.inbox}
              trailing={waiting > 0 ? <span className="text-[12px] font-semibold text-fg tabular-nums">{waiting}</span> : undefined}
              onSelect={() => {
                setFilter(false)
                // No chat is on screen while the inbox shows (split view keeps its panes).
                setUi({ inbox: true, sidebarMode: 'all', query: '', page: null })
                if (paneCount(state.panes) === 1) dispatch({ type: 'task/new' })
              }}
            />
          </Menu>
        </>
      )}
    </div>
  )
}

function Row(props: { icon: React.ReactNode; label: string; selected?: boolean; onClick: () => void; trailing?: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={props.onClick}
      aria-pressed={props.selected}
      className={cx(
        'sidebar-hover-row sidebar-hover-press flex h-[31px] w-full items-center gap-[7.5px] rounded-[10px] pr-[10px] pl-[7px] text-left text-[15px] text-fg2',
        props.selected ? 'bg-pill text-fg' : 'hover:text-fg'
      )}
    >
      <span className="flex w-[18px] shrink-0 justify-center">{props.icon}</span>
      <span className="min-w-0 flex-1 truncate">{props.label}</span>
      {props.trailing}
    </button>
  )
}

/** Codex's "Invite team members": in Helm, sharing a project with friends (Together). */
function InviteButton() {
  const openPage = useOpenPage()
  return (
    <div className="shrink-0 px-[14.5px] pt-[4px] pb-[12.5px]">
      <button
        type="button"
        onClick={() => openPage('together')}
        data-invite
        className="sidebar-hover-row sidebar-hover-press flex h-[31px] w-full items-center justify-center gap-[7px] rounded-full border border-line3 text-[14px] text-fg"
      >
        <UsersRound size={16} strokeWidth={1.5} />
        Invite friends
      </button>
    </div>
  )
}
