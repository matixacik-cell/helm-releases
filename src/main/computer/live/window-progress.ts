import type { Box } from '../window-reader'

/** One look at a window: its title and the text a person would see in it. */
export interface Look {
  title: string
  lines: string[]
  /** A progress bar is on screen and not full. */
  bar?: boolean
}

export interface Ending {
  state: 'finished' | 'failed'
  /** The window itself says how it went. Otherwise it only came to rest. */
  said: boolean
  /** Which evidence ended the watch. */
  by: 'prompt' | 'progress' | 'words' | 'quiet'
  /** The last lines on screen, newest at the end. */
  lines: string[]
}

const TAIL = 14
const clean = (line: string) => line.replace(/\p{Cc}+/gu, ' ').replace(/\s+/g, ' ').trim()

function quoted(row: string, from = 0) {
  const match = /"((?:[^"\\]|\\.)*)"/.exec(row.slice(from))
  if (!match) return
  try { return { text: JSON.parse('"' + match[1]!.replace(/[\x00-\x1f]/g, ' ') + '"') as string, end: from + match.index + match[0].length } } catch { return }
}

/** The helper's list of controls as plain lines. `clipped` = a long field was cut, so its newest text is missing. */
export function treeLook(title: string, tree: string): Look & { clipped: boolean } {
  const lines: string[] = []
  let bar = false
  let clipped = false
  for (const row of tree.split('\n').slice(1)) {
    const head = /^\s*e\d+ (\S+)/.exec(row)
    if (!head || head[1] === 'password') continue
    if (head[1] === 'progress' || head[1] === 'level') {
      const value = Number(/ = (-?[\d.]+)/.exec(row)?.[1])
      // A bar with no value is one that only spins.
      if (head[1] === 'progress') bar ||= !(value === 1 || value >= 100)
      continue
    }
    const label = row.startsWith(' "', head[0].length) ? quoted(row, head[0].length) : undefined
    const at = row.indexOf(' = "', label?.end ?? head[0].length)
    const value = at >= 0 ? quoted(row, at) : undefined
    if (value?.text.endsWith('…') && (head[1] === 'textarea' || value.text.includes('\n'))) clipped = true
    for (const text of [label?.text, value?.text]) if (text) lines.push(...text.split('\n').map(clean).filter(Boolean))
  }
  return { title, lines, clipped, ...bar && { bar } }
}

/** Recognised words back in reading order, one line per row of the picture. */
export function pictureLook(title: string, boxes: Box[]): Look {
  const rows: Box[][] = []
  for (const box of boxes.filter(b => b.text.trim()).sort((a, b) => a.y + a.h / 2 - b.y - b.h / 2)) {
    const row = rows.at(-1)
    const last = row?.[0]
    if (last && Math.abs(last.y + last.h / 2 - box.y - box.h / 2) < Math.min(last.h, box.h) / 2) row!.push(box)
    else rows.push([box])
  }
  return { title, lines: rows.map(row => clean(row.sort((a, b) => a.x - b.x).map(b => b.text).join(' '))).filter(Boolean) }
}

// A clock in a corner or a blinking cursor is not work.
const steady = (line: string) => line.replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b(?:\s?[AP]M)?/gi, '')
  .replace(/[\s|_▏▌█▮■□▯]+$/u, '').replace(/\s+/g, ' ').trim()

const MARKS = '$%#>❯›➜»λ'
const marked = new RegExp('[' + MARKS + ']$', 'u')
const command = new RegExp('^(.{0,99}?[' + MARKS + ']) \\S', 'u')
// "name@host dir %", "~/site $", "PS C:\work>" or a mark on its own. A link
// that says "Next >" and a figure such as "45 %" end in the same marks.
const promptLine = (line: string) => line.length <= 100 && marked.test(line) && line.split(' ').length <= 8 &&
  !/(?:^|[\s(])[\d.,]+\s?%$/.test(line) && (line.length <= 3 || /[~@/\\]/.test(line))
// The same words with a command behind them, further up, prove any prompt.
const ran = (prompt: string, line: string) => line.length > prompt.length + 1 && line.startsWith(prompt + ' ')
const asking = /\?$|[[(]y(?:es)?\/no?[\])]:?$/i

// A figure that is still on its way: a share, a part of a whole, time left.
function unfinished(line: string) {
  for (const [, share] of line.matchAll(/(?:^|[\s([])(\d{1,3}(?:[.,]\d+)?)\s?%/g))
    if (Number(share!.replace(',', '.')) < 100) return true
  for (const [, part, unit, whole, other] of line.matchAll(/\b(\d[\d.,]*)\s?([KMGT]i?B|bytes)?\s?(?:\/|of)\s?(\d[\d.,]*)(?:\s?([KMGT]i?B|bytes))?\b/gi))
    if (unit && other && unit !== other || Number(part!.replace(/,/g, '')) < Number(whole!.replace(/,/g, ''))) return true
  return /\d/.test(line) && /\b(?:remaining|left|ETA)\b/i.test(line)
}
const shape = (line: string) => line.replace(/\d[\d.,]*(?:\s?(?:hours?|minutes?|seconds?|mins?|secs?|[hms])\b)?/gi, '#').replace(/#(?:\s?#)+/g, '#')

const none = /\b(?:0|no|zero|without(?: any)?)\s+(?:\w+\s+)?(?:errors?|failures?|failed|failing|problems?|issues?)\b|\b(?:errors?|failures?|failed)\s*[:=]\s*0\b/gi
const bad = /\b(?:\w*errors?|\w*exception|failed|failure|failing|fatal|traceback|panic(?:ked)?|aborted|denied|refused|not found|no such|cannot|can['’]t|couldn['’]t|unable to|timed out|interrupted|killed|crashed|unsuccessful|zlyhal[oa]?|chyb[ay])\b|\bERR!|✗|✘|❌|\b(?:exit(?:ed)?(?: with)?(?: code| status)?|code)\s*[:=]?\s*[1-9]\d{0,2}\b/iu
const good = /\b(?:done|finished|completed?|success(?:ful(?:ly)?)?|succeeded|built|compiled|installed|added \d+|up to date|passed|saved|exported|downloaded|uploaded|copied|ready|listening|serving|running (?:at|on)|available (?:at|on)|hotovo)\b|✓|✔|✅/iu
// A path or a file name can hold any word.
const plain = (line: string) => line.length > 240 ? '' : line.replace(none, ' ').replace(/\S*[/\\.]\w\S*/g, ' ')

export const failing = (line: string) => bad.test(plain(line))
export const succeeding = (line: string) => good.test(plain(line)) && !failing(line)

// The newest plain verdict wins.
function verdict(lines: string[]): Ending['state'] | undefined {
  for (const line of [...lines].reverse()) {
    if (failing(line)) return 'failed'
    if (succeeding(line)) return 'finished'
  }
}

// What is on screen now and was not at the start, oldest first. Scrolling
// keeps old lines, so compare by content and count, not by position.
function added(before: string[], now: string[]) {
  const left = new Map<string, number>()
  for (const line of before) left.set(line, (left.get(line) ?? 0) + 1)
  return now.filter(line => {
    const n = left.get(line) ?? 0
    if (n) left.set(line, n - 1)
    return !n
  })
}

function same(a: string[], b: string[]) {
  if (a.length !== b.length) return false
  const limit = Math.floor(a.length / 40)
  let off = 0
  return a.every((line, i) => line === b[i] || ++off <= limit)
}

const second = 1000
// How long the window has to hold still before each kind of evidence counts.
const HOLD = { prompt: 2.5 * second, progress: 6 * second, words: 12 * second, quiet: 45 * second }

// Decides from successive looks whether the work in a window has ended. It
// knows no app: only what any window shows a person who glances at it.
export class WindowProgress {
  private first?: string[]
  private now: string[] = []
  private title = ''
  private since = 0
  /** Something moved, or was still under way, since the watch began. */
  private worked = false
  /** A bar or a figure was seen part of the way through. */
  private progressed = false
  private readonly moving = new Set<string>()
  private tail: string[] = []

  /** The newest lines, for a status answer and for the report. */
  get lines() { return this.tail }

  see(look: Look, at: number): Ending | undefined {
    const raw = look.lines.filter(line => steady(line))
    const lines = raw.map(steady)
    this.tail = raw.slice(-TAIL)
    const before = this.now
    if (!this.first || look.title !== this.title || !same(lines, before)) {
      if (this.first) this.worked = true
      this.since = at
    }
    this.now = lines
    this.title = look.title
    // "Page 1 of 10" looks like progress too. Only a figure that moves is.
    for (const line of lines) if (!before.includes(line) && before.some(old => shape(old) === shape(line)) && unfinished(line))
      this.moving.add(shape(line))
    const open = !!look.bar || lines.some(line => unfinished(line) &&
      (this.moving.has(shape(line)) || this.progressed && !this.first!.includes(line)))
    if (open) this.worked = this.progressed = true
    if (!this.first) {
      this.first = lines
      return
    }
    if (!lines.length) return
    const still = at - this.since
    const last = lines.at(-1)!
    const above = lines.slice(0, -1)
    const started = above.findLastIndex(line => ran(last, line))
    const back = promptLine(last) || marked.test(last) && started >= 0
    const fresh = added(this.first, lines).filter(line => !back || line !== last && !ran(last, line))
    // With the command in view its own output decides, even if it was all
    // there before the watch began. A long one has scrolled it away.
    const output = back && started >= 0 ? above.slice(started + 1) : fresh.filter(line => !command.test(line))
    const state = verdict(output)
    const end = (by: Ending['by']): Ending => ({ state: state ?? 'finished', said: !!state, by, lines: this.tail })
    if (back) return still >= HOLD.prompt ? end('prompt') : undefined
    if (open || !this.worked) return
    if (this.progressed && still >= HOLD.progress) return end('progress')
    if (verdict(output.slice(-6)) && still >= HOLD.words) return end('words')
    // A command without its prompt back is still running, however quiet,
    // unless it asks something. An empty prompt below it is an input box.
    const typed = lines.findLastIndex(line => promptLine(command.exec(line)?.[1] ?? ''))
    const busy = typed >= 0 && !asking.test(last) && !lines.slice(typed + 1).some(promptLine)
    if (!busy && still >= HOLD.quiet) return end('quiet')
  }
}

/** The one line that shows how it went: the verdict if there is one, else the last thing written. */
export function outcomeLine(lines: string[], state: Ending['state']) {
  const body = lines.filter(line => !promptLine(steady(line)))
  return [...body].reverse().find(state === 'failed' ? failing : succeeding) ?? body.at(-1)
}
