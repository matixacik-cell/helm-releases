/**
 * The picture viewer's geometry, kept pure so it is unit-tested: how big the picture sits
 * (as big as fits), zooming around a point (pinch, scroll, double-click) and keeping a
 * zoomed picture from being dragged off the screen.
 *
 * A view is `{ scale, x, y }`: `scale` 1 = the fitted size, `x`/`y` = how far the picture's
 * centre is moved from the stage's centre, in screen pixels.
 */

export interface Size {
  w: number
  h: number
}

export interface View {
  scale: number
  x: number
  y: number
}

export const FIT: View = { scale: 1, x: 0, y: 0 }

/** A small picture is never blown up past twice its own pixels (it would only get mushy). */
const MAX_UPSCALE = 2

/** The picture's size on screen: as big as fits the stage, keeping its shape. */
export function fitSize(natural: Size, stage: Size): Size {
  if (natural.w <= 0 || natural.h <= 0 || stage.w <= 0 || stage.h <= 0) return { w: 0, h: 0 }
  const s = Math.min(stage.w / natural.w, stage.h / natural.h, MAX_UPSCALE)
  return { w: Math.round(natural.w * s), h: Math.round(natural.h * s) }
}

/** How far in the user may zoom: at least 4x the fitted size, and far enough to see every real pixel twice over. */
export function maxScale(natural: Size, fit: Size): number {
  if (fit.w <= 0) return 4
  return Math.min(12, Math.max(4, (natural.w / fit.w) * 2))
}

/** Keep a zoomed picture covering the middle: it can slide until its edge meets the stage's edge, no further. */
export function clampView(v: View, fit: Size, stage: Size): View {
  const w = fit.w * v.scale
  const h = fit.h * v.scale
  const mx = Math.max(0, (w - stage.w) / 2)
  const my = Math.max(0, (h - stage.h) / 2)
  return { scale: v.scale, x: clamp(v.x, -mx, mx), y: clamp(v.y, -my, my) }
}

/**
 * Zoom to `scale` keeping the point under the pointer still. `at` is the pointer, measured
 * from the stage's centre. Back at (or under) the fitted size the picture re-centres.
 */
export function zoomAt(v: View, scale: number, at: { x: number; y: number }, fit: Size, stage: Size, max: number): View {
  const s = clamp(scale, 1, max)
  if (s <= 1.001) return FIT
  const k = s / v.scale
  return clampView({ scale: s, x: at.x - (at.x - v.x) * k, y: at.y - (at.y - v.y) * k }, fit, stage)
}

/** Double-click: zoomed -> back to fit; at fit -> in to the clicked spot (real size when that is bigger, else 2.5x). */
export function toggleZoom(v: View, at: { x: number; y: number }, natural: Size, fit: Size, stage: Size): View {
  if (v.scale > 1.001) return FIT
  const real = fit.w > 0 ? natural.w / fit.w : 1
  const target = real > 1.5 ? real : 2.5
  return zoomAt(v, target, at, fit, stage, maxScale(natural, fit))
}

/** One wheel event's zoom factor. A trackpad pinch arrives as a wheel with ctrlKey and small deltas. */
export function wheelFactor(deltaY: number, pinch: boolean): number {
  const d = clamp(deltaY, -100, 100)
  return Math.exp(-d * (pinch ? 0.012 : 0.0025))
}

/** "3 / 7". */
export function counterText(index: number, total: number): string {
  return `${index + 1} / ${total}`
}

/** Next index for an arrow (no wrap-around: the ends stop). */
export function step(index: number, by: -1 | 1, total: number): number {
  return clamp(index + by, 0, Math.max(0, total - 1))
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n))
}
