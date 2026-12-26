/**
 * Helm's settings (Settings area, gear in the sidebar footer). One JSON file
 * owned by the main process: `<userData>/settings.json`. The renderer reads it at
 * start and writes it back on every change; main applies what only it can do
 * (launch at login, where no-folder chats go). Secrets are NOT in here: the
 * DeepSeek token lives in Helm's .env and never comes back to the screen.
 *
 * Pure data + validation (no Node or DOM imports).
 */
import { DOTS_ENABLED } from '@shared/edition'
import { DICTATION_LANGUAGES, isHoldKey, normalizeWordFixes, type HoldKey, type WordFix } from './dictation'
import { toAvatarBody, toAvatarColor, toAvatarShape, type AvatarColorId, type AvatarShape } from './avatar'
import type { BotShapeId } from './blob-shapes'
import { toCharacterId } from './dot-characters'
import type { AccessMode, BrainId } from './engine'
import { EFFORT_LEVELS, normalizeChoice, type ModelChoice } from './models'
import type { CustomProvider } from './providers'
import type { StartModel } from './start-model'
import { DEFAULT_ISLAND, normalizeIsland, type IslandSettings } from './island'
import { DEFAULT_CONNECTORS, normalizeConnectors, type ConnectorSettings } from './connectors'
import { COLORWAY_IDS, type Colorway } from './colorways'

export type TextSize = 'small' | 'default' | 'large'
export type ThemeMode = 'dark' | 'light' | 'system'
export type ChatFont = 'sans' | 'serif'
export type ContentWidth = 'standard' | 'wide' | 'full'
export type FileIcons = 'colored' | 'plain'
export const BUDDY_FILES = ['buddy.png', 'buddy.jpg', 'buddy.jpeg', 'buddy.webp', 'buddy.gif', 'buddy.svg'] as const
export type BuddyFile = (typeof BUDDY_FILES)[number]

/** The sidebar's bottom nav items (src/renderer/src/features/nav.ts draws them). */
export type NavItemId = 'automations' | 'sites' | 'together' | 'knowledge' | 'skills' | 'terminal' | 'wiki' | 'memory' | 'archive'
/** Settings > Appearance > Layout. */
export const WINDOW_LAYOUTS = ['codex', 'classic'] as const
export type WindowLayout = (typeof WINDOW_LAYOUTS)[number]
const DESKTOP_MODES = ['code', 'dots'] as const
export type DesktopMode = (typeof DESKTOP_MODES)[number]
/**
 * Helm's look (Codex layout). 'codex': the sections sidebar, no
 * icon rail, the grid button and Dots, in the Codex colors and icons.
 * 'helm-outline': the same layout in true black and white with the thin outline. 'standard'
 * (Classic): the Codex icon rail and sidebar. A saved 'outline' came only from the test builds'
 * old default, so it falls back to the default.
 */
export const LOOKS = ['codex', 'helm-outline', 'standard'] as const
export type Look = (typeof LOOKS)[number]

export const NAV_ITEMS: readonly NavItemId[] = ['automations', 'sites', 'together', 'knowledge', 'skills', 'terminal', 'wiki', 'memory', 'archive']
/** Items added after people had saved an order: where they land in an old order. */
const NAV_PLACE_AFTER: Partial<Record<NavItemId, NavItemId>> = { together: 'sites', memory: 'wiki' }
/** Shown in the sidebar on a new install; the rest sit in "More". */
export const NAV_DEFAULT_HIDDEN: readonly NavItemId[] = ['terminal', 'wiki', 'memory', 'archive']
/** Pinned to the workspace rail on a new install and on a save from before the rail had its own pins. */
export const RAIL_DEFAULT: readonly NavItemId[] = ['sites']
/** Added after people had saved their sidebar: an old save (no such item yet) keeps it in "More". */
const NAV_STARTS_HIDDEN: readonly NavItemId[] = ['memory', 'archive']

/** Profile avatar tile colors (flat, muted; the same in light and dark). */
export type AvatarColor = 'gray' | 'cobalt' | 'blue' | 'violet' | 'rose' | 'amber' | 'ice'
export const AVATAR_COLORS: readonly AvatarColor[] = ['gray', 'cobalt', 'blue', 'violet', 'rose', 'amber', 'ice']
/** Biggest photo kept in settings.json (a 256 px JPEG is ~20 KB). */
export const MAX_PHOTO_CHARS = 400_000

/**
 * Task monitor sections (Settings > Task monitor), grouped:
 * Progress (goal, plan, recap), Activity (processes, tools, steps),
 * Results (files, artifacts), Sources (pages, sources incl. files read).
 */
export type MonitorSectionId = 'goal' | 'plan' | 'recap' | 'processes' | 'tools' | 'steps' | 'screen' | 'files' | 'artifacts' | 'pages' | 'sources'
export const MONITOR_SECTIONS: readonly MonitorSectionId[] = ['goal', 'plan', 'recap', 'processes', 'tools', 'steps', 'screen', 'files', 'artifacts', 'pages', 'sources']
export type MonitorMode = 'fixed' | 'floating'

export const THEME_MODES: readonly ThemeMode[] = ['dark', 'light', 'system']

/** Auto-compact: the default, and the range a setting may hold (0 = off). */
export const AUTO_COMPACT_DEFAULT = 50_000
export const AUTO_COMPACT_MIN = 20_000
export const AUTO_COMPACT_MAX = 1_000_000
/** The choices Settings offers. */
export const AUTO_COMPACT_CHOICES: readonly number[] = [0, 30_000, 50_000, 100_000, 200_000]

export interface HelmSettings {
  /** Who uses this Helm (first-run setup; Settings > Profile). */
  profile: {
    /** First name shown in the sidebar and given to the AI. '' = not set yet. */
    name: string
    /** The first-run setup is done (or this is an older install that never needed it). */
    onboarded: boolean
    /** One line under the name on the Profile page ('' = none). */
    bio: string
    /** The avatar tile's color when there is no photo (AVATAR_COLORS id). */
    accent: AvatarColor
    /** The character's color for friends' screens and the sidebar (AVATAR_PALETTE id; '' = from the person id). */
    avatarColor: AvatarColorId | ''
    /** The character's shape (AVATAR_SHAPES; '' = from the person id). */
    avatarShape: AvatarShape | ''
    /** The bot shape the user is drawn as. */
    avatarBody: BotShapeId | ''
    /** The pixel character (@shared/dot-characters id, `owl` or `heroes/ironhero`; '' = from the person id). */
    avatarCharacter: string
    /** The picker was offered once, the first time Together opened. */
    avatarPrompted: boolean
    /** An uploaded photo, square, as a small `data:image/...` URL ('' = initials). */
    photo: string
  }
  /** How Helm thinks (first-run setup; Settings > Subscriptions). Keys are NOT here: they live in Helm's .env. */
  brains: {
    /** Old apiKey profiles need an explicit switch before Claude Code can use a login. */
    claudeAuth: 'login' | 'apiKey'
    /** "Other (OpenAI-compatible)": the server address and model name (the key stays in main). */
    custom: CustomProvider | null
  }
  general: {
    /** The AI he picked last in the message box of a new chat (its model is in `models`). No settings page writes it. */
    defaultBrain: BrainId
    /** `defaultBrain` is that pick. Missing = a profile from before 25.12.2026, where it was a setting: read once at start (`lastPick`). */
    boxPick?: true
    /** Effort for every model, picked in General. Missing = never picked there: each AI has its own. */
    effort?: string
    /** How that start came about (@shared/start-model). Missing = a profile from before this, settled at its first check. Never shown. */
    startModel?: StartModel
    defaultAccess: AccessMode
    /** Where chats without a project folder get their folder. null = ~/Helm/Chats. */
    chatsDir: string | null
    /** Open Helm when the user logs in to the user's Mac (off by default). */
    launchAtLogin: boolean
    /** Enter while the AI works: 'queue' (default) waits for the turn to end; 'steer' slips it in now. ⌘Enter does the other. */
    enterWhileRunning: 'queue' | 'steer'
    /** Silent Mac notification when a task finishes or needs the user's OK (only while Helm is in the background). Master
* switch. */
    notifications: boolean
    /** Settings > Needs you: which events notify (both need `notifications` on). */
    notifyFinished: boolean
    notifyApprovals: boolean
    /** The Dock icon shows how many tasks need the user. */
    dockBadge: boolean
    /**
     * A chat whose context reaches this many tokens is compacted by itself after the turn (like Compress:
     * a summary + the newest turns), on every brain. 0 = never. Default 50k.
     */
    autoCompactTokens: number
    chatSearch: boolean
  }
  /**
   * His last model + effort per brain, from the message box: what new chats start with.
   * General's Effort sets the effort of all of them.
   */
  models: Record<BrainId, ModelChoice>
  commands: {
    /** Skill names hidden from the / menu. */
    disabledSkills: string[]
    /** ~/Helm/commands names hidden from the / menu. */
    disabledCommands: string[]
  }
  browser: {
    /** Opened when a task's browser panel shows with no page yet. '' = none. */
    homePage: string
    /** "Control your Chrome": the AI uses the user's own Chrome (shared/chrome.ts). Off until they turn it on. */
    chromeControl: boolean
  }
  /** Dictation in the composer (on-device; src/shared/dictation.ts). */
  dictation: {
    enabled: boolean
    /** 'auto' or a BCP-47 code from DICTATION_LANGUAGES. */
    language: string
    /** Stopping sends the message at once (click mode also stops after a pause). */
    autoSend: boolean
    /** Apple's on-device model tidies the text after stopping. */
    smart: boolean
    /** null = the platform's default (Mac: Option+Space, Windows: Ctrl+Space). */
    holdKey: HoldKey | null
    /** Common word corrections: what the mic writes -> what it should be. */
    corrections: WordFix[]
  }
  /** Computer use (Mac): the `computer` tool in every chat. Off = not offered to new brain starts (and refused mid-chat). */
  computer: {
    enabled: boolean
    /** Helm's own animated cursor shows where it clicks and types. */
    showCursor: boolean
    /** No cursor animation: actions run back to back in one go. */
    fast: boolean
    /** Delegate multi-step jobs to a configured fast model. No separate control in Settings. */
    live: boolean
    /** On a call the model picked in the chat thinks ahead next to the fast one. Being measured, so off and not in Settings. */
    liveTwoHeads: boolean
    /** Disconnect Live after this many seconds without speech or work. */
    liveIdleSeconds?: number
    /** Empty uses the default ElevenLabs voice for Live replies. */
    liveVoiceId: string
    /** A soft glow of the accent around the screen's edges while Helm is in control (Faster keeps it). */
    edgeGlow: boolean
  }
  /** The task monitor (right panel, header checklist icon / ⌘I). See Settings > Task monitor. */
  taskMonitor: {
    /** Fixed to the right of the task, or a floating layer over it. */
    mode: MonitorMode
    /** Fixed mode: open on a task the user has not opened or closed it on yet. */
    showByDefault: boolean
    /** Fixed mode: open by itself, in its simple view, on a longer job (features/monitor/auto-open.ts). */
    openOnLongJobs: boolean
    /** Sections shown (hiding one never stops what it shows). */
    sections: Record<MonitorSectionId, boolean>
  }
  /** The sidebar's bottom navigation (Sites / Automations / ... rows, "Edit sidebar menu"). */
  sidebar: {
    /** Every nav item in the user's order (unknown ids dropped, missing ones appended). */
    order: NavItemId[]
    /** Items moved into the "More" menu instead of the sidebar. */
    hidden: NavItemId[]
    /** The workspace rail's pinned areas ("..." pins and unpins). An older save has none: the default wins. */
    rail: NavItemId[]
  }
  appearance: {
    /** Sidebar width in px. */
    sidebarWidth: number
    /** Size of the chat text. */
    textSize: TextSize
    /** Tighter rows and spacing. */
    compact: boolean
    /** Dark, light, or follow the Mac. */
    theme: ThemeMode
    /** Accent and tint family. */
    colorway: Colorway
    /** Font of the conversation (answers and the user's messages). */
    chatFont: ChatFont
    /** Max width of the chat column and the message box. */
    contentWidth: ContentWidth
    /** File badges in cards: colored per type, or plain gray. */
    fileIcons: FileIcons
    /** Local to this installation. Never part of the shared profile photo. */
    buddyPicture: BuddyFile | ''
    /** Turns off Helm's animations (the Mac's own Reduce motion always does too). */
    reduceMotion: boolean
    /** The window's layout: Codex's (icon rail + sidebar, its colours) or Helm's classic sidebar. */
    layout: WindowLayout
    /** Which Home the rail opens in the Codex layout. */
    desktopMode: DesktopMode
    /** The whole app's look (Codex layout only). */
    look: Look
  }
  /** Settings > Together (shared chats: src/shared/together-chats.ts). */
  together: {
    /** Friends this person checked may type into the chats of workspaces they share (it runs on THIS computer). Off = they can only watch. */
    friendsType: boolean
  }
  /** Settings > Phone (src/shared/phone-link.ts). */
  phone: {
    /** "Reach this Mac from my phone": listen on the Tailscale address for paired phones. Off = nothing listens. */
    enabled: boolean
  }
  /** Settings > Appearance > Dynamic Island (src/shared/island.ts). */
  island: IslandSettings
  /** Settings > Connectors: which of the user's MCP servers are on. Names only, never a definition. */
  connectors: ConnectorSettings
}

export const SIDEBAR_MIN = 220
export const SIDEBAR_MAX = 360
export const TEXT_ZOOM: Record<TextSize, number> = { small: 0.92, default: 1, large: 1.1 }

export const DEFAULT_SETTINGS: HelmSettings = {
  profile: { name: '', onboarded: false, bio: '', accent: 'gray', avatarColor: '', avatarShape: '', avatarBody: '', avatarCharacter: '', avatarPrompted: false, photo: '' },
  brains: { claudeAuth: 'login', custom: null },
  general: {
    defaultBrain: 'claude',
    defaultAccess: 'full',
    chatsDir: null,
    launchAtLogin: false,
    enterWhileRunning: 'steer',
    notifications: true,
    notifyFinished: true,
    notifyApprovals: true,
    dockBadge: true,
    chatSearch: true,
    autoCompactTokens: AUTO_COMPACT_DEFAULT
  },
  models: { claude: normalizeChoice('claude', undefined), deepseek: normalizeChoice('deepseek', undefined), cli: normalizeChoice('cli', undefined) },
  commands: { disabledSkills: [], disabledCommands: [] },
  browser: { homePage: '', chromeControl: false },
  dictation: { enabled: true, language: 'auto', autoSend: false, smart: true, holdKey: null, corrections: [] },
  computer: { enabled: true, showCursor: true, fast: false, live: true, liveTwoHeads: false, liveIdleSeconds: 180, liveVoiceId: '', edgeGlow: true },
  taskMonitor: { mode: 'fixed', showByDefault: false, openOnLongJobs: true, sections: Object.fromEntries(MONITOR_SECTIONS.map((k) => [k, true])) as Record<MonitorSectionId, boolean> },
  sidebar: { order: [...NAV_ITEMS], hidden: [...NAV_DEFAULT_HIDDEN], rail: [...RAIL_DEFAULT] },
  appearance: {
    sidebarWidth: 252,
    textSize: 'default',
    compact: false,
    theme: 'dark',
    colorway: 'codex',
    chatFont: 'sans',
    contentWidth: 'standard',
    fileIcons: 'colored',
    buddyPicture: '',
    reduceMotion: false,
    // The Codex layout is Helm's look; Classic stays in Settings > Appearance.
    layout: 'codex',
    desktopMode: 'code',
    look: 'codex'
  },
  together: { friendsType: true },
  phone: { enabled: false },
  island: DEFAULT_ISLAND,
  connectors: DEFAULT_CONNECTORS
}

/** Max width of the chat column per Content width (px; null = the whole panel). */
export const CONTENT_WIDTH: Record<ContentWidth, number | null> = { standard: 794, wide: 1040, full: null }

const oneOf = <T extends string>(v: unknown, all: readonly T[], d: T): T => (typeof v === 'string' && (all as readonly string[]).includes(v) ? (v as T) : d)

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : {})
const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d)
const names = (v: unknown) => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length < 200))] : [])
const int = (v: unknown, d: number, min: number, max: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : d

export function normalizeLiveVoiceId(value: unknown): string {
  return typeof value === 'string' && /^[a-zA-Z0-9]{20}$/.test(value.trim()) ? value.trim() : ''
}

/**
 * Choices Settings no longer offers: everyone has the default, whatever an older version saved.
 */
export const RETIRED_SETTINGS = {
  general: ['autoCompactTokens'],
  browser: ['homePage'],
  computer: ['fast'],
  taskMonitor: ['mode', 'showByDefault', 'sections'],
  appearance: ['sidebarWidth', 'compact', 'fileIcons'],
  island: ['size', 'otherDisplays']
} as const satisfies { [K in keyof HelmSettings]?: readonly (keyof HelmSettings[K])[] }

function withoutRetired(s: HelmSettings): HelmSettings {
  const out = { ...s } as unknown as Record<string, Obj>
  for (const [part, keys] of Object.entries(RETIRED_SETTINGS)) {
    const defaults = DEFAULT_SETTINGS[part as keyof typeof RETIRED_SETTINGS] as unknown as Obj
    out[part] = { ...out[part], ...Object.fromEntries(keys.map((k) => [k, defaults[k]])) }
  }
  return out as unknown as HelmSettings
}

/** Anything (an old file, a hand edit, a bad IPC call) -> valid settings. Unknown keys are dropped. */
export function normalizeSettings(raw: unknown): HelmSettings {
  const s = readSettings(raw)
  return withoutRetired(s)
}

function readSettings(raw: unknown): HelmSettings {
  const r = obj(raw)
  const g = obj(r.general)
  const m = obj(r.models)
  const c = obj(r.commands)
  const b = obj(r.browser)
  const a = obj(r.appearance)
  const D = DEFAULT_SETTINGS
  const chatsDir = typeof g.chatsDir === 'string' && isAbsolutePath(g.chatsDir) ? g.chatsDir.replace(/(?<=.)[\\/]+$/, '') || null : null
  const home = typeof b.homePage === 'string' ? b.homePage.trim().slice(0, 2000) : ''
  const p = obj(r.profile)
  const br = obj(r.brains)
  const cu = obj(br.custom)
  const customUrl = typeof cu.baseUrl === 'string' ? cu.baseUrl.trim().replace(/\/+$/, '').slice(0, 500) : ''
  const customModel = typeof cu.model === 'string' ? cu.model.trim().slice(0, 200) : ''
  return {
    profile: {
      name: typeof p.name === 'string' ? p.name.replace(/[\r\n]/g, ' ').trim().slice(0, 60) : '',
      onboarded: bool(p.onboarded, D.profile.onboarded),
      bio: typeof p.bio === 'string' ? p.bio.replace(/[\r\n]+/g, ' ').trim().slice(0, 120) : '',
      accent: oneOf(p.accent === 'green' ? 'cobalt' : p.accent === 'teal' ? 'ice' : p.accent, AVATAR_COLORS, D.profile.accent),
      avatarColor: toAvatarColor(p.avatarColor) ?? '',
      avatarShape: toAvatarShape(p.avatarShape) ?? '',
      avatarBody: toAvatarBody(p.avatarBody) ?? '',
      avatarCharacter: toCharacterId(p.avatarCharacter) ?? '',
      avatarPrompted: bool(p.avatarPrompted, D.profile.avatarPrompted),
      photo: typeof p.photo === 'string' && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(p.photo) && p.photo.length <= MAX_PHOTO_CHARS ? p.photo : ''
    },
    brains: {
      claudeAuth: br.claudeAuth === 'apiKey' ? 'apiKey' : 'login',
      custom: /^https?:\/\/\S+$/i.test(customUrl) && customModel
          ? {
              baseUrl: customUrl,
              model: customModel,
              ...(typeof cu.label === 'string' && cu.label.trim() ? { label: cu.label.trim().slice(0, 60) } : {}),
              ...(cu.images === true ? { images: true } : {})
            }
          : null
    },
    general: {
      defaultBrain: g.defaultBrain === 'deepseek' || g.defaultBrain === 'cli' ? g.defaultBrain : 'claude',
      ...((g.startModel === 'none' || g.startModel === 'auto' || g.startModel === 'picked') ? { startModel: g.startModel } : {}),
      ...(g.boxPick === true ? { boxPick: true as const } : {}),
      ...(EFFORT_LEVELS.some((e) => e.id === g.effort) ? { effort: g.effort as string } : {}),
      defaultAccess: g.defaultAccess === 'ask' ? 'ask' : 'full',
      chatsDir,
      launchAtLogin: bool(g.launchAtLogin, D.general.launchAtLogin),
      enterWhileRunning: g.enterWhileRunning === 'queue' ? 'queue' : 'steer',
      notifications: bool(g.notifications, D.general.notifications),
      notifyFinished: bool(g.notifyFinished, D.general.notifyFinished),
      notifyApprovals: bool(g.notifyApprovals, D.general.notifyApprovals),
      dockBadge: bool(g.dockBadge, D.general.dockBadge),
      chatSearch: g.chatSearch !== false,
      autoCompactTokens: g.autoCompactTokens === 0 ? 0 : int(g.autoCompactTokens, D.general.autoCompactTokens, AUTO_COMPACT_MIN, AUTO_COMPACT_MAX)
    },
    models: {
      claude: normalizeChoice('claude', obj(m.claude) as Partial<ModelChoice>),
      deepseek: normalizeChoice('deepseek', obj(m.deepseek) as Partial<ModelChoice>),
      cli: normalizeChoice('cli', obj(m.cli) as Partial<ModelChoice>)
    },
    commands: { disabledSkills: names(c.disabledSkills), disabledCommands: names(c.disabledCommands) },
    browser: { homePage: /^(https?:\/\/|about:blank$)/i.test(home) ? home : '', chromeControl: bool(b.chromeControl, D.browser.chromeControl) },
    dictation: {
      enabled: bool(obj(r.dictation).enabled, D.dictation.enabled),
      language: typeof obj(r.dictation).language === 'string' && DICTATION_LANGUAGES.some((l) => l.id === obj(r.dictation).language) ? (obj(r.dictation).language as string) : D.dictation.language,
      autoSend: bool(obj(r.dictation).autoSend, D.dictation.autoSend),
      smart: bool(obj(r.dictation).smart, D.dictation.smart),
      holdKey: isHoldKey(obj(r.dictation).holdKey) ? (obj(r.dictation).holdKey as HoldKey) : null,
      corrections: normalizeWordFixes(obj(r.dictation).corrections)
    },
    computer: {
      enabled: bool(obj(r.computer).enabled, D.computer.enabled),
      showCursor: bool(obj(r.computer).showCursor, D.computer.showCursor),
      fast: bool(obj(r.computer).fast, D.computer.fast),
      live: bool(obj(r.computer).live, D.computer.live),
      liveTwoHeads: bool(obj(r.computer).liveTwoHeads, D.computer.liveTwoHeads),
      liveIdleSeconds: int(obj(r.computer).liveIdleSeconds, 180, 1, 1800),
      liveVoiceId: normalizeLiveVoiceId(obj(r.computer).liveVoiceId),
      edgeGlow: bool(obj(r.computer).edgeGlow, D.computer.edgeGlow)
    },
    taskMonitor: normalizeTaskMonitor(obj(r.taskMonitor)),
    sidebar: normalizeSidebar(obj(r.sidebar)),
    appearance: {
      sidebarWidth: int(a.sidebarWidth, D.appearance.sidebarWidth, SIDEBAR_MIN, SIDEBAR_MAX),
      textSize: a.textSize === 'small' || a.textSize === 'large' ? a.textSize : 'default',
      compact: bool(a.compact, D.appearance.compact),
      theme: oneOf(a.theme, THEME_MODES, D.appearance.theme),
      // Ignore the old palette. Retired or missing themes fall back to Codex on load.
      colorway: oneOf(a.colorway, COLORWAY_IDS, D.appearance.colorway),
      chatFont: oneOf(a.chatFont, ['sans', 'serif'] as const, D.appearance.chatFont),
      contentWidth: oneOf(a.contentWidth, ['standard', 'wide', 'full'] as const, D.appearance.contentWidth),
      fileIcons: oneOf(a.fileIcons, ['colored', 'plain'] as const, D.appearance.fileIcons),
      buddyPicture: oneOf(a.buddyPicture, BUDDY_FILES, ''),
      reduceMotion: bool(a.reduceMotion, D.appearance.reduceMotion),
      layout: oneOf(a.layout, WINDOW_LAYOUTS, D.appearance.layout),
      desktopMode: DOTS_ENABLED ? oneOf(a.desktopMode, DESKTOP_MODES, D.appearance.desktopMode) : 'code',
      look: oneOf(a.look, LOOKS, D.appearance.look)
    },
    together: { friendsType: bool(obj(r.together).friendsType, D.together.friendsType) },
    phone: { enabled: bool(obj(r.phone).enabled, D.phone.enabled) },
    island: normalizeIsland(r.island),
    connectors: normalizeConnectors(r.connectors)
  }
}

function normalizeTaskMonitor(t: Obj): HelmSettings['taskMonitor'] {
  const D = DEFAULT_SETTINGS.taskMonitor
  const sec = obj(t.sections)
  return {
    mode: t.mode === 'floating' ? 'floating' : 'fixed',
    showByDefault: bool(t.showByDefault, D.showByDefault),
    openOnLongJobs: bool(t.openOnLongJobs, D.openOnLongJobs),
    sections: Object.fromEntries(MONITOR_SECTIONS.map((k) => [k, bool(sec[k], D.sections[k])])) as Record<MonitorSectionId, boolean>
  }
}

/** Order = the saved order (valid, no repeats) + any item it lacks; hidden ⊆ items. Old files get the defaults. */
function normalizeSidebar(s: Obj): HelmSettings['sidebar'] {
  const known = (v: unknown): v is NavItemId => typeof v === 'string' && (NAV_ITEMS as readonly string[]).includes(v)
  const rail = Array.isArray(s.rail) ? [...new Set(s.rail.filter(known))] : [...RAIL_DEFAULT]
  if (!Array.isArray(s.order)) return { order: [...NAV_ITEMS], hidden: [...NAV_DEFAULT_HIDDEN], rail }
  const order = [...new Set(s.order.filter(known))]
  for (const id of NAV_ITEMS) {
    if (order.includes(id)) continue
    // A newer item lands next to its neighbour (Together right after Sites); others go at the end.
    const after = NAV_PLACE_AFTER[id]
    const at = after ? order.indexOf(after) : -1
    order.splice(at >= 0 ? at + 1 : order.length, 0, id)
  }
  const hidden = Array.isArray(s.hidden) ? [...new Set(s.hidden.filter(known))] : [...NAV_DEFAULT_HIDDEN]
  for (const id of NAV_STARTS_HIDDEN) if (!(s.order as unknown[]).includes(id) && !hidden.includes(id)) hidden.push(id)
  return { order, hidden, rail }
}

/** `/Users/x`, `C:\\Users\\x`, `\\\\server\\share` (settings come from Mac and Windows). */
export function isAbsolutePath(p: string): boolean {
  return p.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith('\\\\')
}

/** What the About and Models pages show about this Mac's setup. Never secrets. */
export interface SystemInfo {
  appVersion: string
  electron: string
  node: string
  /**
   * `claude --version` / `pi --version`, or null when not found. Undefined = not checked yet: each
   * check starts the whole program, so only Settings > About asks for them (`systemInfo({ versions })`).
   */
  claudeVersion?: string | null
  piVersion?: string | null
  /** DeepSeek gate address (not secret). */
  gateUrl: string
  /** Only whether the DeepSeek key is set, never the key. */
  tokenSet: boolean
  /** Helm's .env (where a key typed in Settings is saved). */
  envFile: string
  /** Folders worth opening. */
  helmHome: string
  chatsDir: string
  commandsDir: string
  skillsDir: string
  instructionsFile: string
  userData: string
  /** The source checkout's docs folder (null in a build that cannot see it). */
  docsDir: string | null
}

/** Result of "Test connection". */
export interface ConnectionTest {
  ok: boolean
  /** Plain-English line ("Connected in 312 ms", "Can't reach DeepSeek. Is Tailscale on?"). */
  detail: string
}
