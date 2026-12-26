import type { ComputerAction } from '@shared/computer'
import type { ShotGeometry } from '../shot-map'

export interface LiveFrame extends ShotGeometry {
  pid: number
  window: number
  watch: string
  jpeg: string
  captured: number // helper uptime, ms
}

/** An approval can survive a new stream only if the pictured target is unchanged. */
export function sameApprovedFrame(before: LiveFrame, after: LiveFrame | undefined): boolean {
  return !!after && before.pid === after.pid && before.window === after.window &&
    before.width === after.width && before.height === after.height &&
    before.frame.every((part, index) => part === after.frame[index]) && before.jpeg === after.jpeg
}

export function wantsFrame(goal: string, tree: string) {
  if (/\b(draw(?:ing)?|paint|sketch|look at|describe (?:this|the screen)|what(?:'s|’s| is) this|images?|pictures?|photos?|videos?|games?|canvas|icons?|visual|colou?rs?)\b/i.test(goal)) return true
  // Count actual readable labels/values, not roles, IDs, window titles or geometry.
  let chars = 0
  for (const row of tree.split('\n')) {
    if (!/^\s*e\d+\s+(?!window\b|group\b|canvas\b)/i.test(row)) continue
    for (const match of row.matchAll(/"([^"]+)"/g)) chars += match[1]!.trim().length
    if (chars >= 48) return false
  }
  return true
}

// Vision models locate points on a 1000 x 1000 grid. The existing service
// rechecks the exact window and converts image pixels to current screen points.
export function frameAction(action: ComputerAction, frame: LiveFrame): ComputerAction | undefined {
  const point = (x: number, y: number) => {
    if (![x, y].every(n => Number.isInteger(n) && n >= 0 && n < 1000)) return
    return [x * frame.width / 1000, y * frame.height / 1000]
  }
  if (action.x !== undefined) {
    const p = point(action.x, action.y!)
    return p && { ...action, x: p[0], y: p[1] }
  }
  if (action.do === 'drag') {
    const convert = (end: typeof action.from) => Array.isArray(end) ? point(end[0]!, end[1]!) : end
    const from = convert(action.from)
    const to = convert(action.to)
    return from && to ? { ...action, from, to } : undefined
  }
  return action
}
