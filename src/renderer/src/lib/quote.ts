/**
 * Select-and-ask: text the user highlights in a chat and
 * sends back as a quote. Pure helpers: clean a selection, trim a long one, and
 * write the "> quoted" block the brain receives in front of the user's message.
 */

/** A quote longer than this goes to the brain trimmed, with a note saying so. */
export const MAX_QUOTE = 4000

/** Chip text: one line, this many characters before the "...". */
export const CHIP_CHARS = 60

/** A selection as it should be quoted: no outer blank lines, no trailing spaces, at most one empty line in a row. */
export function cleanQuote(raw: string): string {
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/ /g, ' ')
    .split('\n')
    .map((l) => l.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\s*\n|\n\s*$/g, '')
    .trim()
}

/** Cut a quote to MAX_QUOTE characters (at a word or line end when one is close), with a note. */
export function trimQuote(text: string, max = MAX_QUOTE): string {
  if (text.length <= max) return text
  let cut = text.slice(0, max)
  const soft = Math.max(cut.lastIndexOf('\n'), cut.lastIndexOf(' '))
  if (soft > max * 0.9) cut = cut.slice(0, soft)
  const left = text.length - cut.length
  return `${cut.trimEnd()}\n[... ${left.toLocaleString('en-US')} more characters trimmed]`
}

/** One quote as a Markdown block quote: every line starts with "> ". */
export function quoteBlock(text: string): string {
  return text
    .split('\n')
    .map((l) => (l ? `> ${l}` : '>'))
    .join('\n')
}

/** What the brain receives: each quote as a "> " block, then the user's message. */
export function withQuotes(text: string, quotes: readonly string[] | undefined): string {
  if (!quotes?.length) return text
  const blocks = quotes.map((q) => quoteBlock(trimQuote(q)))
  return `${blocks.join('\n\n')}\n\n${text}`.trim()
}

/** The chip's one-line label: whitespace folded, clipped with "...". */
export function chipLabel(text: string, chars = CHIP_CHARS): string {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > chars ? `${one.slice(0, chars - 1).trimEnd()}...` : one
}

/** The message text when the user sends only quotes (no words of the user's own). */
export const QUOTE_ONLY_MESSAGE = 'Can you explain this?'
