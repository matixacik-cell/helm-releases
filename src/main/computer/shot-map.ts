/**
 * A spot in a screenshot -> the same spot on the screen.
 *
 * The AI aims by looking at a picture, and the tree gives it no coordinates, so the x,y it sends are pixels in its
 * last screenshot. The helper clicks at screen points. Those are two different rulers: a window shot starts at the
 * window's corner (not the screen's) and is scaled down so its long side is at most 1280 px. Sent to the
 * helper as they are, a click would land up and to the left of its aim (a
 * 1536x1006 window at 169,33, photographed as 1280x838; aimed at "Planéty" (336,258), it would hit "Home").
 *
 * Pure: the service keeps the geometry of each chat's shots and asks the helper where the window is now.
 */

/** x, y, width, height on screen, in points (top-left origin, like the helper's clicks). */
export type Frame = readonly [number, number, number, number]

export interface ShotGeometry {
  canvas?: Frame
  /** Where the photographed window (or display) was when the picture was taken. */
  frame: Frame
  /** The picture's size in pixels. */
  width: number
  height: number
  /** A window shot: the window's id, so a click can follow the window if it moved since. */
  window?: number
  /** The number the helper remembers this picture by, for a short while. */
  picture?: number
  /** A window shot: the app it shows (bundle id, else name), lower case. Missing = the whole screen. */
  app?: string
  /** "Google Chrome · Home", for messages. */
  label: string
  at: number
}

export interface Spot {
  x: number
  y: number
}

/** True when the helper told us where the picture was taken (the Mac helper from version 4; not Windows yet). */
export function isFrame(v: unknown): v is Frame {
  return Array.isArray(v) && v.length === 4 && v.every((n) => typeof n === 'number' && Number.isFinite(n)) && v[2] > 0 && v[3] > 0
}

/** Is that pixel inside the picture? (A little slack: models round, and aim at the very edge.) */
export function inShot(g: Pick<ShotGeometry, 'width' | 'height'>, x: number, y: number): boolean {
  return x >= -1 && y >= -1 && x <= g.width + 1 && y <= g.height + 1
}

/** The screen point under pixel x,y of the picture, to a tenth of a point. */
export function shotToScreen(g: Pick<ShotGeometry, 'frame' | 'width' | 'height'>, x: number, y: number, frame: Frame = g.frame): Spot {
  const tenth = (n: number) => Math.round(n * 10) / 10
  return { x: tenth(frame[0] + (x * frame[2]) / g.width), y: tenth(frame[1] + (y * frame[3]) / g.height) }
}

/** Did the window change size between the picture and now? Then the picture no longer shows where things are. */
export function resized(then: Frame, now: Frame): boolean {
  return Math.abs(then[2] - now[2]) > 2 || Math.abs(then[3] - now[3]) > 2
}

/**
 * The shot a batch's x,y refer to: the newest one of that app or of the whole screen, else simply the newest
 * (the AI aims at what it last looked at). `app` = the batch's app (bundle id and name, any case).
 */
export function shotFor(shots: readonly ShotGeometry[], app?: { bundleId?: string; name?: string }): ShotGeometry | null {
  if (!shots.length) return null
  const names = [app?.bundleId, app?.name].filter((s): s is string => !!s).map((s) => s.toLowerCase())
  const newest = (list: readonly ShotGeometry[]) => list.reduce<ShotGeometry | null>((a, s) => (!a || s.at >= a.at ? s : a), null)
  if (names.length) {
    const fits = shots.filter((s) => s.app === undefined || names.includes(s.app))
    if (fits.length) return newest(fits)
  }
  return newest(shots)
}

export const MSG_SHOT_GONE = 'The window in your screenshot is gone. Take a new screenshot, then click.'
export const MSG_SHOT_RESIZED = 'That window changed size since your screenshot, so the picture no longer shows where things are. Take a new screenshot, then click.'
export const outsideShot = (g: Pick<ShotGeometry, 'width' | 'height'>, x: number, y: number): string =>
  `x,y must be a spot inside your last screenshot (${g.width}x${g.height}); ${Math.round(x)},${Math.round(y)} is outside it.`
