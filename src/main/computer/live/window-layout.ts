import { setTimeout as sleep } from 'node:timers/promises'
import type { Frame } from '../shot-map'

export const layouts = ['grid', 'halves', 'quarters', 'thirds', 'left', 'right', 'top', 'bottom',
  'top-left', 'top-right', 'bottom-left', 'bottom-right', 'left-third', 'middle-third', 'right-third',
  'center', 'fill', 'bigger', 'smaller', 'other-side', 'other-display', 'swap'] as const
export type Layout = typeof layouts[number]
type Size = [number, number]
export const MAX_WINDOWS = 16

export function displayOf([x,y,w,h]: Frame, screens: Frame[]) {
  const overlap = screens.map(([l,t,width,height]) =>
    Math.max(0, Math.min(x+w,l+width)-Math.max(x,l)) * Math.max(0, Math.min(y+h,t+height)-Math.max(y,t)))
  return overlap.indexOf(Math.max(...overlap))
}

export function fit([x,y,w,h]: Frame, [l,t,width,height]: Frame): Frame {
  w = Math.min(w, width)
  h = Math.min(h, height)
  return [Math.max(l, Math.min(x,l+width-w)), Math.max(t, Math.min(y,t+height-h)), w, h]
}

export function fits(frames: Frame[], screen: Frame) {
  return frames.every((frame, i) => {
    const [x,y,w,h] = frame
    return fit(frame, screen).every((n,j) => n === frame[j]) &&
      frames.slice(0,i).every(([a,b,c,d]) => x+w <= a || y+h <= b || a+c <= x || b+d <= y)
  })
}

// Allocate equal shares, fixing large minimums first. Round shared edges
// rather than widths so odd-sized desktops leave neither gaps nor overlaps.
function split(start: number, length: number, minima: number[]) {
  if (minima.reduce((sum,n) => sum+n, 0) > length) throw Error('Those windows cannot fit on this display.')
  const sizes: number[] = []
  const order = minima.map((_,i) => i).sort((a,b) => minima[b]! - minima[a]!)
  let free = length
  for (const [j,i] of order.entries()) {
    const share = free / (minima.length-j)
    sizes[i] = Math.max(share, minima[i]!)
    free -= sizes[i]!
  }
  let edge = start
  return sizes.map(n => {
    const left = Math.round(edge)
    edge += n
    return [left, Math.round(edge)-left] as const
  })
}

export function grid(screen: Frame, count: number, minimum: Size[] = [], columns = Math.ceil(Math.sqrt(count))): Frame[] {
  if (!Number.isInteger(count) || count < 1 || count > MAX_WINDOWS) throw Error('Invalid window count.')
  const [x,y,w,h] = screen
  const rows = Math.ceil(count/columns)
  const groups = Array.from({ length: rows }, (_,r) =>
    Array.from({ length: Math.min(columns, count-r*columns) }, (_,c) => minimum[r*columns+c] ?? [1,1]))
  const heights = split(y,h,groups.map(row => Math.max(...row.map(size => size[1]!))))
  return groups.flatMap((row,r) => split(x,w,row.map(size => size[0]!)).map(([left,width]): Frame =>
    [left, heights[r]![0], width, heights[r]![1]]))
}

export function layout(kind: Layout, screen: Frame, current: Frame[], minimum: Size[] = [], source = screen): Frame[] {
  const n = current.length
  if (kind === 'grid' || kind === 'quarters' || kind === 'halves' || kind === 'thirds' || kind === 'swap') {
    const columns = kind === 'thirds' ? 3 : kind === 'grid' ? undefined : 2
    return grid(screen,n,minimum,columns)
  }
  if (n !== 1) throw Error('Choose a single window for this position.')
  const [x,y,w,h] = current[0]!
  const [l,t,width,height] = screen
  const [mw,mh] = minimum[0] ?? [1,1]
  if (mw > width || mh > height) throw Error('The window is too large for this display.')
  const sized = ([a,b,c,d]: Frame) => fit([a,b,Math.max(c,mw),Math.max(d,mh)], screen)
  switch (kind) {
    case 'fill': return [screen]
    case 'center': return [sized([l+Math.floor((width-w)/2), t+Math.floor((height-h)/2), w,h])]
    case 'other-side': return [sized([l+width-(x-source[0])-w,y,w,h])]
    case 'other-display': return [sized([l+x-source[0],t+y-source[1],w,h])]
    case 'bigger': case 'smaller': {
      const factor = kind === 'bigger' ? 1.25 : 0.8
      const a = Math.round(w*factor), b = Math.round(h*factor)
      return [sized([x+Math.round((w-a)/2),y+Math.round((h-b)/2),a,b])]
    }
    default: {
      const corner = ['top-left','top-right','bottom-left','bottom-right'].indexOf(kind)
      const third = ['left-third','middle-third','right-third'].indexOf(kind)
      if (corner >= 0) return [sized(grid(screen,4)[corner]!)]
      if (third >= 0) return [sized(grid(screen,3,[],3)[third]!)]
      return [sized(grid(screen,2,[],kind === 'top' || kind === 'bottom' ? 1 : 2)[kind === 'right' || kind === 'bottom' ? 1 : 0]!)]
    }
  }
}

// Re-read every placed window, including neighbours the OS may have
// adjusted. Never repeat an unsuccessful input indefinitely.
export async function place(screen: Frame, current: Frame[], plan: (minimum: Size[]) => Frame[],
  apply: (frames: Frame[]) => Promise<Frame[]>, reread?: () => Promise<Frame[]>) {
  const minimum: Size[] = current.map(() => [1,1])
  const aligned = (actual: Frame[], requested: Frame[]) => actual.length === requested.length && fits(actual, screen) &&
    actual.every(([x,y,w,h], i) => {
      const [a,b,c,d] = requested[i]!
      return Math.abs(x-a) <= 2 && Math.abs(y-b) <= 2 && w <= c && h <= d
    })
  let adjusted = false
  for (let pass = 0; pass < 3; pass++) {
    const requested = plan(minimum)
    let actual = await apply(requested)
    if (reread && !aligned(actual, requested)) {
      // Some apps acknowledge the AX write before updating their frame.
      await sleep(45)
      actual = await reread()
    }
    if (actual.length !== current.length) throw Error('A window disappeared during placement.')
    if (aligned(actual, requested)) return actual
    if (reread && !adjusted && actual.some(([, , w,h], i) => w > requested[i]![2] || h > requested[i]![3])) {
      // Terminals can round sizes up to a whole character cell. Ask for the
      // observed overshoot less once before treating the size as a minimum.
      adjusted = true
      const smaller = requested.map(([x,y,w,h], i): Frame =>
        [x,y,Math.max(1,w-Math.max(0,actual[i]![2]-w)),Math.max(1,h-Math.max(0,actual[i]![3]-h))])
      actual = await apply(smaller)
      if (!aligned(actual, requested)) {
        await sleep(45)
        actual = await reread()
      }
      if (aligned(actual, requested)) return actual
    }
    let larger = false
    for (const [i,[x,y,w,h]] of actual.entries()) {
      const [a,b,c,d] = requested[i]!
      if (w > c || h > d) larger = true
      minimum[i] = [Math.max(minimum[i]![0], w > c ? w : 1), Math.max(minimum[i]![1], h > d ? h : 1)]
      if (w <= c && h <= d && (Math.abs(x-a)>2 || Math.abs(y-b)>2) && (!reread || pass === 2))
        throw Error('The app refused the window position.')
    }
    if (!larger && !reread) break
  }
  throw Error('I couldn’t fit those windows without overlap.')
}
