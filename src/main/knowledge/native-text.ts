/**
 * Large imports go through the native binary: linear time on the worst pages, and off the main
 * thread. Every function here returns null to mean "use the TypeScript version", which also
 * produces the error messages. Small inputs stay in TypeScript, where no process has to start.
 */
import { extname } from 'node:path'
import { helmToolsPath, nativeMin, runHelmTools } from '../native-tools'
import type { Chunk } from './chunk'

const MIN_BYTES = 128 * 1024

const worthIt = (size: number) => size >= nativeMin(MIN_BYTES)
/** A small .xlsx can still unpack to megabytes of XML: spreadsheets always go to the binary when it is there. */
const worthItFor = (kind: string, size: number) => kind === 'xlsx' || worthIt(size)

function parsed<T>(out: Buffer | null): T | null {
  if (!out) return null
  try {
    return JSON.parse(out.toString('utf8')) as T
  } catch {
    return null
  }
}

type Page = { title: string; markdown: string }

export async function nativeHtmlFile(path: string, size: number): Promise<Page | null> {
  return worthIt(size) ? parsed<Page>(await runHelmTools(['html-md', '--file', path])) : null
}

export async function nativeHtml(html: Buffer): Promise<Page | null> {
  return worthIt(html.length) ? parsed<Page>(await runHelmTools(['html-md'], html)) : null
}

export async function nativeXlsx(path: string, size: number): Promise<string | null> {
  return worthItFor('xlsx', size) ? (parsed<{ text: string }>(await runHelmTools(['xlsx', path]))?.text ?? null) : null
}

const INDEXABLE = new Set(['html', 'xlsx', 'markdown', 'text', 'csv', 'web', 'note', 'code'])

export interface IndexFileRequest {
  file: string
  kind: string
  size: number
  table: boolean
  /** Where the readable text goes, for sources that are not plain text already. */
  textFile?: string
  header?: string
  makeDir: () => void
}

/** The binary's index-file command for this file. Null = small, or a kind it does not read. */
function indexFileArgs(r: IndexFileRequest): string[] | null {
  if (!worthItFor(r.kind, r.size) || !INDEXABLE.has(r.kind)) return null
  const args = ['index-file', '--file', r.file, '--kind', r.kind]
  if (r.kind === 'code') args.push('--lang', extname(r.file).slice(1).toLowerCase())
  if (r.table) args.push('--table')
  if (r.textFile) {
    r.makeDir()
    args.push('--out', r.textFile, '--header', r.header ?? '')
  }
  return args
}

/** What the index's writer thread runs to index this file by itself. */
export function nativeIndexCommand(r: IndexFileRequest): { exe: string; args: string[] } | null {
  const exe = helmToolsPath() ?? process.env.HELM_TOOLS_BIN
  const args = exe ? indexFileArgs(r) : null
  return exe && args ? { exe, args } : null
}

/** Extract and chunk a file in one native pass. The text itself never reaches this process. */
export async function nativeIndexFile(r: IndexFileRequest): Promise<{ chunks: Chunk[]; hasText: boolean } | null> {
  const args = indexFileArgs(r)
  if (!args) return null
  const chunks: Chunk[] = []
  let hasText: boolean | null = null
  const done = await runHelmTools(args, undefined, {
    onLine: (line) => {
      const row = JSON.parse(line) as Chunk & { done?: boolean; hasText?: boolean }
      if (row.done) hasText = !!row.hasText
      else chunks.push(row)
    }
  })
  return done && hasText !== null ? { chunks, hasText } : null
}

/** The chunks of a text, read line by line so even a huge import never blocks on one big parse. */
export async function nativeChunks(text: string, table: boolean): Promise<Chunk[] | null> {
  if (!worthIt(text.length)) return null
  const chunks: Chunk[] = []
  const done = await runHelmTools(table ? ['chunk', '--table'] : ['chunk'], text, { onLine: (line) => chunks.push(JSON.parse(line) as Chunk) })
  return done ? chunks : null
}
