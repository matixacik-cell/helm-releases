import type { ComputerAction } from '@shared/computer'
import { isFrame, type Frame, type Spot, type ShotGeometry } from './shot-map'
import { mapDrawing, point } from './drawing'
import type { AppInfo, TargetInfo } from './safety'
import type { Box } from './window-reader'

export const gesture = (a: ComputerAction) => a.do === 'drag' || a.do === 'draw'
export const canvasPattern = /^\s*([ea]\d+) canvas (\d+)x(\d+)/m
export const penPattern = /^\s*([ep]\d+) (?:button|radio|checkbox|toggle|text|menuitem) "(?:pen|pencil|brush|draw|free\s?draw)(?: \([^)]+\))?"/im

// Largest empty rectangle in a text-occupancy grid. Round occupied cells
// outwards so the estimated drawable area cannot intersect a label.
export function emptyArea(width: number, height: number, boxes: Box[]): Frame | undefined {
  const size = 8, cols = Math.floor(width / size), rows = Math.floor(height / size)
  const grid = Array.from({ length: rows }, () => new Uint8Array(cols))
  for (const { x, y, w, h } of boxes) {
    for (let j = Math.max(0, Math.floor(y / size)); j < Math.min(rows, Math.ceil((y+h)/size)); j++)
      grid[j]!.fill(1, Math.max(0, Math.floor(x/size)), Math.max(0, Math.ceil((x+w)/size)))
  }
  const heights = new Uint16Array(cols + 1)
  let best: Frame | undefined
  for (const [j, row] of grid.entries()) {
    const stack: number[] = []
    for (let i = 0; i <= cols; i++) {
      heights[i] = i === cols || row[i] ? 0 : heights[i]! + 1
      while (stack.length && heights[stack.at(-1)!]! > heights[i]!) {
        const h = heights[stack.pop()!]!, left = (stack.at(-1) ?? -1) + 1
        const w = i - left
        if (w >= 20 && h >= 15 && (!best || w*h*size*size > best[2]*best[3]))
          best = [left*size, (j+1-h)*size, w*size, h*size]
      }
      stack.push(i)
    }
  }
  return best
}

function box(value: unknown): Frame {
  if (isFrame(value)) return value
  const b = value as Record<string, unknown> | undefined
  const frame = [b?.x, b?.y, b?.width ?? b?.w, b?.height ?? b?.h]
  if (!isFrame(frame)) throw new Error('Use a canvas ID or [x,y,width,height].')
  return frame
}

/** `look`: a drag between two spots, checked for any change. `pointer`: Helm's real pointer worked here a moment ago. */
export type Prepared = ComputerAction & { verify?: Frame; retry?: boolean; look?: boolean; pointer?: boolean; pixels?: boolean; seen?: number; batch?: number }
type SpotMap = Map<string, Spot & { label: string }>

// Resolve all IDs in one read. Map only window pixels, never AX frames.
// Bind the drop target to the normal approval checks, including Trash.
export async function prepareGesture(a: Prepared, app: AppInfo, resolve: (asks: Record<string, unknown>[]) => Promise<TargetInfo[]>,
  aim: (points: ComputerAction[]) => Promise<string | null>, shot?: ShotGeometry, spots?: SpotMap,
  paper: (frame: Frame) => Promise<Frame> = async frame => frame) {
  const ids: string[] = []
  const pixels: (Spot & { do: string })[] = []
  function endpoint(v: unknown) {
    const id = typeof v === 'string' ? v : (v as { id?: string })?.id
    if (id && /^e\d+$/.test(id)) {
      ids.push(id)
      return id
    }
    const p = id ? spots?.get(id) : point(v)
    if (!p) throw new Error('Read the window again to find that point.')
    const next = { do: 'drag', x: p.x, y: p.y }
    pixels.push(next)
    return next
  }
  const draw = a.do === 'draw'
  const area = a.area === 'a1' ? shot?.canvas : a.area
  const frame = draw && typeof area !== 'string' ? box(area) : undefined
  const ends = frame ? [endpoint([frame[0],frame[1]]), endpoint([frame[0]+frame[2],frame[1]+frame[3]])]
    : draw ? [endpoint(area)] : [endpoint(a.from), ...(a.via ?? []).map(endpoint), endpoint(a.to)]
  if (ends.length > 20000 || ids.length > 2) throw new Error('Use at most 20,000 points and only use IDs at the ends.')
  const found = await resolve(ids.map(id => ({ id })))
  const frames = new Map<string, Frame>()
  ids.forEach((id, i) => {
    const t = found[i]
    if (!isFrame(t?.frame) || !app.pid || t?.app?.pid !== app.pid || t.gone || t.secure)
      throw new Error('Choose a visible target in the same app.')
    frames.set(id, t.frame)
  })
  const off = await aim(pixels)
  if (off) throw new Error(off)
  const paths = ends.map(p => {
    if (typeof p !== 'string') return { x: p.x, y: p.y }
    const [x,y,w,h] = frames.get(p)!
    return { x: x+w/2, y: y+h/2 }
  })
  delete a.x
  delete a.y
  delete a.id
  delete a.real_mouse
  if (draw) {
    const [p, q] = paths
    let rect = frame ? box([p!.x, p!.y, q!.x-p!.x, q!.y-p!.y]) : frames.get(ids[0]!)
    if (!rect) throw new Error('Choose a canvas from this window.')
    // Safari names a colour field and leaves the paper out. The picture decides.
    if (!frame) rect = await paper(rect)
    a.strokes = mapDrawing(a.strokes, rect)
    a.verify = rect
    a.hold_ms = 0
    if (ids.length) a.id = ids[0]
  } else {
    a.strokes = [paths]
    a.look = !ids.length
    const end = ends.at(-1)!
    if (typeof end === 'string') a.id = end
    else Object.assign(a, paths.at(-1))
  }
}

export function nativeGesture(a: Prepared) {
  return gesture(a) ? { do: 'drag', strokes: a.strokes, ms: a.ms, hold_ms: a.hold_ms,
    button: a.button, modifiers: a.modifiers, verify: a.verify, look: a.look, retry: a.retry || a.pointer } : a
}
