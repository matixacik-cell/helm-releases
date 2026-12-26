/**
 * Opening a web page in one step. The helper answers about 150 ms after Return, while the old page is still there, so
 * the chat's model added fixed waits (5 to 10 s) and read the page in another round trip (4 to 5 s each). Helm now
 * watches the page itself and answers with its text once it is there.
 */
import type { ComputerAction } from '@shared/computer'
import { NOTHING_CHANGED } from './click-check'
import { loadingOnly, usable } from './live/view'

const LOOK_MS = 150
/** The text of a new page has to stay the same this long. */
const QUIET_MS = 600
/** Nothing new by then: the address did not lead anywhere, or a slow site. */
const SAME_MS = 2500
const LIMIT_MS = 4000
/** A browser that shows no page text at all. */
const NO_TEXT_MS = 1500

const addressBar = /^(?:cmd|command|ctrl|control)\+[lt]$/i
const enter = /^(?:return|enter)$/i

/** An address, not words: "youtube.com", "https://…", "localhost:5173". In a browser with Return after it, it opens a page. */
const address = /^(?:[a-z][a-z\d+.-]*:\/\/\S+|localhost(?::\d+)?(?:\/\S*)?|(?:[\w-]+\.)+[a-z]{2,}(?::\d+)?(?:[/?#]\S*)?)$/i

const isWait = (a: ComputerAction | undefined): boolean => a?.do === 'wait'

/**
 * A batch that ends by opening a page: words after ⌘L or ⌘T, or an address however its field was reached (a click, a tab
 * opened one call earlier), then Return. Waits in between do not matter. `steps` leaves out waits after it, `asked` is their length.
 */
export function opensPage(actions: ComputerAction[]): { steps: number; asked: number } | null {
  const back = (k: number) => { while (isWait(actions[k])) k--; return k }
  const end = back(actions.length - 1) + 1
  const asked = actions.slice(end).reduce((n, a) => n + (a.ms ?? 300), 0)
  const last = actions[end - 1]
  const typed = last?.do === 'key' && enter.test(last.keys ?? '') ? back(end - 2) : end - 1
  const text = actions[typed]
  const words = text?.do === 'type' ? text.text?.trim() : ''
  if (!words || (typed === end - 1 && !/[\r\n]$/.test(text!.text!))) return null
  const bar = actions[back(typed - 1)]
  return address.test(words) || (bar?.do === 'key' && addressBar.test(bar.keys ?? '')) ? { steps: end, asked } : null
}

/** The fixed wait that starts at step `i`: how many steps it takes up and how long it is. */
export function waitAt(actions: ComputerAction[], i: number): { steps: number; asked: number } {
  let steps = 0
  let asked = 0
  for (; isWait(actions[i + steps]); steps++) asked += Math.min(10_000, actions[i + steps]!.ms ?? 300)
  return { steps, asked }
}

/** Watching a window has to pay: looking at it until it is quiet takes about this long by itself. */
export const WORTH_WATCHING_MS = 700

/** Does step `i` open an address? Then the wait after it is for that page. */
export const opensAt = (actions: ComputerAction[], i: number): boolean => !!opensPage(actions.slice(0, i + 1))

/**
 * What the step after a fixed wait needs from a browser's window, as a test of one read of it. "Open Chrome, wait, cmd+l,
 * wait, type": both waits ran on (1.4 s and 1.2 s on the user's Mac, 23.12.2026) while the address field was long there.
 * Only for these pairs, where the answer is certain: a page that was opened, a click or a command keep their whole wait.
 */
export function enoughFor(prev: ComputerAction, next: ComputerAction | undefined, before: string | undefined): ((tree: string) => boolean) | undefined {
  const bar = (a: ComputerAction | undefined) => a?.do === 'key' && (a.repeat ?? 1) === 1 && addressBar.test(a.keys ?? '')
  /** Everything above the page itself. */
  const frame = (tree: string) => {
    const rows = tree.split('\n'), web = rows.findIndex(r => /^\s*e\d+ web\b/.test(r))
    return web < 0 ? rows : rows.slice(0, web)
  }
  if (prev.do === 'open_app' || prev.do === 'focus_app')
    return bar(next) ? tree => frame(tree).some(r => /^\s*e\d+ (?:textfield|combobox)\b/.test(r)) : undefined
  if (!bar(prev) || !next || next.id || !(next.do === 'type' || bar(next))) return
  // A new tab is there once the window shows another page. The address field can have had the keyboard before.
  const name = (tree: string) => tree.split('\n', 1)[0]!.replace(/ · focused e\d+$/, '') + /^\s*e\d+ web\b/m.exec(tree)?.[0]
  const newTab = /t$/i.test(prev.keys ?? '')
  return tree => {
    const focused = / · focused (e\d+)$/.exec(tree.split('\n', 1)[0]!)?.[1]
    return !!focused && (!newTab || before !== undefined && name(before) !== name(tree)) &&
      frame(tree).some(r => /^\s*(e\d+) (?:textfield|combobox)\b/.exec(r)?.[1] === focused)
  }
}

/** Any other window, for the watch below: its name and everything in it. */
export const windowOf = (tree: string): { name: string; lines: string } => {
  const [name = '', ...rows] = tree.split('\n')
  return { name, lines: rows.map(r => r.replace(/^(\s*)e\d+ /, '$1').replace(/ focused\b/, '')).join('\n') }
}

const ROW = /^\s*(e\d+) (.*)$/

/**
 * What is new in a window between two reads of it, in the helper's own words (native/tree.swift `diff`), so click-check.ts
 * judges it the same way. The helper compares with the last read of the app, and watching the window is reading it.
 */
export function changesBetween(before: string | undefined, after: string): string {
  if (before === after) return NOTHING_CHANGED
  const read = (text: string) => {
    const lines = text.split('\n')
    const rows = new Map(lines.flatMap(l => { const m = ROW.exec(l); return m ? [[m[1]!, l] as const] : [] }))
    const [head = '', focused] = lines[0]!.split(' · focused ')
    return { head, focused, rows, cut: lines.some(l => l.startsWith('… more not shown')) }
  }
  const to = read(after)
  const from = before === undefined ? undefined : read(before)
  if (!to.rows.size) return to.head
  if (!from?.rows.size) return after
  const line = (id: string, l: string) => id + ' ' + ROW.exec(l)![2]
  const list = (rows: string[], most: number, more: string) => [...rows.slice(0, most), ...(rows.length > most ? [`  … ${rows.length - most} more${more}`] : [])]
  const added = [...to.rows].filter(([id]) => !from.rows.has(id)).map(([, l]) => l)
  const changed = [...to.rows].filter(([id, l]) => from.rows.has(id) && line(id, from.rows.get(id)!) !== line(id, l))
  const gone = [...from.rows].filter(([id]) => !to.rows.has(id)).map(([id, l]) => line(id, l))
  const least = Math.min(...added.map(l => l.search(/\S/)))
  const out = [
    ...(from.head === to.head ? [] : ['Now in ' + to.head]),
    ...(to.cut && gone.length ? ['Partial view. Read the tree again.'] : []),
    ...(added.length ? [`New (${added.length}):`, ...list(added.map(l => '  ' + l.slice(least)), 25, ' (read the tree to see all)')] : []),
    ...(changed.length ? ['Changed:', ...list(changed.map(([id, l]) => `  ${line(id, l)}   (was: ${ROW.exec(from.rows.get(id)!)![2]})`), 10, '')] : []),
    ...(gone.length && !to.cut ? [`Gone (${gone.length}): ${gone.slice(0, 6).join('; ')}${gone.length > 6 ? '; …' : ''}`] : []),
    ...(to.focused && to.focused !== from.focused && to.rows.has(to.focused) ? ['Focus: ' + line(to.focused, to.rows.get(to.focused)!)] : [])
  ]
  return out.length ? out.join('\n') : NOTHING_CHANGED
}

/** The page in a browser's tree: which one it is (window title, page title, address) and its lines without ids. */
export function pageOf(tree: string): { name: string; lines: string } | null {
  const rows = tree.split('\n')
  const from = rows.findIndex(r => /^\s*e\d+ web\b/.test(r))
  if (from < 0) return null
  const depth = rows[from]!.search(/\S/)
  let to = from + 1
  while (to < rows.length && rows[to]!.search(/\S/) > depth) to++
  const bare = (r: string) => r.replace(/^(\s*)e\d+ /, '$1').replace(/ focused\b/, '')
  return { name: rows[0]!.replace(/ · focused e\d+$/, '') + '\n' + bare(rows[from]!), lines: rows.slice(from + 1, to).map(bare).join('\n') }
}

/**
 * Wait for the page after Return. `before`: the tree before the batch. A fixed wait the model asked for is the least
 * time given to a page that does not come, never a minimum for one that does. `most`: the wait stands between two steps
 * that open no address, so it never gets longer than it was. `look` = pageOf, or windowOf for an app that is no browser.
 * `enough`: this read already has all the next step needs. `there`: called once, when the new page first has something to read.
 */
export async function pageReady(before: string | undefined, asked: number, read: () => Promise<string>, sleep: (ms: number) => Promise<unknown>,
  now = () => performance.now(), { most = Infinity, look = pageOf as (tree: string) => { name: string; lines: string } | null, enough = undefined as ((tree: string) => boolean) | undefined, there = undefined as (() => void) | undefined } = {}): Promise<'ready' | 'same' | 'loading' | 'no-text'> {
  const old = before === undefined ? null : look(before)
  const start = now()
  // Clocks and counters on a page must not keep it "loading".
  const shape = (s: string) => s.replace(/\d+/g, '#')
  let last: string | undefined
  let since = start
  let seen = false
  for (;;) {
    const tree = await read()
    if (enough?.(tree)) return 'ready'
    const page = look(tree)
    const at = now()
    const spent = at - start
    if (page) {
      seen = true
      const looks = page.name + shape(page.lines)
      if (looks !== last) { last = looks; since = at }
      // New text under the same title can be the old page still moving.
      const fresh = old?.name !== page.name
      // `usable` and `loadingOnly` read helper lines, which start with an id.
      const rows = page.lines.replace(/^(\s*)(?=\S)/gm, '$1e1 ')
      const text = usable(rows) && !loadingOnly(rows)
      if (fresh && text) { there?.(); there = undefined }
      if (at - since >= QUIET_MS && text && (fresh || (spent >= SAME_MS && shape(old!.lines) !== shape(page.lines)))) return 'ready'
      if (!fresh && spent >= Math.max(asked, SAME_MS) && shape(old!.lines) === shape(page.lines)) return 'same'
    } else if (!seen && spent >= Math.max(asked, NO_TEXT_MS)) return 'no-text'
    if (spent >= Math.min(most, Math.max(asked, LIMIT_MS))) return seen ? 'loading' : 'no-text'
    await sleep(Math.min(LOOK_MS, most - spent))
  }
}

export const PAGE_SAYS = {
  ready: 'The page has loaded. Its text:',
  same: 'The page did not change. Its text:',
  loading: 'The page is still loading. Its text so far:'
}
