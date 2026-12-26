/**
 * What the sidebar's bottom navigation shows (Sites / Automations /
 * Extensions / More rows) and the words each full page opens with.
 * The user's order and which items sit in "More" are `settings.sidebar`
 * (Edit sidebar menu); `navLayout` turns that into the two lists.
 */
import type { ComponentType } from 'react'
import { AppWindow, Archive, Bookmark, BookOpen, CalendarClock, Handshake, LayoutGrid, MessagesSquare, Newspaper, SquareTerminal, Waypoints, type LucideProps } from 'lucide-react'
import { NAV_ITEMS, type HelmSettings, type NavItemId } from '@shared/settings'
import { DotFace } from '../components/ui/DotFace'
import type { FeatureKey } from './keys'
import { DOT_NAME } from '@shared/edition'

/** The Together page's name, in ONE place. */
export const TOGETHER_PAGE_LABEL = 'Together'

export interface NavInfo {
  id: NavItemId
  label: string
  icon: ComponentType<LucideProps>
  /** page = opens `features/<key>/Page.tsx` (Repo Wiki: for the current workspace); terminal = toggles the bottom terminal panel; soon = greyed out. */
  kind: 'page' | 'terminal' | 'soon'
  /** The page it opens (kind 'page'). */
  page?: FeatureKey
}

export const NAV_INFO: Record<NavItemId, NavInfo> = {
  automations: { id: 'automations', label: 'Automations', icon: CalendarClock, kind: 'page', page: 'automations' },
  sites: { id: 'sites', label: 'Sites', icon: AppWindow, kind: 'page', page: 'sites' },
  together: { id: 'together', label: TOGETHER_PAGE_LABEL, icon: Handshake, kind: 'page', page: 'together' },
  memory: { id: 'memory', label: 'Memory', icon: Bookmark, kind: 'page', page: 'memory' },
  knowledge: { id: 'knowledge', label: 'Knowledge', icon: BookOpen, kind: 'page', page: 'knowledge' },
  skills: { id: 'skills', label: 'Extensions', icon: LayoutGrid, kind: 'page', page: 'skills' },
  terminal: { id: 'terminal', label: 'Terminal', icon: SquareTerminal, kind: 'terminal' },
  wiki: { id: 'wiki', label: 'Repo Wiki', icon: Waypoints, kind: 'page', page: 'wiki' },
  archive: { id: 'archive', label: 'Archived', icon: Archive, kind: 'page', page: 'archive' }
}

export interface FeatureInfo {
  title: string
  /** The muted second line under the big title. */
  subtitle: string
  icon: ComponentType<LucideProps>
  /** Placeholder text while the page is not built yet. */
  soon: string
}

export const FEATURE_INFO: Record<FeatureKey, FeatureInfo> = {
  automations: {
    title: 'Automations',
    subtitle: 'Tasks that run by themselves on a schedule.',
    icon: CalendarClock,
    soon: 'Soon you can tell Tinihero to do a task every morning, every Monday, or when something changes.'
  },
  sites: {
    title: 'Sites',
    subtitle: 'The websites you build with Tinihero, running on this computer.',
    icon: AppWindow,
    soon: 'Soon every site you build shows up here, ready to open and preview.'
  },
  together: {
    title: TOGETHER_PAGE_LABEL,
    subtitle: 'Projects you share with friends: everyone with their own Tinihero, kept in sync.',
    icon: Handshake,
    soon: 'Soon you can share a project and build it together with a friend.'
  },
  memory: {
    title: 'Memory',
    subtitle: 'Personal notes for new chats.',
    icon: Bookmark,
    soon: 'Save a note to use in new chats.'
  },
  knowledge: {
    title: 'Knowledge',
    subtitle: 'Notes and files the AI can look things up in.',
    icon: BookOpen,
    soon: 'Soon you can give Tinihero folders of notes, docs and links to learn from.'
  },
  skills: {
    title: 'Extensions',
    subtitle: 'Extra know-how the AI can use. Pick one from the / menu to put it to work.',
    icon: LayoutGrid,
    soon: 'Your skills and commands will show here.'
  },
  wiki: {
    title: 'Repo Wiki',
    subtitle: 'A plain-English guide to one workspace, written by the AI from its code.',
    icon: Waypoints,
    soon: 'Soon Tinihero writes a wiki for this workspace: what each part does and how it fits together.'
  },
  archive: {
    title: 'Archived',
    subtitle: 'Tasks you put away. Everything in them is kept until you delete them.',
    icon: Archive,
    soon: 'Tasks you archive will show here.'
  },
  'friend-chat': {
    title: 'A friend’s chat',
    subtitle: 'One of a friend’s chats in a project you share, live from their Tinihero.',
    icon: MessagesSquare,
    soon: 'A friend’s chat opens here.'
  },
  dots: {
    title: DOT_NAME.Dots,
    subtitle: 'Helpers that work on their own and ask you before they send anything.',
    icon: DotFace,
    soon: `Soon you can make ${DOT_NAME.dots}: helpers with their own AI, apps and schedule.`
  },
  'whats-new': {
    title: "What's new",
    subtitle: 'Everything that changed in Tinihero, newest first.',
    icon: Newspaper,
    soon: 'The changelog is on its way.'
  }
}

/** The sidebar rows and the "More" menu rows, in the user's order. */
export function navLayout(sidebar: HelmSettings['sidebar']): { shown: NavInfo[]; more: NavInfo[] } {
  const order = sidebar.order.length ? sidebar.order : [...NAV_ITEMS]
  const hidden = new Set(sidebar.hidden)
  const all = order.map((id) => NAV_INFO[id]).filter(Boolean)
  return { shown: all.filter((n) => !hidden.has(n.id)), more: all.filter((n) => hidden.has(n.id)) }
}

/** Move one item up (-1) or down (+1) in the order. */
export function moveNavItem(order: readonly NavItemId[], id: NavItemId, delta: -1 | 1): NavItemId[] {
  const next = [...order]
  const i = next.indexOf(id)
  const j = i + delta
  if (i < 0 || j < 0 || j >= next.length) return next
  ;[next[i], next[j]] = [next[j]!, next[i]!]
  return next
}
