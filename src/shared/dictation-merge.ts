/**
 * Where dictated words live inside the composer's text. A dictation owns one region [start, end): every partial
 * replaces that region and the final text replaces it cleanly. Typing elsewhere just moves the region; typing inside it
 * freezes what is there (the user took over) and dictation carries on right after.
 */
export interface Run {
  start: number
  end: number
  /** The region's text as last written. */
  text: string
}

export const beginRun = (selectionStart: number, selectionEnd: number): Run => ({ start: selectionStart, end: selectionEnd, text: '' })

/** A space where the two sides need one, no doubled spaces. */
function joinAround(before: string, words: string, after: string): string {
  if (!words) return ''
  let w = words
  const needsLeft = before.length > 0 && !/[\s(\[{"'“‘]$/.test(before) && !/^[\s,.;:?!]/.test(w)
  if (needsLeft) w = ` ${w}`
  const needsRight = after.length > 0 && !/^[\s,.;:?!)\]}]/.test(after) && !/\s$/.test(w)
  if (needsRight) w = `${w} `
  return w
}

/** Lower-case a dictated first word when the user dictates into the middle of a sentence. */
function fitCase(before: string, words: string): string {
  const prior = before.trimEnd()
  if (!prior || /[.!?:\n]$/.test(prior) || /^\p{Lu}{2}/u.test(words) || /^I\b/.test(words)) return words
  return words.replace(/^\p{Lu}(?=\p{Ll})/u, (c) => c.toLowerCase())
}

/** Put the latest words into the region. Returns the new text and region. */
export function writeRun(text: string, run: Run, words: string): { text: string; run: Run } {
  const before = text.slice(0, run.start)
  const after = text.slice(run.end)
  const body = joinAround(before, fitCase(before, words), after)
  return { text: before + body + after, run: { start: run.start, end: run.start + body.length, text: body } }
}

/** The user typed while dictating: move the region, or close it if the user edited inside it. */
export function onUserEdit(run: Run, oldText: string, newText: string, caret: number): { run: Run; frozen: boolean } {
  let p = 0
  const max = Math.min(oldText.length, newText.length)
  while (p < max && oldText[p] === newText[p]) p++
  let s = 0
  while (s < max - p && oldText[oldText.length - 1 - s] === newText[newText.length - 1 - s]) s++
  const oldEnd = oldText.length - s
  const delta = newText.length - oldText.length
  if (oldEnd <= run.start) return { run: { ...run, start: run.start + delta, end: run.end + delta }, frozen: false }
  if (p >= run.end) return { run, frozen: false }
  void caret
  // Edited inside the dictated words: they are the user's now. New words land at the end of what is there.
  const at = Math.max(p, Math.min(run.end + delta, newText.length))
  return { run: { start: at, end: at, text: '' }, frozen: true }
}

/** Where the caret belongs after a write: it follows the words only if it was at their end. */
export function caretAfterWrite(prev: { run: Run; caret: number }, next: { run: Run }): number {
  if (prev.caret === prev.run.end) return next.run.end
  if (prev.caret <= prev.run.start) return prev.caret
  return prev.caret + (next.run.end - prev.run.end)
}
