import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { lstat, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { strToU8, zipSync } from 'fflate'
import { artifactExtension } from '@shared/artifacts'
import { officeXmlText, sheetWorkbook, type SheetCell } from '@shared/spreadsheet'

type Input = { title?: string; paragraphs?: string[]; columns?: string[]; rows?: SheetCell[][]; totals?: boolean | string[] }
type PdfLine = { text: string; fontSize?: number; bold?: boolean; margin: [number, number, number, number] }

const WORD_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const MAX_INPUT_BYTES = 8 * 1024 * 1024

function parse(input: unknown, sheet: boolean): Input {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Buffer.byteLength(JSON.stringify(input)) > MAX_INPUT_BYTES) throw new Error('Provide a JSON object up to 8 MB.')
  const record = input as Record<string, unknown>
  const title = typeof record.title === 'string' ? record.title : undefined
  if (sheet) {
    const { columns, rows, totals } = record
    if (!Array.isArray(columns) || !columns.length || columns.length > 16_384 || !columns.every((value) => typeof value === 'string') || !Array.isArray(rows) ||
        !rows.every((row) => Array.isArray(row) && row.length <= columns.length && row.every((cell) =>
          cell === null || typeof cell === 'boolean' || typeof cell === 'string' || (typeof cell === 'number' && Number.isFinite(cell))))) {
      throw new Error('Provide columns as an array of names and rows as arrays of strings, numbers, booleans or null.')
    }
    if (totals !== undefined && typeof totals !== 'boolean' && !(Array.isArray(totals) && totals.every((name) => typeof name === 'string' && columns.includes(name)))) {
      throw new Error('Provide totals as true, false or a list of column names from columns.')
    }
    return { columns, rows, ...(totals !== undefined ? { totals } : {}) }
  }
  const paragraphs = record.paragraphs
  if (!Array.isArray(paragraphs) || !paragraphs.every((p) => typeof p === 'string') || (!title && !paragraphs.some(Boolean))) {
    throw new Error('Provide a title or text in the paragraphs array.')
  }
  return { ...(title ? { title } : {}), paragraphs }
}

function wordDocument(title: string, paragraphs: string[]): Uint8Array {
  const part = (text: string, heading = false) => {
    const content = text.split(/\r?\n/).map((line) => `<w:t xml:space="preserve">${officeXmlText(line)}</w:t>`).join('<w:br/>')
    const style = heading ? '<w:pPr><w:pStyle w:val="Title"/></w:pPr>' : ''
    const titleStyle = heading ? '<w:rPr><w:b/><w:sz w:val="44"/></w:rPr>' : ''
    return `<w:p>${style}<w:r>${titleStyle}${content}</w:r></w:p>`
  }
  const body = [title && part(title, true), ...paragraphs.map((text) => part(text))].join('')
  const entries = {
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/document.xml': `<w:document xmlns:w="${WORD_NS}"><w:body>${body}</w:body></w:document>`
  }
  return zipSync(Object.fromEntries(Object.entries(entries).map(([name, text]) => [name, strToU8(text)])))
}

async function pdfDocument(title: string, paragraphs: string[]): Promise<Uint8Array> {
  // The distributed bundle includes Roboto, so a clean desktop needs no font or Office install.
  const [{ default: pdfMake }, { default: fonts }] = await Promise.all([
    import('pdfmake/build/pdfmake.min.js'), import('pdfmake/build/vfs_fonts.js')
  ])
  pdfMake.addVirtualFileSystem(fonts)
  const content: PdfLine[] = paragraphs.map((text) => ({ text, margin: [0, 0, 0, 10] }))
  if (title) content.unshift({ text: title, bold: true, fontSize: 24, margin: [0, 0, 0, 18] })
  const pdf = pdfMake.createPdf({ info: { title }, content })
  return new Promise((resolvePdf) => pdf.getBuffer(resolvePdf))
}

export async function createDocument(dir: string, output: string, input: unknown): Promise<string> {
  const ext = artifactExtension(output)
  if (ext !== 'xlsx' && ext !== 'docx' && ext !== 'pdf') throw new Error('Use an .xlsx, .docx or .pdf output path.')
  const root = await realpath(dir)
  if (isAbsolute(output) || /^[a-z]:/i.test(output) || output.split(/[/\\]/).some((part) => part === '..' || part.toLowerCase() === '.git' || (process.platform === 'win32' && part.includes(':')))) {
    throw new Error('Use a path inside the working folder.')
  }
  const target = resolve(root, output)
  const folder = await realpath(dirname(target))
  const rel = relative(root, folder)
  if (isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep) || rel.split(sep).some((part) => part.toLowerCase() === '.git')) {
    throw new Error('Use a path inside the working folder.')
  }
  const data = parse(input, ext === 'xlsx')
  const bytes = ext === 'xlsx' ? sheetWorkbook(data.columns!, data.rows!, { formulas: true, totals: data.totals })
    : ext === 'docx' ? wordDocument(data.title ?? '', data.paragraphs!)
    : await pdfDocument(data.title ?? '', data.paragraphs!)
  const temp = join(folder, `.helm-document-${randomUUID()}.tmp`)
  const path = join(folder, basename(target))
  const previous = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (previous && !previous.isFile()) throw new Error('Choose a regular file as the output.')
  try {
    await writeFile(temp, bytes, { flag: 'wx' })
    await rename(temp, path)
  } finally {
    await rm(temp, { force: true }).catch(() => undefined)
  }
  return relative(root, path)
}
