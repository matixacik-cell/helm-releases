/**
 * Helm's window: sidebar | main (top bar + chat column) | side panel.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useController } from './state/controller'
import { Sidebar } from './components/Sidebar'
import { TopBar } from './components/TopBar'
import { NeedsYouView } from './components/NeedsYouView'
import { SidePanel } from './components/SidePanel'
import { WindowChrome } from './components/WindowChrome'
import { OpenLinkDialog } from './components/OpenLinkDialog'
import { SettingsView } from './components/settings/SettingsView'
import { FeaturePage, preloadFeaturePages } from './features/registry'
import { LIST_BESIDE_PAGE } from './features/keys'
import { parseWhenIdle } from './components/Markdown'
import { lastTurnItems } from './lib/live-status'
import { isSubagentGroup } from './lib/timeline'
import { recentAnswers } from './lib/chat-window'
import { UpdateToast } from './components/UpdateToast'
import { Onboarding } from './components/Onboarding'
import { ShowAround } from './components/onboarding/ShowAround'
import { setWelcome, useWelcome } from './components/onboarding/draft'
import { cx } from './components/ui/cx'
import { MONITOR_WIDTH, TaskMonitor, monitorOpen } from './features/monitor/Panel'
import { openedByItself } from './features/monitor/auto-open'
import { OPEN_MONITOR_EVENT } from './components/ToolGroup'
import { useAppearance } from './lib/appearance'
import { NavigationContext, useNavigationHistory } from './lib/app-navigation'
import { dismissActivePopover } from './lib/popover'
import { modHeld } from './lib/keys'
import { isWin } from './lib/platform'
import { TerminalPanel } from './features/terminal/TerminalPanel'
import { terminalOpen, toggleTerminal } from './features/terminal/store'
import { TOGGLE_TERMINAL_EVENT } from '@shared/terminal'
import { ChatArea } from './components/split/ChatArea'
import { FileDropArea } from './components/split/FileDropArea'
import { AddWorkspaceSheet } from './components/AddWorkspaceSheet'
import { useFolderDropOnWindow } from './components/FolderDrop'
import { paneCount, type FocusMove } from './lib/split-layout'
import { Rail } from './components/codex/Rail'
import { AreaSidebarContext, hasAreaSidebar, SEARCH_AREA_EVENT } from './components/codex/AreaSidebar'
import { AUTO_UPDATES_ENABLED, DOTS_ENABLED } from '@shared/edition'
import { openNewDot } from './features/dots/store'
import { DotsDesktop } from './features/dots/Desktop'
import { openDesktopMode } from './features/dots/route'
import { useDesktopMode } from './components/codex/mode'
import { CodexSidebar } from './components/codex/CodexSidebar'
import { CodexTopBar } from './components/codex/CodexTopBar'
import { SearchPalette } from './components/codex/SearchPalette'
import { useCodexWidths } from './components/codex/widths'
import { Dock, DockShortcuts, FloatingDockBridge } from './components/codex/Dock'
import { ModeSwitch } from './components/codex/ModeSwitch'
import { workspaceLook } from './lib/workspace-look'
import { fitSidebar, SHELL_GAP, useSidebarWidth } from './components/codex/sidebar-width'
import { SidebarEdge } from './components/codex/SidebarEdge'
import { useSidebarFold } from './components/codex/sidebar-fold'

function useWindowWidth(): number {
  const [w, setW] = useState(window.innerWidth)
  useEffect(() => {
    const on = () => setW(window.innerWidth)
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  return w
}

export function App({ appVersion, fakeEngine, browserPanel }: { appVersion: string; fakeEngine: boolean; browserPanel?: ReactNode }) {
  const ctl = useController()
  const { ui, setUi, selectedChat, dispatch } = ctl
  const winW = useWindowWidth()
  const { onboarded } = ctl.state.settings.profile
  // A new install is in its welcome until the end of it; its set-up chat is the app itself, with no page over it.
  const setup = useWelcome()
  const welcome = !onboarded || (!!setup && setup.step !== 'chat')
  const [around, setAround] = useState(false)
  // Closed in the middle of the set-up chat: it is there again. Deleted: then the setup is over.
  useEffect(() => {
    if (!onboarded || setup?.step !== 'chat' || !setup.chat) return
    if (ctl.state.chats[setup.chat.id]) dispatch({ type: 'chat/select', id: setup.chat.id })
    else setWelcome(null)
  }, [])
  const setupGone = onboarded && setup?.step === 'chat' && !!setup.chat && !ctl.state.chats[setup.chat.id]
  useEffect(() => { if (setupGone) setWelcome(null) }, [setupGone])
  const codex = ctl.state.settings.appearance.layout === 'codex'
  const workspace = workspaceLook(ctl.state.settings.appearance)
  const codexWidths = useCodexWidths()
  // Helm's workspace: Settings fills the window's left with its own wider list and no rail.
  const settingsAlone = workspace && !!ctl.state.settingsPage
  const settingsList = fitSidebar('settings', useSidebarWidth('settings'), winW)
  const widths = settingsAlone ? { ...codexWidths, rail: 0, sidebar: settingsList + SHELL_GAP } : codexWidths
  const { mode, setMode } = useDesktopMode()
  const dotsDesktop = DOTS_ENABLED && codex && mode === 'dots' && !ctl.state.settingsPage && !ui.inbox && (ui.page === null || ui.page === 'dots')
  const folderDrop = useFolderDropOnWindow()
  const nav = useNavigationHistory(ctl, mode, dotsDesktop)
  const page = dotsDesktop ? 'dots' : ui.page
  // A full page hides the list without changing the user's open/closed preference.
  const pageOpen = ui.inbox ? 'inbox' : ui.page
  const beside = !workspace || ctl.state.settingsPage || !pageOpen ? null : LIST_BESIDE_PAGE[pageOpen]
  const sidebarAvailable = !dotsDesktop && (!codex || !!ctl.state.settingsPage || (beside ? beside !== 'none' : hasAreaSidebar(ui.page)))
  const shell = useRef<HTMLDivElement>(null)
  const sidebarMoving = useSidebarFold(shell, ui.sidebarOpen, workspace && sidebarAvailable)
  const [body, setSidebarBody] = useState<HTMLDivElement | null>(null)
  const [actions, setSidebarActions] = useState<HTMLDivElement | null>(null)
  const areaMemory = useRef(new Map<string, unknown>())
  // Beside the task list a page has no list of its own to fill: it draws its filters in itself.
  const ownList = beside === null || beside === 'own'
  const sidebarSlots = useMemo(() => codex ? { body: ownList ? body : null, actions: ownList ? actions : null, remember: areaMemory.current } : null, [codex, ownList, body, actions])
  const sidebarW = ctl.state.settings.appearance.sidebarWidth
  const settingsPage = ctl.state.settingsPage
  const lastSettings = useRef<NonNullable<typeof settingsPage>>('general')
  if (settingsPage) lastSettings.current = settingsPage
  const multi = paneCount(ctl.state.panes) > 1
  useAppearance(ctl.state.settings.appearance)
  const ctlRef = useRef(ctl)
  ctlRef.current = ctl

  // Keep the open dot when upgrading the still-open Classic Dots page to Codex.
  useEffect(() => {
    if (dotsDesktop && ui.page === 'dots') openDesktopMode(ctlRef.current, 'dots')
  }, [dotsDesktop, ui.page])

  // Once the window has drawn and Helm is idle: load the nav pages' code, so opening one is instant.
  useEffect(() => {
    const idle = window.requestIdleCallback ?? ((fn: () => void) => window.setTimeout(fn, 1))
    const t = window.setTimeout(() => idle(() => preloadFeaturePages(), { timeout: 2000 }), 600)
    // And the answers of the most recent chats, so opening one for the first time skips the markdown parse.
    let stopParsing = () => {}
    const parse = window.setTimeout(() => (stopParsing = parseWhenIdle(recentAnswers(ctlRef.current.state.chats))), 1200)
    return () => {
      window.clearTimeout(t)
      window.clearTimeout(parse)
      stopParsing()
    }
  }, [])

  // ⌘J / the More menu's Terminal: the panel lives under the chat, so on a full page
  // (Sites, Skills...) or in Settings it goes back to the chat with the terminal open.
  const terminalRef = useRef(() => {})
  terminalRef.current = () => {
    if (page || settingsPage) {
      if (settingsPage) dispatch({ type: 'settings/open', page: null })
      if (codex && mode === 'dots') setMode('code')
      else setUi({ page: null, pageProject: null })
      if (!terminalOpen()) toggleTerminal()
    } else toggleTerminal()
  }

  // Navigation also works when a non-modal menu has focus.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      const target = e.target as HTMLElement | null
      if (document.querySelector('[aria-modal="true"], dialog[open]')) return
      if (e.key === 'Escape' && dismissActivePopover()) {
        e.preventDefault()
        e.stopPropagation()
        return
      }
      const shortcut = modHeld(e) && !e.altKey && !e.shiftKey && !(isWin() ? e.metaKey : e.ctrlKey)
      const delta = shortcut && e.key === ']' ? 1 : -1
      const bracket = shortcut && (e.key === '[' || e.key === ']')
      const typing = target?.closest('input, textarea, [contenteditable="true"], .xterm')
      const runningChat = !settingsPage && !page && !ui.inbox && selectedChat?.running
      const escape = e.key === 'Escape' && !typing && !runningChat && !target?.closest('[data-task-monitor]') && !document.querySelector('[data-dictation-stop], [data-show-around]')
      if ((bracket || escape) && nav.move(delta)) {
        e.preventDefault()
        e.stopPropagation()
      } else if (escape && settingsPage && !nav.canBack) {
        dispatch({ type: 'settings/open', page: null })
      }
    }
    window.addEventListener('keydown', on, true)
    return () => window.removeEventListener('keydown', on, true)
  }, [nav.move, nav.canBack, page, settingsPage, ui.inbox, selectedChat?.running, dispatch])

  // Keyboard shortcuts.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      // Goals handle their own Escape. In a native agent turn use the same
      // Stop as the composer, only in the selected pane and after menu keys.
      if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing && !settingsPage && !page && !ctl.ui.inbox
        && selectedChat?.running && selectedChat.goal?.status !== 'running') {
        const target = e.target as HTMLElement | null
        if (target && target !== document.body && !target.matches('textarea[aria-label="Message"]')) return
        if (window.getSelection()?.isCollapsed === false || document.querySelector('[role="dialog"], [role="menu"], [data-dictation-stop]')) return
        if (lastTurnItems(selectedChat).some((item) => item.kind === 'tools' && isSubagentGroup(item.steps))) {
          e.preventDefault()
          ctl.stop(selectedChat.id)
        }
        return
      }
      // Split view: ⌘⌥ arrows walk between panes.
      if (modHeld(e) && e.altKey && !e.shiftKey && !settingsPage && !page && !ctl.ui.inbox) {
        const move = ARROW_MOVES[e.key]
        if (move) {
          e.preventDefault()
          ctl.moveFocus(move)
          return
        }
      }
      // ⌘ on Mac, Ctrl on Windows (and not the other one, so Ctrl+B on a Mac stays the text's own).
      if (!modHeld(e) || e.altKey || (isWin() ? e.metaKey : e.ctrlKey)) return
      const k = e.key.toLowerCase()
      if (e.shiftKey && e.code === 'Comma') {
        e.preventDefault()
        dispatch({ type: 'settings/open', page: 'subscriptions' })
      } else if (k === ',') {
        e.preventDefault()
        if (!settingsPage || !nav.move(-1)) dispatch({ type: 'settings/open', page: settingsPage ? null : codex ? lastSettings.current : 'general' })
      } else if (DOTS_ENABLED && codex && !e.shiftKey && (k === '1' || k === '2')) {
        e.preventDefault()
        setMode(k === '1' ? 'code' : 'dots')
      } else if (k === 'j' && !e.shiftKey) {
        e.preventDefault()
        terminalRef.current()
      } else if (k === 'b' && !e.shiftKey) {
        if (dotsDesktop || beside === 'none') return
        e.preventDefault()
        setUi((u) => ({ sidebarOpen: !u.sidebarOpen }))
      } else if (k === 'n') {
        if (dotsDesktop) {
          if (!e.shiftKey) { e.preventDefault(); openNewDot() }
          return
        }
        const projectId = e.shiftKey ? (selectedChat ? selectedChat.projectId : ctl.activeProject?.id) : undefined
        if (e.shiftKey && !projectId) return
        e.preventDefault()
        setUi({ sidebarMode: 'all', query: '', inbox: false, page: null })
        dispatch({ type: 'task/new', ...(projectId ? { projectId } : {}) })
      } else if (k === 'o' && !e.shiftKey) {
        e.preventDefault()
        void ctl.chooseFolder()
      } else if (k === 'k') {
        if (dotsDesktop && !workspace) return
        e.preventDefault()
        if (workspace) {
          setUi({ sidebarMode: 'search', query: '' })
        } else if (codex && page && !settingsPage) {
          if (sidebarAvailable) {
            setUi({ sidebarOpen: true })
            window.dispatchEvent(new Event(SEARCH_AREA_EVENT))
          }
        } else setUi({ sidebarOpen: true, sidebarMode: 'search', query: '' })
      } else if (k === 'i' && !e.shiftKey) {
        // Task monitor on the open task (remembered per task).
        const chat = ctl.selectedChat
        if (!chat || settingsPage || page || ctl.ui.inbox) return
        e.preventDefault()
        dispatch({ type: 'monitor/open', id: chat.id, open: !(multi ? chat.monitor?.open === true : monitorOpen(chat, ctl.state.settings.taskMonitor, !!ctl.ui.panel)) })
      } else if ((k === 'd' || k === 'w') && !settingsPage && !page && !ctl.ui.inbox) {
        // Ctrl+D / Ctrl+W mean something to a shell on Windows: the terminal keeps them.
        if (isWin() && (e.target as HTMLElement | null)?.closest?.('.xterm')) return
        if (k === 'd') {
          e.preventDefault()
          ctl.openSplit(e.shiftKey ? 'bottom' : 'right')
        } else if (!e.shiftKey && multi) {
          e.preventDefault()
          ctl.closeCurrentPane()
        }
      }
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [ctl, dispatch, setUi, multi, codex, workspace, page, settingsPage, selectedChat, setMode, sidebarAvailable, beside, dotsDesktop, nav.move])

  // ⌘W with several panes on screen closes one (main catches the key before the window's own ⌘W).
  const paneTotal = !settingsPage && !page && !ui.inbox ? paneCount(ctl.state.panes) : 1
  const { host, closeCurrentPane } = ctl
  useEffect(() => host.setPaneCount?.(paneTotal), [host, paneTotal])
  useEffect(() => host.onClosePane?.(() => closeCurrentPane()), [host, closeCurrentPane])

  // The More menu (and anything else) shows/hides the terminal with this app event.
  useEffect(() => {
    const on = () => terminalRef.current()
    window.addEventListener(TOGGLE_TERMINAL_EVENT, on)
    return () => window.removeEventListener(TOGGLE_TERMINAL_EVENT, on)
  }, [])
  const termCwd = selectedChat ? ctl.dirOf(selectedChat) : (ctl.activeProject?.path ?? undefined)

  // Calm steps' "Details" (and anything else) asks for the task monitor with this app event.
  useEffect(() => {
    const on = (e: Event) => {
      const id = (e as CustomEvent<{ chatId?: string }>).detail?.chatId ?? ctl.state.selectedChatId
      if (!id || !ctl.state.chats[id]) return
      e.preventDefault()
      dispatch({ type: 'monitor/open', id, open: true })
    }
    window.addEventListener(OPEN_MONITOR_EVENT, on)
    return () => window.removeEventListener(OPEN_MONITOR_EVENT, on)
  }, [ctl.state.selectedChatId, ctl.state.chats, dispatch])

  const tm = ctl.state.settings.taskMonitor
  const monitorW = !multi && !ui.inbox && tm.mode === 'fixed' && monitorOpen(selectedChat, tm, !!ui.panel) ? MONITOR_WIDTH : 0
  const mainW = codex
    ? winW - widths.rail - (ui.sidebarOpen ? widths.sidebar : 0) - monitorW
    : winW - (ui.sidebarOpen ? sidebarW : FRAME) - FRAME - monitorW

  const main = onboarded && (
    <NavigationContext.Provider value={nav}>
    <AreaSidebarContext.Provider value={dotsDesktop ? null : sidebarSlots}>
      <div
        ref={shell}
        className="relative flex h-full overflow-hidden bg-frame"
        data-app-shell
        // The welcome lies over it: no key or tab stop reaches the app under it.
        inert={welcome}
        {...folderDrop}
        data-sidebar-moving={sidebarMoving ? '' : undefined}
        data-density={ctl.state.settings.appearance.compact ? 'compact' : undefined}
        data-sidebar-shown={sidebarAvailable && ui.sidebarOpen ? '' : undefined}
        data-shell-flat={beside === 'none' && ui.inbox ? '' : undefined}
      >
        {/* The sections layout keeps its dock in Dots too: both sidebars start past the same gutter, so the main panel stays where it is. */}
        {codex && !settingsAlone && (widths.sections ? !widths.floating && <Dock /> : !dotsDesktop && <Rail />)}
        {codex && <FloatingDockBridge enabled={widths.sections && !workspace} />}
        {codex && widths.sections && widths.floating && <DockShortcuts />}
        {sidebarAvailable && <div
          className="desktop-panel-width h-full shrink-0 overflow-hidden"
          inert={codex && !ui.sidebarOpen}
          data-sidebar-fold={workspace ? '' : undefined}
          style={workspace ? { ['--sidebar-w' as string]: `${widths.sidebar}px` } : { width: codex ? (ui.sidebarOpen ? widths.sidebar : 0) : ui.sidebarOpen ? sidebarW : FRAME }}
        >
          <div className="h-full" style={{ width: codex ? widths.sidebar : sidebarW }}>
            {codex ? <CodexSidebar bodyRef={setSidebarBody} actionsRef={setSidebarActions} /> : <Sidebar appVersion={appVersion} fakeEngine={fakeEngine} />}
          </div>
        </div>}
        {/* The main panel: an inset rounded card on the frame (Codex: flush to the window, rounded on the left). */}
        <div className={cx('flex min-w-0 flex-1', !codex && 'py-[3px] pr-[3px]')}>
          <div ref={nav.main} onScrollCapture={nav.captureScroll} className={cx('flex min-w-0 flex-1 overflow-hidden bg-app', dotsDesktop ? '' : codex ? 'rounded-l-[12px]' : 'rounded-[10px] border border-line2')} data-main-panel data-area-surface={codex && (settingsPage || page) ? '' : undefined}>
            {settingsPage ? (
              <SettingsView />
            ) : dotsDesktop ? (
              <DotsDesktop />
            ) : page ? (
              <FeaturePage featureKey={page} projectId={ui.pageProject} />
            ) : (
              <>
                <main className="relative flex h-full min-w-0 flex-1 flex-col">
                  <FileDropArea>
                    {/* Split view: each pane has its own header. */}
                    {(!multi || ui.inbox) && (codex ? <CodexTopBar /> : <TopBar />)}
                    <div className={cx('monitor-neighbour relative flex min-h-0 flex-1 flex-col', monitorW > 0 && selectedChat && openedByItself(selectedChat, winW) && 'keeps-still')}>
                      {ui.inbox ? <NeedsYouView /> : <ChatArea />}
                      {!multi && <TaskMonitor floating />}
                    </div>
                  </FileDropArea>
                  <TerminalPanel cwd={termCwd} />
                </main>
                <TaskMonitor />
                <SidePanel available={mainW} browser={browserPanel} />
              </>
            )}
            {!settingsPage && (dotsDesktop || page === 'dots') && ui.panel === 'artifact' && <SidePanel available={mainW} />}
          </div>
        </div>
        {/* The Outline and List looks have no Dots on their left strip: this switch is the way between Code and Dots. Helm's workspace has both on its rail.
            The sections layout: inside the sidebar on its title row, never across the dock's gutter; Settings shows only its own heading. */}
        {DOTS_ENABLED && codex && !workspace && (
          <ModeSwitch
            mode={mode}
            onChange={setMode}
            {...(widths.sections
              ? dotsDesktop || (sidebarAvailable && ui.sidebarOpen)
                ? { left: widths.rail + 9, bare: !!ctl.state.settingsPage } // One spot in Code, Dots, Settings and every area page.
                : { left: 5, bare: true, compact: true } // Sidebar folded: the track alone, inside the dock's gutter.
              : { bare: !!ctl.state.settingsPage })}
          />
        )}
        {codex && ui.sidebarMode === 'search' && (workspace || (!settingsPage && !page)) && <SearchPalette />}
        <Toast />
        <AddWorkspaceSheet />
        {/* Codex: the rail's download circle stands for it while the update waits. */}
        {AUTO_UPDATES_ENABLED && <UpdateToast width={codex ? widths.rail + widths.sidebar : sidebarW} />}
        {/* Must stay after every title-bar drag strip in the page: the window takes drag / no-drag areas in page order and z-index does not count, so a later strip takes these buttons' clicks. */}
        <OpenLinkDialog />
        {workspace && sidebarAvailable && (
          <SidebarEdge key={settingsAlone ? 'settings' : 'tasks'} kind={settingsAlone ? 'settings' : 'tasks'} width={widths.rail + widths.sidebar - SHELL_GAP} open={ui.sidebarOpen} windowWidth={winW} onOpen={(sidebarOpen) => setUi({ sidebarOpen })} />
        )}
        {!dotsDesktop && <WindowChrome sidebarAvailable={sidebarAvailable} />}
      </div>
    </AreaSidebarContext.Provider>
    </NavigationContext.Provider>
  )
  return (
    <>
      {main}
      {/* A new install: the first-run setup fills the window. At its end the app opens under it. */}
      {welcome && (
        <div className={cx('fixed inset-0 z-[90]', !onboarded && 'bg-app')} data-first-run>
          <Onboarding onDone={() => setAround(true)} />
          {!onboarded && <Toast />}
        </div>
      )}
      {around && !welcome && <ShowAround onEnd={() => setAround(false)} />}
    </>
  )
}

const ARROW_MOVES: Record<string, FocusMove> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' }

/** The frame gap around the main panel (3pt). Sidebar width: Settings > Appearance (252pt). */
const FRAME = 3

function Toast() {
  const { toast, toastAction } = useController()
  // Keep the last text and button while it fades out, so it never blinks empty.
  const [text, setText] = useState(toast)
  const [action, setAction] = useState(toastAction)
  useEffect(() => {
    if (toast) {
      setText(toast)
      setAction(toastAction)
    }
  }, [toast, toastAction])
  return (
    <div
      role="status"
      className={cx(
        'pointer-events-none fixed top-[54px] left-1/2 z-[80] -translate-x-1/2 transition-[opacity,translate,scale] ease-[var(--ease-out-quint)]',
        toast ? 'translate-y-0 scale-100 opacity-100 duration-200' : 'translate-y-[6px] scale-[0.97] opacity-0 duration-100'
      )}
      data-toast={toast ? 'shown' : 'hidden'}
    >
      {text &&
        (action ? (
          <div className="flex items-center gap-[10px] rounded-[9px] border border-line3 bg-pop py-[5px] pr-[5px] pl-[14px] text-[13px] text-fg">
            <span>{text}</span>
            <button
              type="button"
              data-toast-action
              disabled={!toast}
              onClick={() => {
                action.run()
              }}
              className={cx(
                'h-[26px] rounded-[6px] border border-line2 bg-btn px-[10px] text-[12.5px] font-medium text-fg',
                toast && 'pointer-events-auto'
              )}
            >
              {action.label}
            </button>
          </div>
        ) : (
          <div className="rounded-[9px] border border-line3 bg-pop px-[14px] py-[8px] text-[13px] text-fg">{text}</div>
        ))}
    </div>
  )
}
