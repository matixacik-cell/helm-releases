/**
 * Repo Wiki incremental update + export. Pure / Electron-free.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { WikiMeta, WikiPage } from '@shared/wiki'

/**
 * Which pages to rewrite after new commits: those citing a changed file, plus
 * Recent changes (there is new history). `changed` null = git could not say
 * (history rewritten): rewrite every page.
 */
export function pagesToUpdate(pages: readonly WikiPage[], changed: readonly string[] | null): WikiPage[] {
  if (changed === null) return [...pages]
  if (changed.length === 0) return []
  const set = new Set(changed)
  return pages.filter((p) => p.id === 'recent-changes' || p.cites.some((c) => set.has(c)) || p.sources.some((s) => set.has(s)))
}

/** Pages in tree order: each parent followed by its children. */
export function treeOrder(pages: readonly WikiPage[]): { page: WikiPage; depth: number }[] {
  const out: { page: WikiPage; depth: number }[] = []
  const kids = (id: string | undefined) => pages.filter((p) => p.parent === id)
  const visit = (p: WikiPage, depth: number) => {
    out.push({ page: p, depth })
    for (const k of kids(p.id)) visit(k, depth + 1)
  }
  for (const p of pages.filter((x) => !x.parent || !pages.some((y) => y.id === x.parent))) visit(p, 0)
  return out
}

/** Export folder inside the user's project. Only this folder is ever written. */
export const exportDir = (projectDir: string): string => join(projectDir, '.helm', 'wiki')

/**
 * Copy the wiki into <project>/.helm/wiki/: index.md + one file per page.
 * File links are rewritten so they still work from there (../../src/app.ts).
 */
export function exportWiki(meta: WikiMeta, readPage: (id: string) => string | null): string {
  const out = exportDir(meta.dir)
  if (existsSync(out)) rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  const done = treeOrder(meta.pages).filter(({ page }) => page.status === 'done')
  const index = [
    `# Repo Wiki: ${meta.name}`,
    '',
    `Written by Tinihero${meta.generatedAt ? ` on ${new Date(meta.updatedAt ?? meta.generatedAt).toISOString().slice(0, 10)}` : ''}. Tinihero rewrites this folder; edit the wiki in Tinihero instead.`,
    '',
    ...done.map(({ page, depth }) => `${'  '.repeat(depth)}- [${page.title}](${page.id}.md)`),
    ''
  ].join('\n')
  writeFileSync(join(out, 'index.md'), index)
  for (const { page } of done) {
    const md = readPage(page.id)
    if (md === null) continue
    writeFileSync(join(out, `${page.id}.md`), relinkForExport(md, new Set(page.cites)))
  }
  return out
}

/** `[x](src/a.ts)` -> `[x](../../src/a.ts)` for files the page cites. */
export function relinkForExport(markdown: string, cites: ReadonlySet<string>): string {
  return markdown.replace(/\]\(([^)\s]+)\)/g, (all, target: string) => {
    const clean = target.replace(/^\.\//, '')
    return cites.has(clean.replace(/[#?].*$/, '').replace(/:\d+(-\d+)?$/, '')) ? `](../../${clean})` : all
  })
}
