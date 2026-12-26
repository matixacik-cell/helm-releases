/**
 * The Codex layout's chat header: the chat's
 * name on the left (with the folder and branch it works in, quietly), and on the right
 * Codex's four buttons in Helm's meaning: "..." (the task menu), open the folder in another
 * app, the task monitor, and the side panel (a menu of what it can show: Browser, Changes,
 * the game panel, the terminal).
 */
import { useEffect, useRef, useState } from 'react'
import { FileDiff, Globe, ListChecks, MoreHorizontal, PanelBottom, PanelRight, Share } from 'lucide-react'
import { RiListCheck3, RiMoreLine, RiShareBoxLine } from '@remixicon/react'
import { PanelGlyph } from '../ui/LookIcon'
import type { OpenInApp } from '@shared/ipc'
import { useController, type PanelId } from '../../state/controller'
import { IconButton } from '../ui/IconButton'
import { Menu, MenuItem, MenuSeparator } from '../ui/Menu'
import { ChatMenu } from '../ChatMenu'
import { APPS, RenameField } from '../TopBar'
import { chromeRightEdge } from '../WindowChrome'
import { isWin } from '../../lib/platform'
import { MONITOR_LABEL, monitorOpen } from '../../features/monitor/Panel'
import { toggleTerminal, useTerminalUi } from '../../features/terminal/store'
import { BranchChip } from '../../features/copies/Chip'
import { useWorkspaceInfo } from '../Composer'
import { shortcut } from '../../lib/keys'
import { cx } from '../ui/cx'
import { workspaceLook } from '../../lib/workspace-look'

/** The icon rail's width: the header pads past the window buttons only when the sidebar is closed. */
export { RAIL_W } from './widths'
import { useCodexWidths } from './widths'
/** Mac, sidebar closed: where the sidebar toggle + back / forward end (WindowChrome's Codex cluster). */
const CLOSED_CHROME_EDGE = 200

export function CodexTopBar() {
  const ctl = useController()
  const { ui, setUi, dispatch, flags, state } = ctl
  const { rail } = useCodexWidths()
  const chat = ui.inbox ? null : ctl.selectedChat
  const [menuOpen, setMenuOpen] = useState(flags.openMenu === 'chat')
  const [openIn, setOpenIn] = useState(false)
  const [panelMenu, setPanelMenu] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const moreRef = useRef<HTMLButtonElement | null>(null)
  const openInRef = useRef<HTMLButtonElement | null>(null)
  const panelRef = useRef<HTMLButtonElement | null>(null)
  const dir = chat ? ctl.dirOf(chat) : undefined
  const info = useWorkspaceInfo(dir)
  const project = chat ? state.projects.find((p) => p.id === chat.projectId) : undefined
  const terminal = useTerminalUi()
  const monitorOn = !!chat && monitorOpen(chat, state.settings.taskMonitor, !!ui.panel)
  useEffect(() => setRenaming(false), [chat?.id])

  const workspace = workspaceLook(state.settings.appearance)
  // The workspace look keeps the task's "..." beside its name; other looks keep it with the header buttons.
  const taskMenu = chat && (
    <>
      <IconButton ref={moreRef} label="Task options" active={menuOpen} onClick={() => setMenuOpen((o) => !o)} {...(workspace ? { size: 'sm' as const } : {})}>
        {workspace ? <RiMoreLine size={16} /> : <MoreHorizontal size={18} strokeWidth={1.6} />}
      </IconButton>
      <ChatMenu chat={chat} open={menuOpen} onClose={() => setMenuOpen(false)} anchor={moreRef} align={workspace ? 'start' : 'end'} onRename={() => setRenaming(true)} />
    </>
  )
  const showPanel = (p: PanelId) => {
    setPanelMenu(false)
    setUi({ panel: p, ...(p === 'changes' ? { changesTurn: null } : {}) })
  }
  const go = (app: OpenInApp) => {
    setOpenIn(false)
    if (dir) void ctl.host.openIn?.(dir, app).catch(() => ctl.showToast('This task has no files yet.'))
  }

  return (
    <header
      className={cx(
        'drag flex h-[46px] shrink-0 items-center gap-[6px] pr-[10px] transition-[padding] duration-[140ms] ease-[var(--ease-out-quint)]',
        !ui.panel && !(chat && state.settings.taskMonitor.mode === 'fixed' && monitorOn) && 'caption-pad'
      )}
      style={{ paddingLeft: ui.sidebarOpen ? 14.5 : (isWin() ? chromeRightEdge() : CLOSED_CHROME_EDGE) - rail }}
      data-codex-topbar
      data-chat-header={chat ? '' : undefined}
    >
      <div className="flex min-w-0 flex-1 items-center gap-[8px]">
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
            <h1 className="-mx-[5px] min-w-0 truncate px-[5px] text-[16px] font-medium text-fg">
              <button type="button" className="no-drag -mx-[5px] max-w-[calc(100%+10px)] truncate rounded-[6px] px-[5px] text-left" aria-label={`Rename chat: ${chat.title}`} title={`Rename ${chat.title}`} onClick={() => setRenaming(true)}>
                {chat.title}
              </button>
            </h1>
          ))}
        {chat && !renaming && (project || info?.branch) && (
          <span className="min-w-0 shrink-[2] truncate text-[13px] text-fg4" title={dir}>
            {[project?.name, info?.isRepo ? info.branch : null].filter(Boolean).join(' · ')}
          </span>
        )}
        {!renaming && <BranchChip chat={chat} />}
        {chat && workspace && taskMenu}
      </div>
      {chat && (
        <div className="flex items-center gap-[6px]">
          {!workspace && taskMenu}
          <IconButton ref={openInRef} label="Open in…" active={openIn} disabled={!dir} onClick={() => setOpenIn((o) => !o)} data-topbar-action="open">
            {workspace ? <RiShareBoxLine size={16} /> : <Share size={17} strokeWidth={1.6} />}
          </IconButton>
          <Menu open={openIn && !!dir} onClose={() => setOpenIn(false)} anchor={openInRef} align="end" label="Open in" width={210}>
            {(Object.keys(APPS) as OpenInApp[]).map((a) => {
              const A = APPS[a]
              return <MenuItem key={a} icon={<A.icon size={15} strokeWidth={1.5} />} label={`Open in ${A.label()}`} onSelect={() => go(a)} />
            })}
          </Menu>
          <IconButton label={MONITOR_LABEL()} active={monitorOn} onClick={() => dispatch({ type: 'monitor/open', id: chat.id, open: !monitorOn })} data-monitor-toggle data-topbar-action="monitor">
            {workspace ? <RiListCheck3 size={16} /> : <ListChecks size={18} strokeWidth={1.6} />}
          </IconButton>
          {workspace && (
            // The bottom panel's button sits beside the side panel's: it is the terminal (⌘J).
            <IconButton label={`${terminal.open ? 'Hide' : 'Show'} terminal`} active={terminal.open} onClick={toggleTerminal} data-terminal-toggle data-topbar-action="terminal">
              <PanelGlyph side="bottom" />
            </IconButton>
          )}
          <IconButton
            ref={panelRef}
            label={ui.panel ? 'Hide side panel' : 'Side panel'}
            active={!!ui.panel || panelMenu}
            onClick={() => (ui.panel ? setUi({ panel: null }) : setPanelMenu((o) => !o))}
            data-topbar-action="panel"
          >
            {workspace ? <PanelGlyph side="right" /> : <PanelRight size={18} strokeWidth={1.6} />}
          </IconButton>
          <Menu open={panelMenu} onClose={() => setPanelMenu(false)} anchor={panelRef} align="end" label="Side panel" width={220}>
            <MenuItem icon={<Globe size={15} strokeWidth={1.5} />} label="Browser" onSelect={() => showPanel('browser')} />
            <MenuItem icon={<FileDiff size={15} strokeWidth={1.5} />} label="Changes" onSelect={() => showPanel('changes')} />
            <MenuSeparator />
            <MenuItem
              icon={<PanelBottom size={15} strokeWidth={1.5} />}
              label={`${terminal.open ? 'Hide' : 'Show'} terminal`}
              hint={shortcut('⌘J')}
              onSelect={() => {
                setPanelMenu(false)
                toggleTerminal()
              }}
            />
          </Menu>
        </div>
      )}
    </header>
  )
}
