import type { DesktopMode } from '@shared/settings'
import { openDesktopMode, openDotsRoute } from '../../features/dots/route'
import { workspaceLook } from '../../lib/workspace-look'
import { useController } from '../../state/controller'

export function useDesktopMode() {
  const { state, ui, setUi, dispatch } = useController()
  // The Classic page can still be open when Appearance switches to Codex.
  const mode = state.settings.appearance.layout === 'codex' && ui.page === 'dots' ? 'dots' : state.settings.appearance.desktopMode

  // In Helm's workspace only the user's own toggle opens or closes the task list.
  const list = workspaceLook(state.settings.appearance) ? {} : { sidebarOpen: true }
  const openHome = () => {
    if (!state.settingsPage && !ui.page && !ui.inbox && (ui.sidebarOpen || !('sidebarOpen' in list))) return
    if (state.settingsPage) dispatch({ type: 'settings/open', page: null })
    setUi({ page: null, pageProject: null, inbox: false, ...list })
  }

  const setMode = (next: DesktopMode) => {
    if (mode === next) return openHome()
    if (next === 'dots') openDotsRoute({ state, dispatch, setUi })
    else openDesktopMode({ state, dispatch, setUi }, next)
  }
  return { mode, setMode, openHome }
}
