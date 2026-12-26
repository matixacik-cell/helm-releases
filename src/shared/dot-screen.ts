/**
 * A dot's computer on screen (the dots computer, src/runner/computer/): Watch (view only, from the
 * dot's page) and Take control (from a "<Dot> needs you" card: the user clicks, taps and types into the
 * dot's own browser themselves, then Done hands it back).
 *
 * One WebSocket per viewer, `GET /v1/screen` on the dots computer's link (Tailscale only). The first
 * message is the link's own hello with the device's token (shared/phone-link.ts); then `watch`.
 * The computer answers with `screen` (what is shown, and whether the user is in control), then the page
 * as JPEG pictures in binary messages, one per change. Input only counts while a hand-off of that
 * dot waits for the user (`control: true`): Watch can never move the dot's mouse.
 *
 * Coordinates are the page's own CSS pixels (0..w, 0..h of the last `screen`).
 *
 * The Dots computer page (the user's phone's Chats tab chip, the Mac's Dots page): `list` answers with
 * `computers` (each dot's computer, awake or asleep, and the machine's CPU and memory); a grid of
 * small pictures, one `watch` with `wake: false` and a low `fps` each (an asleep computer answers
 * `asleep` and is never started for a thumbnail). Tap one: the full view, Watch only at first.
 * `take` = the user takes over a dot that did not ask (its AI's browser steps wait until the user gives it back
 * with `give`, then carry on); a socket that closes gives it back too.
 *
 * Pure: no Node or DOM imports (the Mac's main, the window and the runner use it).
 */

export const SCREEN_PATH = '/v1/screen'
/** The biggest message a viewer may send (a paste of text, at most). */
export const SCREEN_IN_MAX = 64 * 1024
/** A paste, at most. */
export const SCREEN_TEXT_MAX = 8_000
/** Frames a viewer may still have in flight before the next is dropped (keeps it live on slow Wi-Fi). */
export const SCREEN_BACKLOG_BYTES = 600_000

/** Modifier bits, as the DevTools protocol counts them. */
export const MOD = { alt: 1, ctrl: 2, meta: 4, shift: 8 } as const

export type ScreenButton = 'left' | 'right' | 'middle'

/** Viewer -> computer (after the hello). */
export type ScreenIn =
  /** Show this dot's computer; `control` = the user came from its Take control card. `maxWidth` = the picture's widest, in
* pixels. */
  | { k: 'watch'; dot: string; control?: boolean; maxWidth?: number; wake?: boolean; fps?: number }
  /** Every dot's computer here, and the machine's load (answered with `computers`). */
  | { k: 'list' }
  /** The user takes over the dot the user watches (no hand-off needed): its AI's browser steps wait. */
  | { k: 'take' }
  /** The user gives it back (Done): the dot carries on. */
  | { k: 'give' }
  | { k: 'mouse'; type: 'move' | 'down' | 'up'; x: number; y: number; button?: ScreenButton; clicks?: number; mods?: number }
  /** A tap on the phone: a click where the user tapped. */
  | { k: 'tap'; x: number; y: number }
  | { k: 'wheel'; x: number; y: number; dx: number; dy: number }
  /** A key: `key` as the browser names it ("a", "Enter", "Backspace"), `text` what it types. */
  | { k: 'key'; type: 'down' | 'up'; key: string; code?: string; text?: string; mods?: number }
  /** Text typed or pasted (the phone's keyboard, ⌘V on the Mac). */
  | { k: 'text'; text: string }
  | { k: 'clipboard-read' }
  | { k: 'nav'; to: 'back' | 'forward' | 'reload' }
  /** The address bar: an address or words to search for (Enter). */
  | { k: 'go'; to: string }
  /** The tab strip: show this tab (a `tabs` id). */
  | { k: 'tab'; id: string }

/** Computer -> viewer (text messages; the pictures come as binary JPEG). */
export type ScreenOut =
  | {
      k: 'screen'
      dot: string
      /** The page's size in CSS pixels (what x/y are measured in). */
      w: number
      h: number
      url: string
      title: string
      /** The user is in control (a hand-off waits for the user), else the user only watches. */
      control: boolean
      /** What the dot needs the user to do ("Log in to Gmail"), while a hand-off waits. */
      asks?: string
      /** Its tabs, when it has more than one (the shown one is `active`). */
      tabs?: ScreenTab[]
      desktop?: boolean
    }
  /** The hand-off ended: Done (the dot carries on) or Cancel (it stops that step), from any screen. */
  | { k: 'clipboard'; text: string }
  | { k: 'control'; on: false; why: 'done' | 'cancelled' }
  /** The computer stopped showing (the dot was removed, the computer could not start). */
  | { k: 'closed'; why: string }
  /** `watch` with `wake: false` on a computer that is not running: no picture until it wakes. */
  | { k: 'asleep'; dot: string }
  | { k: 'computers'; host: ScreenHost; dots: ScreenComputer[] }

/** One tab of a dot's browser. */
export interface ScreenTab {
  id: string
  title: string
  url: string
  active: boolean
}

/** A dot's browser with nothing open shows Helm's start page at this address (never a white box). */
export const START_URL = 'about:blank'
/** What the address bar shows for the start page: nothing (the field's placeholder speaks). */
export const shownAddress = (url: string): string => (url === START_URL || url === '' ? '' : url)
/** The address bar's placeholder. */
export const ADDRESS_HINT = 'Search or type a web address'
/** The longest address the user may type. */
export const ADDRESS_MAX = 2_000

/** One dot's computer on the Dots computer page. */
export interface ScreenComputer {
  dot: string
  /** Its browser is running (a live picture); else asleep (starts when opened). */
  awake: boolean
  /** What its hand-off waiting for the user asks ("Log in to Gmail"). */
  asks?: string
  /** Someone has taken it over right now. */
  taken?: boolean
}

/** The dots computer itself: cheap numbers from the OS. */
export interface ScreenHost {
  name: string
  /** Load over the last minute, as a share of all its cores (0..1+). */
  cpu: number
  memUsed: number
  memTotal: number
  /** Seconds since it started. */
  uptime: number
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 1e6
const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max

/** A viewer's message, checked (anything else is dropped). */
export function isScreenIn(m: unknown): m is ScreenIn {
  if (!isObj(m)) return false
  switch (m.k) {
    case 'watch':
      return str(m.dot, 80) && /^[\w-]+$/.test(m.dot) && (m.control === undefined || typeof m.control === 'boolean') && (m.maxWidth === undefined || num(m.maxWidth)) && (m.wake === undefined || typeof m.wake === 'boolean') && (m.fps === undefined || num(m.fps))
    case 'list':
    case 'take':
    case 'give':
    case 'clipboard-read':
      return true
    case 'mouse':
      return (m.type === 'move' || m.type === 'down' || m.type === 'up') && num(m.x) && num(m.y) && (m.button === undefined || m.button === 'left' || m.button === 'right' || m.button === 'middle') && (m.clicks === undefined || num(m.clicks)) && (m.mods === undefined || num(m.mods))
    case 'tap':
      return num(m.x) && num(m.y)
    case 'wheel':
      return num(m.x) && num(m.y) && num(m.dx) && num(m.dy)
    case 'key':
      return (m.type === 'down' || m.type === 'up') && str(m.key, 40) && m.key.length > 0 && (m.code === undefined || str(m.code, 40)) && (m.text === undefined || str(m.text, 8)) && (m.mods === undefined || num(m.mods))
    case 'text':
      return str(m.text, SCREEN_TEXT_MAX) && m.text.length > 0
    case 'nav':
      return m.to === 'back' || m.to === 'forward' || m.to === 'reload'
    case 'go':
      return str(m.to, ADDRESS_MAX) && m.to.trim().length > 0
    case 'tab':
      return str(m.id, 80) && m.id.length > 0
    default:
      return false
  }
}

/** Where a point on a picture of `shownW` x `shownH` lands on the page (`screen` w x h). */
export function toPage(x: number, y: number, shownW: number, shownH: number, page: { w: number; h: number }): { x: number; y: number } {
  const px = shownW > 0 ? (x / shownW) * page.w : 0
  const py = shownH > 0 ? (y / shownH) * page.h : 0
  return { x: Math.max(0, Math.min(page.w - 1, Math.round(px))), y: Math.max(0, Math.min(page.h - 1, Math.round(py))) }
}

/** The card's words: "<Dot> needs you". */
export const handoffHeading = (dotName: string): string => `${dotName} needs you`
/** What the card says once the user pressed Done, as the dot. */
export const HANDOFF_THANKS = 'Thanks, carrying on.'

/** A thumbnail's frames per second at most (a full view sends every change). */
export const THUMB_FPS = 2
/** A thumbnail's widest picture, in pixels. */
export const THUMB_WIDTH = 480

/** "37% CPU · 2.1 of 8 GB" for the Dots computer page. */
export function hostLine(h: ScreenHost): string {
  const gb = (b: number): string => (b / 1024 ** 3).toFixed(b < 10 * 1024 ** 3 ? 1 : 0)
  return `${Math.round(Math.max(0, h.cpu) * 100)}% CPU · ${gb(h.memUsed)} of ${gb(h.memTotal)} GB`
}

/** What the full view says before the user takes over a dot in the middle of a task. */
export const takeOverAsk = (dotName: string): { title: string; detail: string } => ({
  title: `${dotName} is working`,
  detail: `Take over? ${dotName} pauses its computer steps while you're in control and carries on when you press Done.`
})

/** What the dot's AI hears when the user still has its computer. */
export const TAKEN_SAY = 'The user took over your computer and is still using it. Wait a little and try again; take a snapshot first, the page may have changed.'
