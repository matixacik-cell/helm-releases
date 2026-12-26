/**
 * Source chips: web links in an answer show as small chips with
 * the site's icon, and a "Sources" list under the answer collects them.
 */
import { isLocalUrl } from './links'

export interface Source {
  url: string
  host: string
  /** What the chip says: the link's own words, else "owner/repo" or the site's name. */
  label: string
}

/** An http(s) web address that is not a local dev server. */
export function isWebSource(href: string | undefined): href is string {
  if (!href || isLocalUrl(href)) return false
  try {
    const u = new URL(href)
    return (u.protocol === 'https:' || u.protocol === 'http:') && u.hostname.includes('.')
  } catch {
    return false
  }
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '').toLowerCase()
  } catch {
    return ''
  }
}

/** One page however it is written (http/https, www, a #section, a trailing slash). */
const sameKey = (url: string) => url.replace(/#.*$/, '').replace(/\/+$/, '').replace(/^http:/, 'https:').replace('://www.', '://')

const looksLikeUrl = (text: string) => /^(https?:\/\/|www\.)/i.test(text.trim()) || /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(text.trim())

/** Short words for a link: GitHub repos as "owner/repo", other bare URLs as the site (+ a short path). */
export function sourceLabel(url: string, text?: string): string {
  const t = (text ?? '').replace(/\s+/g, ' ').trim()
  if (t && !looksLikeUrl(t)) return t.length > 48 ? `${t.slice(0, 47).trimEnd()}…` : t
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return t || url
  }
  const host = u.hostname.replace(/^www\./, '')
  const parts = u.pathname.split('/').filter(Boolean)
  if ((host === 'github.com' || host === 'gitlab.com') && parts[0] && parts[1]) {
    const repo = `${parts[0]}/${parts[1].replace(/\.git$/, '')}`
    if (parts[2] === 'issues' || parts[2] === 'pull') return parts[3] ? `${repo} #${parts[3]}` : repo
    if (parts[2] === 'releases') return `${repo} releases`
    if ((parts[2] === 'blob' || parts[2] === 'tree') && parts.length > 4) return `${repo}/${parts[parts.length - 1]}`
    return repo
  }
  if (host === 'raw.githubusercontent.com' && parts[0] && parts[1]) return `${parts[0]}/${parts[1]}/${parts[parts.length - 1] ?? ''}`
  const last = parts[parts.length - 1]
  return last && parts.length <= 3 && last.length <= 24 ? `${host}/…/${last}`.replace('/…/', parts.length === 1 ? '/' : '/…/') : host
}

/**
 * Every web link in an answer, in order, once each: markdown links `[words](url)`,
 * `<url>` and bare URLs. Code blocks are skipped (a curl example is not a source).
 */
export function extractSources(markdown: string, max = 8): Source[] {
  const text = markdown.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '')
  const found: Source[] = []
  const add = (rawUrl: string, words?: string) => {
    const url = rawUrl.replace(/[).,;:!?'"\]]+$/, '')
    if (!isWebSource(url)) return
    const key = sameKey(url)
    const seen = found.find((s) => sameKey(s.url) === key)
    if (seen) {
      // Prefer the link's own words over a bare-URL label.
      if (words && looksLikeUrl(seen.label)) seen.label = sourceLabel(url, words)
      return
    }
    found.push({ url, host: hostOf(url), label: sourceLabel(url, words) })
  }
  const linkRe = /\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)|<(https?:\/\/[^>\s]+)>|(https?:\/\/[^\s<>()\]]+(?:\([^\s)]*\))?[^\s<>()\].,;:!?'"]*)/g
  for (const m of text.matchAll(linkRe)) {
    if (m[2]) add(m[2], m[1])
    else if (m[3]) add(m[3])
    else if (m[4]) add(m[4])
  }
  return found.slice(0, max)
}
