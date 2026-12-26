import { describe, expect, it } from 'vitest'
import type { WikiPage, WikiState } from '@shared/wiki'
import { cleanFileLink, filterPages, isFileLink, roughTokens, runLine, treeRows, wikiStatus, withoutTitle } from './tree'

const p = (id: string, extra: Partial<WikiPage> = {}): WikiPage => ({ id, title: id, goal: '', sources: [], cites: [], status: 'done', ...extra })
const pages = [p('overview'), p('architecture'), p('module-a', { parent: 'architecture', title: 'Alpha folder' }), p('module-b', { parent: 'architecture' }), p('glossary')]

describe('wiki tree', () => {
  it('orders children under parents and folds', () => {
    expect(treeRows(pages).map((r) => `${r.depth}${r.hasKids ? '+' : ''}:${r.page.id}`)).toEqual(['0:overview', '0+:architecture', '1:module-a', '1:module-b', '0:glossary'])
    expect(treeRows(pages, new Set(['architecture'])).map((r) => r.page.id)).toEqual(['overview', 'architecture', 'glossary'])
  })
  it('search: titles first, then content hits', () => {
    expect(filterPages(pages, 'alpha').map((x) => x.id)).toEqual(['module-a'])
    expect(filterPages(pages, 'gloss', ['overview', 'glossary', 'gone']).map((x) => x.id)).toEqual(['glossary', 'overview'])
    expect(filterPages(pages, '  ')).toHaveLength(5)
  })
  it('status', () => {
    const st = (pg: WikiPage[], run = false) => ({ folder: '', isRepo: true, indexed: false, run: run ? { kind: 'generate', startedAt: 0, total: 1, done: 0, failed: 0, writing: [], phase: 'writing' } : null, wiki: { version: 1, id: '', dir: '', name: '', language: 'en', options: { autoUpdate: false, autoExport: false, citation: true }, commit: null, pages: pg } }) as WikiState
    expect(wikiStatus(null)).toBe('none')
    expect(wikiStatus(st(pages))).toBe('generated')
    expect(wikiStatus(st(pages, true))).toBe('running')
    expect(wikiStatus(st([p('a'), p('b', { status: 'planned' })]))).toBe('partial')
    expect(wikiStatus(st([p('a', { status: 'planned' })]))).toBe('stopped')
  })
  it('labels and links', () => {
    expect(runLine({ kind: 'generate', startedAt: 0, total: 9, done: 1, failed: 0, writing: ['A', 'B', 'C'], phase: 'writing' })).toBe('Writing A, B and 1 more')
    expect(runLine({ kind: 'generate', startedAt: 0, total: 0, done: 0, failed: 0, writing: [], phase: 'scanning' })).toBe('Reading the project')
    expect(roughTokens(12_300)).toBe('12k')
    expect(roughTokens(1_200_000)).toBe('1.2M')
    expect(withoutTitle('# Title\n\nBody\n')).toBe('Body\n')
    expect(isFileLink('src/a.ts')).toBe(true)
    expect(isFileLink('https://x.y')).toBe(false)
    expect(isFileLink('#top')).toBe(false)
    expect(isFileLink('/etc/passwd')).toBe(false)
    expect(isFileLink('../x')).toBe(false)
    expect(cleanFileLink('./src/a%20b.ts:12')).toBe('src/a b.ts')
  })
})
