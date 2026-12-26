import type { Item, Rect } from './items'

// What is up right now, by name, so one thing can be removed, moved or resized without touching the rest.
export type Handle = { name: string; what: string; where: string }
/** `opacity` is for pinned pictures only, .1 to 1. */
export type Placement = { region?: string; size?: 'big' | 'small'; opacity?: number }
export const regions = ['top-left', 'top-right', 'bottom-left', 'bottom-right', 'center']
/** A place in other words: "right-bottom", "middle", or one side alone, which keeps the height or the side it has. */
export function placeWord(word: string) {
  const w = word.toLowerCase().replace(/^(left|right)-(top|bottom)$/, '$2-$1').replace(/^(?:middle|centre)$/, 'center')
  return regions.includes(w) || /^(?:left|right|top|bottom)$/.test(w) ? w : undefined
}

/** Where a box sits in its window, all in fractions of it. */
export function whereIs(r: Rect) {
  const x = r.x + r.w / 2, y = r.y + r.h / 2
  const row = y < .36 ? 'top' : y > .64 ? 'bottom' : '', col = x < .36 ? 'left' : x > .64 ? 'right' : ''
  return ([row, col].filter(Boolean).join(' ') || 'middle') + (Math.max(r.w, r.h) > .45 ? ', big' : '')
}

export function around(boxes: Rect[]): Rect {
  const x = Math.min(...boxes.map(b => b.x)), y = Math.min(...boxes.map(b => b.y))
  return { x, y, w: Math.max(...boxes.map(b => b.x + b.w)) - x, h: Math.max(...boxes.map(b => b.y + b.h)) - y }
}

const clip = (text: string) => text.length > 48 ? text.slice(0, 47).trimEnd() + '…' : text

export function whatIs(name: string, items: Item[]) {
  const pin = items.find(i => i.type === 'picture')
  if (pin?.type === 'picture') return 'pinned picture "' + clip(pin.title) + '"' + (pin.opacity < 1 ? ', ' + Math.round(pin.opacity * 100) + '% solid' : '')
  const card = items.find(i => i.type === 'card')
  if (card?.type === 'card') return (card.body.kind === 'image' ? 'picture' : card.body.kind) + ' "' + clip(card.title) + '"'
  const shapes = items.filter(i => i.type === 'mark' || i.type === 'arrow')
  const words = items.flatMap(i => i.type === 'caption' && i.style !== 'timer' ? [i.text] : [])
  const text = words.length ? ' "' + clip(words.join(', ')) + '"' : ''
  if (!shapes.length) return items.some(i => i.type === 'caption' && i.style === 'timer') ? 'timer' : 'note' + text
  // The model that drew it named it: "soccer-ball" says more than "nine marks".
  if (shapes.length > 2 && !/^(?:mark\d+|guide|help|overlay|drawing|set\d*)$/i.test(name)) return 'drawing "' + name.replace(/[-_]+/g, ' ') + '"'
  const kind = shapes[0]!.type === 'mark' ? shapes[0]!.shape : 'arrow'
  return (shapes.length > 2 ? 'drawing' : kind) + text
}

/** The same set somewhere else or at another size. Undefined when it points at something in a window: that stays put. */
export function arrange(items: Item[], { region, size, opacity }: Placement, view: { width: number; height: number }): Item[] | undefined {
  if (items.some(i => 'id' in i.target || 'text' in i.target)) return
  if (opacity !== undefined) {
    if (!items.every(i => i.type === 'picture')) return
    items = items.map(i => ({ ...i, opacity: Math.max(.1, Math.min(1, opacity)) }))
    if (!region && !size) return items
  }
  const side = !!region && !region.includes('-') && region !== 'center'
  const box = (i: Item): number[] | undefined => 'percent' in i.target ? i.target.percent
    : 'point' in i.target ? i.target.point.map((n, j) => n / (j % 2 ? view.height : view.width) * 100) : undefined
  const boxes = items.flatMap(i => { const b = box(i); return b ? [{ x: b[0]!, y: b[1]!, w: b[2] ?? 0, h: b[3] ?? 0 }] : [] })
  const whole = boxes.length ? around(boxes) : { x: 0, y: 0, w: 0, h: 0 }
  const span = Math.max(whole.w, whole.h, 1)
  // Use the larger fit when explicitly centering. Resize in place with the
  // corner fit so a drawing near an edge only moves as far as it needs to fit.
  const bigSpan = region === 'center' ? 72 : 48
  const factor = Math.min(size === 'big' ? Math.max(1.6, bigSpan / span) : size === 'small' ? .6 : 1, 92 / span)
  const w = whole.w * factor, h = whole.h * factor
  const at = (low: boolean, high: boolean, length: number, old: number) => {
    const start = !region || side && !low && !high ? old - length / 2 : low ? 4 : high ? 96 - length : 50 - length / 2
    return Math.max(0, Math.min(start, 100 - length))
  }
  const left = at(!!region?.endsWith('left'), !!region?.endsWith('right'), w, whole.x + whole.w / 2)
  const top = at(!!region?.startsWith('top'), !!region?.startsWith('bottom'), h, whole.y + whole.h / 2)
  return items.map(item => {
    const b = box(item)
    const scale = size && (item.type === 'card' || item.type === 'caption') ? { scale: size === 'big' ? 1.6 : .75 } : {}
    if (!b) {
      const had = 'region' in item.target && item.target.region?.includes('-') ? item.target.region : 'top-right'
      const now = !side ? region : /left|right/.test(region!) ? had.split('-')[0] + '-' + region : region + '-' + had.split('-')[1]
      return { ...item, ...scale, target: now ? { region: now } : item.target }
    }
    const moved = [left + (b[0]! - whole.x) * factor, top + (b[1]! - whole.y) * factor, ...b.slice(2).map(n => n * factor)]
    return { ...item, ...scale, target: { percent: moved } }
  })
}

const list = (all: Handle[]) => all.map(h => 'the ' + h.what + (h.where === 'middle' ? ' in the middle' : ' (' + h.where + ')'))
  .join(', ').replace(/, (?=[^,]*$)/, all.length > 1 ? ' and ' : ', ')

const spot = /\b(?:top|bottom|left|right|middle|cent(?:er|re)|corners?|sides?|here|there|upper|lower|higher|further|above|below|under|next to|beside)\b/i
/** "Shrink it" names no spot, so it stays where it is, whatever place came along with the size. */
export const staysPut = (to: Placement, words: string): Placement => to.size && to.region && !spot.test(words) ? { ...to, region: undefined } : to

/** What to say after a change. Made from what is up before and after it, never from what a model expected. */
export function changeLine(before: Handle[], after: Handle[], moved?: string, size?: Placement['size']) {
  if (moved) {
    const now = after.find(h => h.name === moved)
    return now ? 'The ' + now.what + ' is now ' + (size === 'small' ? 'smaller, ' : size && !now.where.endsWith('big') ? 'bigger, ' : '') + (now.where.startsWith('middle') ? 'in the ' : '') + now.where + '.' : 'That one is no longer on your screen.'
  }
  const gone = before.filter(h => !after.some(a => a.name === h.name))
  if (!before.length) return 'Nothing of mine is on your screen.'
  if (!after.length) return 'Your screen is clear.'
  const left = list(after)
  return (gone.length ? 'Removed ' + list(gone) + '. ' : '') + left[0]!.toUpperCase() + left.slice(1) + (after.length > 1 ? ' stay up.' : ' stays up.')
}

/** For a model. Goes along only while something is up, so every other request stays as it is. */
export const upText = (all: Handle[]) => all.map(h => '@' + h.name + ' = ' + h.what + ', ' + h.where).join('; ')
