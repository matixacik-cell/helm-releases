/**
 * Open a full main-area page from anywhere (sidebar nav, gear menu, a
 * workspace's menu). Per-workspace pages (Repo Wiki) take the given workspace,
 * else the open chat's, else the active one, else the only one; with none,
 * the page asks which.
 */
import { DOTS_ENABLED } from '@shared/edition'
import { useCallback } from 'react'
import { useController } from '../state/controller'
import { openDotsRoute } from './dots/route'
import { WORKSPACE_PAGES, type FeatureKey } from './keys'

export function useOpenPage(): (key: FeatureKey, opts?: { projectId?: string | null; toggle?: boolean }) => void {
  const { state, ui, setUi, dispatch } = useController()
  return useCallback(
    (key, opts = {}) => {
      if (!DOTS_ENABLED && key === 'dots') return
      if (key === 'dots' && state.settings.appearance.layout === 'codex') {
        openDotsRoute({ state, setUi, dispatch })
        return
      }
      let projectId: string | null = null
      if (WORKSPACE_PAGES.includes(key)) {
        const chat = state.selectedChatId ? state.chats[state.selectedChatId] : undefined
        projectId =
          opts.projectId ?? chat?.projectId ?? state.activeProjectId ?? (state.projects.length === 1 ? state.projects[0]!.id : null)
        if (projectId && !state.projects.some((p) => p.id === projectId)) projectId = null
      }
      const same = ui.page === key && ui.pageProject === projectId && !state.settingsPage
      if (same && !opts.toggle && !ui.inbox) return
      if (state.settingsPage) dispatch({ type: 'settings/open', page: null })
      if (opts.toggle && same) setUi({ page: null, pageProject: null })
      else setUi({ page: key, pageProject: projectId, inbox: false })
    },
    [state, ui.page, ui.pageProject, ui.inbox, setUi, dispatch]
  )
}
