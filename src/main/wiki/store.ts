/**
 * Repo Wiki on disk: ~/Helm/Wiki/<name>-<hash>/
 *   wiki.json        the plan, page states, options, last commit
 *   pages/<id>.md    one markdown file per page
 * Electron-free.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { DEFAULT_WIKI_OPTIONS, pageFile, type WikiMeta } from '@shared/wiki'

export const META_FILE = 'wiki.json'

function real(dir: string): string {
  try {
    return realpathSync(dir)
  } catch {
    return dir
  }
}

/** Folder name of a workspace's wiki: readable name + a short hash of its real path. */
export function wikiId(dir: string): string {
  const path = real(dir)
  const norm = process.platform === 'win32' ? path.toLowerCase() : path
  const name = basename(path).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'workspace'
  return `${name}-${createHash('sha1').update(norm).digest('hex').slice(0, 8)}`
}

export class WikiStore {
  constructor(private readonly root: () => string) {}

  folder(dir: string): string {
    return join(this.root(), wikiId(dir))
  }

  read(dir: string): WikiMeta | null {
    return this.readFolder(this.folder(dir))
  }

  private readFolder(folder: string): WikiMeta | null {
    try {
      const raw = JSON.parse(readFileSync(join(folder, META_FILE), 'utf8')) as WikiMeta
      if (raw?.version !== 1 || !Array.isArray(raw.pages) || typeof raw.dir !== 'string') return null
      return { ...raw, options: { ...DEFAULT_WIKI_OPTIONS, ...(raw.options ?? {}) } }
    } catch {
      return null
    }
  }

  /** Every wiki Helm has made. */
  all(): WikiMeta[] {
    const root = this.root()
    if (!existsSync(root)) return []
    return readdirSync(root)
      .map((n) => this.readFolder(join(root, n)))
      .filter((m): m is WikiMeta => m !== null)
  }

  write(meta: WikiMeta): void {
    const folder = join(this.root(), meta.id)
    mkdirSync(folder, { recursive: true })
    const tmp = join(folder, `${META_FILE}.tmp`)
    writeFileSync(tmp, JSON.stringify(meta, null, 2))
    renameSync(tmp, join(folder, META_FILE))
  }

  writePage(meta: WikiMeta, pageId: string, markdown: string): void {
    const file = join(this.root(), meta.id, pageFile(pageId))
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, markdown)
  }

  readPage(dir: string, pageId: string): string | null {
    if (!/^[a-z0-9-]{1,80}$/.test(pageId)) return null
    try {
      return readFileSync(join(this.folder(dir), pageFile(pageId)), 'utf8')
    } catch {
      return null
    }
  }

  /** A new generation replaces the old pages. */
  clearPages(dir: string): void {
    rmSync(join(this.folder(dir), 'pages'), { recursive: true, force: true })
  }

  pagesDir(dir: string): string {
    return join(this.folder(dir), 'pages')
  }
}
