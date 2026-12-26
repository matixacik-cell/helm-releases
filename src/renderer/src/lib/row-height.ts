/**
 * A chat row's rough height, used until it has been drawn and measured.
 * The closer the guess, the less the scrollbar shifts when it is drawn.
 */
import type { TimelineItem } from '../types'

const LINE_PX = 23
const CHARS_PER_LINE = 95
const BLANK_LINE_PX = 10
const CODE_LINE_PX = 20
/** Code header and padding. */
const CODE_FRAME_PX = 54
const CODE_MAX_LINES = 80
const SHOW_ALL_PX = 28
const MAX_GUESS_PX = 20000
const FENCE = /^ {0,3}(```|~~~)/

const memo = new WeakMap<TimelineItem, number>()

function codeBlockPx(lines: number): number {
  return CODE_FRAME_PX + Math.min(lines, CODE_MAX_LINES) * CODE_LINE_PX + (lines > CODE_MAX_LINES ? SHOW_ALL_PX : 0)
}

/** Paragraphs wrap at the column width; code does not, and huge code blocks only show their first lines. */
export function guessTextHeight(text: string): number {
  let px = 20
  let code = -1
  for (const line of text.split('\n')) {
    if (FENCE.test(line)) {
      if (code >= 0) px += codeBlockPx(code)
      code = code >= 0 ? -1 : 0
    } else if (code >= 0) code++
    else px += line.trim() ? Math.ceil(line.length / CHARS_PER_LINE) * LINE_PX : BLANK_LINE_PX
  }
  if (code >= 0) px += codeBlockPx(code)
  return Math.min(MAX_GUESS_PX, px)
}

function guess(item: TimelineItem): number {
  switch (item.kind) {
    case 'text':
      return guessTextHeight(item.text)
    case 'user':
      return 90
    case 'tools':
      return 44
    case 'changes':
      // The card lists three files until "Show more" is pressed.
      return 80 + Math.min(item.files.length, 3) * 30
    case 'worked':
      return 34
    case 'generated-image':
      return 280
    default:
      return 60
  }
}

export function guessRowHeight(item: TimelineItem): number {
  const hit = memo.get(item)
  if (hit !== undefined) return hit
  const value = guess(item)
  memo.set(item, value)
  return value
}
