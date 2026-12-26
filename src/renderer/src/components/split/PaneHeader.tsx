/**
 * A split pane's header: the chat's title and model, the pane's tools and its close
 * button. The focused pane's header is a little brighter; the others stay calm.
 */
import { useEffect, useRef, useState } from 'react'
import { FileDiff, FolderOpen, Globe, ListChecks, MoreHorizontal, PanelBottom, PanelRight, Rows2, X } from 'lucide-react'
import { MODELS, modelOption } from '@shared/models'
import { nothingConnected } from '@shared/start-model'
import { useController, type PanelId } from '../../state/controller'
import { chatWorkState, choiceOf } from '../../state/store'
import { MONITOR_LABEL } from '../../features/monitor/Panel'
import { toggleTerminal, useTerminalUi } from '../../features/terminal/store'
import { shortcut } from '../../lib/keys'
import { MIN_PANE_W } from '../../lib/split-layout'
import type { Chat } from '../../types'
import { ChatMenu } from '../ChatMenu'
import { OpenIn, RenameField } from '../TopBar'
import { chromeRightEdge } from '../WindowChrome'
import { BrandIcon, modelMark } from '../ui/BrandIcon'
import { IconButton } from '../ui/IconButton'
import { Menu, MenuItem } from '../ui/Menu'
import { cx } from '../ui/cx'

const ICON = { size: 16, strokeWidth: 1.5 } as const
/** Under this the tool buttons fold into one menu. */
const TOOLS_FOLD_W = 620
/** Room for the "open in" button too. */
const OPEN_IN_W = 780

export function PaneHeader({ paneId, chat, focused, width, topLeft, topRight }: { paneId: string; chat: Chat | null; focused: boolean; width: number; topLeft: boolean; topRight: boolean }) {
  const ctl = useController()
  const { ui, setUi, dispatch, state } = ctl
  const [menuOpen, setMenuOpen] = useState(false)
  const [toolsOpen, setToolsOpen] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const anchor = useRef<HTMLButtonElement | null>(null)
  const toolsAnchor = useRef<HTMLButtonElement | null>(null)
  const terminal = useTerminalUi()
  useEffect(() => setRenaming(false), [chat?.id])

  const brain = chat?.brain ?? state.draft.brain
  const choice = chat ? choiceOf(state, chat) : state.settings.models[brain]
  const model = MODELS[brain] && (chat || !nothingConnected(ctl.brains, state.settings.general.startModel, brain)) ? modelOption(brain, choice.model) : null
  const dir = chat ? ctl.dirOf(chat) : undefined
  const monitorOn = chat?.monitor?.open === true
  const work = chatWorkState(state, chat)
  const togglePanel = (p: PanelId) => setUi((u) => ({ panel: u.panel === p ? null : p, ...(p === 'changes' ? { changesTurn: null } : {}) }))
  const toggleMonitor = () => chat && dispatch({ type: 'monitor/open', id: chat.id, open: !monitorOn })
  const fold = width < TOOLS_FOLD_W

  return (
    <header
      className={cx('drag relative flex h-[40px] shrink-0 items-center gap-[4px] border-b border-line pr-[8px]', focused && 'bg-ink/[0.045]', topRight && !ui.panel && 'caption-pad')}
      style={{ paddingLeft: topLeft && !ui.sidebarOpen ? chromeRightEdge() : 14 }}
      data-pane-header
    >
      <div className="flex min-w-0 flex-1 items-center gap-[6px]">
        {renaming && chat ? (
          <RenameField
            initial={chat.title}
            onDone={(title) => {
              if (title !== null) dispatch({ type: 'chat/rename', id: chat.id, title })
              setRenaming(false)
            }}
          />
        ) : (
          <h2 className={cx('flex min-w-0 items-center gap-[7px] text-[13.5px]', focused ? 'text-fg' : 'text-fg3')} title={chat?.title ?? 'New task'}>
            <FolderOpen size={15} strokeWidth={1.5} className="shrink-0" />
            <span className="truncate">{chat?.title ?? 'New task'}</span>
          </h2>
        )}
        {!renaming && model && width >= 420 && (
          <span className="flex h-[22px] max-w-[150px] shrink-0 items-center gap-[5px] rounded-[6px] border border-line2 bg-raised px-[6px] text-[12px] text-fg3" title={model.label} data-pane-model>
            <BrandIcon mark={modelMark(brain, choice.model, (chat?.servedBy && (!chat.servedBy.for || chat.servedBy.for === choice.model) ? chat.servedBy.model : undefined) ?? (choice.model ? ctl.brains?.served?.[choice.model] : undefined))} size={13} />
            <span className="truncate">{model.label}</span>
          </span>
        )}
        {chat && !renaming && (
          <>
            <IconButton ref={anchor} label="Task options" size="sm" active={menuOpen} onClick={() => setMenuOpen((o) => !o)} className={cx(!focused && !menuOpen && 'opacity-0 group-hover/pane:opacity-100')}>
              <MoreHorizontal size={16} strokeWidth={1.5} />
            </IconButton>
            <ChatMenu chat={chat} open={menuOpen} onClose={() => setMenuOpen(false)} anchor={anchor} onRename={() => setRenaming(true)} />
          </>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-[2px]">
        {work === 'waiting' && !focused && <span className="mr-[4px] text-[11.5px] font-medium text-amber" data-pane-needs-you>Needs you</span>}
        {focused && width >= OPEN_IN_W && dir && <OpenIn dir={dir} />}
        {focused &&
          (fold ? (
            <>
              <IconButton ref={toolsAnchor} label="Panels" active={toolsOpen} onClick={() => setToolsOpen((o) => !o)}>
                <PanelRight {...ICON} />
              </IconButton>
              <Menu open={toolsOpen} onClose={() => setToolsOpen(false)} anchor={toolsAnchor} align="end" label="Panels" width={210}>
                {chat && <MenuItem icon={<ListChecks size={15} strokeWidth={1.5} />} label="Task monitor" selected={monitorOn} onSelect={() => { setToolsOpen(false); toggleMonitor() }} />}
                <MenuItem icon={<Globe size={15} strokeWidth={1.5} />} label="Browser" selected={ui.panel === 'browser'} onSelect={() => { setToolsOpen(false); togglePanel('browser') }} />
                <MenuItem icon={<FileDiff size={15} strokeWidth={1.5} />} label="Changes" selected={ui.panel === 'changes'} onSelect={() => { setToolsOpen(false); togglePanel('changes') }} />
                <MenuItem icon={<PanelBottom size={15} strokeWidth={1.5} />} label="Terminal" selected={terminal.open} onSelect={() => { setToolsOpen(false); toggleTerminal() }} />
              </Menu>
            </>
          ) : (
            <>
              {chat && (
                <IconButton label={MONITOR_LABEL()} active={monitorOn} onClick={toggleMonitor} data-monitor-toggle>
                  <ListChecks {...ICON} />
                </IconButton>
              )}
              <IconButton label={ui.panel === 'browser' ? 'Hide browser' : 'Browser'} active={ui.panel === 'browser'} onClick={() => togglePanel('browser')}>
                <Globe {...ICON} />
              </IconButton>
              <IconButton label={ui.panel === 'changes' ? 'Hide changes' : 'Changes'} active={ui.panel === 'changes'} onClick={() => togglePanel('changes')}>
                <FileDiff {...ICON} />
              </IconButton>
              <IconButton label={`${terminal.open ? 'Hide' : 'Show'} terminal (${shortcut('⌘J')})`} active={terminal.open} onClick={toggleTerminal}>
                <PanelBottom {...ICON} />
              </IconButton>
            </>
          ))}
        {width > 0 && width < MIN_PANE_W && (
          <IconButton label="Too narrow: stack these chats" onClick={() => dispatch({ type: 'split/stack', paneId })} data-pane-stack>
            <Rows2 {...ICON} />
          </IconButton>
        )}
        <IconButton label={`Close this pane (${shortcut('⌘W')})`} onClick={() => ctl.closeCurrentPane(paneId)} className={cx(!focused && 'opacity-0 group-hover/pane:opacity-100 focus-visible:opacity-100')} data-pane-close>
          <X {...ICON} />
        </IconButton>
      </div>
    </header>
  )
}
