/**
 * The Dynamic Island (Settings > Dynamic Island): a black pill at the
 * top of the screen that wraps the MacBook notch (a centered pill elsewhere and on
 * Windows). It follows Helm's tasks, and on hover grows into a card where the user can
 * answer approvals and plans without opening Helm.
 *
 * Data flow (no polling): the main window's renderer folds its chats into an
 * `IslandSnapshot` and sends it when it changes; main runs `islandStep` (the state
 * machine below), lays the window out per display (`islandGeometry`) and pushes an
 * `IslandView` to each island window. The island sends `IslandAction`s back.
 *
 * Pure data + logic (no Node or DOM imports), so it is unit-tested directly.
 */
import type { Colorway } from './colorways'
import type { BrainId, ToolKind } from './engine'
import type { VoiceControls, VoiceStatus } from './live-voice'
import type { ProjectIcon } from './project-icon'

export type IslandSize = 'small' | 'medium' | 'large'
export const ISLAND_SIZES: readonly IslandSize[] = ['small', 'medium', 'large']

/** Settings > Dynamic Island (part of HelmSettings). */
export interface IslandSettings {
  /** Show the island at the top of the screen (off by default). */
  enabled: boolean
  /** Keep a greeting visible when no task is active. */
  showIdle: boolean
  /** One island on every display, not only the main one. */
  otherDisplays: boolean
  size: IslandSize
}

export const DEFAULT_ISLAND: IslandSettings = { enabled: false, showIdle: true, otherDisplays: false, size: 'medium' }

export function normalizeIsland(raw: unknown): IslandSettings {
  const r = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d)
  return {
    enabled: bool(r.enabled, DEFAULT_ISLAND.enabled),
    showIdle: bool(r.showIdle, DEFAULT_ISLAND.showIdle),
    otherDisplays: bool(r.otherDisplays, DEFAULT_ISLAND.otherDisplays),
    size: typeof r.size === 'string' && (ISLAND_SIZES as readonly string[]).includes(r.size) ? (r.size as IslandSize) : DEFAULT_ISLAND.size
  }
}

/* ------------------------------------------------------------------ snapshot (main window -> main) */

/** An "Ask for approval" request waiting on him. `chatId` = the chat that asks. */
export interface IslandApproval {
  chatId: string
  requestId: string
  kind: ToolKind
  title: string
  detail?: string
  brain: BrainId
}

/** A Plan-mode plan waiting for Approve / Revise. */
export interface IslandPlan {
  planId: string
  headline: string
}

/** working = a turn runs; waiting = an approval or a plan waits on the user; done/stopped/error = the last turn
* ended. */
export type IslandRowStatus = 'working' | 'waiting' | 'done' | 'stopped' | 'error'

/** A working row's live line. The word and the seconds are worked out in the island page from this. */
export interface IslandLive {
  seed: string
  startedAt: number
  doing: string
  /** The last thing Helm finished saying this turn. */
  said?: string
  /** A goal is running: its line ("Goal running · turn 3 of 10"), kept on the card's small line. */
  goal?: string
}

export interface IslandRow {
  id: string
  title: string
  project?: { name: string; color: string; icon?: ProjectIcon }
  status: IslandRowStatus
  /** The latest calm step line ("Reading Header.tsx", "Worked for 2m · 3 files changed"). */
  step: string
  approvals: IslandApproval[]
  plan?: IslandPlan
  /** Finished and not opened since (Needs you). */
  unread: boolean
  /** Helm is using the computer for this task right now: the row offers Stop (Codex shows nothing else on screen). */
  computer?: boolean
  /** Epoch ms of the chat's last activity. */
  at: number
  /** A turn runs: the big line of the hover card. */
  live?: IslandLive
}

export interface IslandSnapshot {
  rows: IslandRow[]
}

/* ------------------------------------------------------------------ state machine (main) */

export type IslandMode = 'hidden' | 'idle' | 'working' | 'needs-you' | 'done'

/** How long "Done" shows after a task finishes. */
export const DONE_MS = 3000
/** A finished task stays in the card this long (unread ones stay until opened). */
export const RECENT_MS = 5 * 60_000
/** Most rows the card lists. */
export const MAX_ROWS = 6

export interface IslandMachine {
  mode: IslandMode
  /** Tasks running now. */
  working: number
  /** "Done" shows until this time (0 = not showing). */
  doneUntil: number
  /** Ids of the tasks that were running at the last step. */
  workingIds: string[]
  /** Approval / plan keys seen waiting (a new one expands the island once). */
  waitingKeys: string[]
  /** Bumped when a new approval or plan arrives: the island expands once on its own. */
  expandSeq: number
}

export const INITIAL_MACHINE: IslandMachine = { mode: 'hidden', working: 0, doneUntil: 0, workingIds: [], waitingKeys: [], expandSeq: 0 }

const waitingKeysOf = (rows: readonly IslandRow[]): string[] =>
  rows.flatMap((r) => [...r.approvals.map((a) => `a:${a.requestId}`), ...(r.plan ? [`p:${r.id}:${r.plan.planId}`] : [])])

/**
 * The island's next state from the main window's latest snapshot. Priority:
 * needs you > working > done (3 s after a task ends) > idle (or hidden when
 * "Show when idle" is off).
 */
export function islandStep(prev: IslandMachine, snap: IslandSnapshot, now: number, showIdle: boolean): IslandMachine {
  const workingIds = snap.rows.filter((r) => r.status === 'working' || (r.status === 'waiting' && r.approvals.length > 0)).map((r) => r.id)
  const waitingKeys = waitingKeysOf(snap.rows)
  const fresh = waitingKeys.some((k) => !prev.waitingKeys.includes(k))
  const ended = prev.workingIds.some((id) => !workingIds.includes(id))
  const doneUntil = ended ? now + DONE_MS : prev.doneUntil > now ? prev.doneUntil : 0
  const working = snap.rows.filter((r) => r.status === 'working').length
  const mode: IslandMode =
    waitingKeys.length > 0 ? 'needs-you' : working > 0 ? 'working' : doneUntil > now ? 'done' : showIdle ? 'idle' : 'hidden'
  return { mode, working, doneUntil, workingIds, waitingKeys, expandSeq: prev.expandSeq + (fresh ? 1 : 0) }
}

/** When main must re-run the step on its own (the end of "Done"); null = nothing to wait for. */
export function nextWake(m: IslandMachine, now: number): number | null {
  return m.doneUntil > now ? m.doneUntil - now : null
}

/** The card's rows: waiting first, then working, then finished (newest first); old finished ones drop off. */
export function cardRows(snap: IslandSnapshot, now: number): IslandRow[] {
  const rank: Record<IslandRowStatus, number> = { waiting: 0, working: 1, done: 2, stopped: 2, error: 2 }
  return snap.rows
    .filter((r) => r.status === 'working' || r.status === 'waiting' || r.unread || now - r.at < RECENT_MS)
    .sort((a, b) => rank[a.status] - rank[b.status] || b.at - a.at)
    .slice(0, MAX_ROWS)
}

/* ------------------------------------------------------------------ geometry (main) */

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** What main knows about a display (Electron's Display + the notch probe). */
export interface IslandDisplay {
  id: number
  bounds: Rect
  workArea: Rect
  /** The camera housing (points), when this display has one. */
  notch?: { width: number; height: number } | null
}

/** Sizes per Settings > Dynamic Island size (points). */
export const ISLAND_DIMS: Record<IslandSize, { wing: number; height: number; font: number; mark: number; card: number }> = {
  small: { wing: 76, height: 28, font: 11.5, mark: 13, card: 340 },
  medium: { wing: 88, height: 32, font: 12.5, mark: 15, card: 380 },
  large: { wing: 104, height: 36, font: 13.5, mark: 17, card: 420 }
}
/** The gap between the mark and the text on a display without a notch. */
const PLAIN_GAP = 14
/** Tallest the card grows (points), and at most this share of the display. */
export const MAX_CARD_HEIGHT = 560

export interface IslandGeometry {
  /** The notch the pill wraps (null = a plain pill under the top edge). */
  notch: { width: number; height: number } | null
  pill: { width: number; height: number }
  card: { width: number; maxHeight: number }
  /**
   * The island window: the card's full size from the start, transparent, fixed (no
   * resize while it animates); everything outside the visible pill lets clicks through.
   */
  window: Rect
}

/**
 * Where the island goes on a display. On a notched Mac the pill is exactly as tall
 * as the notch and wraps it (a wing each side); elsewhere (no notch, Windows) a
 * pill of the size's height hangs from the top edge. Centered on the display; the
 * window is as wide as the expanded card so it never moves sideways.
 */
export function islandGeometry(d: IslandDisplay, size: IslandSize): IslandGeometry {
  const s = ISLAND_DIMS[size]
  const notch = d.notch && d.notch.width > 0 && d.notch.height > 0 ? { width: Math.round(d.notch.width), height: Math.round(d.notch.height) } : null
  const pill = notch ? { width: notch.width + 2 * s.wing, height: notch.height } : { width: 2 * s.wing + PLAIN_GAP, height: s.height }
  const width = Math.min(Math.max(pill.width, s.card), d.bounds.width)
  const x = d.bounds.x + Math.round((d.bounds.width - width) / 2)
  const maxHeight = Math.max(pill.height, Math.min(MAX_CARD_HEIGHT, Math.round(d.bounds.height * 0.6)))
  return {
    notch,
    pill,
    card: { width, maxHeight },
    window: { x, y: d.bounds.y, width, height: maxHeight }
  }
}

/** The displays that get an island: the main one, or all of them with "Show on other displays". */
export function islandDisplays<T extends { id: number }>(all: readonly T[], primaryId: number, otherDisplays: boolean): T[] {
  return otherDisplays ? [...all] : all.filter((d) => d.id === primaryId)
}

/**
 * The notch from the Mac's own screen description (NSScreen auxiliaryTopLeft/RightArea
 * + safeAreaInsets.top, read once per display change): the gap between the two
 * menu bar areas beside the camera.
 */
export function notchFromProbe(p: { w: number; top: number; left: number; right: number }): { width: number; height: number } | null {
  if (!(p.top > 0 && p.left > 0 && p.right > 0)) return null
  const width = p.w - p.left - p.right
  return width > 40 && width < p.w / 3 ? { width, height: p.top } : null
}

/** Test knob HELM_ISLAND_NOTCH: "185x32" = that notch on every display, "none" = no notch. undefined = probe. */
export function parseNotchOverride(v: string | undefined): { width: number; height: number } | null | undefined {
  if (!v) return undefined
  if (v === 'none') return null
  const m = /^(\d+)x(\d+)$/.exec(v.trim())
  return m ? { width: Number(m[1]), height: Number(m[2]) } : undefined
}

/* ------------------------------------------------------------------ motion (island page) */

/**
 * The hover motion. Opens the moment the pointer reaches the pill (no
 * hover-intent wait), grows on a snappy spring-like curve (fast start, soft landing), the
 * rows fade in after it has started, and it folds a little quicker. The island page puts
 * these on its root as CSS variables; shape.css only reads the variables.
 */
export const ISLAND_MOTION = {
  /** Pointer on the pill -> start opening (ms). */
  openDelayMs: 0,
  growMs: 180,
  growCurve: 'cubic-bezier(0.2, 0.9, 0.25, 1)',
  /** Folding: quick, a soft ease-in-out that is already moving on its first frame. */
  foldMs: 140,
  foldCurve: 'cubic-bezier(0.36, 0.04, 0.26, 1)',
  /** The rows are gone within the first part of the fold. */
  fadeOutMs: 60,
  /** The rows start fading in this long after the shape starts growing, then 20 ms apart. */
  contentDelayMs: 60,
  rowStaggerMs: 20,
  /** How long a pointer may sit just outside the card (the slack band) before it folds: a shaky hand, nothing more. */
  leaveGraceMs: 50,
  /** The band around the open card that gets that grace. */
  slackPx: 6,
  /** Moving away from the card this fast (points per ms) skips the grace. */
  fastAwayPxPerMs: 0.5
} as const

/* ------------------------------------------------------------------ view (main -> island window) */

export interface IslandView {
  voice?: VoiceStatus
  mode: IslandMode
  working: number
  rows: IslandRow[]
  size: IslandSize
  geometry: IslandGeometry
  expandSeq: number
  colorway: Colorway
  reduceMotion: boolean
}

/** What the island asks main to do. */
export type IslandAction =
  /** Bring Helm forward (on this chat when given). */
  | { type: 'open'; chatId?: string }
  | { type: 'respond'; chatId: string; requestId: string; allow: boolean }
  | { type: 'approve-plan'; chatId: string; planId: string }
  | { type: 'revise-plan'; chatId: string; planId: string }
  /** Stop the task (its computer use at once, then its turn). */
  | { type: 'stop'; chatId: string }

/**
 * What the island page tells main. The window never changes size (a resize is not in
 * step with the screen's frames: the pill would stutter); only whether it takes the mouse.
 */
export interface IslandLayout {
  expanded: boolean
  /** false = clicks go through to what is under it (only mouse moves are forwarded). */
  interactive: boolean
  /** While expanded: the card's rectangle in the window (main watches the pointer against it). */
  card?: Rect
}

/** An action from the island page, checked field by field (it is a renderer). */
export function readAction(v: unknown): IslandAction | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null
  const r = v as Record<string, unknown>
  const s = (k: string) => (typeof r[k] === 'string' && (r[k] as string).length > 0 && (r[k] as string).length < 300 ? (r[k] as string) : null)
  switch (r.type) {
    case 'open':
      return s('chatId') ? { type: 'open', chatId: s('chatId')! } : { type: 'open' }
    case 'respond':
      return s('chatId') && s('requestId') && typeof r.allow === 'boolean' ? { type: 'respond', chatId: s('chatId')!, requestId: s('requestId')!, allow: r.allow } : null
    case 'stop':
      return s('chatId') ? { type: 'stop', chatId: s('chatId')! } : null
    case 'approve-plan':
    case 'revise-plan':
      return s('chatId') && s('planId') ? { type: r.type, chatId: s('chatId')!, planId: s('planId')! } : null
    default:
      return null
  }
}

export const ISLAND_IPC = {
  /** main window -> main: send(IslandSnapshot) */
  publish: 'helm:island:publish',
  /** main -> main window: push() = send your snapshot again */
  resend: 'helm:island:resend',
  /** main -> main window: push(IslandAction) for the parts the window does (open a chat, plans) */
  action: 'helm:island:action',
  /** main -> island window: push(IslandView) */
  view: 'helm:island:view',
  /** island -> main: invoke() -> IslandView | null (the current view when the page loads) */
  current: 'helm:island:current',
  /** island -> main: send(IslandAction) */
  act: 'helm:island:act',
  /** island -> main: send(IslandLayout) */
  layout: 'helm:island:layout',
  /** main -> island window: push() = the pointer has left the open card, fold now */
  fold: 'helm:island:fold'
} as const

/** The island window's own API (src/preload/island.ts). */
export interface IslandApi {
  voice: VoiceControls
  current(): Promise<IslandView | null>
  onView(listener: (v: IslandView) => void): () => void
  onFold(listener: () => void): () => void
  act(a: IslandAction): void
  layout(l: IslandLayout): void
}

/** The main window's side (part of window.helm). */
export interface IslandHostApi {
  publish(s: IslandSnapshot): void
  onResend(listener: () => void): () => void
  onAction(listener: (a: IslandAction) => void): () => void
}
