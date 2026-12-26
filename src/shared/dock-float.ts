/**
 * The floating dock: when Helm's window is not full screen,
 * the dock is its own small window hugging the outside of the app window's left edge and moving
 * with it (src/main/dock-window.ts, page dock.html). In full screen, with no room on the left, or
 * in Classic it stays inside the window (components/codex/Dock.tsx).
 * The app window publishes what the dock shows (DockView); the dock sends back what was clicked.
 */
import { avatarLook } from './avatar'
import type { Colorway } from './colorways'

export const DOCK_IPC = {
  /** App window -> main: what the dock shows (null = no floating dock, e.g. Classic). */
  publish: 'dock-float:publish',
  /** Main -> app window: is the dock floating outside right now. */
  mode: 'dock-float:mode',
  /** Main -> app window: run a click from the floating dock. */
  run: 'dock-float:run',
  /** Main -> dock window: the latest view. */
  view: 'dock-float:view',
  /** Dock window -> main: the latest view, on load. */
  current: 'dock-float:current',
  /** Dock window -> main: a click. */
  act: 'dock-float:act',
  /** Dock window -> main: the pill's height, to size the window. */
  size: 'dock-float:size'
} as const

export type DockItemIcon = 'new' | 'home' | 'more' | 'usage' | 'settings' | 'automations' | 'sites' | 'together' | 'knowledge' | 'skills' | 'terminal' | 'wiki' | 'memory' | 'archive'

export interface DockItem {
  id: string
  label: string
  icon: DockItemIcon
  selected?: boolean
  open?: boolean
  primary?: boolean
  disabled?: boolean
}

export interface DockView {
  theme: 'dark' | 'light'
  layout: string
  reduceMotion?: boolean
  colorway?: Colorway
  identity?: string
  /** The colourway's own values (`--way-*`, set on the app's root by lib/appearance.ts). */
  vars?: Record<string, string>
  items: DockItem[]
  unread: boolean
  /** The profile button: the user's character (the same bot as Settings > Profile), or the user's photo. */
  avatar: DockAvatar
}

/** What the floating dock draws for the user; built by `dockAvatar`, drawn by dockwin/DockAvatar.tsx. */
export interface DockAvatar {
  /** The user's uploaded photo (a data URL); when set it wins over the bot. */
  photo?: string
  /** The bot's colour id (avatarLook: older saved colours already mapped). */
  color: string
  /** The bot's shape id; missing = the circle. */
  body?: string
  /** The bot's idle beat, the same seed as everywhere else the user appears. */
  seed: string
  /** Screen-reader name. */
  name: string
}

/** The user's profile -> the dock's avatar. Takes the saved profile as stored, old saves included. */
export function dockAvatar(profile: { name?: unknown; photo?: unknown; avatarColor?: unknown; avatarShape?: unknown; avatarBody?: unknown }, meId: string): DockAvatar {
  const seed = meId || 'me'
  const look = avatarLook({ id: seed, color: profile.avatarColor, shape: profile.avatarShape, body: profile.avatarBody })
  const name = (typeof profile.name === 'string' && profile.name.trim()) || 'You'
  const photo = typeof profile.photo === 'string' && profile.photo ? profile.photo : undefined
  return { ...(photo ? { photo } : {}), color: look.color, ...(look.body ? { body: look.body } : {}), seed, name }
}

/** A click: which item, and where its button is on screen (a menu opens beside it in the app window). */
export interface DockAction {
  id: string
  screenY: number
}

export interface DockFloatApi {
  current(): Promise<DockView | null>
  onView(listener: (view: DockView | null) => void): () => void
  act(action: DockAction): void
  size(height: number): void
}

/** The app window's side (window.helmDock). */
export interface DockHostApi {
  publish(view: DockView | null): void
  onMode(listener: (floating: boolean) => void): () => void
  onRun(listener: (action: DockAction & { windowY: number }) => void): () => void
}

/** Where the floating dock goes: outside the window's left edge, centred on its height; null = no room. */
export function floatingDockBounds(
  win: { x: number; y: number; width: number; height: number },
  workArea: { x: number; y: number; width: number; height: number },
  size: { width: number; height: number },
  gap = 6
): { x: number; y: number; width: number; height: number } | null {
  const x = win.x - gap - size.width
  if (x < workArea.x) return null
  const y = Math.round(win.y + (win.height - size.height) / 2)
  return { x, y: Math.max(workArea.y, Math.min(y, workArea.y + workArea.height - size.height)), width: size.width, height: size.height }
}
