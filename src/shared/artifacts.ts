import type { FileChange } from './engine'

export type ArtifactIcon = 'archive' | 'code' | 'docx' | 'md' | 'pdf' | 'photo' | 'pptx' | 'presentation' | 'rtf' | 'spreadsheet' | 'txt' | 'xlsx' | 'zip'
export type ArtifactPreviewKind = 'sheet' | 'text' | 'pdf' | 'image' | 'page'

interface ArtifactFormat {
  icon: ArtifactIcon
  preview?: ArtifactPreviewKind | undefined
  needsIntent?: true
}

const formats: Record<string, ArtifactFormat> = Object.create(null)
const add = (extensions: string, icon: ArtifactIcon, preview?: ArtifactPreviewKind, needsIntent?: true) => {
  for (const ext of extensions.split(' ')) formats[ext] = { icon, preview, needsIntent }
}
add('xlsx xlsm csv', 'xlsx', 'sheet')
add('tsv', 'spreadsheet', 'sheet')
add('xls', 'xlsx')
add('ods', 'spreadsheet')
add('docx', 'docx', 'text')
add('doc', 'docx')
add('md markdown', 'md', 'text', true)
add('txt', 'txt', 'text', true)
add('odt rtf', 'rtf')
add('pdf', 'pdf', 'pdf')
add('pptx', 'pptx', 'text')
add('ppt', 'pptx')
add('odp', 'presentation')
add('png jpg jpeg gif webp avif bmp svg ico', 'photo', 'image')
add('heic heif tiff tif', 'photo')
add('zip', 'zip')
add('tar gz tgz 7z rar', 'archive')
add('html htm', 'code', 'page', true)
add('json jsonl xml yaml yml toml js jsx mjs cjs ts tsx css scss py rb sh ps1 go rs java kt swift c h cpp cs php sql lua r', 'code', 'text', true)

export const artifactExtension = (name: string): string => /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? ''
export const artifactFormat = (name: string): ArtifactFormat | undefined => formats[artifactExtension(name)]

const privateFolders = new Set([
  '.helm', '.claude', '.codex', '.agents', '.git', '.cursor', '.gemini', '.pi', '.config',
  'memory', 'notes', 'skills', 'config', 'logs', 'tmp', 'temp', 'scratch'
])
const privateName = /^(?:(?:life|memory|job|playbook|notes|instructions|agents|claude|skill|readme\.local)\.(?:md|markdown|txt|json)|(?:memory\.backup|package(?:-lock)?|tsconfig(?:\.[\w-]+)?|settings|config)\.json|(?:config|settings)\.(?:ya?ml|toml)|(?:scratch|temp|tmp)(?:[._-]|$)|\.(?:env|~)|~\$)|(?:\.lock|\.tmp|\.temp|\.log|\.bak|\.swp|~)(?:\.|$)/i

/** Covers both the changed path and the working folder, which can itself be private. */
export function isInternalArtifactPath(path: string): boolean {
  const parts = path.toLowerCase().split(/[/\\]/).filter(Boolean)
  const name = parts.pop() ?? ''
  const dirs = path.startsWith('/') ? parts.slice(path.startsWith('/private/tmp/') ? 2 : path.startsWith('/tmp/') ? 1 : 0) : parts
  return privateName.test(name) || dirs.some((part, i) =>
    privateFolders.has(part) ||
    // Dots keep work private except for intentionally delivered files in Dots/<name>/files/.
    (part === 'dots' && i < dirs.length - 1 && dirs[i + 2] !== 'files') ||
    (part === 'agents' && dirs[i - 1] === 'helm'))
}

export function isArtifactChange(file: FileChange): boolean {
  return file.status !== 'deleted' && !!artifactFormat(file.name)
}

/** More files than this, of one kind, made in one folder in one turn, are one result: the set. */
export const SET_OVER = 3
/** Cards one turn may show. The rest wait behind one row. */
export const MAX_TURN_CARDS = 4

/** Many files of one kind in one folder ("300 SVG files in public/logos"). */
export interface ArtifactSet {
  /** From the chat's folder, '' = that folder itself. */
  folder: string
  /** "SVG" */
  label: string
  files: FileChange[]
}
export type TurnResult<F extends FileChange = FileChange> = { kind: 'file'; key: string; file: F } | { kind: 'set'; key: string; set: ArtifactSet }
export interface TurnResults<F extends FileChange = FileChange> {
  /** At most MAX_TURN_CARDS. */
  shown: TurnResult<F>[]
  more: TurnResult<F>[]
}

/** What the words of the turn say about a file. */
export interface ArtifactWords {
  /** The user wrote its name. */
  named?: (file: FileChange) => boolean
  /** The user asked for a picture or a file, and the answer hands this one over. */
  delivered?: (file: FileChange) => boolean
}

const vendored = new Set(['node_modules', 'bower_components', 'vendor', 'third_party', 'site-packages', 'venv', '.venv', '__pycache__', '.next', '.nuxt', '.cache', 'pods', 'coverage'])
const built = new Set(['dist', 'build'])
/** Folders only a project has. A picture in one belongs to the project. */
const projectFolders = new Set(['public', 'static', 'src', 'www'])
/** Folders a person may use too: they belong to a project only when the turn worked on one. */
const assetFolders = new Set(['asset', 'assets', 'icon', 'icons', 'logo', 'logos', 'favicons', 'sprites', 'img', 'image', 'images', 'media', 'textures', 'thumbnails'])
const projectPicture = /^(?:favicon|apple-touch-icon|android-chrome|mstile|sprite)|\.ico$/i
const projectCode = /\.(?:html?|css|scss|jsx?|tsx?|mjs|cjs|vue|svelte|astro|php|swift|kt|cs|lua)$/i
const sameKind: Record<string, string> = { jpeg: 'jpg', htm: 'html', markdown: 'md', yml: 'yaml', tif: 'tiff' }
const isEntryPage = (name: string) => /(?:^|[/\\])index\.html?$/i.test(name)

/** Lower comes first when a turn has more results than cards. */
function rank(result: TurnResult, words: ArtifactWords): number {
  if (result.kind === 'set') return 3
  const { file } = result
  if (words.named?.(file)) return 0
  if (isEntryPage(file.name)) return 1
  const { icon } = artifactFormat(file.name)!
  return icon === 'photo' ? 3 : icon === 'code' ? 4 : 2
}

/**
 * THE rule for what a turn shows, used by every place that turns files into cards or "made for you" rows. It works on
 * the saved list when a chat is drawn, so old chats follow it too. What it leaves out stays in the Changes panel and
 * in the task monitor's file list.
 *  - Installed files, and what a project's build wrote, are never results. A picture inside a project is part of it,
 *    unless it was asked for.
 *  - More than SET_OVER files of one kind in one folder are one result. A site's index page keeps a card of its own.
 *  - At most MAX_TURN_CARDS are shown, the most useful ones, in the turn's own order.
 */
export function turnResults<F extends FileChange>(files: readonly F[], words: ArtifactWords = {}, turnFiles: readonly FileChange[] = files): TurnResults<F> {
  const inProject = turnFiles.some((file) => projectCode.test(file.name))
  const wanted = (file: F) => !!words.named?.(file) || !!words.delivered?.(file)
  const groups = new Map<string, { folder: string; ext: string; dirs: string[]; files: F[] }>()
  for (const file of files) {
    if (!isArtifactChange(file)) continue
    const parts = file.name.split(/[/\\]/)
    parts.pop()
    const folder = parts.join('/')
    const own = artifactExtension(file.name)
    const ext = sameKind[own] ?? own
    const key = `${folder}\0${ext}`
    const group = groups.get(key)
    if (group) group.files.push(file)
    else groups.set(key, { folder, ext, dirs: parts.map((part) => part.toLowerCase()), files: [file] })
  }

  const single = new Set<F>()
  const sets: TurnResult<F>[] = []
  for (const { folder, ext, dirs, files: group } of groups.values()) {
    if (dirs.some((part) => vendored.has(part))) continue
    const { icon } = formats[ext]!
    const generated = inProject && (icon === 'photo' || icon === 'code') && dirs.some((part) => built.has(part))
    const own = group.filter((file) => isEntryPage(file.name) && !generated || !!words.named?.(file))
    // A pasted list of a hundred names is still a set.
    const alone = new Set(own.length > SET_OVER ? own.filter((file) => isEntryPage(file.name)) : own)
    const rest = group.filter((file) => !alone.has(file))
    for (const file of alone) single.add(file)
    if (rest.length > SET_OVER) {
      if (!generated) sets.push({ kind: 'set', key: `set:${folder}/${ext}`, set: { folder, label: ext.toUpperCase(), files: rest } })
      continue
    }
    const supporting = generated || icon === 'photo' && (dirs.some((part) => projectFolders.has(part)) || inProject && dirs.some((part) => assetFolders.has(part)))
    for (const file of rest) {
      if (wanted(file) || !supporting && !(inProject && icon === 'photo' && projectPicture.test(file.name.split(/[/\\]/).pop()!))) single.add(file)
    }
  }

  const all: TurnResult<F>[] = [...files.filter((file) => single.has(file)).map((file) => ({ kind: 'file' as const, key: file.path, file })), ...sets]
  if (all.length <= MAX_TURN_CARDS) return { shown: all, more: [] }
  const first = new Set(all.map((result, at) => ({ result, at, rank: rank(result, words) })).sort((a, b) => a.rank - b.rank || a.at - b.at).slice(0, MAX_TURN_CARDS).map((x) => x.result))
  return { shown: all.filter((result) => first.has(result)), more: all.filter((result) => !first.has(result)) }
}

/** How many files these results stand for. */
export const resultFiles = (results: readonly TurnResult[]): number => results.reduce((n, result) => n + (result.kind === 'set' ? result.set.files.length : 1), 0)

/** "300 SVG files in public/logos". `partial` = there are more than the saved list holds ("499+"). */
export const setTitle = ({ files, label, folder }: ArtifactSet, partial = false): string => `${files.length.toLocaleString('en-US')}${partial ? '+' : ''} ${label} files${folder ? ` in ${folder}` : ''}`

export interface ArtifactPath {
  /** Chat's working folder. */
  dir: string
  /** Path relative to that folder. */
  name: string
}

export type ArtifactPreview =
  | { kind: 'text'; text: string }
  | { kind: 'sheet'; sheets: { name: string; rows: string[][] }[] }
  | { kind: 'pdf'; bytes: Uint8Array }
  | { kind: 'image'; url: string }
