/**
 * Dictation stage 1: instant rules, run on every partial and on the final text (under a millisecond in
 * practice, no model). Filler out, self-corrections applied, spoken punctuation and lists laid out, capitals fixed.
 * Pure: unit-tested in dictation-text.test.ts. Each rule leaves text alone when unsure; the smart pass does the judgement calls.
 */

const FILLER = String.raw`(?:um+|uh+|erm+|er|ah+|hmm+|mhm+|ehm+|hm+)`

/** Words that are real when said twice. */
const DOUBLE_OK = new Set(['very', 'really', 'so', 'bye', 'no', 'yes', 'ha', 'that', 'had', 'hear'])

/** Filler sounds and accidental repeats (no "like", "you know", "I mean": those carry meaning too often). */
export function stripFiller(input: string): string {
  let t = input
  t = t.replace(new RegExp(String.raw`(?<![\p{L}\p{N}'])\s*${FILLER}\s*[,.]\s*(?=\p{L})`, 'giu'), ' ')
  t = t.replace(new RegExp(String.raw`(?<![\p{L}\p{N}'])\s*${FILLER}(?![\p{L}\p{N}'])`, 'giu'), ' ')
  for (const n of [4, 3, 2, 1]) {
    const pat = new RegExp(String.raw`(?<![\p{L}\p{N}'])((?:[\p{L}\p{N}']+\s+){${n - 1}}[\p{L}\p{N}']+)\s+\1(?![\p{L}\p{N}'])`, 'giu')
    let guard = 0
    t = t.replace(pat, (m: string, a: string) => (n === 1 && DOUBLE_OK.has(a.toLowerCase()) ? m : a))
    while (guard++ < 4 && pat.test(t)) t = t.replace(pat, (m: string, a: string) => (n === 1 && DOUBLE_OK.has(a.toLowerCase()) ? m : a))
  }
  return t
}

const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu
interface Tok { w: string; lo: string; start: number; end: number }

function tokens(t: string): Tok[] {
  const out: Tok[] = []
  for (const m of t.matchAll(WORD)) out.push({ w: m[0], lo: m[0].toLowerCase(), start: m.index, end: m.index + m[0].length })
  return out
}

const NUMBER_WORD = /^(?:\d+|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\w+teen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand)$/i
const isCap = (w: string): boolean => /^\p{Lu}/u.test(w)

/** Which words before a correction it replaces: anchor on a word it repeats, else the last word (or name or number). */
function correctedSpan(pre: Tok[], post: Tok[], source: string, sentenceStart: number): { from: number; sure: boolean } | null {
  if (!pre.length || !post.length) return null
  const inSentence = pre.filter((p) => p.start >= sentenceStart)
  if (!inSentence.length) return null
  const window = inSentence.slice(-6)
  for (let i = window.length - 1; i >= 0; i--) if (window[i]!.lo === post[0]!.lo) return { from: window[i]!.start, sure: true }
  const last = inSentence[inSentence.length - 1]!
  for (let k = 2; k <= 4 && k <= post.length && k <= inSentence.length; k++) {
    if (post[k - 1]!.lo === last.lo) return { from: inSentence[inSentence.length - k]!.start, sure: true }
  }
  let i = inSentence.length - 1
  if (NUMBER_WORD.test(last.w)) {
    while (i > 0 && inSentence.length - i < 4 && NUMBER_WORD.test(inSentence[i - 1]!.w)) i--
  } else if (isCap(last.w) && last.start > sentenceStart) {
    while (i > 0 && inSentence.length - i < 3 && isCap(inSentence[i - 1]!.w) && inSentence[i - 1]!.start > sentenceStart) i--
  }
  const sameKind = (NUMBER_WORD.test(last.w) && NUMBER_WORD.test(post[0]!.w)) || (isCap(last.w) && isCap(post[0]!.w))
  void source
  return { from: inSentence[i]!.start, sure: sameKind }
}

const SENTENCE_END = /[.!?…\n]/

function sentenceStartBefore(t: string, at: number): number {
  let i = at
  while (i > 0 && /[\s,.!?]/.test(t[i - 1]!)) i--
  for (let j = i - 1; j >= 0; j--) if (SENTENCE_END.test(t[j]!)) return j + 1
  return 0
}

const CORRECTION = /(?<![\p{L}\p{N}'])(scratch that|no wait|wait no|actually,? make (?:it|that)|no,? make (?:it|that)|or rather|I mean)(?![\p{L}\p{N}'])[,.]?\s*/iu

/** "at three no wait four" -> "at four"; "scratch that" removes the sentence before it. */
export function applyCorrections(input: string): string {
  let t = input
  for (let n = 0; n < 8; n++) {
    let found = false
    let from = 0
    while (from < t.length) {
      const rest = t.slice(from)
      const m = CORRECTION.exec(rest)
      if (!m) break
      const start = from + m.index
      const end = start + m[0].length
      const marker = m[1]!.toLowerCase()
      const before = t.slice(0, start)
      const beforeLo = before.toLowerCase().trimEnd()
      const after = t.slice(end)
      const skip = () => {
        from = end
      }
      if (marker === 'scratch that') {
        const s = sentenceStartBefore(t, start)
        t = (t.slice(0, s).trimEnd() + ' ' + after.replace(/^[,.\s]+/, '')).trimStart()
        found = true
        break
      }
      if (marker.startsWith('no wait') && /\b(?:is|was|be|there's|have|has|had|a|any|with|little)$/.test(beforeLo)) {
        skip()
        continue
      }
      if (marker === 'no wait' && /^(?:time|times|list|at\b)/i.test(after)) {
        skip()
        continue
      }
      if (marker === 'i mean' && (/\b(?:what|know what|that's what|if you know what|you|mean)$/.test(beforeLo) || !beforeLo.length || /[.!?,:\n]$/.test(beforeLo))) {
        skip()
        continue
      }
      const preText = before.replace(/[,\s]+$/, '')
      const pre = tokens(preText)
      const post = tokens(after).slice(0, 6)
      const sStart = sentenceStartBefore(t, preText.length)
      const span = correctedSpan(pre, post, t, sStart)
      if (!span || (marker === 'i mean' && !span.sure)) {
        skip()
        continue
      }
      t = (t.slice(0, span.from) + after.replace(/^[,.\s]+/, '')).replace(/[ \t]{2,}/g, ' ')
      found = true
      break
    }
    if (!found) break
  }
  return t
}

const ARTICLE_BEFORE = /(?:^|\s)(?:a|an|the|this|that|my|your|our|their|his|her|each|every|per|one|another|of|use|called|said|its|in)\s*$/i
const LINE_BREAKER_NEXT = /^\s*(?:of\b|items?\b|characters?\b|breaks?\b|up\b|out\b)/i

interface PunctRule { re: RegExp; to: string; breaks?: boolean; guarded?: boolean }
const PUNCT: PunctRule[] = [
  { re: /(?<![\p{L}\p{N}'])(?:new paragraph|nový odsek)(?![\p{L}\p{N}'])/iu, to: '\n\n', breaks: true },
  { re: /(?<![\p{L}\p{N}'])(?:new line|next line|nový riadok)(?![\p{L}\p{N}'])/iu, to: '\n', breaks: true },
  { re: /(?<![\p{L}\p{N}'])(?:question mark|otáznik)(?![\p{L}\p{N}'])/iu, to: '?', guarded: true },
  { re: /(?<![\p{L}\p{N}'])(?:exclamation (?:mark|point)|výkričník)(?![\p{L}\p{N}'])/iu, to: '!', guarded: true },
  { re: /(?<![\p{L}\p{N}'])(?:full stop|bodka)(?![\p{L}\p{N}'])/iu, to: '.', guarded: true },
  { re: /(?<![\p{L}\p{N}'])semicolon(?![\p{L}\p{N}'])/iu, to: ';', guarded: true },
  { re: /(?<![\p{L}\p{N}'])(?:colon|dvojbodka)(?![\p{L}\p{N}'])/iu, to: ':', guarded: true },
  { re: /(?<![\p{L}\p{N}'])(?:comma|čiarka)(?![\p{L}\p{N}'])/iu, to: ',', guarded: true }
]

/** "colon", "comma", "question mark", "new line", "new paragraph" said aloud. */
export function applySpokenPunctuation(input: string): string {
  let t = input
  for (const rule of PUNCT) {
    let from = 0
    for (let n = 0; n < 40; n++) {
      const m = rule.re.exec(t.slice(from))
      if (!m) break
      const at = from + m.index
      const before = t.slice(0, at)
      const after = t.slice(at + m[0].length)
      if ((ARTICLE_BEFORE.test(before) && (rule.guarded || rule.breaks)) || (rule.breaks && LINE_BREAKER_NEXT.test(after))) {
        from = at + m[0].length
        continue
      }
      const left = before.replace(/[\s,.;:]+$/, (s) => (s.includes('\n') ? s.replace(/[^\n]/g, '') : ''))
      const right = after.replace(/^[,.;:]?\s*/, '')
      const glue = rule.breaks || right === '' ? '' : ' '
      t = left + rule.to + glue + right
      from = left.length + rule.to.length + glue.length
    }
  }
  return t
}

/* ------------------------------------------------------------------- spoken lists */

const NOT_BEFORE = /(?:^|[\s(])(?:a|an|the|my|your|our|his|her|their|its|at|in|on|by|for|this|that|every|each|per|of|to|no|any|some)\s*$/i
/** "page three" is a page; "page third" is the end of one item and the start of the next. */
const NOT_BEFORE_CARDINAL = /(?:^|[\s(])(?:page|chapter|version|top|last|only|very|with|about|over|under|around)\s*$/i
const NOT_AFTER = /^\s*(?:time|times|place|class|half|hand|party|person|floor|thing|things|of\b|more|day|days|hour|hours|minute|minutes|second|seconds|week|weeks|year|years|month|months|hundred|thousand|million|percent|dollars?|euros?|gear|base|draft|date|aid|name|or|and)\b/i

const ORDINALS = [
  /(?<![\p{L}\p{N}'])(?:first(?:ly)?|1st|po prvé)(?![\p{L}\p{N}'])/iu,
  /(?<![\p{L}\p{N}'])(?:second(?:ly)?|2nd|po druhé)(?![\p{L}\p{N}'])/iu,
  /(?<![\p{L}\p{N}'])(?:third(?:ly)?|3rd|po tretie)(?![\p{L}\p{N}'])/iu,
  /(?<![\p{L}\p{N}'])(?:fourth(?:ly)?|4th|po štvrté)(?![\p{L}\p{N}'])/iu,
  /(?<![\p{L}\p{N}'])(?:fifth(?:ly)?|5th|po piate)(?![\p{L}\p{N}'])/iu,
  /(?<![\p{L}\p{N}'])(?:sixth(?:ly)?|6th)(?![\p{L}\p{N}'])/iu,
  /(?<![\p{L}\p{N}'])(?:seventh(?:ly)?|7th)(?![\p{L}\p{N}'])/iu
]
const CARDINALS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven'].map((w, i) => new RegExp(String.raw`(?<![\p{L}\p{N}'])(?:${w}|${i + 1})(?![\p{L}\p{N}'])`, 'iu'))
const NUMBERED = ['one', 'two', 'three', 'four', 'five', 'six', 'seven'].map((w, i) => new RegExp(String.raw`(?<![\p{L}\p{N}'])number (?:${w}|${i + 1})(?![\p{L}\p{N}'])`, 'iu'))
const BULLET = /(?<![\p{L}\p{N}'])(?:bullet(?: point)?|next point|odrážka)(?![\p{L}\p{N}'])/iu

interface Hit { start: number; end: number }

function seq(t: string, patterns: RegExp[], check: (h: Hit) => boolean): Hit[] {
  const hits: Hit[] = []
  let from = 0
  for (const p of patterns) {
    let found: Hit | null = null
    for (let n = 0; n < 12; n++) {
      const m = p.exec(t.slice(from))
      if (!m) break
      const h = { start: from + m.index, end: from + m.index + m[0].length }
      if (check(h)) { found = h; break }
      from = h.end
    }
    if (!found) break
    hits.push(found)
    from = found.end
  }
  return hits
}

function allBullets(t: string): Hit[] {
  const hits: Hit[] = []
  let from = 0
  for (let n = 0; n < 40; n++) {
    const m = BULLET.exec(t.slice(from))
    if (!m) break
    const h = { start: from + m.index, end: from + m.index + m[0].length }
    from = h.end
    if (!/(?:^|\s)(?:a|the|silver|this|that)\s*$/i.test(t.slice(0, h.start))) hits.push(h)
  }
  return hits
}

const cleanItem = (s: string): string => s.replace(/^[\s,.;:-]+/, '').replace(/^(?:and|then|also)\s+/i, '').replace(/[\s,;:.]+$/, '').trim()
const capFirst = (s: string): string => s.replace(/^\p{Ll}/u, (c) => c.toUpperCase())
const stripItemLead = (s: string): string => s.replace(/^of all\b[,]?\s*/i, '')

function layoutList(t: string, hits: Hit[], numbered: boolean, itemsFromBefore: boolean): string | null {
  let cursor = 0
  const leadIn = itemsFromBefore ? '' : cleanTail(t.slice(0, hits[0]!.start))
  if (itemsFromBefore) cursor = 0
  const items: string[] = []
  if (itemsFromBefore) items.push(cleanItem(t.slice(0, hits[0]!.start)))
  for (let i = 0; i < hits.length; i++) {
    const next = hits[i + 1]
    let raw: string
    if (next) raw = t.slice(hits[i]!.end, next.start)
    else {
      const tail = t.slice(hits[i]!.end)
      const stop = /[.!?](?=\s)/.exec(tail)
      raw = stop ? tail.slice(0, stop.index) : tail
      cursor = hits[i]!.end + (stop ? stop.index + 1 : tail.length)
    }
    const item = cleanItem(stripItemLead(raw))
    if (!item) return null
    items.push(item)
  }
  const outro = t.slice(cursor).trim()
  const body = items.map((it, i) => `${numbered ? `${i + 1}. ` : '- '}${capFirst(it)}`).join('\n')
  return `${leadIn ? `${capFirst(leadIn)}:\n\n` : ''}${body}${outro ? `\n\n${capFirst(outro)}` : ''}`
}

const cleanTail = (s: string): string => s.replace(/[\s,;:.]+$/, '').trim()

function listAt(t: string): string | null {
  const okOrdinal = (h: Hit) => !NOT_BEFORE.test(t.slice(0, h.start)) && !NOT_AFTER.test(t.slice(h.end))
  const ord = seq(t, ORDINALS, okOrdinal)
  if (ord.length >= 3) return layoutList(t, ord, true, false)
  const numbered = seq(t, NUMBERED, () => true)
  if (numbered.length >= 2) return layoutList(t, numbered, true, false)
  const okCardinal = (h: Hit) => {
    if (NOT_BEFORE.test(t.slice(0, h.start)) || NOT_BEFORE_CARDINAL.test(t.slice(0, h.start)) || NOT_AFTER.test(t.slice(h.end))) return false
    return tokens(t.slice(h.end).split(/[.!?,]/)[0] ?? '').length >= 2 || tokens(t.slice(h.end)).length >= 2
  }
  const card = seq(t, CARDINALS, okCardinal)
  if (card.length >= 3 && card.every((h, i) => tokens(t.slice(h.end, card[i + 1]?.start ?? t.length)).length >= 2)) return layoutList(t, card, true, false)
  const bullets = allBullets(t)
  if (bullets.length >= 2) {
    const first = t.slice(bullets[0]!.start, bullets[0]!.end).toLowerCase()
    return layoutList(t, bullets, false, first === 'next point' && tokens(t.slice(0, bullets[0]!.start)).length > 0)
  }
  return null
}

/** Spoken lists become real ones; anything unsure stays a sentence. */
export function applyLists(input: string): string {
  return listAt(input) ?? input
}

/** Sentence capitals and a lone "i". Never changes letters inside words. */
export function capitalise(input: string): string {
  let t = input.replace(/(?<![\p{L}\p{N}'])i(?![\p{L}\p{N}])/gu, 'I')
  t = t.replace(/(^|[.!?…]\s+|\n)(\p{Ll})/gu, (_m, a: string, b: string) => a + b.toUpperCase())
  t = t.replace(/^\s*(\p{Ll})/u, (m) => m.toUpperCase())
  return t
}

const tidySpaces = (s: string): string =>
  s
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([,.;:?!])/g, '$1')
    .replace(/([,;:])([^\s\d])/gu, (m, a: string, b: string) => (/\p{L}/u.test(b) ? `${a} ${b}` : m))
    .replace(/ *\n */g, '\n')

/** Stage 1 on the whole transcript so far. Keeps a final break the user said ("new line") so the user can carry on.
* */
/** The user's word list, whole words only ("helm" -> "Helm"; "overwhelming" is safe). Longer phrases first, so "first mate" is not cut by
* "first". */
export function applyWordFixes(input: string, fixes: readonly { heard: string; write: string }[]): string {
  const sorted = [...fixes].filter((f) => f.heard.trim() && f.write.trim()).sort((a, b) => b.heard.length - a.heard.length)
  if (!sorted.length) return input
  const map = new Map<string, string>()
  const parts: string[] = []
  for (const f of sorted) {
    const key = f.heard.trim().toLowerCase().replace(/\s+/g, ' ')
    if (map.has(key)) continue
    map.set(key, f.write.trim())
    parts.push(key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+'))
  }
  const re = new RegExp(String.raw`(?<![\p{L}\p{N}'’-])(?:${parts.join('|')})(?![\p{L}\p{N}'’-])`, 'giu')
  return input.replace(re, (m) => map.get(m.toLowerCase().replace(/\s+/g, ' ')) ?? m)
}

export function formatStage1(raw: string, fixes: readonly { heard: string; write: string }[] = []): string {
  if (!raw.trim()) return ''
  let t = raw.replace(/\s+/g, ' ').trim()
  t = stripFiller(t)
  t = applyWordFixes(t, fixes)
  t = applyCorrections(t)
  t = applySpokenPunctuation(t)
  t = tidySpaces(t).trim() + (/\n$/.test(t) ? '\n' : '')
  t = applyLists(t)
  return capitalise(tidySpaces(t).replace(/^[ \t]+/, ''))
}

/** Whole transcript so far, from the helper's finalized + volatile pieces. */
export function joinPieces(segments: string[], volatile = ''): string {
  return [...segments, volatile].map((s) => s.trim()).filter(Boolean).join(' ')
}

const SEND = /(?:^|[\s,.!?])(send it|send this|pošli to|odošli to)[.!?,]*\s*$/iu

/**
 * "send it" only counts at the very end of the whole utterance (the spoken-commands rule). `loneOnly` = dictation is still open:
 * then the phrase must be a stretch of speech on its own after a pause ("...and we should send it." never fires by accident).
 */
export function takeSendCommand(segments: string[], loneOnly = false): { segments: string[]; send: boolean } {
  if (!segments.length) return { segments, send: false }
  const last = segments[segments.length - 1]!
  const m = SEND.exec(last)
  if (!m) return { segments, send: false }
  const remaining = last.slice(0, m.index).replace(/[\s,.;:]+$/, '')
  if (loneOnly && remaining.trim()) return { segments, send: false }
  return { segments: [...segments.slice(0, -1), ...(remaining.trim() ? [remaining] : [])], send: true }
}
