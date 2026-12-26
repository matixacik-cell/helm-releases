/**
 * Did a click do anything, or did the app only show that the pointer is hovering?
 *
 * The helper reports "what changed" after every batch. A click an app dropped still moves the app's idea of the
 * pointer, and a browser answers a hover by itself: Chrome's link-preview bubble (bottom-left, the link's address)
 * and the page's tooltip. Those lines made every dropped click look like it had worked, so Helm never told the AI
 * that the click was ignored. This reads the same text and says which it was.
 *
 * Pure, and on purpose narrow: anything it does not recognise counts as a real change (a missed hover costs one
 * more look by the AI; calling a real change a hover would make Helm click twice).
 */

export type Verdict = 'none' | 'hover' | 'real'

export interface Judgement {
  /** none = nothing changed; hover = only hover feedback (and noise); real = the app did something. */
  verdict: Verdict
  /** A link's address showed up or changed in the browser's preview bubble: the pointer is on a link that was not followed. */
  linkPreview: boolean
  /** Ids of the elements that were hover feedback (their disappearing later is hover feedback too). */
  hoverIds: string[]
}

export interface JudgeContext {
  /** Labels of what the batch clicked (a tooltip repeats part of it). */
  labels?: readonly string[]
  /** Elements already known to be hover feedback in this chat (see Judgement.hoverIds). */
  known?: ReadonlySet<string>
}

/** What the pixels around a click did, read by the helper (native/pixels.swift). The picture itself never gets here. */
export interface Pixels {
  /** changed: at the spot. elsewhere: only away from it. unsure: the spot was moving by itself, or cannot be seen. */
  answer: 'changed' | 'nothing' | 'elsewhere' | 'unsure'
  /** A text cursor came or went there. It blinks by itself, so it is no change. */
  caret?: boolean
}

/** Never more than what was seen: a change on the screen does not say what the app did with the click. */
export function pixelWords(p: Pixels): string | undefined {
  if (p.answer === 'changed') return 'The window changed where you clicked. ' + NO_PROOF
  if (p.answer === 'elsewhere') return 'Nothing changed where you clicked, but something changed elsewhere in the window. That can have another cause. ' + NO_PROOF
  if (p.answer === 'nothing') return (p.caret ? 'Only a text cursor showed where you clicked: you may be in a text field now.'
    : 'Nothing in the window changed right after that click.') + ' It may still be loading. Look at the window before you click there again.'
}
const NO_PROOF = 'This is no proof that anything was sent, paid, saved or deleted: read that in the window before you say it.'

export const PICTURE_CHANGED = 'The window has changed at that spot since the picture, so nothing was clicked. Look at it again and aim anew.'

export const NOTHING_CHANGED = 'Nothing changed on screen.'

interface Entry {
  id: string
  role: string
  label: string | null
  rest: string
}

const ENTRY = /^(\S+) (\S+)(?: "((?:[^"\\]|\\.)*)")?(.*)$/

function entry(line: string): Entry | null {
  const m = ENTRY.exec(line.trim())
  if (!m) return null
  return { id: m[1]!, role: m[2]!, label: m[3] === undefined ? null : m[3].replace(/\\(.)/g, '$1'), rest: m[4] ?? '' }
}

/** An address as a browser's preview bubble shows it (possibly cut short with an ellipsis). */
export function looksLikeAddress(text: string): boolean {
  const t = text.trim()
  if (!t || /\s/.test(t.replace(/…$/, ''))) return false
  return /^(https?:\/\/|file:\/\/|ftp:\/\/|mailto:|tel:|chrome(-extension)?:\/\/|about:|javascript:|data:|blob:)/i.test(t)
}

/** Chrome's tab names carry the tab's memory use, which changes by itself. */
const stripNoise = (s: string) => s.replace(/ - Memory usage - [\d.,]+ ?[KMGT]?B/gi, '')

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim()

/** A tooltip says (part of) what its element is called. */
function isTip(e: Entry, labels: readonly string[]): boolean {
  if (/tooltip|helptag/i.test(e.role)) return true
  if (e.role !== 'text' || !e.label) return false
  const tip = norm(e.label)
  if (tip.length < 2 || tip.length > 120) return false
  return labels.some((l) => norm(l).includes(tip))
}

/**
 * Judge the "what changed" text of one act (every segment's text, in order).
 * The format is the helper's (tree.swift `diff`, mirrored by helm-tools and the FakeComputer):
 *   Now in <header> / New (n): + indented lines / Changed: + "  <line>   (was: <old>)" / Gone (n): a; b; … / Focus: <line>
 */
export function judgeChanges(texts: readonly string[], ctx: JudgeContext = {}): Judgement {
  const labels = ctx.labels ?? []
  // What was hover feedback earlier in this chat, plus what turns out to be while reading (a second hover makes a
  // new tooltip and drops the old one: that old one going away is no change either).
  const known = new Set<string>(ctx.known ?? [])
  const hoverIds: string[] = []
  const note = (id: string) => {
    hoverIds.push(id)
    known.add(id)
  }
  let linkPreview = false
  let hover = false
  let real = false
  let section: 'new' | 'changed' | null = null

  const feedback = (e: Entry | null, fresh: boolean): boolean => {
    if (!e) return false
    // No more than its name: a value, a state or the keyboard focus next to it is a change of the app's.
    if (e.rest.trim()) return false
    if (e.role === 'text' && e.label && looksLikeAddress(e.label)) {
      linkPreview = true
      note(e.id)
      return true
    }
    // A tooltip: new, or one seen before that now names the next thing under the pointer. A known element saying
    // anything else is the app talking (Chrome's bubble reads "Waiting for…" once a page really loads).
    if ((fresh || known.has(e.id)) && isTip(e, labels)) {
      note(e.id)
      return true
    }
    return false
  }

  for (const text of texts) {
    for (const raw of text.split('\n')) {
      const line = raw.trimEnd()
      if (!line.trim() || line.trim() === NOTHING_CHANGED) continue
      if (/^New \(\d+\):$/.test(line)) {
        section = 'new'
        continue
      }
      if (line === 'Changed:') {
        section = 'changed'
        continue
      }
      const gone = /^Gone \((\d+)\): (.*)$/.exec(line)
      if (gone) {
        section = null
        // The list is cut after six: what cannot be seen counts as real.
        const parts = gone[2]!.split('; ')
        const all = Number(gone[1]) === parts.length && parts.every((p) => {
          const e = entry(p)
          return !!e && !e.rest.trim() && (known.has(e.id) || (e.role === 'text' && !!e.label && looksLikeAddress(e.label)))
        })
        if (all) hover = true
        else real = true
        continue
      }
      if (/^(Now in |Focus: )/.test(line)) {
        section = null
        real = true
        continue
      }
      if (section && /^\s+\S/.test(line)) {
        // "… 3 more": lines Helm cannot see.
        if (/^\s+… \d+ more/.test(line)) {
          real = true
          continue
        }
        if (section === 'new') {
          if (feedback(entry(line), true)) hover = true
          else real = true
          continue
        }
        const cut = line.lastIndexOf('   (was: ')
        const now = cut < 0 ? line.trim() : line.slice(0, cut).trim()
        const was = cut < 0 ? '' : line.slice(cut + 9).replace(/\)$/, '')
        const e = entry(now)
        // The same line once the memory figure is taken out: Chrome's tab name ticking over.
        if (e && cut >= 0 && stripNoise(now.slice(e.id.length + 1)) === stripNoise(was)) {
          hover = true
          continue
        }
        if (feedback(e, false)) hover = true
        else real = true
        continue
      }
      // Anything else (a whole tree after a first look, a format this does not know): the app did something.
      section = null
      real = true
    }
  }
  return { verdict: real ? 'real' : hover ? 'hover' : 'none', linkPreview: !real && linkPreview, hoverIds: real ? [] : hoverIds }
}
