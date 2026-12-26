import type { Frame, Spot } from './shot-map'

function finite(n: unknown): number {
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new Error('Use finite numbers for drawing coordinates.')
  return n
}

export function point(p: unknown): Spot {
  if (Array.isArray(p) && p.length === 2) return { x: finite(p[0]), y: finite(p[1]) }
  if (p && typeof p === 'object' && 'x' in p && 'y' in p) return { x: finite(p.x), y: finite(p.y) }
  throw new Error('Use a point such as [20,30].')
}

/** Points as SVG writes them, "280,600 380,710", or a list whose points may each be written that way. */
const written = /^[\s,;\d.+-]+$/
function points(list: unknown): Spot[] {
  if (typeof list !== 'string') return (list as unknown[]).map(p => typeof p === 'string' && written.test(p) ? points(p)[0]! : point(p))
  const n = list.match(/[+-]?(?:\d+\.?\d*|\.\d+)/g)?.map(Number) ?? []
  if (!n.length || n.length % 2) throw new Error('Write points as "280,600 380,710".')
  return Array.from({ length: n.length / 2 }, (_, i) => point([n[2*i], n[2*i + 1]]))
}

const mid = (a: Spot, b: Spot) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
const distance = (a: Spot, b: Spot) => Math.hypot(a.x - b.x, a.y - b.y)

// de Casteljau subdivision. The convex hull of a Bezier lies within
// tolerance of the chord once both control points do (including overshoot).
function curve(a: Spot, b: Spot, c: Spot, d: Spot, tolerance: number, push: (p: Spot) => void, depth = 0) {
  function near(p: Spot) {
    const x = d.x - a.x, y = d.y - a.y
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * x + (p.y - a.y) * y) / (x*x + y*y || 1)))
    return distance(p, { x: a.x + t*x, y: a.y + t*y }) <= tolerance
  }
  if (near(b) && near(c)) return push(d)
  if (depth > 20) throw new Error('The curve is too complex.')
  const ab = mid(a, b), bc = mid(b, c), cd = mid(c, d)
  const left = mid(ab, bc), right = mid(bc, cd), m = mid(left, right)
  curve(a, ab, left, m, tolerance, push, depth + 1)
  curve(m, right, cd, d, tolerance, push, depth + 1)
}

// SVG endpoint to center conversion. Bound chord error by that of the
// circle with the larger radius, before rotation and axis compression.
function arc(a: Spot, b: Spot, rx: number, ry: number, angle: number, large: number, sweep: number,
  tolerance: number, push: (p: Spot) => void) {
  if (![0, 1].includes(large) || ![0, 1].includes(sweep)) throw new Error('Arc flags must be 0 or 1.')
  if (!rx || !ry || !distance(a, b)) return push(b)
  const cos = Math.cos(angle), sin = Math.sin(angle)
  const dx = (a.x - b.x) / 2, dy = (a.y - b.y) / 2
  const x = cos*dx + sin*dy, y = cos*dy - sin*dx
  const scale = Math.max(1, Math.hypot(x/rx, y/ry))
  rx = Math.abs(rx) * scale
  ry = Math.abs(ry) * scale
  const f = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, 1 / ((x/rx)**2 + (y/ry)**2) - 1))
  const u = f*rx*y/ry, v = -f*ry*x/rx
  const center = mid(a, b)
  const start = Math.atan2((y-v)/ry, (x-u)/rx)
  let span = Math.atan2((-y-v)/ry, (-x-u)/rx) - start
  if (sweep && span < 0) span += 2*Math.PI
  if (!sweep && span > 0) span -= 2*Math.PI
  const count = Math.ceil(Math.abs(span) / Math.min(Math.PI / 2, Math.sqrt(8*tolerance/Math.max(rx, ry))))
  if (!Number.isFinite(count) || count > 20000) throw new Error('The arc is too complex.')
  for (let i = 1; i < count; i++) {
    const t = start + span*i/count, px = u + rx*Math.cos(t), py = v + ry*Math.sin(t)
    push({ x: center.x + cos*px - sin*py, y: center.y + sin*px + cos*py })
  }
  push(b)
}

// `drop`: a move with nothing drawn after it leaves no mark ("M cx cy m -r 0 a …" is how SVG writes a circle).
function path(data: string, tolerance: number, begin: () => void, push: (p: Spot) => void, drop: () => void) {
  if (!data.trim() || data.length > 500000) throw new Error('Use a nonempty SVG path under 500,000 characters.')
  const tokens = data.match(/[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|[^\s,]/g) ?? []
  let i = 0, op = ''
  let here = { x: 0, y: 0 }, start: Spot | undefined
  /** The last curve's second control point: S and T go on from its mirror image, as in SVG. */
  let bend: { of: string; at: Spot } | undefined
  const mirror = (of: string) => bend?.of === of ? { x: 2*here.x - bend.at.x, y: 2*here.y - bend.at.y } : here
  const n = () => finite(Number(tokens[i++]))
  while (i < tokens.length) {
    if (/^[A-Za-z]$/.test(tokens[i]!)) op = tokens[i++]!
    const kind = op.toUpperCase()
    const rel = op !== kind
    const x = () => n() + (rel ? here.x : 0)
    const y = () => n() + (rel ? here.y : 0)
    const pair = () => ({ x: x(), y: y() })
    if (!start && kind !== 'M') throw new Error('Start each SVG path with M.')
    if (!'CSQT'.includes(kind)) bend = undefined
    switch (kind) {
      case 'M':
        drop()
        begin()
        start = here = pair()
        push(here)
        op = rel ? 'l' : 'L'
        break
      case 'L': push(here = pair()); break
      case 'H': push(here = { x: x(), y: here.y }); break
      case 'V': push(here = { x: here.x, y: y() }); break
      case 'Z': push(here = start!); op = ''; break
      case 'C':
      case 'S':
      case 'Q':
      case 'T': {
        const of = kind === 'C' || kind === 'S' ? 'C' : 'Q'
        const c = kind === 'S' || kind === 'T' ? mirror(of) : pair(), d = of === 'C' ? pair() : c, end = pair()
        const cubic = (p: Spot) => ({ x: (p.x + 2*c.x)/3, y: (p.y + 2*c.y)/3 })
        curve(here, of === 'C' ? c : cubic(here), of === 'C' ? d : cubic(end), end, tolerance, push)
        bend = { of, at: d }
        here = end
        break
      }
      case 'A': {
        const rx = n(), ry = n(), angle = n(), large = n(), sweep = n(), end = pair()
        arc(here, end, rx, ry, angle*Math.PI/180, large, sweep, tolerance, push)
        here = end
        break
      }
      default: throw new Error('Use only M L H V C S Q T A Z in SVG paths.')
    }
  }
  drop()
}

export function mapDrawing(strokes: unknown, [x, y, w, h]: Frame): Spot[][] {
  if (!Array.isArray(strokes) || !strokes.length) throw new Error('Draw needs a list of strokes.')
  const scale = 0.84 * Math.min(w, h) / 1000
  if (!Number.isFinite(scale) || scale <= 0) throw new Error('Choose a visible canvas.')
  const result: Spot[][] = []
  let stroke: Spot[] = [], count = 0
  function begin() {
    if (result.length >= 400) throw new Error('Use at most 400 strokes.')
    result.push(stroke = [])
  }
  function push(p: Spot) {
    if (++count > 20000) throw new Error('Use at most 20,000 points.')
    if (!(p.x >= -1e-6 && p.x <= 1000.000001 && p.y >= -1e-6 && p.y <= 1000.000001))
      throw new Error('Keep the picture inside the 0 to 1000 box.')
    stroke.push({ x: x + w/2 + (p.x-500)*scale, y: y + h/2 + (p.y-500)*scale })
  }
  for (const one of strokes) {
    // {type:"path",d:"M…"}, as in an SVG file, or only {path:"M…"}: the path itself.
    const shape = !Array.isArray(one) && (one?.type ?? 'path') === 'path' ? one?.d ?? one?.path ?? one?.data ?? one?.points ?? one : one
    if (Array.isArray(shape) || typeof shape === 'string' && written.test(shape) && /\d/.test(shape)) {
      begin()
      for (const p of points(shape)) push(p)
    } else if (typeof shape === 'string') {
      const first = result.length
      path(shape, 4/scale, begin, push, () => { if (result.length > first && stroke.length === 1) result.pop() })
      if (result.length === first) throw new Error('Each stroke needs at least two points.')
    }
    else {
      switch (shape?.type) {
        case 'line':
          begin()
          push(shape.from ? point(shape.from) : point([shape.x1, shape.y1]))
          push(shape.to ? point(shape.to) : point([shape.x2, shape.y2]))
          break
        case 'rect': {
          const left = finite(shape.x), top = finite(shape.y)
          const right = left + finite(shape.width ?? shape.w), bottom = top + finite(shape.height ?? shape.h)
          begin()
          for (const p of [[left,top],[right,top],[right,bottom],[left,bottom],[left,top]]) push(point(p))
          break
        }
        // Also as a circle {cx,cy,r} or by its box {x,y,w,h}, like a rect.
        case 'circle':
        case 'ellipse': {
          const w = shape.width ?? shape.w ?? shape.r * 2, h = shape.height ?? shape.h ?? shape.r * 2
          const rx = finite(shape.rx ?? w / 2), ry = finite(shape.ry ?? h / 2)
          const cx = finite(shape.cx ?? shape.x + (shape.rx === undefined && shape.r === undefined ? rx : 0))
          const cy = finite(shape.cy ?? shape.y + (shape.ry === undefined && shape.r === undefined ? ry : 0))
          const a = { x: cx-rx, y: cy }, b = { x: cx+rx, y: cy }
          begin()
          push(a)
          arc(a, b, rx, ry, 0, 0, 1, 4/scale, push)
          arc(b, a, rx, ry, 0, 0, 1, 4/scale, push)
          break
        }
        case 'polygon':
        case 'polyline': {
          const spots = Array.isArray(shape.points) || typeof shape.points === 'string' ? points(shape.points) : []
          if (spots.length < (shape.type === 'polygon' ? 3 : 2)) throw new Error('Too few points.')
          begin()
          for (const p of spots) push(p)
          if (shape.type === 'polygon') push(spots[0]!)
          break
        }
        default: throw new Error('Use a polyline, an SVG path, line, rect, ellipse, circle or polygon.')
      }
    }
  }
  if (!result.length || result.some(s => s.length < 2)) throw new Error('Each stroke needs at least two points.')
  return result
}
