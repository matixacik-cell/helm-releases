import type { DesktopMode } from '@shared/settings'
import type { Controller } from '../../state/controller'
import { workspaceLook } from '../../lib/workspace-look'
import { openDotsView, type DotsView } from './store'

type Navigation = Pick<Controller, 'state' | 'dispatch' | 'setUi'>

export function openDesktopMode({ state, dispatch, setUi }: Navigation, mode: DesktopMode): void {
  dispatch({ type: 'desktop-mode/open', mode })
  const list = workspaceLook(state.settings.appearance) ? {} : { sidebarOpen: true }
  setUi({ page: null, pageProject: null, inbox: false, ...list, sidebarMode: 'all', query: '' })
}

export function openDotsRoute(ctl: Navigation, view: DotsView = { kind: 'home' }): void {
  openDotsView(view)
  if (ctl.state.settings.appearance.layout === 'codex') {
    openDesktopMode(ctl, 'dots')
    return
  }
  if (ctl.state.settingsPage) ctl.dispatch({ type: 'settings/open', page: null })
  ctl.setUi({ page: 'dots', pageProject: null, inbox: false })
}
