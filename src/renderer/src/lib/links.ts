/** Links in chat: local dev-server addresses open in Helm's own browser panel. */
export function isLocalUrl(href: string | undefined): boolean {
  if (!href) return false
  try {
    const u = new URL(href)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
    return /^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\])$/.test(u.hostname) || u.hostname.endsWith('.localhost')
  } catch {
    return false
  }
}

/** The full real address of a web link, or null when it is not http(s). */
export function webHref(href: string | undefined): string | null {
  if (!href) return null
  try {
    const u = new URL(href)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null
  } catch {
    return null
  }
}

/** http://, https:// and www. addresses; never a bare example.com or README.md. */
const LINK_IN_TEXT = /(?<![\w.@/-])(?:https?:\/\/|www\.)[^\s<>"`]+/gi
const NOT_PART_OF_LINK = /[.,)\]};:!?'*]+$/

export type TextPart = { text: string; href?: string }

/** A person's message cut into plain text and links. Joined back, the parts are exactly the text (Find in chat counts on it). */
export function linkifyText(text: string): TextPart[] {
  const parts: TextPart[] = []
  let at = 0
  for (const m of text.matchAll(LINK_IN_TEXT)) {
    const shown = m[0].replace(NOT_PART_OF_LINK, '')
    const href = webHref(/^www\./i.test(shown) ? `https://${shown}` : shown)
    if (!href || /^www\.$/i.test(shown)) continue
    if (m.index > at) parts.push({ text: text.slice(at, m.index) })
    parts.push({ text: shown, href })
    at = m.index + shown.length
  }
  if (at < text.length) parts.push({ text: text.slice(at) })
  return parts
}
