import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type UIEvent } from 'react'
import { NAVIGATE_EVENT } from './keys'
import type { DesktopMode } from '@shared/settings'
import { workspaceLook } from './workspace-look'
import { lastDotId, openDotsView, useDotsView, type DotsView } from '../features/dots/store'
import type { Controller, UiState } from '../state/controller'

type ViewState = Pick<UiState, 'page' | 'pageProject' | 'inbox' | 'sidebarOpen' | 'sidebarMode' | 'query'>

interface Location {
  key: string
  chat: string | null
  project: string | null
  settings: Controller['state']['settingsPage']
  mode: DesktopMode
  ui: ViewState
  dots?: DotsView
}

interface Entry {
  location: Location
  scroll: Map<string, number>
}

interface History {
  entries: Entry[]
  index: number
}

interface Navigation {
  canBack: boolean
  canForward: boolean
  move: (delta: -1 | 1) => boolean
}

export const NavigationContext = createContext<Navigation>({ canBack: false, canForward: false, move: () => false })
export const useAppNavigation = () => useContext(NavigationContext)

function dotsKey(dots: DotsView): string {
  if (dots.kind === 'home' || dots.kind === 'computer' || dots.kind === 'market') return dots.kind
  return JSON.stringify(dots.kind === 'chat' ? [dots.kind, dots.id, dots.panel, dots.note] : [dots.kind, dots.id])
}

export function useNavigationHistory(ctl: Controller, mode: DesktopMode, dotsDesktop: boolean) {
  const { state, ui, dispatch, setUi } = ctl
  const dotView = useDotsView()
  const lastDot = dotView.kind === 'home' ? lastDotId() : null
  const dots: DotsView | undefined = dotsDesktop || ui.page === 'dots'
    ? lastDot ? { kind: 'chat', id: lastDot, panel: null } : dotView
    : undefined
  const settings = state.settingsPage
  const chat = state.selectedChatId
  const project = state.activeProjectId
  // Settings categories are selections within the same destination.
  const key = settings ? 'settings' : ui.inbox ? 'inbox' : dots
    ? JSON.stringify(['dots', dotsDesktop, dotsKey(dots)])
    : ui.page ? JSON.stringify([ui.page, ui.pageProject]) : JSON.stringify(['chat', chat, chat ? null : project])
  const location: Location = {
    key, chat, project, settings, mode, dots,
    ui: { page: ui.page, pageProject: ui.pageProject, inbox: ui.inbox, sidebarOpen: ui.sidebarOpen, sidebarMode: ui.sidebarMode, query: ui.query }
  }
  const [history, setHistory] = useState<History>(() => ({ entries: [{ location, scroll: new Map() }], index: 0 }))
  const current = history.entries[history.index]!
  const main = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    window.dispatchEvent(new Event(NAVIGATE_EVENT))
  }, [key, settings])

  useLayoutEffect(() => {
    if (key === current.location.key) {
      current.location = location
    } else {
      const initialDot = current.location.dots?.kind === 'home' && dots?.kind === 'chat'
      const entries = [...history.entries.slice(0, history.index + (initialDot ? 0 : 1)), { location, scroll: new Map<string, number>() }].slice(-50)
      setHistory({ entries, index: entries.length - 1 })
    }
  })

  // Restore a feature's scroll before painting. Lazy destinations may mount on a later commit.
  useLayoutEffect(() => {
    if (key !== current.location.key || !current.scroll.size || !main.current) return
    const container = main.current
    const pending = new Map(current.scroll)
    const restore = () => {
      for (const node of container.querySelectorAll<HTMLElement>('[data-nav-scroll]')) {
        const name = node.dataset.navScroll!
        const top = pending.get(name)
        if (top === undefined) continue
        node.scrollTop = top
        pending.delete(name)
      }
    }
    restore()
    if (!pending.size) return
    const observer = new MutationObserver(() => {
      restore()
      if (!pending.size) observer.disconnect()
    })
    observer.observe(container, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [current, key])

  const captureScroll = (event: UIEvent) => {
    const node = event.target as HTMLElement
    if (node.dataset.navScroll !== undefined) current.scroll.set(node.dataset.navScroll, node.scrollTop)
  }

  const next = useCallback((delta: -1 | 1) => {
    for (let i = history.index + delta; i >= 0 && i < history.entries.length; i += delta) {
      const target = history.entries[i]!.location
      if (target.chat && !target.settings && !target.ui.page && !target.ui.inbox && !target.dots && !state.chats[target.chat]) continue
      return i
    }
    return -1
  }, [history, state.chats])

  const move = useCallback((delta: -1 | 1) => {
    const index = next(delta)
    const target = history.entries[index]?.location
    if (!target) return false
    window.dispatchEvent(new Event(NAVIGATE_EVENT))
    if ((target.ui.page || target.ui.inbox) && !target.settings) {
      // The page covers whatever task is open, and opening another task would close the page again (controller).
    } else if (target.chat !== state.selectedChatId) {
      if (target.chat && state.chats[target.chat]) dispatch({ type: 'chat/select', id: target.chat })
      else dispatch({ type: 'task/new', projectId: target.project })
    } else if (target.chat === null && target.project !== state.activeProjectId) {
      dispatch({ type: 'task/new', projectId: target.project })
    }
    dispatch({ type: 'desktop-mode/open', mode: target.mode })
    if (target.dots) openDotsView(target.dots)
    dispatch({ type: 'settings/open', page: target.settings })
    // In Helm's workspace the task list is the user's to open and close: going back never moves it.
    const { sidebarOpen, ...view } = target.ui
    setUi(workspaceLook(state.settings.appearance) ? view : { ...view, sidebarOpen })
    setHistory({ entries: history.entries, index })
    return true
  }, [next, history.entries, state.selectedChatId, state.activeProjectId, state.chats, state.settings.appearance, dispatch, setUi])

  return { canBack: next(-1) !== -1, canForward: next(1) !== -1, move, main, captureScroll }
}
