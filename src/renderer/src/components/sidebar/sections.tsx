/**
 * The Code sidebar's projects: "New project" (a
 * name and a colour dot), drag a chat onto a project, rename / recolour / delete / fold one. A
 * project only groups chats in the list (`Chat.groupId`); where a chat runs never changes, so a
 * chat dragged out of a project goes back to its folder's section, or Chats.
 * Pinned chats have their own section on top: it folds like a project and remembers it across restarts.
 */
import { useLayoutEffect, useRef, useState, type DragEvent, type ReactNode, type RefObject } from 'react'
import { ChevronRight, MoreHorizontal, Palette, Pencil, Plus, Trash2 } from 'lucide-react'
import { ICON_COLORS } from '@shared/project-icon'
import type { Chat, SidebarGroup } from '../../types'
import { useController } from '../../state/controller'
import { groupChats, groupOf, pinnedChats, type AppState } from '../../state/store'
import { CHAT_DRAG_TYPE } from '../../lib/split-layout'
import { draggedChat } from '../../state/chat-drag'
import { WORKSPACE_CAP } from '../../lib/sidebar-cap'
import { Collapse } from '../ui/Collapse'
import { IconButton } from '../ui/IconButton'
import { Menu, MenuItem, MenuSeparator, MenuSub } from '../ui/Menu'
import { cx } from '../ui/cx'
import { hueFill } from '../../lib/hue'

/** A project's colours: Helm's muted folder tints (no green). */
export const GROUP_COLORS = ICON_COLORS

/** Is this chat listed somewhere a drop can move it from? */
const movable = (chat: Chat | undefined): chat is Chat => !!chat && !chat.remote

/**
 * A section that takes a dragged chat. `accept` says whether this chat may land here; the browser
 * keeps the drag's data unreadable until the drop, so it asks `draggedChat()`.
 */
export function useChatDrop(accept: (chat: Chat, state: AppState) => boolean, onDrop: (chat: Chat) => void) {
  const { state } = useController()
  const [over, setOver] = useState(false)
  const depth = useRef(0)
  const take = (e: DragEvent): Chat | null => {
    if (!e.dataTransfer.types.includes(CHAT_DRAG_TYPE)) return null
    const chat = state.chats[draggedChat() ?? '']
    return movable(chat) && accept(chat, state) ? chat : null
  }
  const props = {
    onDragEnter: (e: DragEvent) => {
      if (!take(e)) return
      depth.current += 1
      setOver(true)
    },
    onDragOver: (e: DragEvent) => {
      if (!take(e)) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
    },
    onDragLeave: () => {
      depth.current = Math.max(0, depth.current - 1)
      if (depth.current === 0) setOver(false)
    },
    onDrop: (e: DragEvent) => {
      const chat = take(e)
      depth.current = 0
      setOver(false)
      if (!chat) return
      e.preventDefault()
      onDrop(chat)
    }
  }
  return { over, props }
}

/** One of the user's projects: its dot and name (click folds it), its chats, a drop target for chats. */
export function GroupRows({ group, renderChats }: { group: SidebarGroup; renderChats: (chats: Chat[], list: string, base: number) => ReactNode }) {
  const { state, dispatch } = useController()
  // Its pinned chats show in the Pinned section instead (they come back here when unpinned).
  const chats = groupChats(state, group.id).filter((c) => !c.pinned)
  const [menu, setMenu] = useState<{ point: { x: number; y: number } | null } | null>(null)
  const [renaming, setRenaming] = useState(false)
  const more = useRef<HTMLButtonElement | null>(null)
  const drop = useChatDrop((chat, s) => groupOf(s, chat)?.id !== group.id, (chat) => dispatch({ type: 'chat/move-group', id: chat.id, groupId: group.id }))
  return (
    <section className={cx('mb-[2px] rounded-[10px]', drop.over && 'section-drop')} aria-label={group.name} data-group={group.name} {...drop.props}>
      <div
        className={cx('sidebar-hover-row group flex h-[30px] items-center rounded-[inherit] pr-[8px] pl-[17px]', menu && 'is-menu')}
        onContextMenu={(e) => {
          e.preventDefault()
          setMenu({ point: { x: e.clientX, y: e.clientY } })
        }}
      >
        {renaming ? (
          <NameField initial={group.name} label="Project name" onDone={(name) => { if (name !== null) dispatch({ type: 'group/rename', id: group.id, name }); setRenaming(false) }} />
        ) : (
          <button
            type="button"
            onClick={() => dispatch({ type: 'group/toggle', id: group.id })}
            onDoubleClick={() => setRenaming(true)}
            aria-expanded={!group.collapsed}
            className="dots-section-title flex h-full min-w-0 flex-1 items-center gap-[7px] text-left text-[12px]"
            data-section-toggle
          >
            <span aria-hidden data-project-dot className="size-[8px] shrink-0 rounded-full" style={hueFill(group.color)} />
            <span className="truncate">{group.name}</span>
            <ChevronRight size={12} strokeWidth={1.8} className={cx('shrink-0 transition-transform duration-150', group.collapsed ? '' : 'rotate-90 opacity-0 group-hover:opacity-100')} />
          </button>
        )}
        <span className={cx('sidebar-hover-affordance flex shrink-0 items-center', menu ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 has-[:focus-visible]:opacity-100')}>
          <IconButton ref={more} label={`${group.name} options`} size="sm" active={!!menu} onClick={() => setMenu((m) => (m ? null : { point: null }))}>
            <MoreHorizontal size={14} strokeWidth={1.5} />
          </IconButton>
        </span>
      </div>
      <Menu open={!!menu} onClose={() => setMenu(null)} anchor={more} point={menu?.point ?? null} label={`${group.name} options`} width={210}>
        <MenuItem icon={<Pencil size={15} strokeWidth={1.5} />} label="Rename" onSelect={() => { setMenu(null); setRenaming(true) }} />
        <MenuSub icon={<Palette size={15} strokeWidth={1.5} />} label="Colour" width={170}>
          {GROUP_COLORS.map((color, i) => (
            <MenuItem
              key={color}
              icon={<span aria-hidden className="size-[10px] rounded-full" style={hueFill(color)} />}
              label={COLOR_NAMES[i] ?? color}
              selected={group.color === color}
              onSelect={() => { setMenu(null); dispatch({ type: 'group/set-color', id: group.id, color }) }}
            />
          ))}
        </MenuSub>
        <MenuSeparator />
        <MenuItem
          danger
          icon={<Trash2 size={15} strokeWidth={1.5} />}
          label="Delete project"
          hint="Its chats stay, back where they were"
          onSelect={() => { setMenu(null); dispatch({ type: 'group/remove', id: group.id }) }}
        />
      </Menu>
      <Collapse open={!group.collapsed}>
        <div className="flex flex-col gap-[1px] px-[8px]">
          {chats.length === 0 ? (
            <div className="py-[4px] pl-[10px] text-[12px] text-fg4">Drag chats here</div>
          ) : renderChats(chats, `group:${group.id}`, WORKSPACE_CAP)}
        </div>
      </Collapse>
    </section>
  )
}

const COLOR_NAMES = ['Blue', 'Amber', 'Indigo', 'Violet', 'Pink', 'Sky', 'Red', 'Grey']

/** "New project": a row that becomes a name field with the colour dots under it. */
export function NewProjectRow({ onAddFolder }: { onAddFolder: () => void }) {
  const { state, dispatch } = useController()
  const [open, setOpen] = useState(false)
  const [color, setColor] = useState<string>(GROUP_COLORS[state.groups.length % GROUP_COLORS.length]!)
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => {
          setColor(GROUP_COLORS[state.groups.length % GROUP_COLORS.length]!)
          setOpen(true)
        }}
        className="dots-row sidebar-hover-row mx-[8px] flex h-[30px] w-[calc(100%-16px)] items-center gap-[8px] rounded-[8px] pl-[10px] text-left text-[13px] text-fg3"
        data-new-project
      >
        <Plus size={14} strokeWidth={1.6} className="shrink-0" />
        New project
      </button>
    )
  }
  const create = (name: string | null) => {
    setOpen(false)
    const clean = name?.trim()
    if (!clean) return
    dispatch({ type: 'group/add', group: { id: `g_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name: clean, color } })
  }
  return (
    <div className="mx-[8px] mb-[4px] rounded-[10px] bg-ink/[0.04] px-[8px] pt-[7px] pb-[8px]" data-new-project-form>
      <div className="flex items-center gap-[7px]">
        <span aria-hidden className="size-[8px] shrink-0 rounded-full" style={hueFill(color)} />
        <NameField initial="" label="Project name" placeholder="Project name" onDone={create} />
      </div>
      <div className="mt-[7px] flex items-center gap-[6px] pl-[15px]" role="radiogroup" aria-label="Project colour">
        {GROUP_COLORS.map((c, i) => (
          <button
            key={c}
            type="button"
            role="radio"
            aria-checked={c === color}
            aria-label={COLOR_NAMES[i] ?? c}
            // Keep the name field focused: a click on a colour must not end the naming.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setColor(c)}
            className={cx('grid size-[16px] place-items-center rounded-full', c === color && 'ring-[1.5px] ring-fg3 ring-offset-[1.5px] ring-offset-frame')}
          >
            <span className="size-[10px] rounded-full" style={hueFill(c)} />
          </button>
        ))}
      </div>
      <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => { setOpen(false); onAddFolder() }} className="mt-[6px] ml-[11px] rounded-[5px] px-[4px] py-[1px] text-[11.5px] text-fg4 hover:text-fg2">
        Or add a folder from this Mac…
      </button>
    </div>
  )
}

/** A name being typed: Enter keeps it, Escape or an empty name cancels (null). */
function NameField({ initial, label, placeholder, onDone }: { initial: string; label: string; placeholder?: string; onDone: (name: string | null) => void }) {
  const done = useRef(false)
  const finish = (name: string | null) => {
    if (done.current) return
    done.current = true
    onDone(name)
  }
  return (
    <input
      autoFocus
      defaultValue={initial}
      aria-label={label}
      placeholder={placeholder}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={(e) => finish(e.currentTarget.value.trim() || null)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') finish(e.currentTarget.value.trim() || null)
        if (e.key === 'Escape') finish(null)
      }}
      className="dots-name-field h-[22px] min-w-0 flex-1 rounded-[6px] px-[6px] text-[12.5px] text-fg outline-none"
    />
  )
}

/**
 * The Pinned section: every pinned chat, newest first, above Projects (Codex keeps pinned threads at
 * the top). The header folds it exactly like a project's (same chevron, same Collapse) and the fold
 * is saved (`AppState.pinnedCollapsed`). Drop a chat here to pin it. Hidden while nothing is pinned.
 */
export function PinnedSection({ renderChats }: { renderChats: (chats: Chat[], list: string, base: number) => ReactNode }) {
  const { state, dispatch } = useController()
  const chats = pinnedChats(state)
  const collapsed = state.pinnedCollapsed
  const drop = useChatDrop((chat) => !chat.pinned, (chat) => dispatch({ type: 'chat/pin', id: chat.id, pinned: true }))
  return (
    <Collapse open={chats.length > 0}>
      <section className={cx('mb-[2px] rounded-[10px]', drop.over && 'section-drop')} aria-label="Pinned" data-pinned-section {...drop.props}>
        <div className="group flex h-[30px] items-center pr-[8px] pl-[17px]">
          <button
            type="button"
            onClick={() => dispatch({ type: 'pinned/toggle' })}
            aria-expanded={!collapsed}
            className="dots-section-title flex h-full min-w-0 flex-1 items-center gap-[7px] text-left text-[12px]"
            data-section-toggle
            data-pinned-toggle
          >
            <span className="truncate">Pinned</span>
            <ChevronRight size={12} strokeWidth={1.8} className={cx('shrink-0 transition-transform duration-150', collapsed ? '' : 'rotate-90 opacity-0 group-hover:opacity-100')} />
          </button>
        </div>
        <Collapse open={!collapsed}>
          <div className="flex flex-col gap-[1px] px-[8px]">{renderChats(chats, 'pinned', WORKSPACE_CAP)}</div>
        </Collapse>
      </section>
    </Collapse>
  )
}

const reducedMotion = (): boolean =>
  document.documentElement.dataset.motion === 'reduce' ||
  (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches)

/** Each chat row's top inside `root` (scroll-proof: the root scrolls with its rows). */
function rowTops(root: HTMLElement): Map<string, number> {
  const base = root.getBoundingClientRect().top
  return new Map([...root.querySelectorAll<HTMLElement>('[data-chat-row]')].map((r) => [r.dataset.chatRow!, r.getBoundingClientRect().top - base]))
}

/**
 * Pin or unpin glides the rows instead of jumping (FLIP): when `key` (the pinned chat ids) changes,
 * the rows' old places are read before React paints the new list, and every row that moved slides
 * from there; a row that is new to the list fades in. Measures only on that change. Reduce Motion: none.
 */
export function useRowGlide(root: RefObject<HTMLElement | null>, key: string): void {
  const seen = useRef(key)
  const before = useRef<Map<string, number> | null>(null)
  // Read during render, while the DOM still shows the old list (only when the key changed).
  if (seen.current !== key && before.current === null && root.current) before.current = rowTops(root.current)
  useLayoutEffect(() => {
    const old = before.current
    before.current = null
    seen.current = key
    const el = root.current
    if (!old || !el || reducedMotion()) return
    for (const [id, top] of rowTops(el)) {
      const row = el.querySelector<HTMLElement>(`[data-chat-row="${CSS.escape(id)}"]`)
      if (!row || typeof row.animate !== 'function') continue
      const was = old.get(id)
      if (was === undefined) row.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: 'ease-out' })
      else if (Math.abs(was - top) > 0.5) row.animate([{ transform: `translateY(${was - top}px)` }, { transform: 'none' }], { duration: 280, easing: 'cubic-bezier(0.2, 0, 0, 1)' })
    }
  }, [key, root])
}
