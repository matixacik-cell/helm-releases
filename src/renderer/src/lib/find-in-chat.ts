/**
 * Find in chat (⌘F): the search index over a chat's WHOLE timeline, including
 * the older part that is not drawn yet (lib/chat-window.ts). Pure, no DOM.
 *
 * What is searched: message text and code blocks (as the reader sees them, so
 * `**bold**` is found as "bold"), plan text, errors, quiet marker lines and the
 * titles of tool steps. Each item's text is worked out once and kept by item
 * object (timeline items are replaced, never changed), so typing in a 2,000
 * message chat only scans strings.
 */
import { codeRowTitle } from '@shared/step-code'
import { liveTitle } from '@shared/step-titles'
import { skillOfStep, skillRowTitle } from './skill-names'
import type { TimelineItem } from '../types'

export interface FindSegment {
  /** Set when this text is a tool step's title. */
  stepId?: string
  lower: string
}

export interface FindMatch {
  /** Index into chat.timeline. */
  item: number
  itemId: string
  /** The how-many-th hit inside its item (or inside its step, for a tool step). */
  ordinal: number
  stepId?: string
}

/** Lower case that never changes a string's length, so hit positions stay true. */
export function foldCase(s: string): string {
  const lower = s.toLowerCase()
  if (lower.length === s.length) return lower
  let out = ''
  for (let i = 0; i < s.length; i++) {
    const c = s[i] as string
    const l = c.toLowerCase()
    out += l.length === 1 ? l : c
  }
  return out
}

const LINE_PREFIX = /^\s{0,3}(?:#{1,6}\s+|(?:>\s?)+|(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?)/
const NEEDS_WORK = /[*_`~[\]!#>|\\<]|^\s{0,3}(?:[-+]|\d)/
const RULE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/
const TABLE_RULE = /^\s*\|?\s*:?-{1,}:?\s*(?:\|\s*:?-{1,}:?\s*)*\|?\s*$/

/** Stands in for a code span while the line's emphasis is removed (a private-use character). */
const SHIELD = '\uE000'
const SHIELD_RE = /\uE000/g

/** Emphasis, links and escapes in text with no code spans in it. */
function plainInline(s: string): string {
  return s
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<((?:https?:|mailto:)[^>\s]+)>/g, '$1')
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '$2')
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '$1')
    .replace(/(^|[^\w*])\*(?=\S)([^*]*?\S)\*(?![\w*])/g, '$1$2')
    .replace(/(^|[^\w_])_(?=\S)([^_]*?\S)_(?![\w_])/g, '$1$2')
    .replace(/\\([!-/:-@[-`{-~])/g, '$1')
}

/** A line of markdown as it reads on screen; a table row gives one line per cell. */
function plainLine(raw: string): string[] {
  if (!NEEDS_WORK.test(raw)) return [raw]
  if (RULE.test(raw)) return []
  let line = raw
  if (line.includes('|') && TABLE_RULE.test(line) && line.includes('-')) return []
  for (let prev = ''; prev !== line; ) {
    prev = line
    line = line.replace(LINE_PREFIX, '')
  }
  line = line.replace(/\s+#+\s*$/, (m) => (/^\s{0,3}#/.test(raw) ? '' : m))
  // Code spans keep their text exactly: emphasis marks inside one are real characters.
  const spans: string[] = []
  const shielded = line.includes('`')
    ? line.replace(/(`+)([^`]*?)\1/g, (_m, _t: string, code: string) => {
        spans.push(code)
        return SHIELD
      })
    : line
  let n = 0
  const out = plainInline(shielded).replace(SHIELD_RE, () => spans[n++] ?? '')
  if (/^\s*\|/.test(line)) {
    return out
      .replace(/^\s*\|/, '')
      .replace(/\|\s*$/, '')
      .split('|')
      .map((c) => c.trim())
  }
  return [out]
}

/** Markdown to the words a reader sees: code blocks as they are, syntax marks gone. */
export function plainMarkdown(md: string): string {
  const out: string[] = []
  let fence: string | null = null
  for (const raw of md.split('\n')) {
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(raw)
    if (f) {
      const mark = (f[1] as string)[0] as string
      if (fence === null) {
        fence = mark
        continue
      }
      if (fence === mark) {
        fence = null
        continue
      }
    }
    if (fence !== null) out.push(raw)
    else out.push(...plainLine(raw))
  }
  return out.join('\n')
}

const seg = (text: string, stepId?: string): FindSegment => ({ lower: foldCase(text), ...(stepId !== undefined ? { stepId } : {}) })

function buildSegments(item: TimelineItem): FindSegment[] {
  switch (item.kind) {
    case 'user':
      return [...(item.quotes ?? []).map((q) => seg(q)), seg(item.text)]
    case 'text':
    case 'plan':
      return [seg(plainMarkdown(item.text))]
    case 'error':
      return [seg(item.message)]
    case 'marker':
      return [seg(item.label)]
    case 'tools':
      // What the row really reads (a code card's own words, a running step in the present); the code itself is not searched.
      return item.steps.map((s) => {
        const skill = skillOfStep(s)
        const running = s.status === 'running'
        return seg(skill ? skillRowTitle(skill, running) : s.code ? codeRowTitle(s.kind, s.code, running) : running ? liveTitle(s.title) : s.title, s.id)
      })
    default:
      return []
  }
}

const segments = new WeakMap<TimelineItem, FindSegment[]>()

/** The searchable text of one item, worked out once per item object. */
export function itemSegments(item: TimelineItem): FindSegment[] {
  let s = segments.get(item)
  if (!s) {
    s = buildSegments(item)
    segments.set(item, s)
  }
  return s
}

/** Every hit in the chat, oldest first. Case-insensitive; hits never overlap. */
export function findMatches(timeline: readonly TimelineItem[], query: string): FindMatch[] {
  const needle = foldCase(query.trim())
  if (!needle) return []
  const out: FindMatch[] = []
  for (let i = 0; i < timeline.length; i++) {
    const item = timeline[i] as TimelineItem
    let ordinal = 0
    for (const s of itemSegments(item)) {
      if (s.stepId !== undefined) ordinal = 0
      for (let at = s.lower.indexOf(needle); at >= 0; at = s.lower.indexOf(needle, at + needle.length)) {
        out.push({ item: i, itemId: item.id, ordinal: ordinal++, ...(s.stepId !== undefined ? { stepId: s.stepId } : {}) })
      }
    }
  }
  return out
}

/** Does this text appear anywhere in the chat? (The Archive page's search.) */
export function timelineHas(timeline: readonly TimelineItem[], query: string): boolean {
  const needle = foldCase(query.trim())
  if (!needle) return true
  return timeline.some((item) => itemSegments(item).some((s) => s.lower.includes(needle)))
}

/**
 * Where a new search starts: the last hit at or above the place the user is reading
 * (Shift+Enter keeps going up, Enter comes back down). No hit above: the first one.
 */
export function nearestMatch(matches: readonly FindMatch[], anchorItem: number): number {
  if (matches.length === 0) return -1
  let found = 0
  for (let i = 0; i < matches.length; i++) {
    if ((matches[i] as FindMatch).item > anchorItem) break
    found = i
  }
  return found
}
