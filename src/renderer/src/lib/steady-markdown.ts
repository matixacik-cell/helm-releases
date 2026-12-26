/**
 * Steady text: words already on screen never move, hide or change shape while an answer is
 * written, nor when it ends. Markdown changes its mind as letters arrive ("- " under a line makes it a heading, a
 * lone "**" becomes bold, a "|" row becomes a table), so this turns the letters received so far into markdown whose
 * drawing only ever grows at its end:
 * - the last word shows once it is whole;
 * - a mark that could still become something else waits (a list marker, a fence line, a link, `code`), at most to the
 *   end of its line or STYLE_WAIT_CHARS;
 * - **bold** and long *italics* are styled from their first word, closed for now;
 * - a mark that turned out to be nothing is escaped, so it stays the plain character it was drawn as;
 * - a table shows its header once the divider proves it is one, then whole rows only.
 * Every decision depends only on the letters before it. `done` = nothing more comes: what waited is let go.
 */

/** An opened `code`, *italic* or [link is waited for this long before it is drawn as what it looks like. */
export const STYLE_WAIT_CHARS = 80
const LINK_WAIT_CHARS = 2000

const FENCE = /^(`{3,}|~{3,})(.*)$/
const CONTAINERS = /^(?:[ \t]*(?:>|(?:[-+*]|\d{1,9}[.)])(?=[ \t]|$)))*[ \t]*/
const ITEM = /(?:[-+*]|\d{1,9}[.)])[ \t]/
/** Only marks so far: a list marker, a heading's #, a rule or an underline that is not finished. */
const ONLY_MARKS = /^[ \t]*(?:(?:>|[-+*]+|_+|=+|#{1,6}|\d{1,9}[.)]|\[[ xX]?\]?)[ \t]*)+$/
const RULE = /^[ \t]*(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/
const DASHES = /^[ \t]*-+[ \t]*$/
const EQUALS = /^([ \t]*)(=+[ \t]*)$/
const HEADING = /^#{1,6}(?:[ \t]|$)/
const TASK = /^\[[ xX]\][ \t]/
const DIVIDER = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/
const HTML_BLOCK = /^<(?:!--|\?|![a-z]|(?:script|pre|style|textarea|address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:[\s/>]|$))/i
const NO_SPACES = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\u0e00-\u0e7f\uac00-\ud7af]/u
const PUNCT = /[\p{P}\p{S}]/u

/** The text up to its last whole word. Scripts written without spaces show all but their last two characters. */
export function wholeWords(text: string): string {
  const tail = /\S+$/u.exec(text)?.[0] ?? ''
  if (!tail) return text
  const start = text.length - tail.length
  if (!NO_SPACES.test(tail)) return text.slice(0, start)
  const letters = [...tail]
  return text.slice(0, start) + letters.slice(0, -2).join('')
}

const cells = (row: string): number => row.trim().replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/).length

interface Inline {
  text: string
  /** Something at the end is still waiting: nothing after this leaf may be drawn yet. */
  held: boolean
}

/** One run of words (a paragraph, a list item's line, a heading). `ended` = no more of it comes. */
export function steadyInline(src: string, ended: boolean): Inline {
  let out = ''
  let held = false
  let i = 0
  // Where the output can be cut and which marks are open there.
  const open: { char: string; length: number; at: number }[] = []
  const waiting = (from: number, limit: number): boolean => !ended && src.length - from <= limit

  while (i < src.length) {
    const c = src[i]!
    if (c === '\\') {
      out += src.slice(i, i + 2)
      i += 2
      continue
    }
    if (c === '`') {
      const run = /^`+/.exec(src.slice(i))![0]
      const close = closingTicks(src, i + run.length, run.length)
      if (close >= 0) {
        out += src.slice(i, close + run.length)
        i = close + run.length
        continue
      }
      if (waiting(i, STYLE_WAIT_CHARS)) {
        held = true
        break
      }
      const rest = src.slice(i + run.length).trimEnd()
      if (src.length - i > STYLE_WAIT_CHARS && rest) {
        // Too long to keep waiting: code from here, closed for now.
        out += run + rest + run
        i = src.length
        break
      }
      out += run.replace(/`/g, '\\`')
      i += run.length
      continue
    }
    if (c === '[' || (c === '!' && src[i + 1] === '[')) {
      const from = c === '!' ? i + 1 : i
      const end = linkEnd(src, from)
      if (end > 0) {
        out += src.slice(i, end)
        i = end
        continue
      }
      if (end === 0 && waiting(i, LINK_WAIT_CHARS)) {
        held = true
        break
      }
      out += `${c === '!' ? '!' : ''}\\[`
      i = from + 1
      continue
    }
    if (c === '<' && /^<[a-z/!?]/i.test(src.slice(i, i + 2))) {
      const end = src.indexOf('>', i)
      if (end > 0 && !src.slice(i, end).includes('\n')) {
        out += src.slice(i, end + 1)
        i = end + 1
        continue
      }
      if (end < 0 && waiting(i, STYLE_WAIT_CHARS)) {
        held = true
        break
      }
      out += '\\<'
      i++
      continue
    }
    if ((c === 'h' || c === 'w') && !/[\p{L}\p{N}]/u.test(src[i - 1] ?? ' ')) {
      const url = /^(?:https?:\/\/|www\.)[^\s<]+/i.exec(src.slice(i))?.[0].replace(/[?!.,:*_~'")\]]+$/, '')
      if (url) {
        out += url
        i += url.length
        continue
      }
    }
    if (c === '*' || c === '_' || c === '~') {
      const run = new RegExp(`^\\${c}+`).exec(src.slice(i))![0]
      const before = src[i - 1] ?? ' '
      const after = src[i + run.length] ?? ' '
      if (run.length > 3 || (c === '~' && run.length !== 2)) {
        out += run.replace(/./g, `\\${c}`)
        i += run.length
        continue
      }
      const spaceAfter = /\s/.test(after)
      const spaceBefore = /\s/.test(before)
      const left = !spaceAfter && (!PUNCT.test(after) || spaceBefore || PUNCT.test(before))
      const right = !spaceBefore && (!PUNCT.test(before) || spaceAfter || PUNCT.test(after))
      const canOpen = c === '_' ? left && (!right || PUNCT.test(before)) : left
      const canClose = c === '_' ? right && (!left || PUNCT.test(after)) : right
      let left_ = run.length
      if (canClose) {
        while (left_ > 0) {
          const top = open.at(-1)
          if (!top || top.char !== c || (top.length < left_ && left_ - top.length === 0)) break
          const used = Math.min(top.length, left_)
          // "**bold*": a lone star does not close half of a pair.
          if (used !== top.length && top.length !== 3) break
          top.length -= used
          left_ -= used
          out += c.repeat(used)
          if (!top.length) open.pop()
        }
      }
      if (left_ > 0) {
        const decided = canOpen ? opens(src, i + run.length - left_, c, left_, ended) : false
        if (decided === 'wait') {
          held = true
          break
        }
        if (decided) {
          open.push({ char: c, length: left_, at: out.length })
          out += c.repeat(left_)
        } else out += `\\${c}`.repeat(left_)
      }
      i += run.length
      continue
    }
    out += c
    i++
  }
  // A break mark at the very end is a stray backslash until the next line is there.
  if (/(?:^|[^\\])(?:\\\\)*\\\s*$/.test(out)) out = out.replace(/\\\s*$/, '')
  while (open.length) {
    const last = open.pop()!
    const body = out.trimEnd()
    // Nothing inside yet: the mark itself waits.
    if (body.length <= last.at + last.length) out = out.slice(0, last.at)
    else out = body + last.char.repeat(last.length)
  }
  return { text: out, held }
}

function closingTicks(src: string, from: number, length: number): number {
  for (const m of src.slice(from).matchAll(/`+/g)) if (m[0].length === length) return from + m.index
  return -1
}

/** Where a complete link or image that starts at `[` ends; 0 = it could still become one; -1 = it is plain text. */
function linkEnd(src: string, from: number): number {
  let depth = 0
  let i = from
  for (; i < src.length; i++) {
    if (src[i] === '\\') i++
    else if (src[i] === '[') depth++
    else if (src[i] === ']' && --depth === 0) break
    if (i - from > STYLE_WAIT_CHARS * 2) return -1
  }
  if (i >= src.length || i === src.length - 1) return 0
  if (src[i + 1] !== '(') return -1
  let paren = 0
  for (i++; i < src.length; i++) {
    if (src[i] === '\\') i++
    else if (src[i] === '\n') return -1
    else if (src[i] === '(') paren++
    else if (src[i] === ')' && --paren === 0) return i + 1
  }
  return 0
}

/** Does this mark start bold or italics? Bold before a letter: yes, at once. The rest waits for its other end. */
function opens(src: string, at: number, char: string, length: number, ended: boolean): boolean | 'wait' {
  const inside = src.slice(at + length)
  const sure = /^[\p{L}\p{N}"'“”‘’([`$€£#@+]/u.test(inside)
  if (length >= 2 && sure) return true
  const mark = char.repeat(length)
  for (let i = inside.indexOf(mark); i >= 0 && i <= STYLE_WAIT_CHARS; i = inside.indexOf(mark, i + 1)) {
    if (i > 0 && !/\s/.test(inside[i - 1]!) && inside[i - 1] !== char && inside[i + length] !== char && !(char === '_' && /[\p{L}\p{N}]/u.test(inside[i + length] ?? ' '))) return true
  }
  if (inside.length > STYLE_WAIT_CHARS) return sure
  return ended ? false : 'wait'
}

export function steadyMarkdown(received: string, done = false, words = true): string {
  const src = (done || !words ? received : wholeWords(received)).replace(/\r\n?/g, '\n')
  const lines = src.split('\n')
  const out: string[] = []
  let leaf: { prefix: string; text: string } | null = null
  let fence: { char: string; length: number } | null = null
  let html = false
  let table = false
  let list = false
  let blank = true
  let held = false
  const flush = (ended: boolean): void => {
    if (!leaf) return
    const inline = steadyInline(leaf.text, ended)
    if (inline.text.trim() || !inline.held) out.push(leaf.prefix + inline.text)
    held = inline.held
    leaf = null
  }

  for (let n = 0; n < lines.length && !held; n++) {
    const line = lines[n]!
    /** The line still being written. */
    const tail = n === lines.length - 1 && !done
    if (fence) {
      const close = FENCE.exec(line.replace(/^[ \t>]*/, ''))
      if (tail && /^[ \t>]*(?:`+|~+)[ \t]*$/.test(line)) break
      if (close && close[1]![0] === fence.char && close[1]!.length >= fence.length && !close[2]!.trim()) fence = null
      out.push(line)
      blank = false
      continue
    }
    if (!line.trim()) {
      flush(true)
      if (held) break
      out.push(tail ? '' : line)
      html = table = false
      blank = true
      continue
    }
    if (html) {
      out.push(line)
      continue
    }
    const prefix = CONTAINERS.exec(line)![0]
    const rest = line.slice(prefix.length)
    const item = ITEM.test(prefix)
    if (blank && !item && !/^[ \t]/.test(line)) list = false
    if (item) list = true
    // Code by indentation alone keeps its letters as they are.
    if (blank && !list && /^(?: {4}|\t)/.test(line)) {
      out.push(line)
      continue
    }
    if (tail && ONLY_MARKS.test(line)) {
      flush(true)
      break
    }
    if (RULE.test(line)) {
      flush(true)
      // Right under a line of text, dashes would turn that text into a heading.
      if (!blank) out.push('')
      out.push(line)
      table = false
      blank = false
      continue
    }
    if (leaf && DASHES.test(line)) {
      flush(true)
      out.push('', line)
      blank = false
      continue
    }
    const equals = leaf && EQUALS.exec(line)
    if (equals && leaf) {
      leaf.text += `\n${equals[1]}\\${equals[2]}`
      continue
    }
    const opening = FENCE.exec(rest)
    if (opening && (opening[1]![0] !== '`' || !opening[2]!.includes('`'))) {
      flush(true)
      if (tail) break
      fence = { char: opening[1]![0]!, length: opening[1]!.length }
      table = false
      blank = false
      out.push(line)
      continue
    }
    if (tail && /^(?:`{3,}|~{3,})/.test(rest)) {
      flush(true)
      break
    }
    if (HEADING.test(rest)) {
      flush(true)
      table = false
      blank = false
      leaf = { prefix: prefix + /^#+[ \t]*/.exec(rest)![0], text: rest.replace(/^#+[ \t]*/, '') }
      flush(!tail)
      continue
    }
    if (table && !item && !prefix.includes('>')) {
      // Whole rows only.
      if (tail) break
      out.push(line)
      continue
    }
    table = false
    if (rest.startsWith('|')) {
      if (tail) {
        flush(true)
        break
      }
      const next = lines[n + 1] ?? ''
      const nextTail = n + 1 === lines.length - 1 && !done
      if (nextTail && /^[ \t>|:-]*$/.test(next)) {
        flush(true)
        break
      }
      const divider = next.replace(/^[ \t>]*/, '')
      if (next.trim() && DIVIDER.test(divider) && cells(rest) === cells(divider)) {
        flush(true)
        if (!blank && !item) out.push(prefix.trimEnd())
        out.push(line, next)
        n++
        table = true
        blank = false
        continue
      }
    }
    if (blank && !item && HTML_BLOCK.test(rest)) {
      flush(true)
      out.push(line)
      html = true
      blank = false
      continue
    }
    // Any other tag alone on its line would also start raw HTML: escape it, so the words after it stay words.
    if (tail && !leaf && rest.startsWith('<') && !rest.includes('>')) break
    if (leaf && !item) {
      leaf.text += `\n${line}`
    } else {
      flush(true)
      if (held) break
      const task = item ? TASK.exec(rest)?.[0] ?? '' : ''
      if (tail && item && /^\[[ xX]?\]?$/.test(rest.trim())) break
      leaf = { prefix: prefix + task, text: rest.slice(task.length) }
    }
    blank = false
  }
  // `held` stopped the walk inside a leaf that is already out; otherwise the last leaf is still being written.
  if (leaf) flush(done)
  return out.join('\n')
}

/** Is the last ``` fence of this markdown still open? */
export function fenceOpen(text: string): boolean {
  let fence: { char: string; length: number } | null = null
  for (const line of text.split('\n')) {
    const m = FENCE.exec(line.replace(CONTAINERS, ''))
    if (!m) continue
    if (!fence) {
      if (m[1]![0] !== '`' || !m[2]!.includes('`')) fence = { char: m[1]![0]!, length: m[1]!.length }
    } else if (m[1]![0] === fence.char && m[1]!.length >= fence.length && !m[2]!.trim()) fence = null
  }
  return !!fence
}
