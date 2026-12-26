/**
 * The Codex layout's left side: the icon rail and the sidebar. The sections layout (the Codex and
 * Helm outline looks) has no rail (its areas are under the sidebar's grid button, like the Dots
 * side) and a 248 pt sidebar, the Dots sidebar's width there (styles.css `[data-shell]`), so
 * switching Code and Dots keeps the main panel where it is.
 */
import type { Look } from '@shared/settings'
import { useController } from '../../state/controller'
import { useDockFloating } from '../../lib/dock-float'
import { workspaceLook } from '../../lib/workspace-look'
import { fitSidebar, SHELL_GAP, SIDEBAR_LIMITS, useSidebarWidth } from './sidebar-width'

export const RAIL_W = 52
export const CODEX_SIDEBAR_W = 288
export const OUTLINE_SIDEBAR_W = 248
/** The sections layout's floating dock column (components/codex/Dock.tsx). */
export const DOCK_W = 56
/** Helm's default workspace look: the rail's column and the sidebar beside it. */
export const WORKSPACE_RAIL_W = 52
export const WORKSPACE_SIDEBAR_W = SIDEBAR_LIMITS.tasks.first + SHELL_GAP - WORKSPACE_RAIL_W

export function codexWidths(look: Look, dockFloating = false, workspace = false): { rail: number; sidebar: number } {
  if (workspace && !dockFloating) return { rail: WORKSPACE_RAIL_W, sidebar: WORKSPACE_SIDEBAR_W }
  return look === 'standard' ? { rail: RAIL_W, sidebar: CODEX_SIDEBAR_W } : { rail: dockFloating ? 0 : DOCK_W, sidebar: OUTLINE_SIDEBAR_W }
}

/** `sections`: the layout without the rail (Codex and Helm outline looks); `outline`: the Helm outline skin. */
export function useCodexWidths(): { rail: number; sidebar: number; sections: boolean; outline: boolean; floating: boolean } {
  const appearance = useController().state.settings.appearance
  const look = appearance.look
  // The dock floating outside the window (lib/dock-float.ts): no gutter inside.
  // Helm's workspace keeps its rail inside the window, so it never floats.
  const workspace = workspaceLook(appearance)
  const floating = useDockFloating() && look !== 'standard' && !workspace
  const panel = fitSidebar('tasks', useSidebarWidth('tasks'), window.innerWidth)
  const widths = codexWidths(look, floating, workspace)
  return { ...widths, ...(workspace ? { sidebar: panel + SHELL_GAP - WORKSPACE_RAIL_W } : {}), sections: look !== 'standard', outline: look === 'helm-outline', floating }
}
