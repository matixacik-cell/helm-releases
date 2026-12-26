import { looksLikeCardNumber } from '../safety'

// What the caller has in front of the user while a call is open: text only, read by
// the helper on this Mac. It stays in memory and leaves with the user's own request.

/** The window in front, as the request carries it. */
export interface FrontWindow {
  app: string
  /** These are for Helm's own checks. No model gets them. */
  pid?: number
  /** It asks for a password or a code. */
  signIn?: true
  /** The window as the helper listed it, to see that a row is still the same one. */
  tree?: string
  focused?: string
  title?: string
  /** The page's address, in a browser. */
  address?: string
  text?: string
  /** `text` with a row for every picture in its place, for when something can see. */
  pictured?: string
  /** There is more in the window than `text`. */
  cut?: true
  /** A password or a saved detail is on it. Nothing of it was kept. */
  private?: true
}

/** What a model may read of it. */
export function shownFront({ pid: _pid, signIn: _signIn, tree: _tree, focused: _focused, pictured, ...front }: FrontWindow, eyes = false): FrontWindow {
  return eyes && pictured ? { ...front, text: pictured } : front
}

/** The same without IDs, for a request that cannot use them. */
export const plainFront = (text?: string) => text?.replace(/^e\d+ (?:text: )?(?=\S)/gm, '')

/** Characters of window text in one request. */
export const FRONT_TEXT = 3000
/** Kept free of it for buttons, links and fields, so a long article never hides them. */
const USABLE = 1200
/** The most one paragraph takes. */
const PARAGRAPH = 1500
/** A view older than this is never sent. */
const FRESH = 3000
const CALM = 3000
const MOST = 15_000

const named = /^(?:link|button|tab|radio|radiobutton|checkbox|switch|toggle|menuitem|menubutton|popup|popupbutton|row)$/i
const field = /^(?:textfield|textarea|combobox|searchfield)$/i
// The helper cuts labels at 80 characters and values at 120, with an ellipsis
// that could as well be the window's own.
const marked = (text: string, most: number) => text.length >= most && text.endsWith('…') ? text.slice(0, -1).trimEnd() + ' [cut]' : text

/** The next quoted text in a row of the helper's list. */
function quoted(row: string, from = 0) {
  const match = /"((?:[^"\\]|\\.)*)"/.exec(row.slice(from))
  if (!match) return
  try { return { text: JSON.parse('"' + match[1]!.replace(/[\x00-\x1f]/g, ' ') + '"') as string, end: from + match.index + match[0].length } } catch { return }
}

// Not a button, but a mail, a message or a file in a list often comes as bare
// text. It can be opened too. Long text is something to read.
const entry = /^(?:text|statictext)$/i
const bare = /^e\d+ text: /

const atWord = (text: string, room: number) => {
  const part = text.slice(0, Math.max(0, room - ' [cut]'.length))
  const end = part.search(/\s+\S*$/)
  return end > 0 ? part.slice(0, end) + ' [cut]' : ''
}

/** One window's accessibility text as lines to read. What can be used keeps its ID.
 *  `whole` has the full words of texts the list cuts short, by ID, masked already. */
export function frontWindow(app: string, title: string, tree: string, mask: (text: string) => string, whole?: ReadonlyMap<string, string>, pictures = false): FrontWindow {
  const page: string[] = [], rest: string[] = []
  // The helper uses canvas for both large images and a whole drawing or player.
  // A lone canvas does not identify a particular picture or control inside it.
  const attachments = pictures && (tree.match(/^\s*e\d+ canvas\b/gm)?.length ?? 0) > 1
  let depth = -1
  let address: string | undefined
  let cut = /\n… more not shown \(/.test(tree)
  for (const row of tree.split('\n').slice(1)) {
    const head = /^(\s*)(e\d+) (\S+)/.exec(row)
    if (!head) continue
    if (head[3] === 'password' || row.includes('(password field)')) return { app, private: true, signIn: true }
    const indent = head[1]!.length
    if (indent <= depth) depth = -1
    const label = row.startsWith(' "', head[0].length) ? quoted(row, head[0].length) : undefined
    if (/^web(?:area)?$/i.test(head[3]!) && depth < 0) {
      depth = indent
      const url = row.indexOf(' url "', label?.end ?? head[0].length)
      address ??= url >= 0 ? quoted(row, url + 4)?.text : undefined
    }
    const at = row.indexOf(' = "', label?.end ?? head[0].length)
    const value = at >= 0 ? marked(quoted(row, at)?.text ?? '', 120) : ''
    const words = marked(label?.text ?? '', 80)
    const state = label && /^ (on|off)(?:\s|$)/.exec(row.slice(label.end))?.[1]
    const usable = named.test(head[3]!) || field.test(head[3]!) && !/^textarea$/i.test(head[3]!)
    const full = usable ? undefined : whole?.get(head[2]!)
    const picture = !words && (pictures && head[3] === 'image' || attachments && head[3] === 'canvas')
    const line = (picture ? head[2] + ' picture' : named.test(head[3]!) && words ? head[2] + ' ' + head[3]!.toLowerCase() + ': ' + words + (state ? ' (' + state + ')' : '')
      : field.test(head[3]!) && (words || value) ? head[2] + ' field ' + words + ': ' + (full ?? (value || 'empty'))
      : full ?? (entry.test(head[3]!) && words && !value && !words.endsWith('[cut]') ? head[2] + ' text: ' : '') + [words, value].filter(Boolean).join(': ')).replace(/\s+/g, ' ').trim()
    const lines = depth >= 0 ? page : rest
    if (line && line.replace(bare, '') !== lines.at(-1)?.replace(bare, '') && !looksLikeCardNumber(line)) lines.push(line)
  }
  // In a browser the page is what the user looks at, not the buttons around it.
  const all = (page.length ? page : rest).map(mask)
  const usable = (line: string) => /^e\d+ (?!text: )/.test(line) && line.length < 400
  // Words to read share what the things to use leave over.
  let room = FRONT_TEXT, words = FRONT_TEXT - Math.min(USABLE, all.reduce((sum, line) => sum + (usable(line) ? line.length + 1 : 0), 0))
  const kept: string[] = []
  for (const line of all) {
    const use = usable(line)
    const left = (use ? room : Math.min(room, words, PARAGRAPH)) - 1
    const part = line.length <= left ? line : !use && left >= 80 ? atWord(line, left) : ''
    if (part !== line) cut = true
    if (!part) {
      // Nothing after a gap, or "the second link" would be another one.
      if (use) room = 0
      else words = 0
      continue
    }
    kept.push(part)
    room -= part.length + 1
    if (!use) words -= part.length + 1
  }
  const text = kept.join('\n')
  return { app, ...title && { title: mask(title).slice(0, 120) }, ...address && { address: mask(address.split(/[?#]/, 1)[0]!).slice(0, 200) },
    ...text && { text }, ...cut && { cut },
    ...!pictures && /^\s*e\d+ (?:canvas|image)\b/m.test(tree) && { pictured: frontWindow(app, title, tree, mask, whole, true).text } }
}

/** Keeps the window in front at hand during a call. A look starts with the user's
 *  first word. In between it looks by itself, seldom while nothing changes. */
export class FrontView {
  private view?: FrontWindow
  private at = -Infinity
  private gap = CALM
  private timer?: NodeJS.Timeout
  private reading?: Promise<void>
  private closed = false

  /** `read` gives undefined when there is nothing it may look at. */
  constructor(private readonly read: () => Promise<FrontWindow | undefined>, private readonly free: () => boolean) {}

  /** At most as old as the request can bear, else nothing. */
  get current() { return Date.now() - this.at <= FRESH ? this.view : undefined }

  look(age = 0): Promise<void> {
    if (this.closed || !this.free() || Date.now() - this.at < age) {
      this.next()
      return Promise.resolve()
    }
    return this.reading ??= this.take().finally(() => {
      this.reading = undefined
      this.next()
    })
  }

  private async take() {
    const start = Date.now()
    const view = await this.read().catch(() => undefined)
    if (this.closed) return
    const same = JSON.stringify(view) === JSON.stringify(this.view)
    this.view = view
    this.at = start
    // At most a fiftieth of the time goes into looking, however slow the app.
    this.gap = Math.max(same ? Math.min(this.gap * 2, MOST) : CALM, (Date.now() - start) * 50)
  }

  private next() {
    clearTimeout(this.timer)
    if (this.closed || this.reading) return
    this.timer = setTimeout(() => void this.look(), this.gap)
    this.timer.unref?.()
  }

  /** Something Helm did itself: the window is not what it was. */
  forget() {
    this.view = undefined
    this.at = -Infinity
  }

  close() {
    this.closed = true
    this.forget()
    clearTimeout(this.timer)
  }
}
