/**
 * The full pages the main area can show instead of a chat (Sites /
 * Automations / Knowledge pages). Each one is `features/<key>/Page.tsx`
 * (default export), loaded by `registry.tsx`. Types only, so the controller
 * can import it without pulling React pages in.
 */
export type FeatureKey = 'automations' | 'sites' | 'together' | 'knowledge' | 'skills' | 'whats-new' | 'wiki' | 'memory' | 'archive' | 'friend-chat' | 'dots'

export const FEATURE_KEYS: readonly FeatureKey[] = ['automations', 'sites', 'together', 'knowledge', 'skills', 'whats-new', 'wiki', 'memory', 'archive', 'friend-chat', 'dots']

/** Pages that are about ONE workspace (they get `projectId` + `project` props; without one Helm asks which). */
export const WORKSPACE_PAGES: readonly FeatureKey[] = ['wiki']

/**
 * The workspace look: what stands left of a page while it is open. One line per page, flip it here.
 * tasks = the task list stays exactly as it was; own = the page's own list, at the same width; none = no list, the page fills the window.
 */
export const LIST_BESIDE_PAGE: Record<FeatureKey | 'inbox', 'tasks' | 'own' | 'none'> = {
  // Rows in the task list keep it in place.
  automations: 'tasks',
  'friend-chat': 'tasks',
  // The strip and its menus open full pages.
  inbox: 'none',
  sites: 'none',
  together: 'none',
  knowledge: 'none',
  wiki: 'none',
  memory: 'none',
  archive: 'none',
  'whats-new': 'none',
  skills: 'own', // Extensions: its categories.
  dots: 'none' // The Dots have their own sidebar.
}

/** Fired on window by the sidebar's More > Terminal (helm-sites-terminal's panel listens). */
export const TOGGLE_TERMINAL_EVENT = 'helm:toggle-terminal'
