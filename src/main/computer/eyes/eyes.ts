import type { TargetInfo } from '../safety'
import { looksLikeCardNumber, signInField } from '../safety'
import type { Ask, Beside, Box, Finder } from './finder'
import type { EyesServer } from './pc'

export type { Box, Finder } from './finder'

/** An answer later than this is no answer. */
export const EYES_MS = 800
/** The model stays ready this long after a call. */
const QUIET = 10 * 60_000

const grid = { type: 'integer', minimum: 0, maximum: 1000 }
// Two are enough to know that it is not clear. Plain boxes without names:
// asked for named ones, the model boxes one of two dogs and keeps quiet about the other.
const schema = { type: 'array', maxItems: 2, items: { type: 'array', items: grid, minItems: 4, maxItems: 4 } }
const question = (words: string, beside?: string, icons?: boolean) => (icons ? `These are icons. Find the icon for ${words}. ` :
  `Find ${words}${beside ? `, the one next to the text ${JSON.stringify(beside)},` : ''} in this window. `) +
  'Answer only with a JSON list of the box of every thing that fits, at most 3: [[x1, y1, x2, y2]], from 0 to 1000 across and down the image. If nothing fits, answer [].'

function readBoxes(text: string): Box[] {
  const boxes = (JSON.parse(text) as number[][]).flatMap(b => {
    const [x1, y1, x2, y2] = b as [number, number, number, number]
    return b.length === 4 && b.every(n => Number.isInteger(n) && n >= 0 && n <= 1000) && x2 > x1 && y2 > y1
      ? [{ x: x1 / 1000, y: y1 / 1000, w: (x2 - x1) / 1000, h: (y2 - y1) / 1000 }] : []
  })
  return boxes.filter((b, i) => boxes.findIndex(o => overlap(o, b) > .6) === i)
}

function overlap(a: Box, b: Box) {
  const w = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x))
  const h = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))
  return w * h / (a.w * a.h + b.w * b.h - w * h)
}

/** How far apart, 0 = they touch. */
export const gap = (a: Box, b: Box) => Math.hypot(
  Math.max(0, a.x - b.x - b.w, b.x - a.x - a.w), Math.max(0, a.y - b.y - b.h, b.y - a.y - a.h))

/** The one that is meant, or none. Two that fit equally well are none. */
export function theOne(boxes: Box[], beside?: Box): Box | undefined {
  if (!beside) return boxes.length === 1 ? boxes[0] : undefined
  const near = boxes.map(box => ({ box, gap: gap(box, beside) })).sort((a, b) => a.gap - b.gap)
  // Next to it, not somewhere else in the window.
  if (!near[0] || near[0].gap > .25 || near[1] && near[1].gap - near[0].gap < .01) return
  return near[0].box
}

/** On a sheet of cut-out buttons: the ones the boxes are on. */
export const onSheet = (boxes: Box[], tiles: Box[]) => tiles.flatMap((t, i) => boxes.some(b => {
  const x = b.x + b.w / 2, y = b.y + b.h / 2
  return x >= t.x && x <= t.x + t.w && y >= t.y && y <= t.y + t.h
}) ? [i] : [])

/** Where a thing without a name is in a window. One question, for whoever needs it. */
export class Eyes implements Finder {
  private calls = 0
  private quiet?: NodeJS.Timeout
  private taken?: { jpeg: string; done: Promise<boolean> }
  /** The same question about the same picture has the same answer. Only while the call lasts. */
  private known: { jpeg: string; asked: string; boxes: Promise<Box[] | undefined> }[] = []
  private guessing?: { words: string; beside?: string; end: AbortController }

  constructor(private readonly server: EyesServer, private readonly request: typeof fetch = fetch) {}

  get up() { return this.server.up }

  /** A call opened. */
  open() {
    this.calls++
    this.taken = undefined
    clearTimeout(this.quiet)
    this.server.start()
  }

  close() {
    this.calls = Math.max(0, this.calls - 1)
    if (this.calls) return
    this.guessing?.end.abort()
    this.known = []
    this.taken = this.guessing = undefined
    clearTimeout(this.quiet)
    this.quiet = setTimeout(() => this.server.stop(), QUIET)
    this.quiet.unref?.()
  }

  stop() {
    clearTimeout(this.quiet)
    this.server.stop()
  }

  /** Everything that fits. undefined = no answer in time. The picture goes to the model and nowhere else. */
  async find(words: string, jpeg: string, { beside, icons, signal }: Ask = {}): Promise<Box[] | undefined> {
    if (!this.server.up) {
      if (this.calls) this.server.start()
      return
    }
    const asked = question(words.slice(0, 200), beside?.text.slice(0, 80), icons)
    if (this.guessing && (this.guessing.words !== words || this.guessing.beside !== beside?.text)) this.guessing.end.abort()
    const known = this.known.find(k => k.jpeg === jpeg && k.asked === asked)
    if (known) {
      const boxes = await known.boxes
      signal?.throwIfAborted()
      if (boxes) return boxes
    }
    const entry = { jpeg, asked, boxes: this.ask(jpeg, asked, icons, signal) }
    if (this.calls) this.known = [...this.known.slice(-5), entry]
    const boxes = await entry.boxes
    if (!boxes) this.known = this.known.filter(k => k !== entry)
    signal?.throwIfAborted()
    return boxes
  }

  guess(words: string, beside?: string) {
    const last = this.guessing
    if (!this.taken || last && last.words === words && last.beside === beside && !last.end.signal.aborted) return
    last?.end.abort()
    const end = new AbortController()
    this.guessing = { words, beside, end }
    void this.find(words, this.taken.jpeg, { beside: beside ? { text: beside } : undefined, signal: end.signal }).catch(() => undefined)
  }

  private async ask(jpeg: string, asked: string, icons?: boolean, signal?: AbortSignal): Promise<Box[] | undefined> {
    if (!await this.prime(jpeg) || signal?.aborted) return
    const limit = AbortSignal.timeout(EYES_MS)
    try {
      const response = await this.post(jpeg, asked, signal ? AbortSignal.any([signal, limit]) : limit,
        { max_tokens: 80, response_format: { type: 'json_schema', json_schema: { name: 'boxes', strict: true, schema } } })
      const answer = await response.json() as { choices?: { message?: { content?: string } }[] }
      const boxes = readBoxes(response.ok && answer.choices?.[0]?.message?.content || '')
      // A box around everything is no place. On a sheet of one button it is.
      return icons ? boxes : boxes.filter(b => b.w * b.h < .8)
    } catch { /* no answer in time, or nobody waits for it any more */ }
  }

  /** Lets the model take the picture in before there is a question. That is
   *  half the work, and it keeps the last one. */
  prime(jpeg: string): Promise<boolean> {
    if (!this.server.up) return Promise.resolve(false)
    if (this.taken?.jpeg !== jpeg) {
      const taken = { jpeg, done: this.post(jpeg, 'Find ', AbortSignal.timeout(EYES_MS), { max_tokens: 1 })
        .then(async r => { await r.arrayBuffer(); return r.ok }).catch(() => false)
        .then(ok => { if (!ok && this.taken === taken) this.taken = undefined; return ok }) }
      this.taken = taken
    }
    return this.taken.done
  }

  private post(jpeg: string, text: string, signal: AbortSignal, more: object) {
    return this.request(this.server.url + '/v1/chat/completions', {
      method: 'POST', redirect: 'error', credentials: 'omit', signal,
      headers: { authorization: 'Bearer ' + this.server.key, 'content-type': 'application/json' },
      body: JSON.stringify({
        temperature: 0, cache_prompt: true, chat_template_kwargs: { enable_thinking: false }, ...more,
        messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + jpeg } }, { type: 'text', text }] }]
      })
    })
  }

  /** where(words) -> its place, or nothing. */
  async where(words: string, jpeg: string, o: { beside?: Beside; signal?: AbortSignal } = {}): Promise<Box | undefined> {
    return theOne(await this.find(words, jpeg, o) ?? [], o.beside?.box)
  }
}

/** A row of the window's list that says this. The list cuts long texts short, the words may go on. */
export const saysText = (row: string, words: string) => [...row.matchAll(/"((?:[^"\\]|\\.)*)"/g)].some(m => {
  let text = m[1]!
  try { text = JSON.parse(`"${text}"`) as string } catch { /* as it is */ }
  return text.includes(words) || text.length > 20 && text.endsWith('…') && words.startsWith(text.slice(0, -1).trimEnd())
})

/** Read before a picture is taken: a password, a sign-in code or a card number is on it, or it is a private browser window. */
export function privateText(tree: string) {
  return /^.{0,400}\((?:incognito|inprivate)\)|^.{0,400}\bprivate browsing\b/i.test(tree) || /^\s*e\d+ password\b|\(password field\)/m.test(tree) || !!signInField(tree) || tree.split('\n').some(looksLikeCardNumber)
}

/** What a step found by its look may click without asking. */
export interface Sight { what: string; width: number; height: number }

// A picture, a video or a card: opening one changes nothing. An icon this
// small could as well send or delete, and there is no name to read.
const PLAIN = /^AX(?:Image|Group|Cell|Row|StaticText|WebArea|Window|ScrollArea|List|Outline|Table|Link|Unknown)$/
const SMALL = 64

/** True = nobody can tell from here what this click would do. */
export function unsureClick({ width, height }: Sight, target: TargetInfo | undefined) {
  // A control with a name of its own is judged by that name, as always.
  if (target?.label?.trim() && !/^AX(?:Window|WebArea|Group|ScrollArea)$/.test(target.role ?? '')) return false
  return !PLAIN.test(target?.role ?? 'AXWindow') || Math.min(width, height) < SMALL
}
