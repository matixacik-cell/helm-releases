/**
 * Turning a source into readable text (markdown) for the index and for
 * knowledge_read. Electron-free and dependency-light: Office files are read with
 * our own zip reader, PDFs with unpdf (pdf.js), HTML with a small readable-text
 * converter. Images have no text (no OCR, no paid APIs): the AI is pointed at
 * the image file instead.
 */
import { readFile, stat } from 'node:fs/promises'
import { extname } from 'node:path'
import { SIZE_LIMITS, type SourceKind } from '@shared/knowledge'
import { nativeHtmlFile, nativeXlsx } from './native-text'
import { readZip } from './zip'

const CODE_EXT = new Set([
  'js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs', 'py', 'rb', 'go', 'rs', 'java', 'kt', 'swift', 'c', 'h', 'cpp', 'hpp', 'cc', 'cs', 'php',
  'sh', 'zsh', 'bash', 'ps1', 'sql', 'css', 'scss', 'less', 'vue', 'svelte', 'lua', 'r', 'dart', 'scala', 'pl', 'toml', 'yaml', 'yml',
  'json', 'xml', 'ini', 'cfg', 'conf', 'env.example', 'gradle', 'graphql', 'proto'
])
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'heic', 'tif', 'tiff'])

/** The kind of a file by its name, or null when Helm cannot use it. */
export function kindOfFile(path: string): SourceKind | null {
  const ext = extname(path).slice(1).toLowerCase()
  if (ext === 'md' || ext === 'markdown' || ext === 'mdx') return 'markdown'
  if (ext === 'txt' || ext === 'text' || ext === 'log' || ext === 'rtf') return 'text'
  if (ext === 'csv' || ext === 'tsv') return 'csv'
  if (ext === 'html' || ext === 'htm') return 'html'
  if (ext === 'pdf') return 'pdf'
  if (ext === 'docx') return 'docx'
  if (ext === 'xlsx') return 'xlsx'
  if (ext === 'pptx') return 'pptx'
  if (IMAGE_EXT.has(ext)) return 'image'
  if (CODE_EXT.has(ext)) return 'code'
  const base = path.split(/[\\/]/).pop()?.toLowerCase() ?? ''
  if (['dockerfile', 'makefile', 'readme', 'license'].includes(base)) return 'text'
  return null
}

/** Kinds stored as-is that are already readable (no text cache needed). */
export function isPlainText(kind: SourceKind): boolean {
  return kind === 'markdown' || kind === 'text' || kind === 'code' || kind === 'csv' || kind === 'web' || kind === 'note'
}

export function sizeLimit(kind: SourceKind): number {
  if (kind === 'pdf' || kind === 'docx' || kind === 'xlsx' || kind === 'pptx') return SIZE_LIMITS.document
  if (kind === 'image') return SIZE_LIMITS.image
  return SIZE_LIMITS.other
}

export class ExtractError extends Error {}

/** Readable markdown of a stored file. Throws ExtractError with a plain-English reason. */
export async function extractFile(path: string, kind: SourceKind): Promise<string> {
  if (kind === 'image') return ''
  if (kind === 'html' || kind === 'xlsx') {
    // By path, before anything is read here: a large file never has to pass through this process.
    const size = await stat(path).then((st) => st.size, () => -1)
    if (size >= 0) {
      const native = kind === 'html' ? (await nativeHtmlFile(path, size))?.markdown : await nativeXlsx(path, size)
      if (native !== undefined && native !== null) return native
    }
  }
  const buf = await readFile(path)
  try {
    switch (kind) {
      case 'pdf':
        return await pdfToText(buf)
      case 'docx':
        return docxToText(buf)
      case 'xlsx':
        return xlsxToText(buf)
      case 'pptx':
        return pptxToText(buf)
      case 'html':
        return htmlToMarkdown(buf.toString('utf8')).markdown
      case 'code': {
        const lang = extname(path).slice(1).toLowerCase()
        return '```' + lang + '\n' + buf.toString('utf8') + '\n```'
      }
      default:
        return buf.toString('utf8').replace(/^﻿/, '')
    }
  } catch (err) {
    if (err instanceof ExtractError) throw err
    throw new ExtractError(`Could not read its text (${err instanceof Error ? err.message : String(err)}).`)
  }
}

// ---------------------------------------------------------------- PDF

async function pdfToText(buf: Buffer): Promise<string> {
  const { getDocumentProxy, extractText } = await import('unpdf')
  const pdf = await getDocumentProxy(new Uint8Array(buf))
  const { text } = await extractText(pdf, { mergePages: false })
  const pages = (Array.isArray(text) ? text : [text]).map((t) => t.replace(/[ \t]+\n/g, '\n').trim())
  if (!pages.some(Boolean)) throw new ExtractError('This PDF has no text layer (a scan?). It is stored, but cannot be searched.')
  return pages.map((t, i) => (pages.length > 1 ? `## Page ${i + 1}\n\n${t}` : t)).join('\n\n')
}

// ---------------------------------------------------------------- Office (zip of XML)

export function decodeXml(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => safeChar(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => safeChar(parseInt(d, 10)))
    .replace(/&amp;/g, '&')
}

function safeChar(code: number): string {
  try {
    return String.fromCodePoint(code)
  } catch {
    return ''
  }
}

function zipText(buf: Buffer, wanted: (name: string) => boolean, maxBytes?: number): Map<string, string> {
  const files = readZip(buf, wanted, maxBytes)
  return new Map([...files].map(([k, v]) => [k, v.toString('utf8')]))
}

export function docxToText(buf: Buffer, maxBytes?: number): string {
  const xml = zipText(buf, (n) => n === 'word/document.xml', maxBytes).get('word/document.xml')
  if (xml === undefined) throw new ExtractError('This Word file has no document inside.')
  const body = xml.replace(/<w:tbl>[\s\S]*?<\/w:tbl>/g, (tbl) => {
    const rows = tbl.match(/<w:tr[\s>][\s\S]*?<\/w:tr>/g) ?? []
    return rows
      .map((r) => `<w:p><w:r><w:t>${(r.match(/<w:tc[\s>][\s\S]*?<\/w:tc>/g) ?? []).map((c) => runsText(c).replace(/\n/g, ' ').trim()).join(' | ')}</w:t></w:r></w:p>`)
      .join('')
  })
  const paras = body.match(/<w:p[\s>][\s\S]*?<\/w:p>|<w:p\/>/g) ?? []
  const lines = paras.map((p) => {
    const text = runsText(p).trim()
    if (!text) return ''
    const style = /<w:pStyle w:val="([^"]+)"/.exec(p)?.[1] ?? ''
    const h = /^(?:Heading|heading)\s?(\d)$/.exec(style)?.[1] ?? (style === 'Title' ? '1' : '')
    if (h) return `${'#'.repeat(Math.min(6, Number(h)))} ${text}`
    if (/<w:numPr>/.test(p)) return `- ${text}`
    return text
  })
  return joinBlocks(lines)
}

/** The text of every <w:t> run, with tabs and line breaks. */
function runsText(xml: string): string {
  let out = ''
  for (const m of xml.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br\/>|<w:cr\/>/g)) {
    if (m[1] !== undefined) out += decodeXml(m[1])
    else out += m[0] === '<w:tab/>' ? '\t' : '\n'
  }
  return out
}

function workbookRows(buf: Buffer, preview?: { maxBytes: number; rows: number; columns: number; sheets: number }): { name: string; rows: string[][] }[] {
  const files = zipText(buf, (n) => n === 'xl/sharedStrings.xml' || n === 'xl/workbook.xml' || /^xl\/worksheets\/sheet\d+\.xml$/.test(n), preview?.maxBytes)
  const shared = [...(files.get('xl/sharedStrings.xml') ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) =>
    [...(m[1] ?? '').matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((t) => decodeXml(t[1] ?? '')).join('')
  )
  const names = [...(files.get('xl/workbook.xml') ?? '').matchAll(/<sheet\s[^>]*name="([^"]*)"/g)].map((m) => decodeXml(m[1] ?? ''))
  const sheets = [...files.keys()].filter((k) => k.startsWith('xl/worksheets/')).sort((a, b) => sheetNo(a) - sheetNo(b))
  if (sheets.length === 0) throw new ExtractError('This spreadsheet has no sheets inside.')
  return sheets.slice(0, preview?.sheets).map((s, i) => {
    const rows: string[][] = []
    for (const [rowXml] of (files.get(s) ?? '').matchAll(/<row[\s>][\s\S]*?<\/row>/g)) {
      if (preview && rows.length === preview.rows) break
      const row: string[] = []
      for (const [, attrs = '', inner = ''] of rowXml.matchAll(/<c(?=\s|>|\/)([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const address = preview && /\br="([A-Z]+)\d+"/.exec(attrs)?.[1]
        let column = row.length
        if (address) {
          column = 0
          for (const letter of address) column = column * 26 + letter.charCodeAt(0) - 64
          column--
        }
        if (preview && column >= preview.columns) continue
        while (row.length <= column) row.push('')
        const value = /<v>([^<]*)<\/v>/.exec(inner)?.[1]
        row[column] = /t="s"/.test(attrs) ? shared[Number(value)] ?? ''
          : /t="inlineStr"/.test(attrs) ? [...inner.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((c) => decodeXml(c[1] ?? '')).join('')
          : value === undefined ? '' : decodeXml(value)
      }
      rows.push(row)
    }
    return { name: names[i] ?? `Sheet ${i + 1}`, rows }
  })
}

function xlsxToText(buf: Buffer): string {
  return workbookRows(buf).map(({ name, rows }) => {
    const text = rows.map((row) => row.join(' | ').replace(/(?:\s\|\s)+$/, '')).filter((row) => row.trim()).join('\n')
    return `## ${name}\n\n${text}`
  }).join('\n\n')
}

export function previewWorkbook(buf: Buffer): { name: string; rows: string[][] }[] {
  return workbookRows(buf, { maxBytes: 32 * 1024 * 1024, rows: 500, columns: 60, sheets: 20 })
}

const sheetNo = (name: string) => Number(/(\d+)\.xml$/.exec(name)?.[1] ?? 0)

export function pptxToText(buf: Buffer, maxBytes?: number): string {
  const files = zipText(buf, (n) => /^ppt\/slides\/slide\d+\.xml$/.test(n), maxBytes)
  const slides = [...files.keys()].sort((a, b) => sheetNo(a) - sheetNo(b))
  if (slides.length === 0) throw new ExtractError('This presentation has no slides inside.')
  return slides
    .map((s, i) => {
      const paras = [...(files.get(s) ?? '').matchAll(/<a:p>([\s\S]*?)<\/a:p>/g)]
        .map((p) => [...(p[1] ?? '').matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((t) => decodeXml(t[1] ?? '')).join(''))
        .filter((t) => t.trim())
      return `## Slide ${i + 1}\n\n${paras.join('\n')}`
    })
    .join('\n\n')
}

function joinBlocks(lines: string[]): string {
  return lines
    .join('\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// ---------------------------------------------------------------- HTML -> readable markdown

const ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', copy: '©', reg: '®', trade: '™', middot: '·', bull: '•' }

function decodeHtml(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
    if (e[0] === '#') return safeChar(e[1]?.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10))
    return ENTITIES[e.toLowerCase()] ?? all
  })
}

/** The page's main text as markdown, plus its title. Drops scripts, styles, menus, footers and forms. */
export function htmlToMarkdown(html: string): { title: string; markdown: string } {
  const title = decodeHtml(
    (/<meta\s[^>]*property=["']og:title["'][^>]*content=["']([^"']*)["']/i.exec(html)?.[1] ??
      /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ??
      /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1] ??
      '').replace(/<[^>]+>/g, '')
  )
    .replace(/\s+/g, ' ')
    .trim()
  let s = html.replace(/<!--[\s\S]*?-->/g, '')
  for (const tag of ['script', 'style', 'noscript', 'svg', 'template', 'iframe', 'nav', 'footer', 'aside', 'form', 'button', 'select', 'head']) {
    s = s.replace(new RegExp(`<${tag}[\\s>][\\s\\S]*?<\\/${tag}>`, 'gi'), ' ')
  }
  // The main content: the biggest <article>, else <main>, else <body>.
  const articles = [...s.matchAll(/<article[\s>][\s\S]*?<\/article>/gi)].map((m) => m[0])
  const main = /<main[\s>][\s\S]*?<\/main>/i.exec(s)?.[0]
  const body = /<body[\s>][\s\S]*<\/body>/i.exec(s)?.[0]
  if (articles.length) s = articles.sort((a, b) => b.length - a.length)[0]!
  else if (main) s = main
  else if (body) s = body
  // Drop site headers (menus) inside the content, but keep header blocks that hold the h1.
  s = s.replace(/<header[\s>][\s\S]*?<\/header>/gi, (h) => (/<h1[\s>]/i.test(h) ? h : ' '))
  s = s
    .replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, (_, code: string) => `\n\n\`\`\`\n${decodeHtml(code.replace(/<[^>]+>/g, ''))}\n\`\`\`\n\n`)
    .replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, n: string, t: string) => `\n\n${'#'.repeat(Number(n))} ${t.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()}\n\n`)
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<\/(td|th)>/gi, ' | ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(p|div|section|tr|ul|ol|table|blockquote|dl|dt|dd|figure|figcaption|header|main|article)[^>]*>/gi, '\n\n')
    .replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, (_, c: string) => '`' + c.replace(/<[^>]+>/g, '') + '`')
    .replace(/<[^>]+>/g, '')
  const markdown = decodeHtml(s)
    .split('\n')
    .map((l) => l.replace(/[ \t ]+/g, ' ').trim())
    .join('\n')
    .replace(/(\n- )+(\n|$)/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return { title, markdown }
}
