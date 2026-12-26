import { describe, expect, it } from 'vitest'
import { MAX_TURN_CARDS, resultFiles, setTitle, turnResults, type ArtifactWords } from './artifacts'
import type { FileChange } from './engine'

const f = (name: string, status: FileChange['status'] = 'added'): FileChange => ({ path: name, name, status, adds: 1, dels: 0 })
const many = (n: number, name: (i: number) => string) => Array.from({ length: n }, (_, i) => f(name(i)))
const titles = (files: FileChange[], words?: ArtifactWords) => {
  const { shown, more } = turnResults(files, words)
  return { shown: shown.map((r) => (r.kind === 'set' ? setTitle(r.set) : r.file.name)), more: more.map((r) => (r.kind === 'set' ? setTitle(r.set) : r.file.name)) }
}

describe('what a turn shows', () => {
  it('many files of one kind in one folder are one result, three are not', () => {
    expect(titles(many(3, (i) => `cards/${i}.png`)).shown).toEqual(['cards/0.png', 'cards/1.png', 'cards/2.png'])
    expect(titles(many(4, (i) => `cards/${i}.png`)).shown).toEqual(['4 PNG files in cards'])
    expect(titles([...many(2, (i) => `${i}.jpg`), ...many(2, (i) => `x${i}.jpeg`)]).shown).toEqual(['4 JPG files'])
    expect(titles(many(1200, (i) => `invoices/${i}.pdf`)).shown).toEqual(['1,200 PDF files in invoices'])
    expect(setTitle({ folder: 'a', label: 'SVG', files: many(499, String) }, true)).toBe('499+ SVG files in a')
  })

  it('never more than the limit: the page and documents first, the rest behind one row, nothing lost', () => {
    const files = [...many(300, (i) => `set${i}/a.png`), f('index.html'), f('report.pdf')]
    const { shown, more } = turnResults(files)
    expect(shown).toHaveLength(MAX_TURN_CARDS)
    expect(titles(files).shown).toEqual(['set0/a.png', 'set1/a.png', 'index.html', 'report.pdf'])
    expect(resultFiles(shown) + resultFiles(more)).toBe(302)
  })

  it('files a project needs are not results; a picture somebody asked for is', () => {
    const site = [f('index.html'), f('style.css'), f('images/hero.png'), f('logo.ico'), f('src/a.png')]
    expect(titles(site.filter((x) => x.name !== 'style.css')).shown).toEqual(['index.html'])
    expect(titles([f('index.html'), f('images/hero.png')], { delivered: (x) => x.name.endsWith('hero.png') }).shown).toEqual(['index.html', 'images/hero.png'])
    // No project in the turn: a folder called images is just where the pictures went.
    expect(titles([f('images/cat.png'), f('assets/dog.png'), f('Notes.docx')]).shown).toEqual(['images/cat.png', 'assets/dog.png', 'Notes.docx'])
    expect(titles([...many(50, (i) => `node_modules/x/${i}.svg`), f('vendor/manual.pdf'), f('node_modules/x/index.html')]).shown).toEqual([])
    expect(titles([f('index.html'), ...many(50, (i) => `dist/assets/${i}.svg`), f('dist/index.html'), f('dist/app.zip')]).shown).toEqual(['index.html', 'dist/app.zip'])
  })

  it('a site of many pages shows its index and the set of the others', () => {
    expect(titles([f('index.html'), ...many(12, (i) => `page${i}.html`)]).shown).toEqual(['index.html', '12 HTML files'])
  })

  it('a file the user named keeps its card, a long list of names is still a set', () => {
    const files = many(20, (i) => `icons/${i}.svg`)
    expect(titles(files, { named: (x) => x.name === 'icons/7.svg' }).shown).toEqual(['icons/7.svg', '19 SVG files in icons'])
    expect(titles(files, { named: () => true }).shown).toEqual(['20 SVG files in icons'])
  })
})
