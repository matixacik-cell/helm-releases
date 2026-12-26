/**
 * The Repo Wiki page tree and small labels. Pure (unit-tested).
 */
import type { WikiMeta, WikiPage, WikiRun, WikiState } from '@shared/wiki'

export interface TreeRow {
  page: WikiPage
  depth: number
  hasKids: boolean
}

/** Pages in tree order (each parent followed by its children); folded parents hide their children. */
export function treeRows(pages: readonly WikiPage[], folded: ReadonlySet<string> = new Set()): TreeRow[] {
  const out: TreeRow[] = []
  const ids = new Set(pages.map((p) => p.id))
  const kids = (id: string) => pages.filter((p) => p.parent === id)
  const visit = (p: WikiPage, depth: number) => {
    const k = kids(p.id)
    out.push({ page: p, depth, hasKids: k.length > 0 })
    if (!folded.has(p.id)) for (const c of k) visit(c, depth + 1)
  }
  for (const p of pages.filter((x) => !x.parent || !ids.has(x.parent))) visit(p, 0)
  return out
}

/** Title matches first (instant), then pages the content search found. */
export function filterPages(pages: readonly WikiPage[], query: string, contentHits: readonly string[] = []): WikiPage[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...pages]
  const byTitle = pages.filter((p) => p.title.toLowerCase().includes(q))
  const rest = contentHits.map((id) => pages.find((p) => p.id === id)).filter((p): p is WikiPage => !!p && !byTitle.includes(p))
  return [...byTitle, ...rest]
}

export type WikiStatus = 'none' | 'running' | 'generated' | 'partial' | 'stopped'

export function wikiStatus(s: WikiState | null): WikiStatus {
  if (!s?.wiki) return s?.run ? 'running' : 'none'
  if (s.run) return 'running'
  const pages = s.wiki.pages
  const done = pages.filter((p) => p.status === 'done').length
  if (done === pages.length && pages.length > 0) return 'generated'
  if (done === 0 && !pages.some((p) => p.status === 'failed')) return 'stopped'
  return 'partial'
}

export function counts(meta: WikiMeta | null | undefined): { done: number; failed: number; total: number } {
  const pages = meta?.pages ?? []
  return { done: pages.filter((p) => p.status === 'done').length, failed: pages.filter((p) => p.status === 'failed').length, total: pages.length }
}

/** The shimmer line while it works ("Writing Overview, How to run it"). */
export function runLine(run: WikiRun): string {
  if (run.phase === 'scanning') return 'Reading the project'
  if (run.phase === 'finishing') return 'Saving the wiki'
  if (run.writing.length === 0) return 'Writing pages'
  const shown = run.writing.slice(0, 2).join(', ')
  return `Writing ${shown}${run.writing.length > 2 ? ` and ${run.writing.length - 2} more` : ''}`
}

/** 12_300 -> "12k", 1_200_000 -> "1.2M". */
export function roughTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
  if (n >= 1000) return `${Math.round(n / 1000)}k`
  return String(n)
}

/** Remove the page's own "# Title" line (the header shows it). */
export function withoutTitle(markdown: string): string {
  return markdown.replace(/^\s*# [^\n]*\n+/, '')
}

/** A link inside a page that points at a project file (not a web address, mail or anchor). */
export function isFileLink(href: string | undefined): href is string {
  if (!href) return false
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#') || href.startsWith('//')) return false
  return !href.startsWith('/') && !href.includes('..')
}

/** "src/app.ts:12" / "./src/app.ts#L3" -> "src/app.ts". */
export function cleanFileLink(href: string): string {
  let h = href
  try {
    h = decodeURI(href)
  } catch {
    // keep as is
  }
  return h
    .replace(/^\.\//, '')
    .replace(/[#?].*$/, '')
    .replace(/:\d+(-\d+)?$/, '')
}
