/**
 * The menu of the folder button under the message box (sizes set 2026-12-22):
 * where the work runs (this computer or the cloud), a search box, "No folder", the user's folders, then the way to
 * add one. The keyboard stays in the search box: arrows light a row, Enter picks it, Escape closes.
 * A task that has started stays in its folder, so inside a chat the same panel holds two actions instead.
 */
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { RiAddLargeLine, RiAddLine, RiCheckLine, RiFolder2Line, RiFolderOpenLine } from '@remixicon/react'
import { useController } from '../state/controller'
import type { Project } from '../types'
import { filterFolders, stepRow } from '../lib/folder-filter'
import { fileManager, thisComputer } from '../lib/platform'
import { CloudSoon } from './codex/SessionList'
import { CloudGlyph, LaptopGlyph } from './ui/LookIcon'
import { Menu, MenuItem } from './ui/Menu'
import { Tooltip } from './ui/Tooltip'
import { WorkspaceGlyph } from './WorkspaceIcon'

const WIDTH = 320
type Place = 'local' | 'cloud'

interface PanelProps {
  open: boolean
  onClose: () => void
  anchor: RefObject<HTMLButtonElement | null>
}

export function FolderPicker({ open, onClose, anchor, current }: PanelProps & { current: Project | null }) {
  return (
    <Menu open={open} onClose={onClose} anchor={anchor} side="top" align="center" keepSide interactive exact label="Folder" width={WIDTH} className="folder-menu">
      <Picker onClose={onClose} anchor={anchor} current={current} />
    </Menu>
  )
}

interface Row { id: string; label: string; icon: ReactNode; path?: string; checked?: boolean; pick: () => void }

function Picker({ onClose, anchor, current }: Omit<PanelProps, 'open'> & { current: Project | null }) {
  const { state, dispatch, chooseFolder } = useController()
  const id = useId()
  const [place, setPlace] = useState<Place>('local')
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(-1)
  const search = useRef<HTMLInputElement | null>(null)
  const list = useRef<HTMLDivElement | null>(null)
  const panel = useRef<HTMLDivElement | null>(null)
  const [height, setHeight] = useState(0)
  const [moved, setMoved] = useState(false)

  const choose = (projectId: string | null) => {
    onClose()
    anchor.current?.focus({ preventScroll: true })
    dispatch({ type: 'task/new', projectId })
  }
  const found = filterFolders(state.projects, query)
  const folders: Row[] = [
    ...(query.trim() ? [] : [{ id: 'none', label: 'No folder', icon: <RiFolder2Line size={14} />, checked: !current, pick: () => choose(null) }]),
    ...found.map((p) => ({ id: p.id, label: p.name, path: p.path, icon: <WorkspaceGlyph project={p} size={14} />, checked: current?.id === p.id, pick: () => choose(p.id) }))
  ]
  const actions: Row[] = [{ id: 'add', label: 'Choose a folder…', icon: <RiAddLine size={14} />, pick: () => { onClose(); void chooseFolder() } }]
  const rows = [...folders, ...actions]

  // The rows fade out where there is more to scroll to.
  const fade = () => {
    const el = list.current
    if (!el) return
    el.toggleAttribute('data-more-above', el.scrollTop > 1)
    el.toggleAttribute('data-more-below', el.scrollTop + el.clientHeight < el.scrollHeight - 1)
  }
  useLayoutEffect(() => {
    list.current?.querySelector('[aria-checked="true"]')?.scrollIntoView?.({ block: 'nearest' })
    // The panel gets its height a moment after it opens (its place in the window), so the fades follow the list's size.
    const el = list.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const sized = new ResizeObserver(fade)
    sized.observe(el)
    return () => sized.disconnect()
  }, [place])
  useLayoutEffect(fade)

  const light = (i: number) => {
    setActive(i)
    document.getElementById(`${id}-${rows[i]?.id}`)?.scrollIntoView?.({ block: 'nearest' })
  }
  const go = (to: Place) => {
    // The cloud has less to show: the panel keeps its height, so the two places stay under the pointer.
    if (to !== place) setHeight(to === 'cloud' ? panel.current?.offsetHeight ?? 0 : 0)
    if (to !== place) setMoved(true)
    setPlace(to)
    setQuery('')
    setActive(-1)
    if (to === 'local') requestAnimationFrame(() => search.current?.focus())
  }
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // An input method's own Enter and arrows choose its letters, not a folder.
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Tab') {
      // Tab goes round inside the panel: the two places and the search box.
      e.preventDefault()
      const stops = [...e.currentTarget.querySelectorAll<HTMLElement>('button, input')]
      const at = stops.indexOf(document.activeElement as HTMLElement)
      stops[stepRow(at, stops.length, e.shiftKey ? -1 : 1)]?.focus()
    } else if (e.target === search.current && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault()
      light(stepRow(active, rows.length, e.key === 'ArrowDown' ? 1 : -1))
    } else if (e.target === search.current && e.key === 'Enter') {
      e.preventDefault()
      rows[active]?.pick()
    }
  }
  const row = (r: Row, i: number, action = false) => (
    <div
      key={r.id}
      id={`${id}-${r.id}`}
      role={action ? 'menuitem' : 'menuitemradio'}
      aria-checked={action ? undefined : r.checked}
      title={r.path}
      data-active={i === active || undefined}
      data-folder-row={r.id}
      className={action ? 'sidebar-hover-row folder-row is-action' : 'sidebar-hover-row folder-row'}
      onMouseDown={(e) => e.preventDefault()}
      onMouseMove={() => { if (i !== active) setActive(i) }}
      onClick={r.pick}
    >
      <span className="folder-row-icon" aria-hidden>{r.icon}</span>
      <span className="min-w-0 flex-1 truncate">{r.label}</span>
      {r.checked && <RiCheckLine size={14} className="shrink-0" aria-hidden />}
    </div>
  )
  const tab = (to: Place, label: string, icon: ReactNode) => (
    <Tooltip label={label} side="top">
      <button type="button" role="tab" aria-selected={place === to} aria-label={label} className="folder-place" data-folder-place={to} onClick={() => go(to)}>{icon}</button>
    </Tooltip>
  )

  return (
    <div ref={panel} className="folder-panel" style={{ minHeight: height || undefined }} onKeyDown={onKeyDown} data-folder-picker>
      <div role="tablist" aria-label="Where the work runs" className="folder-places" data-at={place} data-moved={moved || undefined}>
        {tab('local', thisComputer(), <LaptopGlyph />)}
        {tab('cloud', 'Cloud sessions', <CloudGlyph />)}
      </div>
      {place === 'cloud' ? <CloudSoon className="folder-soon" /> : (
        <>
          <input
            ref={search}
            data-autofocus
            className="folder-search"
            value={query}
            spellCheck={false}
            autoComplete="off"
            placeholder={`Search names or paths on ${thisComputer()}…`}
            aria-label="Search folders by name or path"
            aria-controls={`${id}-rows`}
            aria-activedescendant={rows[active] ? `${id}-${rows[active].id}` : undefined}
            onChange={(e) => {
              setQuery(e.target.value)
              // The first match is lit while the user types, so Enter picks what the user sees lit.
              setActive(e.target.value.trim() && filterFolders(state.projects, e.target.value).length ? 0 : -1)
              if (list.current) list.current.scrollTop = 0
            }}
          />
          <div id={`${id}-rows`} role="menu" aria-label="Folders" className="folder-rows" onMouseLeave={() => setActive(-1)}>
            <div ref={list} role="none" className="folder-list" onScroll={fade}>
              {folders.map((r, i) => row(r, i))}
              {folders.length === 0 && <p role="status" className="folder-empty">No matching folders.</p>}
            </div>
            <div role="none" className="folder-actions">{actions.map((r, i) => row(r, folders.length + i, true))}</div>
          </div>
        </>
      )}
    </div>
  )
}

/** The same panel inside a chat: show the folder, or start a new task somewhere else. */
export function ChatFolderMenu({ open, onClose, anchor, dir }: PanelProps & { dir: string | undefined }) {
  const { host, chooseFolder } = useController()
  return (
    <Menu open={open} onClose={onClose} anchor={anchor} side="top" align="center" exact label="Folder" width={WIDTH} className="folder-menu">
      <div title={dir}>
        <MenuItem
          icon={<RiFolderOpenLine size={14} />}
          label={`Show in ${fileManager()}`}
          onSelect={() => {
            onClose()
            if (dir) void host.openIn?.(dir, 'finder').catch(() => undefined)
          }}
        />
      </div>
      <MenuItem
        icon={<RiAddLargeLine size={14} />}
        label="New task in another folder…"
        onSelect={() => {
          onClose()
          void chooseFolder()
        }}
      />
      <p className="folder-note">A task stays in the folder it started in.</p>
    </Menu>
  )
}
