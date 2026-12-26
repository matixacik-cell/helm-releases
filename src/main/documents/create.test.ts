import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { previewArtifact } from '../artifact-preview'
import { beginTurn, endTurn, initChatRepo } from '../checkpoints'
import { extractFile } from '../knowledge/extract'
import { createDocument } from './create'

const TABLE = { columns: ['Item', 'Total'], rows: [['Paper & ink', 15.5], ['=B2', null]] }
const REPORT = { title: 'Súhrn výdavkov', paragraphs: ['January balance.', 'Supplies & postage.'] }
let dir: string
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'helm-document-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })

describe('chat files', () => {
  it.each([false, true])('reports real new and modified documents (Git: %s)', async (git) => {
    if (git) await initChatRepo(dir)
    await writeFile(join(dir, 'notes.txt'), 'Before')
    await writeFile(join(dir, 'untouched.txt'), 'Same')
    const turn = await beginTurn('test', dir)
    await createDocument(dir, 'Supplies.xlsx', TABLE)
    await createDocument(dir, 'Report.pdf', REPORT)
    await createDocument(dir, 'Report.docx', REPORT)
    await writeFile(join(dir, 'notes.txt'), 'After the turn')
    const { files, saved } = await endTurn(turn)
    expect(saved).toBe(git)
    expect(files.map(({ name, status }) => [name, status]).sort()).toEqual([
      ['Report.docx', 'added'], ['Report.pdf', 'added'], ['Supplies.xlsx', 'added'], ['notes.txt', 'modified']
    ])
    expect(files.every((file) => file.bytes !== undefined && file.bytes > 0)).toBe(true)
    await expect(previewArtifact({ dir, name: 'Supplies.xlsx' })).resolves.toEqual({
      kind: 'sheet', sheets: [{ name: 'Sheet', rows: [['Item', 'Total'], ['Paper & ink', '15.5'], ['15.5', '']] }]
    })
    await expect(previewArtifact({ dir, name: 'Report.docx' })).resolves.toMatchObject({ kind: 'text', text: expect.stringContaining('Supplies & postage.') })
    const pdf = await previewArtifact({ dir, name: 'Report.pdf' })
    expect(pdf.kind).toBe('pdf')
    if (pdf.kind === 'pdf') expect(Buffer.from(pdf.bytes).subarray(0, 5).toString()).toBe('%PDF-')
    await expect(extractFile(join(dir, 'Report.pdf'), 'pdf')).resolves.toContain('Súhrn výdavkov')
  })

  it('keeps output inside the working folder and preserves an existing file on invalid input', async () => {
    await mkdir(join(dir, 'nested'))
    await mkdir(join(dir, 'nested', '.git'))
    await symlink(join(dir, 'nested', '.git'), join(dir, 'metadata'), process.platform === 'win32' ? 'junction' : 'dir')
    await expect(createDocument(dir, 'metadata/file.xlsx', TABLE)).rejects.toThrow('inside the working folder')
    await createDocument(dir, 'Supplies.xlsx', TABLE)
    const before = await readFile(join(dir, 'Supplies.xlsx'))
    await expect(createDocument(dir, 'Supplies.xlsx', { columns: ['Item'], rows: [[{}]] })).rejects.toThrow('Provide columns')
    await expect(createDocument(dir, 'Supplies.xlsx', { ...TABLE, totals: ['Missing'] })).rejects.toThrow('Provide totals')
    expect(await readFile(join(dir, 'Supplies.xlsx'))).toEqual(before)
    await expect(previewArtifact({ dir, name: '../Supplies.xlsx' })).rejects.toThrow('outside the working folder')
  })
})
