/**
 * Which window layout the sidebar rows are drawn for: Helm's classic sidebar or the
 * Codex layout (Settings > Appearance > Layout). The rows themselves (open, rename,
 * drag, menus, Show more) are the same component either way.
 */
import { createContext, useContext } from 'react'
import type { WindowLayout } from '@shared/settings'

export const SidebarLookContext = createContext<WindowLayout>('classic')
export const useSidebarLook = (): WindowLayout => useContext(SidebarLookContext)

/**
 * The Helm outline look's Code sidebar (Settings > Appearance > Look): the same rows drawn like the
 * Dots sidebar, the (each project a section, each chat an icon, a bold title and its last words).
 */
export const SidebarSoftContext = createContext(false)
export const useSidebarSoft = (): boolean => useContext(SidebarSoftContext)
