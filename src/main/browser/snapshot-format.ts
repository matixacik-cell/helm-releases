/** The page snapshot the page agent returns, and the compact text form the AI reads. */

export interface SnapshotElement {
  ref: string
  role: string
  name: string
  href?: string
  value?: string
  checked?: boolean
  disabled?: boolean
  /** true when the element is on the page but scrolled out of view. */
  offscreen?: boolean
}

/** page_text: the whole page's text (a long page in parts: `next` is where the next part starts). The tools format it (bin/lib.mjs formatPageText). */
export interface PageText {
  title: string
  url: string
  text: string
  from: number
  to: number
  total: number
  next: number | null
}

export interface PageSnapshot {
  title: string
  url: string
  text: string
  textTruncated: boolean
  elements: SnapshotElement[]
  totalElements: number
}

function q(s: string): string {
  return JSON.stringify(s)
}

export function formatElement(e: SnapshotElement): string {
  let line = `[${e.ref}] ${e.role}${e.name ? ` ${q(e.name)}` : ''}`
  if (e.href) line += ` -> ${e.href}`
  if (e.value !== undefined) line += ` value=${q(e.value)}`
  if (e.checked !== undefined) line += e.checked ? ' (checked)' : ' (not checked)'
  if (e.disabled) line += ' (disabled)'
  if (e.offscreen) line += ' (scrolled out of view)'
  return line
}

/** Plain text for the AI: title, URL, the page's text (all of it, not only the part on screen), then numbered interactive elements. */
export function formatSnapshot(s: PageSnapshot): string {
  const lines = [`Page: ${s.title || '(no title)'}`, `URL: ${s.url}`, '', s.textTruncated ? 'Page text (the start; page_text reads all of it):' : 'Page text (all of it):', s.text || '(no text)', '']
  lines.push(`Interactive elements (${s.totalElements}${s.totalElements > s.elements.length ? `, first ${s.elements.length} shown` : ''}):`)
  if (s.elements.length === 0) lines.push('(none)')
  for (const e of s.elements) lines.push(formatElement(e))
  lines.push('', 'Use a ref like "e3" with click / type. Refs stay valid until the page changes; snapshot again after it does.')
  return lines.join('\n')
}
