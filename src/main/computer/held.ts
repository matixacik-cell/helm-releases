import type { Frame } from './shot-map'
import { regions } from './overlay/handles'

// "Screenshot the weather": what the user grabbed on this call, by a short name. The pictures themselves stay in the
// helper's memory (native/grab.swift). This list never holds a picture or a path, and no model gets more than a line
// per item.
export interface Held {
  name: string
  kind: 'screen' | 'window' | 'part'
  width: number; height: number
  app: string; title?: string
  turn: number
  pinned?: { app: string; spot: string; opacity: number }
  placed?: string[]
}
/** What to cut out: all of a display, a window, an element by its id, or a corner of the window. */
export type Cut = { kind: 'screen'; display?: number } | { kind: 'window' } | { kind: 'part'; id: string; exact?: true } | { kind: 'part'; region: string } | Box
/** Nothing in the text to go by: a box in percent of the window, [from the left, from the top, width, height]. */
export type Box = { kind: 'part'; box: Frame }

/** "the weather" from "Weather in New York", next to what is held already: weather, weather-2. */
export function shortName(words: string, taken: string[]) {
  const base = words.normalize('NFKD').toLowerCase().replace(/\b(?:the|a|an|my|this|that|of|in|screenshot|picture|image)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24).replace(/-+$/, '') || 'picture'
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : base + '-' + n
    if (!taken.includes(name)) return name
  }
}

export const PRIVATE_VIEW = 'There’s a password or a saved card in view, so I won’t take a picture of that.'
/** Nothing to try another way, for any model: a password is in view, or nobody could check. */
export const keptPrivate = (text: string) => text.includes(PRIVATE_VIEW) || text.includes('check that view for passwords')

type Around = { role: string; frame: Frame }
const whole = new Set(['AXWebArea', 'AXScrollArea', 'AXWindow', 'AXSheet', 'AXSplitGroup', 'AXTabGroup', 'AXMain'])
const standalone = new Set(['AXImage', 'AXTable', 'AXHeading'])
const area = ([, , w, h]: Frame) => w * h

/** The thing an element belongs to: from a temperature out to its weather card, not to the page. */
export function tidyPart(chain: Around[], window: Frame, margin = 8): Frame | undefined {
  const [picked, ...parents] = chain
  if (!picked) return
  let best = picked.frame
  // An image, table or heading already defines the bounds of the named part.
  // Expand text and other small elements to their surrounding card.
  for (const { role, frame } of standalone.has(picked.role) ? [] : parents) {
    if (whole.has(role) || area(frame) > .5 * area(window)) break
    // Big enough to mean something. A much bigger box around it holds other things too.
    if (best[2] >= 120 && best[3] >= 60 && area(frame) > 2.5 * area(best)) break
    best = frame
  }
  const x = Math.max(window[0], best[0] - margin), y = Math.max(window[1], best[1] - margin)
  const right = Math.min(window[0] + window[2], best[0] + best[2] + margin), bottom = Math.min(window[1] + window[3], best[1] + best[3] + margin)
  return right - x >= 8 && bottom - y >= 8 ? [x, y, right - x, bottom - y] : undefined
}

/** A corner is a quarter of the window, the middle its half. */
export function regionPart(region: string, [x, y, w, h]: Frame): Frame | undefined {
  if (!regions.includes(region)) return
  if (region === 'center') return [x + w / 4, y + h / 4, w / 2, h / 2]
  return [region.endsWith('right') ? x + w / 2 : x, region.startsWith('bottom') ? y + h / 2 : y, w / 2, h / 2]
}

/** Where a pin goes in its window, in percent. Its own size unless that is more than it may take. */
export function pinBox(item: { width: number; height: number }, frame: { w: number; h: number }, region = 'center', size?: 'big' | 'small') {
  const most = size === 'big' ? .8 : size === 'small' ? .25 : .45
  const fit = Math.min(frame.w * most / item.width, frame.h * most / item.height)
  const k = size === 'big' ? fit : Math.min(1, fit)
  const w = item.width * k / frame.w * 100, h = item.height * k / frame.h * 100
  const at = (low: boolean, high: boolean, length: number) => low ? 3 : high ? 97 - length : 50 - length / 2
  return [at(region.endsWith('left'), region.endsWith('right'), w), at(region.startsWith('top'), region.startsWith('bottom'), h), w, h]
}

/** For a model, newest first. Only while something is held. */
export const heldText = (all: Held[]) => [...all].reverse().map(h => '@' + h.name + ' = ' +
  (h.kind === 'screen' ? 'the screen' : (h.kind === 'window' ? 'the window' : 'part') + ' of ' + h.app + (h.title ? ' "' + h.title.slice(0, 48) + '"' : '')) +
  (h.pinned ? ', pinned over ' + h.pinned.app : '') + (h.placed?.length ? ', already in ' + h.placed.join(' and ') : '')).join('; ')
