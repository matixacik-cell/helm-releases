/**
 * Find in chat, on screen: finds the hits in what is drawn and paints them with
 * CSS Custom Highlights (`::highlight(helm-find)` in styles.css), so no message
 * is re-rendered or wrapped in extra elements. Only `[data-find-text]` parts of
 * a chat are looked at; `[data-find-skip]` inside them (a code block's header) is not.
 */
import { foldCase } from './find-in-chat'

const BLOCK = 'p,li,h1,h2,h3,h4,h5,h6,pre,td,th,blockquote,div'

/** Hits of `needle` (already case-folded) in one findable element. A hit never crosses two blocks. */
function hitsIn(host: Element, needle: string, out: Range[]): void {
  const walk = document.createTreeWalker(host, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement?.closest('[data-find-skip]') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
  })
  const nodes: Text[] = []
  const starts: number[] = []
  let text = ''
  let block: Element | null = null
  for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null) {
    const b = n.parentElement?.closest(BLOCK) ?? null
    if (b !== block && text) text += '\u0000'
    block = b
    nodes.push(n)
    starts.push(text.length)
    text += n.data
  }
  if (!text) return
  const lower = foldCase(text)
  const locate = (pos: number, from: number): number => {
    let i = from
    while (i + 1 < nodes.length && (starts[i + 1] as number) <= pos) i++
    return i
  }
  let i = 0
  for (let at = lower.indexOf(needle); at >= 0; at = lower.indexOf(needle, at + needle.length)) {
    i = locate(at, i)
    const j = locate(at + needle.length - 1, i)
    const r = document.createRange()
    r.setStart(nodes[i] as Text, at - (starts[i] as number))
    r.setEnd(nodes[j] as Text, at + needle.length - (starts[j] as number))
    out.push(r)
  }
}

/** Every hit under `root`, in reading order. */
export function rangesIn(root: Element, needle: string): Range[] {
  const out: Range[] = []
  if (!needle) return out
  if (root.matches('[data-find-text]')) hitsIn(root, needle, out)
  for (const host of root.querySelectorAll('[data-find-text]')) hitsIn(host, needle, out)
  return out
}

/** One entry per chat pane: split view can have two bars open. */
const painted = new Map<string, { all: Range[]; now: Range | null }>()

function flush(): void {
  if (typeof CSS === 'undefined' || !('highlights' in CSS) || typeof Highlight === 'undefined') return
  const all = new Highlight()
  const now = new Highlight()
  now.priority = 1
  for (const p of painted.values()) {
    for (const r of p.all) all.add(r)
    if (p.now) now.add(p.now)
  }
  CSS.highlights.set('helm-find', all)
  CSS.highlights.set('helm-find-now', now)
}

export function paintFind(owner: string, all: Range[], now: Range | null): void {
  painted.set(owner, { all, now })
  flush()
}

export function clearFind(owner: string): void {
  if (painted.delete(owner)) flush()
}
