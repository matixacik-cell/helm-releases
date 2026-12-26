/**
 * Huge code and tool output: where to stop drawing it until the user asks for all of it.
 * Over LONG_LINES lines or LONG_CHARS characters, only the first KEEP_LINES lines
 * (at most KEEP_CHARS characters) are in the page.
 */
export const LONG_LINES = 80
export const LONG_CHARS = 15 * 1024
export const KEEP_LINES = 80
export const KEEP_CHARS = 8 * 1024

export interface LongTextCut {
  /** Where the drawn part ends (just after a line break when the lines are normal). */
  at: number
  /** Lines in the whole text. */
  lines: number
}

/** Null = short enough to draw whole. */
export function longTextCut(text: string): LongTextCut | null {
  if (text.length < LONG_LINES) return null
  let lines = 1
  let keepEnd = -1
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) {
    if (lines === KEEP_LINES) keepEnd = i + 1
    lines++
  }
  if (lines <= LONG_LINES && text.length <= LONG_CHARS) return null
  const at = keepEnd === -1 ? KEEP_CHARS : Math.min(keepEnd, KEEP_CHARS)
  return at < text.length ? { at, lines } : null
}

interface Hunk<L> {
  lines: readonly L[]
}

/** The first `keep` diff lines, in whole hunks as far as possible. */
export function firstDiffLines<L, H extends Hunk<L>>(hunks: readonly H[], keep: number): H[] {
  const out: H[] = []
  let left = keep
  for (const h of hunks) {
    if (left <= 0) break
    out.push(h.lines.length <= left ? h : { ...h, lines: h.lines.slice(0, left) })
    left -= h.lines.length
  }
  return out
}
