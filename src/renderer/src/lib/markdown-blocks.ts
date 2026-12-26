/**
 * Cuts a streaming answer into blocks that can each be parsed alone, so only the last one is parsed
 * again as text arrives. A cut is made only where parsing the parts gives the same result as parsing
 * the whole: at a blank line, outside code fences, before an unindented line that cannot continue a list.
 * Text with things that reach across blank lines (link definitions, footnotes, raw HTML that spans
 * them) is not cut at all.
 */
const REACHES_ACROSS = /^ {0,3}\[[^\]\n]+\]:|\[\^|^ {0,3}<(?:!|\?|(?:script|pre|style|textarea)\b)/im
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/
const LIST_ITEM = /^(?:[-+*]|\d{1,9}[.)])(?:\s|$)/
const BLANK = /^[ \t\r]*$/

/** What an answer still being written shows: its last word only once it is whole (an unfinished tail can still gain characters). */
export function shownWhileWriting(text: string): string {
  return text.replace(/[^\s]+$/u, '')
}

/** How long a streaming dot answer must stand still before its final sentence (no space after it yet) counts. */
export const SENTENCE_SETTLE_MS = 250
const LAST_SENTENCE_END = /[.!?…]["'”’)\]]*\s*$/u

/** A first sentence this long shows by whole words rather than waiting for its end. */
export const SENTENCE_WAIT_CHARS = 160

const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/

// Keep a possible GFM header out of the paragraph parser until its next
// line resolves it. Once the divider lands, each newline commits a whole row.
// A list marker ("1. ") also looks like a sentence ending to the prose rule.
function markdownPrefix(text: string): string {
  const start = text.lastIndexOf('\n') + 1
  const tail = text.slice(start)
  const prior = text.slice(0, Math.max(0, start - 1))
  const line = prior.slice(prior.lastIndexOf('\n') + 1)
  if (line.includes('|') && /^[\s:|-]*$/.test(tail) && !TABLE_RULE.test(line)) {
    const block = prior.slice(prior.lastIndexOf('\n\n') + 1)
    if (!block.split('\n').some((row) => row.includes('|') && TABLE_RULE.test(row))) {
      return prior.slice(0, prior.length - line.length)
    }
  }
  if (LIST_ITEM.test(tail.trimStart()) || tail.includes('|') || /^ {0,3}(?:`{3}|~{3})/.test(tail)) return text.slice(0, start)
  // Don't show the inside of a partially received link, emphasis or code span
  // as plain text. Earlier complete sentences on the same line can stay.
  const unclosed = /(?:\*\*|__|`|~~|\[)/g
  const open = new Map<string, number>()
  for (const match of tail.matchAll(unclosed)) {
    const token = match[0]
    if (token === '[' && /\]\([^)]+\)/.test(tail.slice(match.index))) continue
    if (!open.delete(token)) open.set(token, match.index)
  }
  return open.size ? text.slice(0, start + Math.min(...open.values())) : text
}

/**
 * Dots: while an answer
 * streams, show it up to its last finished sentence (., !, ? or … then a space, or a line break; a colon
 * runs on: "…on a phone-sized screen:" is not a place to stop), so it grows a
 * sentence at a time and the first one lands long before the whole message.
 * A sentence still unfinished after SENTENCE_WAIT_CHARS characters shows by whole words.
 */
export function shownBySentence(text: string, settled = false): string {
  const prefix = markdownPrefix(text)
  settled &&= prefix === text
  text = prefix
  // The text stopped for a moment and ends a sentence (". " is not needed at the very end): that last sentence
  // lands now, with the rest, never later at the turn's end (no late pops or jumps).
  if (settled && LAST_SENTENCE_END.test(text)) return text.replace(/\s+$/u, '')
  const words = shownWhileWriting(text)
  let end = -1
  for (const m of words.matchAll(/[.!?…]["'”’)\]]*\s|\n/gu)) end = (m.index ?? 0) + m[0].length
  // A sentence boundary can itself fall inside a closed span ("**One. Two**").
  // Check the cut as well, so the first half never shows its Markdown markers.
  const cut = end > 0 && words.length - end <= SENTENCE_WAIT_CHARS ? end : words.length >= SENTENCE_WAIT_CHARS ? words.length : 0
  return markdownPrefix(words.slice(0, cut))
}

/**
 * The blocks, in order; joined they are `text`. The last one is the part still being written.
 * `always`: an answer drawn while it is written is cut even around such text: one footnote must not redraw it all.
 */
export function splitMarkdown(text: string, always = false): string[] {
  if (!always && REACHES_ACROSS.test(text)) return [text]
  const blocks: string[] = []
  let blockStart = 0
  let fence: { char: string; length: number } | null = null
  let afterBlank = false
  for (let pos = 0; pos <= text.length; ) {
    const nl = text.indexOf('\n', pos)
    const end = nl === -1 ? text.length : nl
    const line = text.slice(pos, end)
    if (fence) {
      const close = FENCE.exec(line)
      if (close && close[1]![0] === fence.char && close[1]!.length >= fence.length && BLANK.test(close[2]!)) fence = null
      afterBlank = false
    } else if (BLANK.test(line)) {
      afterBlank = true
    } else {
      if (afterBlank && pos > blockStart && !/^\s/.test(line) && !LIST_ITEM.test(line)) {
        blocks.push(text.slice(blockStart, pos))
        blockStart = pos
      }
      afterBlank = false
      const open = FENCE.exec(line)
      if (open && (open[1]![0] !== '`' || !open[2]!.includes('`'))) fence = { char: open[1]![0]!, length: open[1]!.length }
    }
    if (nl === -1) break
    pos = nl + 1
  }
  blocks.push(text.slice(blockStart))
  return blocks
}
