/**
 * The chat's virtual list: which rows are in the page and how much space the rest take up.
 * Off-screen rows are not in the page at all; a spacer holds their height, measured once a
 * row has been drawn and guessed before that. Plain maths, so it can be tested without a browser.
 */
import { splitMarkdown } from './markdown-blocks'
import { guessRowHeight, guessTextHeight } from './row-height'
import type { TimelineItem } from '../types'

/** Rows this far above and below the view stay in the page. */
export const OVERSCAN_PX = 800
/** An answer longer than this becomes several rows, so one giant answer is not one giant row. */
export const LONG_ANSWER_CHARS = 20_000
const PART_CHARS = 6_000

export interface Span {
  start: number
  /** Not included. */
  end: number
}

/** One row of the list: a timeline item, or one part of a very long answer. */
export interface ChatRow {
  key: string
  /** Where its item sits in the timeline. */
  index: number
  item: TimelineItem
  /** Its height until it has been drawn. */
  guess: number
  /** A part of a long answer: its text, and which part (0 = first). */
  part?: string | undefined
  partIndex: number
  lastPart: boolean
}

const partsMemo = new WeakMap<TimelineItem, readonly string[] | null>()

/** A finished answer's parts, cut only where markdown parses the same; null = it stays one row. */
export function answerParts(item: TimelineItem): readonly string[] | null {
  if (item.kind !== 'text' || !item.done || item.text.length <= LONG_ANSWER_CHARS) return null
  const hit = partsMemo.get(item)
  if (hit !== undefined) return hit
  const parts: string[] = []
  let current = ''
  for (const block of splitMarkdown(item.text)) {
    current += block
    if (current.length >= PART_CHARS) {
      parts.push(current)
      current = ''
    }
  }
  if (current) parts.push(current)
  const value = parts.length > 1 ? parts : null
  partsMemo.set(item, value)
  return value
}

type RowShape = Omit<ChatRow, 'index'>
const shapes = new WeakMap<TimelineItem, readonly RowShape[]>()

function shapesOf(item: TimelineItem): readonly RowShape[] {
  let s = shapes.get(item)
  if (!s) {
    const parts = answerParts(item)
    s = parts
      ? parts.map((part, partIndex) => ({ key: partIndex === 0 ? item.id : `${item.id}#${partIndex}`, item, guess: guessTextHeight(part), part, partIndex, lastPart: partIndex === parts.length - 1 }))
      : [{ key: item.id, item, guess: guessRowHeight(item), partIndex: 0, lastPart: true }]
    shapes.set(item, s)
  }
  return s
}

/**
 * The rows of a chat, from `floor` (the first item a /clear did not put away). `whole`: answers written while this
 * view was open stay one row however long they got, or finishing would draw them again in pieces.
 */
export function chatRows(timeline: readonly TimelineItem[], floor: number, whole?: ReadonlySet<string>): ChatRow[] {
  const rows: ChatRow[] = []
  for (let index = floor; index < timeline.length; index++) {
    const item = timeline[index] as TimelineItem
    if (whole?.has(item.id)) rows.push({ key: item.id, item, guess: guessRowHeight(item), partIndex: 0, lastPart: true, index })
    else for (const shape of shapesOf(item)) rows.push({ ...shape, index })
  }
  return rows
}

/** offsets[i] = where row i starts; the last entry is the whole height. */
export function buildOffsets(heights: readonly number[]): Float64Array {
  const offsets = new Float64Array(heights.length + 1)
  for (let i = 0; i < heights.length; i++) offsets[i + 1] = (offsets[i] as number) + (heights[i] as number)
  return offsets
}

/** The rows touching [top - overscan, top + view + overscan]. At least one row whenever there are rows. */
export function bandOf(offsets: Float64Array, top: number, view: number, overscan = OVERSCAN_PX): Span {
  const n = offsets.length - 1
  if (n <= 0) return { start: 0, end: 0 }
  const from = top - overscan
  const to = top + view + overscan
  let lo = 0
  let hi = n
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if ((offsets[mid + 1] as number) > from) hi = mid
    else lo = mid + 1
  }
  const start = Math.min(lo, n - 1)
  lo = start
  hi = n
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if ((offsets[mid] as number) >= to) hi = mid
    else lo = mid + 1
  }
  return { start, end: Math.max(lo, start + 1) }
}

/** Sorted, with overlapping and touching spans joined. */
export function mergeSpans(spans: readonly Span[]): Span[] {
  const sorted = spans.filter((s) => s.end > s.start).sort((a, b) => a.start - b.start)
  const out: Span[] = []
  for (const s of sorted) {
    const last = out.at(-1)
    if (last && s.start <= last.end) last.end = Math.max(last.end, s.end)
    else out.push({ ...s })
  }
  return out
}
