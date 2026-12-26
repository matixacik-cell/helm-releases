import { open } from 'node:fs/promises'
import { artifactExtension, artifactFormat, type ArtifactPath, type ArtifactPreview } from '@shared/artifacts'
import { readCsv } from '@shared/delimited'
import { resolveArtifact } from './artifact-files'
import { docxToText, pptxToText, previewWorkbook } from './knowledge/extract'

const MiB = 1024 * 1024
const imageMime: Record<string, string> = { jpg: 'jpeg', svg: 'svg+xml', ico: 'x-icon' }

export async function previewArtifact(file: ArtifactPath): Promise<ArtifactPreview> {
  const { path, size } = await resolveArtifact(file)
  const ext = artifactExtension(file.name)
  const kind = artifactFormat(file.name)?.preview
  if (!kind) throw new Error('Tinihero cannot preview this file type.')
  const maxBytes = kind === 'pdf' || kind === 'image' ? 32 * MiB : 8 * MiB
  if (size > maxBytes) throw new Error('This file is too large to preview in Tinihero.')
  const fh = await open(path, 'r')
  let bytes: Buffer
  try {
    // Bound the read even if another program is appending while the preview opens.
    const buf = Buffer.alloc(size)
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0)
    bytes = buf.subarray(0, bytesRead)
  } finally {
    await fh.close()
  }
  if (kind === 'pdf') return { kind, bytes: Uint8Array.from(bytes) }
  if (kind === 'image') return { kind, url: `data:image/${imageMime[ext] ?? ext};base64,${bytes.toString('base64')}` }
  if (kind === 'sheet') {
    if (ext === 'xlsx' || ext === 'xlsm') return { kind, sheets: previewWorkbook(bytes) }
    const rows = readCsv(bytes.toString('utf8').replace(/^\uFEFF/, ''), ext === 'tsv' ? '\t' : ',', 500)
    if (!rows) throw new Error('Tinihero could not read this spreadsheet.')
    return { kind, sheets: [{ name: file.name.split(/[/\\]/).pop() ?? file.name, rows: rows.map((row) => row.slice(0, 60)) }] }
  }
  const text = ext === 'docx' ? docxToText(bytes, 32 * MiB) : ext === 'pptx' ? pptxToText(bytes, 32 * MiB) : bytes.toString('utf8')
  return { kind: 'text', text: text.slice(0, 200_000) }
}
