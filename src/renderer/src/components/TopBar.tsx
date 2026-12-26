/**
 * Main header: folder icon + chat title + "..." (the task menu, `ChatMenu`) on the left;
 * on the right an "open in" button (Finder / VS Code / Terminal) and the
 * panel toggles (Browser, Changes, side panel).
 */
import { useEffect, useRef, useState } from 'react'
import { ChevronDown, Code2, FileDiff, FolderOpen, Globe, ListChecks, MoreHorizontal, PanelBottom, PanelRight, SquareTerminal } from 'lucide-react'
import { MONITOR_LABEL, monitorOpen } from '../features/monitor/Panel'
import type { OpenInApp } from '@shared/ipc'
import { useController, type PanelId } from '../state/controller'
import { IconButton } from './ui/IconButton'
import { Menu, MenuItem } from './ui/Menu'
import { ChatMenu } from './ChatMenu'
import { Tooltip } from './ui/Tooltip'
import { chromeRightEdge } from './WindowChrome'
import { fileManager } from '../lib/platform'
import { cx } from './ui/cx'
import { toggleTerminal, useTerminalUi } from '../features/terminal/store'
import { shortcut } from '../lib/keys'
import { BranchChip } from '../features/copies/Chip'

export function TopBar() {
  const ctl = useController()
  const { ui, setUi, dispatch, flags } = ctl
  // The Needs you inbox has no task of its own in the header.
  const chat = ui.inbox ? null : ctl.selectedChat
  const [menuOpen, setMenuOpen] = useState(flags.openMenu === 'chat')
  const [renaming, setRenaming] = useState(false)
  const anchor = useRef<HTMLButtonElement | null>(null)
  const togglePanel = (p: PanelId) => setUi((u) => ({ panel: u.panel === p ? null : p, ...(p === 'changes' ? { changesTurn: null } : {}) }))
  const dir = chat ? ctl.dirOf(chat) : undefined
  const terminal = useTerminalUi()

  useEffect(() => setRenaming(false), [chat?.id])

  return (
    <header
      // Windows: with no side panel open, the caption buttons sit over this bar's right end.
      className={cx(
        'drag flex h-[40px] shrink-0 items-center gap-[4px] pr-[10px] transition-[padding] duration-200 ease-out',
        !ui.panel && !(chat && ctl.state.settings.taskMonitor.mode === 'fixed' && monitorOpen(chat, ctl.state.settings.taskMonitor, !!ui.panel)) && 'caption-pad'
      )}
      style={{ paddingLeft: ui.sidebarOpen ? 18 : chromeRightEdge() }}
    >
      <div className="flex min-w-0 flex-1 items-center gap-[2px]">
        {chat &&
          (renaming ? (
            <RenameField
              initial={chat.title}
              onDone={(title) => {
                if (title !== null) dispatch({ type: 'chat/rename', id: chat.id, title })
                setRenaming(false)
              }}
            />
          ) : (
            <h1 className="flex min-w-0 items-center gap-[8px] text-[13.5px] text-fg2" title={chat.title}>
              <FolderOpen size={16} strokeWidth={1.5} className="shrink-0 text-fg2" />
              <span className="truncate">{chat.title}</span>
            </h1>
          ))}
        {!renaming && <BranchChip chat={chat} />}
        {chat && !renaming && (
          <>
            <IconButton ref={anchor} label="Task options" size="sm" active={menuOpen} onClick={() => setMenuOpen((o) => !o)} className="ml-[4px]">
              <MoreHorizontal size={17} strokeWidth={1.5} />
            </IconButton>
            <ChatMenu chat={chat} open={menuOpen} onClose={() => setMenuOpen(false)} anchor={anchor} onRename={() => setRenaming(true)} />
          </>
        )}
      </div>
      <div className="flex items-center gap-[4px]">
        {dir && <OpenIn dir={dir} />}
        {chat && (
          <IconButton
            label={MONITOR_LABEL()}
            active={monitorOpen(chat, ctl.state.settings.taskMonitor, !!ui.panel)}
            onClick={() => dispatch({ type: 'monitor/open', id: chat.id, open: !monitorOpen(chat, ctl.state.settings.taskMonitor, !!ui.panel) })}
            data-monitor-toggle
          >
            <ListChecks size={17} strokeWidth={1.5} />
          </IconButton>
        )}
        <IconButton label={ui.panel === 'browser' ? 'Hide browser' : 'Browser'} active={ui.panel === 'browser'} onClick={() => togglePanel('browser')}>
          <Globe size={17} strokeWidth={1.5} />
        </IconButton>
        <IconButton label={ui.panel === 'changes' ? 'Hide changes' : 'Changes'} active={ui.panel === 'changes'} onClick={() => togglePanel('changes')}>
          <FileDiff size={17} strokeWidth={1.5} />
        </IconButton>
        <IconButton label={`${terminal.open ? 'Hide' : 'Show'} terminal (${shortcut('⌘J')})`} active={terminal.open} onClick={toggleTerminal}>
          <PanelBottom size={17} strokeWidth={1.5} />
        </IconButton>
        <IconButton
          label={ui.panel ? 'Hide side panel' : 'Show side panel'}
          active={!!ui.panel}
          onClick={() => setUi((u) => ({ panel: u.panel ? null : 'changes' }))}
        >
          <PanelRight size={17} strokeWidth={1.5} />
        </IconButton>
      </div>
    </header>
  )
}

export const APPS: Record<OpenInApp, { label: () => string; icon: typeof FolderOpen }> = {
  finder: { label: fileManager, icon: FolderOpen },
  vscode: { label: () => 'VS Code', icon: Code2 },
  terminal: { label: () => 'Terminal', icon: SquareTerminal }
}

/** The "open in app" split button: click = Finder, chevron = pick the app. */
export function OpenIn({ dir }: { dir: string }) {
  const ctl = useController()
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLDivElement | null>(null)
  const go = (app: OpenInApp) => {
    setOpen(false)
    void ctl.host.openIn?.(dir, app).catch((e: unknown) => ctl.showToast(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : 'Could not open it.'))
  }
  return (
    <div ref={anchor} className="no-drag mr-[6px] flex h-[26px] items-center rounded-[7px] border border-line2 bg-raised">
      <Tooltip label={`Open the folder in ${fileManager()}`}>
        <button type="button" aria-label={`Open in ${fileManager()}`} onClick={() => go('finder')} className="flex h-full items-center rounded-l-[6px] px-[8px] text-fg2 hover:text-fg">
          <FolderOpen size={15} strokeWidth={1.5} />
        </button>
      </Tooltip>
      <span className="h-[14px] w-px bg-line2" />
      <button type="button" aria-label="Open in…" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="flex h-full items-center rounded-r-[6px] px-[6px] text-fg3 hover:text-fg">
        <ChevronDown size={14} strokeWidth={1.5} />
      </button>
      <Menu open={open} onClose={() => setOpen(false)} anchor={anchor} align="end" label="Open in" width={200}>
        {(Object.keys(APPS) as OpenInApp[]).map((a) => {
          const A = APPS[a]
          return <MenuItem key={a} icon={<A.icon size={15} strokeWidth={1.5} />} label={`Open in ${A.label()}`} onSelect={() => go(a)} />
        })}
      </Menu>
    </div>
  )
}

export function RenameField({ initial, onDone }: { initial: string; onDone: (title: string | null) => void }) {
  const [value, setValue] = useState(initial)
  return (
    <input
      autoFocus
      value={value}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => onDone(value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onDone(value)
        if (e.key === 'Escape') onDone(null)
      }}
      aria-label="Task name"
      className="no-drag h-[26px] w-[min(420px,100%)] rounded-[6px] border border-line3 bg-field px-[8px] text-[13.5px] text-fg"
    />
  )
}
