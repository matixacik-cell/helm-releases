import { looksLikeCardNumber } from '../safety'

// The helper cuts a label at 80 characters and a value at 120. For reading it
// also sends the words of the texts it cut, by ID (native/whole.swift). Saved
// details and card numbers are taken out of the full words first. Only then is
// anything cut, so half a number never gets through.

/** One text as the helper sends it: not masked yet. `before` and `after`: there is more of it. */
export interface RawText { id: string; text: string; before?: boolean; after?: boolean }
export type WholeTexts = ReadonlyMap<string, string>

/** Where the helper ended a text, a saved detail or a number may have been cut in half. */
const EDGE = 200
const HIDDEN = '[card number]'

/** Takes out every run of digits with a card number in it, also when other digits stand right beside it. */
export function hideCards(text: string) {
  return text.replace(/\d(?:[\s.\-\u2010-\u2015]{0,2}\d){12,}/g, run => {
    if (looksLikeCardNumber(run)) return HIDDEN
    const groups = run.match(/\d+/g)!
    for (let from = 0; from < groups.length; from++)
      for (let to = from + 1, digits = ''; to <= groups.length && digits.length < 19; to++) {
        digits = groups.slice(from, to).join('')
        if (looksLikeCardNumber(digits)) return HIDDEN
      }
    return run
  })
}

/** What a model may read, by ID. `mask` takes out what Helm filled in. */
export function wholeTexts(raw: readonly RawText[] | undefined, mask: (text: string) => string): WholeTexts {
  const out = new Map<string, string>()
  for (const { id, text, before, after } of raw ?? []) {
    // A field Helm filled is hidden as a whole, whatever stands in it now.
    const row = id + ' textarea ""'
    if (mask(row) !== row) continue
    let whole = hideCards(mask(mask(text).replace(/[^\S\n]+/g, ' ').replace(/ ?\n\s*/g, '\n')))
    if (before) whole = '[cut] ' + whole.slice(EDGE).replace(/^\S*\s+/, '')
    if (after) whole = whole.slice(0, -EDGE).replace(/\s+\S*$/, '') + ' [cut]'
    if (whole.trim()) out.set(id, whole.trim())
  }
  return out
}

const quoted = '"(?:[^"\\\\]|\\\\.)*"'
const label = new RegExp('^(\\s*e\\d+ (?:text|heading|group) )' + quoted)
const value = new RegExp('^(\\s*e\\d+ textarea (?:' + quoted + ' )?= )' + quoted)

/** The row of the helper's list with all of its words. */
export function wholeRow(row: string, texts: WholeTexts | undefined) {
  const text = texts?.size ? texts.get(/^\s*(e\d+) /.exec(row)?.[1] ?? '') : undefined
  if (!text) return row
  return row.replace(label.test(row) ? label : value, (_, start: string) => start + JSON.stringify(text))
}

/** One text in a chat's list, and all of them together: a long article is not sent with every look at its window. */
const MOST = 1000, ALL = 6000

/** The helper's list for a chat's own model: the texts it cut are there in full, up to a size. */
export function withWhole(tree: string, texts: WholeTexts | undefined) {
  if (!texts?.size) return tree
  let left = ALL
  const short = new Map([...texts].flatMap(([id, text]) => {
    const some = text.length > MOST ? text.slice(0, MOST).replace(/\s+\S*$/, '') + ' [cut]' : text
    left -= some.length
    return left < 0 ? [] : [[id, some] as const]
  }))
  return tree.split('\n').map(row => wholeRow(row, short)).join('\n')
}
