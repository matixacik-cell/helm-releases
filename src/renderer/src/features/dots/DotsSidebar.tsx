import { DOTS_COMPUTER_ENABLED, EDITION, DOT_NAME } from '@shared/edition'
/**
 * The Dots sidebar, the desktop sidebar:
 * search and + top right, pinned dots big in a row with their names under them, then one section
 * per group ("Agency"...) and Unassigned, each dot a row with its name and its last words, and the user's
 * avatar and name at the foot with a grid button. Right-click (or ...) on any dot opens the menu: Pin, Move to, Mark
 * as unread, New window | Rename | Copy conversation ID | Hide, Delete. Pinning is instant (its menu closes and the
 * dot is in the top row in one frame).
 */
import { useHoverLook } from './hover-look'
import { StackedAvatars, membersOf } from './GroupChat'
import { groupSidebarPreview } from './group-thread'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  AppWindow,
  Bell,
  Copy,
  EyeOff,
  Eye,
  Folder,
  FolderPlus,
  Grid2x2Plus,
  Pin,
  PinOff,
  Plug,
  Plus,
  Search,
  SquarePen,
  Star,
  Store,
  Trash2,
  X
} from 'lucide-react'
import { SidebarFooter } from '../../components/sidebar/SidebarFooter'
import { IconButton } from '../../components/ui/IconButton'
import { Menu, MenuItem, MenuSeparator, MenuSub } from '../../components/ui/Menu'
import { cx } from '../../components/ui/cx'
import { MarqueeText, reduceMotionOn, useRowHover } from '../../components/ui/MarqueeText'
import { copyText } from '../../lib/clipboard'
import { useController } from '../../state/controller'
import { lastTurnItems } from '../../lib/live-status'
import { workspaceLook } from '../../lib/workspace-look'
import { ConnectedAppsPanel } from './ConnectedAppsPanel'
import { dotChat, type Dot } from './data'
import { DotAvatar, SidebarDotAvatar } from './parts'
import { CARD_FADE_MS, CARD_WIDTH, usePinnedPreview } from './pinned-preview'
import { dotGroups, dotList, dotPreview, lastDotMessage, UNASSIGNED } from './sidebar-list'
import { actOnGroup, deleteDot, dotsApi, openDotsView, openNewDot, renameDot, setDotGroup, setDotHidden, setPinned, setPreviewUnread, useDots } from './store'
import type { DotGroup } from '@shared/dots'

const I = { size: 15, strokeWidth: 1.5 } as const

type Ask = { kind: 'rename'; id: string } | { kind: 'section'; id: string } | null

export function DotsSidebar({ selectedId, showingComputer, onActivity }: { selectedId: string | null; showingComputer: boolean; onActivity?: () => void }) {
  const { dots, preview, real, groups: dotGroupsList, view } = useDots()
  const ctl = useController()
  const chats = ctl.state.chats
  // The other looks have the Code / Dots switch there, with the name beside it (App.tsx).
  const workspace = workspaceLook(ctl.state.settings.appearance)
  const [query, setQuery] = useState<string | null>(null)
  const [ask, setAsk] = useState<Ask>(null)
  const list = useMemo(() => dotList(dots, query ?? ''), [dots, query])
  const groups = useMemo(() => dotGroups(dots), [dots])
  const isPreview = preview || real === null
  const pinnedPreview = usePinnedPreview()
  const { card, dismiss } = pinnedPreview
  const previewDot = card && list.pinned.find((dot) => dot.id === card.id)
  useEffect(() => { if (card && !previewDot) dismiss() }, [card, previewDot, dismiss])

  const chatOf = (dot: Dot) => (dot.real ? chats[dot.real.chatId] : undefined)
  const unread = (dot: Dot) => (dot.real ? !!chatOf(dot)?.needsYou : !!dot.unread)
  /** Its last turn ended by itself, not stopped or failed. */
  const wentWell = (dot: Dot) => { const chat = chatOf(dot); return !!chat && !lastTurnItems(chat).some((i) => i.kind === 'stopped' || i.kind === 'error') }
  const open = (dot: Dot) => {
    if (!dot.real && dot.unread) setPreviewUnread(dot.id, false)
    if (selectedId !== dot.id || showingComputer) openDotsView({ kind: 'chat', id: dot.id, panel: null })
  }
  const actions = (dot: Dot): DotActions => ({
    pin: () => void setPinned(dot.id, !dot.pinned),
    move: (group) => void setDotGroup(dot.id, group),
    newSection: () => setAsk({ kind: 'section', id: dot.id }),
    toggleUnread: () => {
      const on = !unread(dot)
      if (dot.real) ctl.dispatch(on ? { type: 'chat/mark-unread', id: dot.real.chatId } : { type: 'chat/mark-done', id: dot.real.chatId })
      else setPreviewUnread(dot.id, on)
    },
    rename: () => setAsk({ kind: 'rename', id: dot.id }),
    copyId: () => {
      const id = dot.real?.chatId ?? dotChat(dot).id
      void copyText(id).then((ok) => ctl.showToast(ok ? 'Conversation ID copied' : 'Could not copy the conversation ID'))
    },
    hide: () => {
      void setDotHidden(dot.id, !dot.hidden)
      ctl.showToast(dot.hidden ? `${dot.name} is back in the sidebar` : `${dot.name} is hidden. Search finds it.`)
    },
    remove: () => void deleteDot(dot.id)
  })

  const searching = query !== null
  const groupSection = (title: string, groups: DotGroup[]) => groups.length > 0 && (
    <section aria-label={title} data-dots-section={title}>
      <h3 className="dots-section-title px-[19px] pt-[12px] pb-[9px] text-[13.5px] leading-[18px] font-normal">{title}</h3>
      <div className="flex flex-col gap-[2px] px-[8px]">
        {groups.map((g) => (
          <GroupRow key={g.id} group={g} members={membersOf(g, dots)} on={view.kind === 'group' && view.id === g.id} preview={groupSidebarPreview(g, chats)} />
        ))}
      </div>
    </section>
  )
  return (
    <nav className="dots-sidebar flex h-full w-[225px] shrink-0 flex-col" aria-label={DOT_NAME.Dots} data-dots-sidebar data-preview={isPreview || undefined}>
      <div className="drag relative h-[86px] w-full shrink-0">
        {workspace && <h2 className="dots-sidebar-title">{DOT_NAME.Dots}</h2>}
        <div className="no-drag absolute top-[51px] right-[16px] flex gap-[10px]">
          <TopButton label={searching ? 'Close search' : `Search ${DOT_NAME.dots}`} pressed={searching} onClick={() => setQuery((q) => (q === null ? '' : null))} data-dots-search-button>
            {searching ? <X size={17} strokeWidth={1.8} /> : <Search size={17} strokeWidth={1.8} />}
          </TopButton>
          <TopButton label={`New ${DOT_NAME.dot}`} onClick={openNewDot} data-dots-new>
            <Plus size={19} strokeWidth={1.8} />
          </TopButton>
        </div>
      </div>
      {searching && <SearchField value={query} onChange={setQuery} onClose={() => setQuery(null)} />}
      <div data-nav-scroll="dots-sidebar" className="scroll-quiet min-h-0 flex-1 overflow-y-auto pb-[10px]" onScroll={dismiss}>
        {!searching && groupSection('Pinned', dotGroupsList.filter((g) => g.pinned))}
        {list.pinned.length > 0 && (
          <div className="dots-pinned flex flex-wrap justify-center gap-x-[6px] gap-y-[8px] px-[12px] pt-[6px] pb-[14px]" data-dots-pinned>
            {list.pinned.map((dot) => (
              <PinnedDot
                key={dot.id}
                dot={dot}
                preview={pinnedPreview}
                selected={!showingComputer && selectedId === dot.id}
                unread={unread(dot)}
                wentWell={wentWell(dot)}
                renaming={ask?.kind === 'rename' && ask.id === dot.id}
                onDoneRenaming={() => setAsk(null)}
                onOpen={() => open(dot)}
                menu={(close) => <DotMenu dot={dot} dots={dots} unread={unread(dot)} groups={groups} close={close} {...actions(dot)} />}
              />
            ))}
          </div>
        )}
        {!searching && groupSection('Groups', dotGroupsList.filter((g) => !g.pinned))}
        {ask?.kind === 'section' && (
          <NameField
            label="New section"
            placeholder="Section name"
            initial=""
            onDone={(name) => {
              setAsk(null)
              if (name) void setDotGroup(ask.id, name)
            }}
          />
        )}
        {list.sections.map((s) => (
          <section key={s.title} aria-label={s.title} data-dots-section={s.title}>
            <h3 className="dots-section-title px-[19px] pt-[12px] pb-[9px] text-[13.5px] leading-[18px] font-normal">{s.title}</h3>
            <div className="flex flex-col gap-[2px] px-[8px]">
              {s.dots.map((dot) => (
                <DotRow
                  key={dot.id}
                  dot={dot}
                  preview={dotPreview(dot, dot.real ? chatOf(dot) : dotChat(dot))}
                  selected={!showingComputer && selectedId === dot.id}
                  unread={unread(dot)}
                  wentWell={wentWell(dot)}
                  renaming={ask?.kind === 'rename' && ask.id === dot.id}
                  onDoneRenaming={() => setAsk(null)}
                  onOpen={() => open(dot)}
                  onPin={actions(dot).pin}
                  menu={(close) => <DotMenu dot={dot} dots={dots} unread={unread(dot)} groups={groups} close={close} {...actions(dot)} />}
                />
              ))}
            </div>
          </section>
        ))}
        {searching && query && !list.sections.length && <p className="px-[17px] pt-[12px] text-[12.5px] text-fg3">No {DOT_NAME.dot} called “{query.trim()}”.</p>}
      </div>
      {card && previewDot && (
        <TileCard key={previewDot.id} dot={previewDot} preview={lastDotMessage(previewDot.real ? chatOf(previewDot) : dotChat(previewDot))} card={card} />
      )}
      <div className="flex shrink-0 items-center gap-[6px] pt-[6px] pr-[10px] pb-[10px] pl-[10px]" data-dots-foot>
        <SidebarFooter variant="dots-row" onDotActivity={onActivity} onDotsComputer={DOTS_COMPUTER_ENABLED ? () => openDotsView({ kind: 'computer' }) : undefined} />
        <GridButton dot={showingComputer ? undefined : dots.find((dot) => dot.id === selectedId)} />
      </div>
    </nav>
  )
}

/* ---------------------------------------------------------------- pieces */

function TopButton({ label, pressed, onClick, children, ...rest }: { label: string; pressed?: boolean; onClick: () => void; children: ReactNode } & Record<`data-${string}`, unknown>) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      onClick={onClick}
      className="dots-round-button sidebar-hover-row grid size-[36px] place-items-center rounded-full"
      {...rest}
    >
      {children}
    </button>
  )
}

function SearchField({ value, onChange, onClose }: { value: string | null; onChange: (v: string) => void; onClose: () => void }) {
  return (
    <div className="shrink-0 px-[10px] pb-[8px]">
      <label className="dots-search flex h-[32px] items-center gap-[7px] rounded-[10px] px-[10px]">
        <Search size={14} strokeWidth={1.8} aria-hidden className="shrink-0 text-fg3" />
        <input
          autoFocus
          value={value ?? ''}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Escape') onClose() }}
          placeholder={`Search ${DOT_NAME.dots}`}
          aria-label={`Search ${DOT_NAME.dots}`}
          className="min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-fg3"
          data-dots-search
        />
      </label>
    </div>
  )
}

/** One-line name input: Enter saves, Escape or leaving it cancels. */
function NameField({ label, placeholder, initial, onDone, className }: { label: string; placeholder: string; initial: string; onDone: (name: string) => void; className?: string }) {
  const [v, setV] = useState(initial)
  const done = useRef(false)
  const finish = (name: string) => {
    if (done.current) return
    done.current = true
    onDone(name.trim())
  }
  return (
    <input
      autoFocus
      value={v}
      aria-label={label}
      placeholder={placeholder}
      onChange={(e) => setV(e.target.value)}
      onFocus={(e) => e.currentTarget.select()}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') finish(v)
        if (e.key === 'Escape') finish('')
      }}
      onBlur={() => finish(v === initial ? '' : v)}
      onClick={(e) => e.stopPropagation()}
      className={cx('dots-name-field no-drag rounded-[7px] px-[6px] text-[13px] text-fg outline-none', className ?? 'mx-[10px] mb-[6px] h-[30px] w-[calc(100%-20px)]')}
      data-dots-name-field
    />
  )
}

/** Right-click or the context-menu key opens the menu at the pointer. */
function useRowMenu() {
  const ref = useRef<HTMLButtonElement>(null)
  const [at, setAt] = useState<{ x: number; y: number } | null>(null)
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  const props = {
    ref,
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault()
      setAt({ x: e.clientX, y: e.clientY })
      setOpen(true)
    },
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
        e.preventDefault()
        setAt(null)
        setOpen(true)
      }
    }
  }
  return { ref, at, open, close, props }
}

function PinnedDot({ dot, preview, selected, unread, wentWell, renaming, onDoneRenaming, onOpen, menu }: {
  dot: Dot
  preview: ReturnType<typeof usePinnedPreview>
  selected: boolean
  unread: boolean
  wentWell: boolean
  renaming: boolean
  onDoneRenaming: () => void
  onOpen: () => void
  menu: (close: () => void) => ReactNode
}) {
  const m = useRowMenu()
  const status = statusOf(dot, unread)
  const look = useHoverLook('face')
  const off = m.open || renaming
  return (
    <>
      <button
        type="button"
        {...m.props}
        onContextMenu={(e) => { preview.dismiss(); m.props.onContextMenu(e) }}
        onKeyDown={(e) => {
          if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) preview.dismiss()
          m.props.onKeyDown(e)
        }}
        onPointerEnter={(e) => {
          if (e.pointerType === 'touch') return
          e.currentTarget.dataset.hovered = ''
          if (off || e.buttons) return
          look.onPointerEnter(e)
          preview.enter(dot.id, e.currentTarget)
        }}
        onPointerMove={(e) => { if (look.looking) look.onPointerMove(e) }}
        onPointerLeave={(e) => {
          if (e.pointerType === 'touch') return
          delete e.currentTarget.dataset.hovered
          look.onPointerLeave()
          preview.leave(dot.id)
        }}
        onPointerDown={preview.dismiss}
        onPointerCancel={(e) => {
          delete e.currentTarget.dataset.hovered
          look.onPointerLeave()
          preview.dismiss()
        }}
        onDragStart={preview.dismiss}
        aria-label={dot.name}
        aria-description={[dot.primary ? 'Primary Bot' : '', status ? STATUS_WORDS[status] : ''].filter(Boolean).join(', ') || undefined}
        aria-current={selected ? 'page' : undefined}
        onClick={() => { preview.dismiss(); onOpen() }}
        className={cx('dots-pinned-dot sidebar-hover-row no-drag flex min-w-0 flex-col items-center rounded-[12px] pt-[8px] pb-[6px]', selected && 'is-selected', m.open && 'is-menu')}
        data-dots-pinned-dot={dot.id}
        data-dots-avatar={dot.id}
      >
        <span aria-hidden className="relative flex" data-dots-face>
          <SidebarDotAvatar wentWell={wentWell} dot={dot} size={55} looking={look.looking && !off} pointer={look.pointer} />
          {dot.primary && (
            <span className="dots-you-star absolute -right-[1px] -bottom-[1px] grid size-[16px] place-items-center rounded-full" data-dots-primary={dot.id} title="Primary Bot">
              <svg viewBox="0 0 10 10" width="8" height="8" aria-hidden><path d="M5 .6l1.3 2.7 3 .4-2.2 2.1.5 3L5 7.4 2.4 8.8l.5-3L.7 3.7l3-.4z" fill="currentColor" /></svg>
            </span>
          )}
          {status && <span className={cx('dots-status-dot absolute right-[1px] size-[10px] rounded-full', dot.primary ? 'top-[2px]' : 'bottom-[2px]')} data-state={status} data-dots-badge={STATUS_WORDS[status]} />}
        </span>
        {renaming ? (
          <NameField label={`Rename ${dot.name}`} placeholder="Name" initial={dot.name} className="mt-[3px] h-[20px] w-[60px] text-center text-[11.5px]" onDone={(n) => { onDoneRenaming(); if (n && n !== dot.name) void renameDot(dot.id, n) }} />
        ) : (
          <span className="dots-pinned-name mt-[5px] w-full truncate px-[4px] text-center text-[12px] leading-[17px]">{dot.name}</span>
        )}
      </button>
      <Menu open={m.open} onClose={m.close} anchor={m.ref} point={m.at} side="bottom" label={dot.name} width={dot.primary ? 228 : 188} look="soft">
        {menu(m.close)}
      </Menu>
    </>
  )
}

function TileCard({ dot, preview, card }: { dot: Dot; preview: string; card: NonNullable<ReturnType<typeof usePinnedPreview>['card']> }) {
  return createPortal(
    <div
      aria-hidden="true"
      className="dots-tile-card pointer-events-none fixed z-[60] max-w-[calc(100vw-16px)] rounded-[12px] px-[10px] py-[10px]"
      style={{ width: CARD_WIDTH, left: card.x, top: `clamp(48px, ${card.y}px, 100vh - 48px)`, transitionDuration: `${CARD_FADE_MS}ms` }}
      data-left={card.left || undefined}
      data-shown={card.shown || undefined}
      data-dots-tile-card={dot.id}
    >
      <div className="flex items-center gap-[6px]">
        <span aria-hidden className="flex shrink-0"><DotAvatar dot={dot} size={15} live={false} state="idle" /></span>
        <span className="min-w-0 truncate text-[13px] leading-[18px] font-medium">{dot.name}</span>
      </div>
      {preview && <p className="dots-row-preview mt-[3px] line-clamp-2 break-words text-[13px] leading-[18px]">{preview}</p>}
    </div>,
    card.host
  )
}

function DotRow({ dot, preview, selected, unread, wentWell, renaming, onDoneRenaming, onOpen, onPin, menu }: {
  dot: Dot
  preview: string
  selected: boolean
  unread: boolean
  wentWell: boolean
  renaming: boolean
  onDoneRenaming: () => void
  onOpen: () => void
  onPin: () => void
  menu: (close: () => void) => ReactNode
}) {
  const m = useRowMenu()
  const status = statusOf(dot, unread)
  const look = useHoverLook()
  const hover = useRowHover()
  const reduce = reduceMotionOn(useController().state.settings.appearance.reduceMotion)
  return (
    <div className="sidebar-hover-group group/dot-row relative" onPointerEnter={hover.enter} onPointerLeave={hover.leave} onFocus={hover.enter} onBlur={hover.leave}>
      <button
        type="button"
        {...m.props}
        aria-label={dot.name}
        aria-description={[dot.primary ? 'Primary Bot' : '', status ? STATUS_WORDS[status] : ''].filter(Boolean).join(', ') || undefined}
        aria-current={selected ? 'page' : undefined}
        onClick={onOpen}
        className={cx('dots-row sidebar-hover-row no-drag flex h-[56px] w-full min-w-0 items-center gap-[12.5px] rounded-[12px] pr-[12px] pl-[12.5px] text-left', !renaming && 'group-hover/dot-row:pr-[34px] group-has-[:focus-visible]/dot-row:pr-[34px]', selected && 'is-selected', m.open && 'is-menu')}
        data-dots-row={dot.id}
        data-dots-avatar={dot.id}
      >
        <span aria-hidden className="relative flex shrink-0" onPointerEnter={look.onPointerEnter} onPointerMove={look.onPointerMove} onPointerLeave={look.onPointerLeave} data-dots-face>
          <SidebarDotAvatar wentWell={wentWell} dot={dot} size={33} looking={look.looking} pointer={look.pointer} />
          {dot.primary && <span className="dots-you-star absolute -right-[1px] -bottom-[1px] grid size-[13px] place-items-center rounded-full" data-dots-primary={dot.id} title="Primary Bot"><Star size={8} fill="currentColor" /></span>}
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          {renaming ? (
            <NameField label={`Rename ${dot.name}`} placeholder="Name" initial={dot.name} className="-ml-[6px] h-[20px] w-full font-semibold" onDone={(n) => { onDoneRenaming(); if (n && n !== dot.name) void renameDot(dot.id, n) }} />
          ) : (
            <MarqueeText text={dot.name} hover={hover} reduce={reduce} className="dots-row-name text-[14px] leading-[20px] font-medium" />
          )}
          <span className="dots-row-preview truncate text-[13.5px] leading-[20px]">{preview}</span>
        </span>
        {status && <span aria-hidden className={cx('dots-status-dot size-[7.5px] shrink-0 rounded-full', !renaming && 'group-hover/dot-row:hidden group-has-[:focus-visible]/dot-row:hidden')} data-state={status} data-dots-badge={STATUS_WORDS[status]} />}
      </button>
      {!renaming && (
        <div className="sidebar-hover-affordance pointer-events-none absolute inset-y-0 right-[4px] flex items-center opacity-0 group-hover/dot-row:pointer-events-auto group-hover/dot-row:opacity-100 group-has-[:focus-visible]/dot-row:pointer-events-auto group-has-[:focus-visible]/dot-row:opacity-100">
          <IconButton label={`Pin ${dot.name}`} size="sm" onClick={onPin}><Pin {...I} /></IconButton>
        </div>
      )}
      <Menu open={m.open} onClose={m.close} anchor={m.ref} point={m.at} side="bottom" label={dot.name} width={dot.primary ? 228 : 188} look="soft">
        {menu(m.close)}
      </Menu>
    </div>
  )
}

type DotStatusMark = 'waiting' | 'working' | 'unread'
const STATUS_WORDS: Record<DotStatusMark, string> = { waiting: 'Needs you', working: 'Working', unread: 'New message' }
function statusOf(dot: Dot, unread: boolean): DotStatusMark | null {
  return dot.status === 'waiting' ? 'waiting' : unread ? 'unread' : dot.status === 'working' ? 'working' : null
}

interface DotActions {
  pin: () => void
  move: (group: string) => void
  newSection: () => void
  toggleUnread: () => void
  rename: () => void
  copyId: () => void
  hide: () => void
  remove: () => void
}

/** the row menu, same items, same order, same dividers. Delete asks once, in the menu. */
function DotMenu({ dot, dots, unread, groups, close, ...a }: DotActions & { dot: Dot; dots: Dot[]; unread: boolean; groups: string[]; close: () => void }) {
  const [confirm, setConfirm] = useState(false)
  const { showToast } = useController()
  const makePrimary = (id: string) => {
    void dotsApi()?.update({ id, primary: true }).catch((e: unknown) => showToast(e instanceof Error ? e.message : 'Could not change the primary Bot.'))
  }
  const run = (f: () => void) => () => {
    close()
    f()
  }
  if (confirm) {
    return (
      <div data-dots-delete-ask>
        <p className="px-[10px] pt-[6px] pb-[4px] text-[12.5px] leading-[17px] text-fg2">Delete {dot.name}? Its chat goes; its notes folder stays.</p>
        <MenuItem danger icon={<Trash2 {...I} />} label={`Delete ${dot.name}`} onSelect={run(a.remove)} />
        <MenuItem label="Cancel" onSelect={() => setConfirm(false)} />
      </div>
    )
  }
  return (
    <div data-dots-menu={dot.id}>
      {dot.primary ? (
        <MenuSub icon={<Star {...I} />} label="Replace with different Bot" width={196}>
          {dots.filter((other) => other.id !== dot.id).map((other) => (
            <MenuItem key={other.id} label={other.name} onSelect={run(() => makePrimary(other.id))} />
          ))}
          {dots.length <= 1 && <MenuItem label="No other Bots yet" disabled />}
        </MenuSub>
      ) : <MenuItem icon={<Star {...I} />} label="Make primary" onSelect={run(() => makePrimary(dot.id))} />}
      <MenuItem icon={dot.pinned ? <PinOff {...I} /> : <Pin {...I} />} label={dot.pinned ? 'Unpin' : 'Pin'} onSelect={run(a.pin)} />
      <MenuSub icon={<Folder {...I} />} label="Move to" width={176}>
        {groups.map((g) => (
          <MenuItem key={g} icon={<Folder {...I} />} label={g} selected={dot.group === g} onSelect={run(() => a.move(g))} />
        ))}
        <MenuItem icon={<Folder {...I} />} label={UNASSIGNED} selected={!dot.group} onSelect={run(() => a.move(''))} />
        <MenuSeparator />
        <MenuItem icon={<FolderPlus {...I} />} label="Create section" onSelect={run(a.newSection)} />
      </MenuSub>
      <MenuItem icon={<Bell {...I} />} label={unread ? 'Mark as read' : 'Mark as unread'} onSelect={run(a.toggleUnread)} />
      <MenuItem icon={<AppWindow {...I} />} label="New window" disabled />
      <MenuSeparator />
      <MenuItem icon={<SquarePen {...I} />} label={`Rename ${DOT_NAME.Dot}`} onSelect={run(a.rename)} />
      <MenuSeparator />
      <MenuItem icon={<Copy {...I} />} label="Copy conversation ID" onSelect={run(a.copyId)} />
      <MenuSeparator />
      <MenuItem icon={dot.hidden ? <Eye {...I} /> : <EyeOff {...I} />} label={dot.hidden ? 'Show in sidebar' : 'Hide from sidebar'} onSelect={run(a.hide)} />
      <MenuItem danger icon={<Trash2 {...I} />} label="Delete" onSelect={() => setConfirm(true)} />
    </div>
  )
}

function GridButton({ dot }: { dot?: Dot }) {
  const ref = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [appsOpen, setAppsOpen] = useState(false)
  const label = `More of ${EDITION.name}`
  return (
    <>
      <button
        ref={ref}
        type="button"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={cx('dots-round-button sidebar-hover-row no-drag grid size-[36px] shrink-0 place-items-center rounded-full', open && 'is-open')}
        data-dots-grid
      >
        <Grid2x2Plus size={17} strokeWidth={1.7} />
      </button>
      <Menu open={open} onClose={() => setOpen(false)} anchor={ref} side="top" align="end" width={260} label={label} className="dots-grid-menu">
        <MenuItem
          icon={<Store size={18} strokeWidth={1.7} />}
          label="Bot Marketplace"
          hint="Add ready-made bots"
          onSelect={() => { setOpen(false); openDotsView({ kind: 'market' }) }}
        />
        <MenuItem
          icon={<Plug size={18} strokeWidth={1.7} />}
          label="Connected apps"
          hint="Gmail, GitHub and Calendar"
          onSelect={() => { setOpen(false); setAppsOpen(true) }}
        />
      </Menu>
      {appsOpen && <ConnectedAppsPanel dot={dot} onClose={() => {
        setAppsOpen(false)
        ref.current?.focus()
      }} />}
    </>
  )
}

/** A group in the sidebar: its bots stacked; hovered, they all look at you and follow the pointer. */
function GroupRow({ group, members, on, preview }: { group: DotGroup; members: Dot[]; on: boolean; preview: string }) {
  const { id, name, pinned } = group
  const { showToast } = useController()
  const look = useHoverLook()
  const menu = useRowMenu()
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const pin = async () => {
    menu.close()
    try {
      if (!await actOnGroup(id, pinned ? 'unpin' : 'pin')) showToast('That group is gone.')
    } catch {
      showToast('Could not update the group.')
    }
  }
  const askDelete = () => {
    menu.close()
    setConfirm(true)
  }
  const cancel = () => {
    setConfirm(false)
    menu.ref.current?.focus()
  }
  const remove = async () => {
    setBusy(true)
    try {
      if (!await actOnGroup(id, 'delete')) return showToast('That group is gone.')
      let undo: Promise<boolean> | undefined
      showToast('Group deleted', {
        label: 'Undo',
        run: () => {
          if (undo) return
          undo = actOnGroup(id, 'undo')
          void undo.then((restored) => {
            if (restored && on) openDotsView({ kind: 'group', id })
            showToast(restored ? 'Group restored' : 'That group can no longer be restored.')
          }, () => showToast('Could not restore the group.'))
        }
      })
    } catch {
      showToast('Could not delete the group.')
    } finally {
      setBusy(false)
    }
  }
  const PinIcon = pinned ? PinOff : Pin
  const pinLabel = pinned ? 'Unpin group' : 'Pin group'
  const hover = useRowHover()
  const reduce = reduceMotionOn(useController().state.settings.appearance.reduceMotion)
  return (
    <div>
      <div className="sidebar-hover-group group/group-row relative" onPointerEnter={hover.enter} onPointerLeave={hover.leave} onFocus={hover.enter} onBlur={hover.leave}>
        <button type="button" {...menu.props} aria-label={name} aria-current={on ? 'page' : undefined} onClick={() => openDotsView({ kind: 'group', id })}
          className={cx('dots-row sidebar-hover-row no-drag flex h-[56px] w-full min-w-0 items-center gap-[12px] rounded-[12px] pr-[12px] pl-[12.5px] text-left group-hover/group-row:pr-[59px] group-has-[:focus-visible]/group-row:pr-[59px]', on && 'is-selected', menu.open && 'is-menu')} data-dots-group-row={id}>
          <span className="flex shrink-0" onPointerEnter={look.onPointerEnter} onPointerMove={look.onPointerMove} onPointerLeave={look.onPointerLeave} data-dots-face>
            <StackedAvatars dots={members} size={27} looking={look.looking} pointer={look.pointer} />
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <MarqueeText text={name} hover={hover} reduce={reduce} className="dots-row-name text-[14px] leading-[20px] font-medium" />
            <span className="dots-row-preview truncate text-[13.5px] leading-[20px]">{preview}</span>
          </span>
        </button>
        <div className="sidebar-hover-affordance pointer-events-none absolute inset-y-0 right-[4px] flex items-center gap-px opacity-0 group-hover/group-row:pointer-events-auto group-hover/group-row:opacity-100 group-has-[:focus-visible]/group-row:pointer-events-auto group-has-[:focus-visible]/group-row:opacity-100">
          <IconButton label={pinLabel} size="sm" onClick={() => void pin()}><PinIcon {...I} /></IconButton>
          <IconButton label="Delete group" size="sm" onClick={askDelete}><Trash2 {...I} /></IconButton>
        </div>
      </div>
      <Menu open={menu.open} onClose={menu.close} anchor={menu.ref} point={menu.at} side="bottom" label={name} width={176} look="soft">
        <MenuItem icon={<PinIcon {...I} />} label={pinLabel} onSelect={() => void pin()} />
        <MenuItem danger icon={<Trash2 {...I} />} label="Delete group" onSelect={askDelete} />
      </Menu>
      {confirm && (
        <div className="mx-[4px] mb-[5px] rounded-[8px] bg-pill px-[8px] pt-[6px] pb-[5px]" role="group" aria-label="Delete group?" data-dots-group-confirm
          onKeyDown={(e) => { if (e.key === 'Escape' && !busy) { e.stopPropagation(); cancel() } }}>
          <p className="text-[12.5px] leading-[18px] text-fg2">Delete group? Bots stay.</p>
          <div className="mt-[4px] flex justify-end gap-[4px]">
            <button type="button" autoFocus disabled={busy} onClick={cancel} className="h-[24px] rounded-[5px] px-[7px] text-[12px] text-fg2">Cancel</button>
            <button type="button" disabled={busy} onClick={() => void remove()} className="h-[24px] rounded-[5px] px-[7px] text-[12px] text-red">Delete</button>
          </div>
        </div>
      )}
    </div>
  )
}
