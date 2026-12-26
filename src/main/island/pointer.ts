/**
 * When has the pointer truly left the open island? Mouse events cannot say: they stop
 * the moment the pointer is past the window's edge. So while the card is open (only
 * then) main reads the real pointer position at the display's refresh rate and this
 * decides, sample by sample:
 *
 * - on the card: stay open.
 * - in the slack band just outside it: a short grace for a shaky hand, unless the
 *   pointer is plainly moving away.
 * - anywhere else, or past the window's edge: fold now.
 *
 * A card that opened on its own (an approval arrived) is not folded from here until
 * the pointer has been on it: its own timer folds it.
 */
import { ISLAND_MOTION, type Rect } from '@shared/island'

export type PointerZone = 'in' | 'slack' | 'out'

interface Point {
  x: number
  y: number
}

/** How far the pointer is outside the card (0 = on it), in points. */
function distance(p: Point, card: Rect): number {
  return Math.max(0, card.x - p.x, p.x - (card.x + card.width - 1), card.y - p.y, p.y - (card.y + card.height - 1))
}

const inWindow = (p: Point, w: Rect) => p.x >= w.x && p.x < w.x + w.width && p.y >= w.y && p.y < w.y + w.height

export function pointerZone(p: Point, card: Rect, win: Rect): PointerZone {
  const d = distance(p, card)
  if (d === 0) return 'in'
  return d <= ISLAND_MOTION.slackPx && inWindow(p, win) ? 'slack' : 'out'
}

/** The fastest a hand moves a pointer, in points per ms: no sample can miss it reaching the card. */
const POINTER_MAX_PX_PER_MS = 8
const SLOWEST_POLL_MS = 100

/** How long until the next look at the pointer: every frame near the card, less often the further away it is. */
export function nextPollMs(distancePx: number, frameMs: number): number {
  return Math.max(frameMs, Math.min(SLOWEST_POLL_MS, Math.floor(distancePx / POINTER_MAX_PX_PER_MS)))
}

export class LeaveWatch {
  private slackSince: number | null = null
  private last: { at: number; d: number } | null = null

  /** How far the pointer was outside the card at the last sample (0 before the first one). */
  get distance(): number {
    return this.last?.d ?? 0
  }

  /** `armed`: the pointer is why it is open (a hover), so leaving folds it. */
  constructor(private armed: boolean) {}

  /** One position; true = fold now. */
  sample(now: number, p: Point, card: Rect, win: Rect): boolean {
    const zone = pointerZone(p, card, win)
    const d = distance(p, card)
    const last = this.last
    this.last = { at: now, d }
    if (zone === 'in') {
      this.armed = true
      this.slackSince = null
      return false
    }
    if (!this.armed) return false
    if (zone === 'out') return true
    this.slackSince ??= now
    const dt = last ? now - last.at : 0
    const movingAway = dt > 0 && (d - last!.d) / dt >= ISLAND_MOTION.fastAwayPxPerMs
    return movingAway || now - this.slackSince >= ISLAND_MOTION.leaveGraceMs
  }
}
