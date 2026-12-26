import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { knowledgeMentions } from '@shared/knowledge'
import { chunkText } from './chunk'
import { extractFile, htmlToMarkdown, kindOfFile } from './extract'
import { ftsQuery } from './index-db'
import { KnowledgeError, KnowledgeStore, safeName } from './store'
import { makeDocx, makePdf, makePptx, makeXlsx, writeFixtureFolder } from './testing'
import { readZip, writeZip } from './zip'

let tmp: string
let root: string
let store: KnowledgeStore
const pages: Record<string, { contentType: string; body: string | Buffer }> = {}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'helm-kb-'))
  root = join(tmp, 'Knowledge')
  let t = 1_000
  store = new KnowledgeStore({
    root,
    now: () => ++t,
    fetchPage: async (url) => {
      const p = pages[url]
      if (!p) throw new Error('offline')
      return { url, contentType: p.contentType, body: Buffer.isBuffer(p.body) ? p.body : Buffer.from(p.body) }
    }
  })
})
afterEach(() => {
  store.close()
  rmSync(tmp, { recursive: true, force: true })
})

describe('extraction', () => {
  it('reads every supported kind', async () => {
    const dir = writeFixtureFolder(tmp)
    const text = async (f: string) => extractFile(join(dir, f), kindOfFile(f)!)
    expect(await text('handbook.md')).toContain('full refund within 14 days')
    expect(await text('notes.txt')).toContain('Bubbles')
    expect(await text('prices.csv')).toContain('cinnamon swirl,4.20')
    expect(await text('oven.py')).toMatch(/^```py\n[\s\S]*230 degrees/)
    const html = await text('about.html')
    expect(html).toContain('# Our story')
    expect(html).toContain('Marsh family & friends')
    expect(html).toContain('- Fresh rye')
    expect(html).not.toMatch(/tracking|Home \| Shop|Copyright/)
    expect(await text('safety.pdf')).toContain('pistachio products are made on a separate line')
    const docx = await text('training.docx')
    expect(docx).toContain('# New staff training')
    expect(docx).toContain('## Knife safety')
    expect(docx).toContain('shadows the head baker')
    expect(await text('suppliers.xlsx')).toContain('## Suppliers\n\nSupplier | Product\nMillbrook Farm | stoneground flour')
    const pptx = await text('pitch.pptx')
    expect(pptx).toContain('## Slide 2')
    expect(pptx).toContain('Volume discount from 40 loaves')
    expect(await text('logo.png')).toBe('')
    expect(kindOfFile('tool.exe')).toBeNull()
  })

  it('round-trips its own zip writer and refuses non-zips', () => {
    const z = readZip(writeZip({ 'a.txt': 'hello', 'b/c.xml': '<x/>' }))
    expect(z.get('a.txt')?.toString()).toBe('hello')
    expect(z.get('b/c.xml')?.toString()).toBe('<x/>')
    expect(() => readZip(Buffer.from('nope'))).toThrow(/not a zip/)
  })

  it('a PDF without text and a broken Word file give plain-English errors', async () => {
    writeFileSync(join(tmp, 'bad.docx'), 'not a zip')
    await expect(extractFile(join(tmp, 'bad.docx'), 'docx')).rejects.toThrow(/Could not read its text/)
    writeFileSync(join(tmp, 'empty.pdf'), makePdf([]))
    await expect(extractFile(join(tmp, 'empty.pdf'), 'pdf')).rejects.toThrow(/no text layer/)
  })

  it('html: picks the article, keeps a header with the title, decodes entities', () => {
    const r = htmlToMarkdown(
      '<html><head><title>T &amp; Co</title></head><body><header><a>Menu</a></header><article><header><h1>Big</h1></header><p>Body&nbsp;text &#8212; ok</p><pre><code>x &lt; 1</code></pre></article><article><p>tiny</p></article></body></html>'
    )
    expect(r.title).toBe('T & Co')
    expect(r.markdown).toContain('# Big')
    expect(r.markdown).toContain('Body text — ok')
    expect(r.markdown).toContain('```\nx < 1\n```')
    expect(r.markdown).not.toContain('Menu')
    expect(r.markdown).not.toContain('tiny')
  })
})

describe('chunking', () => {
  it('cuts on paragraphs, keeps the heading and the start line', () => {
    const para = (n: number) => `Paragraph ${n} ` + 'word '.repeat(60)
    const text = `# Title\n\n${para(1)}\n\n${para(2)}\n\n## Second\n\n${para(3)}\n\n${para(4)}\n\n${para(5)}`
    const chunks = chunkText(text)
    expect(chunks.length).toBe(2)
    expect(chunks[0]).toMatchObject({ line: 1, heading: 'Title' })
    const second = chunks.find((c) => c.text.startsWith('## Second'))!
    expect(second.heading).toBe('Second')
    expect(second.line).toBe(7)
    expect(chunks.every((c) => c.text.length <= 1700)).toBe(true)
  })

  it('a long CSV repeats its header row in every chunk', () => {
    const csv = 'name,price\n' + Array.from({ length: 200 }, (_, i) => `item number ${i},${i}.00`).join('\n')
    const chunks = chunkText(csv, { table: true })
    expect(chunks.length).toBeGreaterThan(2)
    expect(chunks.every((c) => c.text.startsWith('name,price\n'))).toBe(true)
  })

  it('a code fence with blank lines stays in one block', () => {
    const chunks = chunkText('```\na\n\nb\n```')
    expect(chunks).toHaveLength(1)
  })
})

describe('KnowledgeStore', () => {
  it('creates a base as a plain folder; names are unique; rename moves the folder', () => {
    const b = store.create('Bakery handbook', 'library')
    expect(existsSync(join(root, 'Bakery handbook', 'knowledge.json'))).toBe(true)
    expect(b).toMatchObject({ name: 'Bakery handbook', icon: 'library', sources: [], workspaces: [], chats: [] })
    expect(() => store.create('bakery HANDBOOK')).toThrow(KnowledgeError)
    expect(() => store.create('   ')).toThrow(/name/)
    const r = store.update(b.id, { name: 'Shop: notes?' })
    expect(r.dir).toBe(join(root, 'Shop notes'))
    expect(existsSync(join(root, 'Bakery handbook'))).toBe(false)
    expect(store.list().map((x) => x.name)).toEqual(['Shop: notes?'])
    expect(safeName('CON')).toBe('Untitled')
    expect(safeName('a/b\\c. ')).toBe('a b c')
  })

  it('ingests a folder: every kind indexed, junk skipped, grouped by folder, extracted text cached as .md', async () => {
    const b = store.create('Bakery')
    const src = writeFixtureFolder(tmp)
    const r = await store.addPaths(b.id, [src])
    const byTitle = Object.fromEntries(r.base.sources.map((s) => [s.title, s]))
    expect(Object.keys(byTitle).sort()).toEqual(
      ['about.html', 'focaccia.md', 'handbook.md', 'logo.png', 'notes.txt', 'oven.py', 'pitch.pptx', 'prices.csv', 'safety.pdf', 'suppliers.xlsx', 'training.docx'].sort()
    )
    expect(r.skipped).toEqual(['tool.exe: this kind of file is not supported'])
    expect(byTitle['focaccia.md']).toMatchObject({ path: 'files/Bakery docs/recipes/focaccia.md', group: 'Bakery docs', kind: 'markdown' })
    expect(byTitle['logo.png']).toMatchObject({ kind: 'image', chunks: 0 })
    for (const s of r.base.sources.filter((x) => x.kind !== 'image')) expect(s.chunks, s.title).toBeGreaterThan(0)
    const pdf = byTitle['safety.pdf']!
    expect(pdf.textPath).toBe(`text/${pdf.id}.md`)
    expect(readFileSync(join(r.base.dir, 'text', `${pdf.id}.md`), 'utf8')).toContain('pistachio')
    expect(byTitle['handbook.md']!.textPath).toBeUndefined()
    expect(store.search('zebracorn', [b.id])).toEqual([])
    expect(r.base.bytes).toBeGreaterThan(1000)
    // The originals are untouched; the copies live in the base.
    expect(existsSync(join(src, 'handbook.md'))).toBe(true)
    expect(existsSync(join(r.base.dir, 'files', 'Bakery docs', 'handbook.md'))).toBe(true)
  })

  it('search ranks the right source first (BM25) and only in the given bases', async () => {
    const b = store.create('Bakery')
    const other = store.create('Other')
    await store.addPaths(b.id, [writeFixtureFolder(tmp)])
    await store.addNote(other.id, 'Refunds elsewhere', 'Our other shop never gives a refund.')
    const top = (q: string, ids = [b.id]) => store.search(q, ids)[0]
    expect(top('what is the refund policy for damaged cakes')).toMatchObject({ title: 'handbook.md', ref: 'Bakery/files/Bakery docs/handbook.md' })
    expect(top('refund policy')!.text).toContain('14 days')
    expect(top('pistachio allergen')!.title).toBe('safety.pdf')
    expect(top('who supplies the flour')!.title).toBe('suppliers.xlsx')
    expect(top('knife safety training')!.title).toBe('training.docx')
    expect(top('volume discount loaves')!.title).toBe('pitch.pptx')
    expect(top('baguette price')!.title).toBe('prices.csv')
    expect(top('deck oven temperature preheat')!.title).toBe('oven.py')
    expect(top('rosemary focaccia proofing')!.title).toBe('focaccia.md')
    expect(top('founded marsh family')!.title).toBe('about.html')
    // Stemming: "refunds" finds "refund".
    expect(top('refunds')!.title).toBe('handbook.md')
    // Bases not asked for are never searched.
    expect(store.search('refund', [other.id]).every((h) => h.baseId === other.id)).toBe(true)
    expect(store.search('refund', [])).toEqual([])
    // FTS syntax in a query is just words.
    expect(() => store.search('refund" OR NEAR(x', [b.id])).not.toThrow()
    expect(ftsQuery('what is the "refund" policy?')).toBe('"refund" OR "policy"')
  })

  it('adds a web page as readable markdown, a PDF link as a PDF, and refuses junk', async () => {
    const b = store.create('Web')
    pages['https://example.com/guide'] = {
      contentType: 'text/html; charset=utf-8',
      body: '<html><head><title>Croissant guide</title></head><body><nav>menu</nav><article><h1>Laminating</h1><p>Fold the butter block three times.</p></article></body></html>'
    }
    pages['https://example.com/spec.pdf'] = { contentType: 'application/pdf', body: makePdf(['Oven spec sheet', 'Max temperature 300 C']) }
    pages['https://example.com/blob'] = { contentType: 'application/octet-stream', body: 'xx' }
    const r = await store.addUrl(b.id, 'example.com/guide')
    const page = r.base.sources[0]!
    expect(page).toMatchObject({ kind: 'web', title: 'Croissant guide', url: 'https://example.com/guide', path: 'web/Croissant guide.md' })
    const md = readFileSync(join(r.base.dir, 'web', 'Croissant guide.md'), 'utf8')
    expect(md).toContain('Source: https://example.com/guide')
    expect(md).toContain('Fold the butter block')
    expect(md).not.toContain('menu')
    // Adding the same page again refreshes it instead of making a copy.
    await store.addUrl(b.id, 'https://example.com/guide')
    expect(store.get(b.id).sources.filter((s) => s.kind === 'web')).toHaveLength(1)
    const pdf = await store.addUrl(b.id, 'https://example.com/spec.pdf')
    expect(pdf.base.sources.find((s) => s.kind === 'pdf')).toMatchObject({ path: 'files/spec.pdf', url: 'https://example.com/spec.pdf' })
    expect(store.search('maximum temperature oven spec', [b.id])[0]!.title).toBe('spec.pdf')
    await expect(store.addUrl(b.id, 'https://example.com/blob')).rejects.toThrow(/not a page Tinihero can read/)
    await expect(store.addUrl(b.id, 'https://offline.test/')).rejects.toThrow(/Could not load that page/)
    await expect(store.addUrl(b.id, 'file:///etc/passwd')).rejects.toThrow(/Only http/)
  })

  it('pasted notes become .md files; remove deletes the copy and its index rows', async () => {
    const b = store.create('Notes')
    const r = await store.addNote(b.id, '', '# Wifi\n\nThe guest wifi password is on the till.')
    const s = r.base.sources[0]!
    expect(s).toMatchObject({ kind: 'note', title: 'Wifi', path: 'notes/Wifi.md' })
    const again = await store.addNote(b.id, 'Wifi', 'Second note')
    expect(again.base.sources.map((x) => x.path).sort()).toEqual(['notes/Wifi 2.md', 'notes/Wifi.md'])
    expect(store.search('guest wifi password', [b.id])[0]!.sourceId).toBe(s.id)
    store.removeSource(b.id, s.id)
    expect(existsSync(join(b.dir, 'notes', 'Wifi.md'))).toBe(false)
    expect(store.search('guest wifi password', [b.id]).some((h) => h.sourceId === s.id)).toBe(false)
    await expect(store.addNote(b.id, 'x', '  ')).rejects.toThrow(/empty/)
  })

  it('attach / detach: workspaces (and folders inside them) and single chats', () => {
    const a = store.create('A')
    const b = store.create('B')
    const ws = join(tmp, 'site')
    store.attachWorkspace(a.id, ws, true)
    store.attachWorkspace(a.id, ws + '/', true)
    expect(store.get(a.id).workspaces).toHaveLength(1)
    store.attachChat(b.id, 'chat_1', true)
    const names = (chat: string, dir?: string) => store.basesFor(chat, dir).map((x) => x.name).sort()
    expect(names('chat_1', ws)).toEqual(['A', 'B'])
    expect(names('chat_2', join(ws, 'src'))).toEqual(['A'])
    expect(names('chat_2', join(tmp, 'site-other'))).toEqual([])
    expect(names('chat_1')).toEqual(['B'])
    store.attachWorkspace(a.id, ws, false)
    store.forgetChat('chat_1')
    expect(names('chat_1', ws)).toEqual([])
  })

  it('read: by "<base>/<path>", by title; long text pages with an offset; images point at the file', async () => {
    const b = store.create('Bakery')
    await store.addPaths(b.id, [writeFixtureFolder(tmp)])
    const r = store.read('Bakery/files/Bakery docs/safety.pdf', [b.id])
    expect(r.text).toContain('Bakery/files/Bakery docs/safety.pdf')
    expect(r.text).toContain('pistachio')
    expect(store.read('handbook.md', [b.id]).source.title).toBe('handbook.md')
    expect(store.read('Bakery/files/Bakery docs/logo.png', [b.id]).text).toMatch(/is an image[\s\S]*logo\.png/)
    expect(() => store.read('Bakery/files/nope.md', [b.id])).toThrow(/knowledge_search/)
    expect(() => store.read('handbook.md', [])).toThrow()
    await store.addNote(b.id, 'Long', 'x'.repeat(30_000))
    const first = store.read('Bakery/notes/Long.md', [b.id])
    expect(first.text).toMatch(/more characters\. Read on with offset 24000/)
    expect(store.read('Bakery/notes/Long.md', [b.id], 24_000).text).not.toMatch(/more characters/)
  })

  it('rescan picks up edits, deletions and files dropped in with Finder', async () => {
    const b = store.create('Live')
    const src = join(tmp, 'one.md')
    writeFileSync(src, 'apple pie')
    await store.addPaths(b.id, [src])
    expect(await store.rescanAll()).toBe(false)
    const copy = join(b.dir, 'files', 'one.md')
    writeFileSync(copy, 'banana bread, a longer text now')
    writeFileSync(join(b.dir, 'files', 'dropped.txt'), 'cherry crumble')
    mkdirSync(join(b.dir, 'notes'), { recursive: true })
    writeFileSync(join(b.dir, 'notes', 'Hand note.md'), 'damson jam')
    expect(await store.rescan(b.id)).toBe(true)
    expect(store.search('banana', [b.id])).toHaveLength(1)
    expect(store.search('apple', [b.id])).toHaveLength(0)
    expect(store.search('cherry', [b.id])[0]!.title).toBe('dropped.txt')
    expect(store.search('damson', [b.id])[0]!.title).toBe('Hand note')
    rmSync(copy)
    await store.rescan(b.id)
    expect(store.get(b.id).sources.map((s) => s.title).sort()).toEqual(['Hand note', 'dropped.txt'])
    expect(store.search('banana', [b.id])).toHaveLength(0)
  })

  it('the index is a cache: a fresh store over the same folder finds the same things; deleting a base deletes only its folder', async () => {
    const b = store.create('Keep')
    const src = join(tmp, 'orig.md')
    writeFileSync(src, 'quince paste recipe')
    await store.addPaths(b.id, [src])
    store.close()
    rmSync(join(root, '.index.sqlite'), { force: true })
    rmSync(join(root, '.index.sqlite-wal'), { force: true })
    rmSync(join(root, '.index.sqlite-shm'), { force: true })
    store = new KnowledgeStore({ root })
    expect(store.search('quince', [b.id])).toHaveLength(0)
    await store.rescanAll()
    expect(store.search('quince', [b.id])).toHaveLength(1)
    store.remove(b.id)
    expect(existsSync(join(root, 'Keep'))).toBe(false)
    expect(existsSync(src)).toBe(true)
    expect(store.list()).toEqual([])
  })

  it('refuses files that are too big or already inside the Knowledge folder', async () => {
    const b = store.create('Big')
    const r = await store.addPaths(b.id, [join(root, 'Big', 'knowledge.json'), join(tmp, 'missing.md')])
    expect(r.added).toBe(0)
    expect(r.skipped).toEqual(['knowledge.json: already inside the Knowledge folder', 'missing.md: not found'])
  })
})

describe('@mentions', () => {
  it('finds bases named in the text, longest name first, whole names only', () => {
    const names = ['Bakery', 'Bakery handbook', 'Docs']
    expect(knowledgeMentions('use @bakery handbook please', names)).toEqual(['Bakery handbook'])
    expect(knowledgeMentions('(@Docs) and @Bakery.', names)).toEqual(['Bakery', 'Docs'])
    expect(knowledgeMentions('mail me@docs.example or @Docsy', names)).toEqual([])
  })
})

// Fixture builders stay importable (used by the e2e fixture too).
void makeDocx
void makeXlsx
void makePptx

describe('syncFolder (the API the Repo Wiki uses)', () => {
  it('creates a base mirroring a markdown folder, refreshes it, attaches it to the workspace', async () => {
    const wiki = join(tmp, 'Wiki', 'ws1')
    mkdirSync(join(wiki, 'modules'), { recursive: true })
    writeFileSync(join(wiki, 'overview.md'), '# Overview\n\nHarbor site is a bakery website.')
    writeFileSync(join(wiki, 'modules', 'cart.md'), '# Cart\n\nThe cart keeps loaves in localStorage.')
    writeFileSync(join(wiki, 'image.png'), 'x')
    const ws = join(tmp, 'harbor')
    const b = await store.syncFolder({ id: 'wiki-ws1', name: 'harbor wiki', dir: wiki, workspaceDir: ws })
    expect(b.id).toBe('wiki-ws1')
    expect(b.sources.map((s) => s.title).sort()).toEqual(['Cart', 'Overview'])
    expect(store.basesFor('any-chat', join(ws, 'src')).map((x) => x.id)).toEqual(['wiki-ws1'])
    expect(store.search('cart localStorage', ['wiki-ws1'])[0]!.ref).toBe('harbor wiki/files/modules/cart.md')
    // Refresh: one page changed, one gone, one new.
    writeFileSync(join(wiki, 'overview.md'), '# Overview\n\nHarbor site sells sourdough online.')
    rmSync(join(wiki, 'modules', 'cart.md'))
    writeFileSync(join(wiki, 'glossary.md'), '# Glossary\n\nLoaf: a bread.')
    const r = await store.syncFolder({ id: 'wiki-ws1', name: 'harbor wiki', dir: wiki, workspaceDir: ws })
    expect(r.sources.map((s) => s.title).sort()).toEqual(['Glossary', 'Overview'])
    expect(r.workspaces).toHaveLength(1)
    expect(store.search('cart', ['wiki-ws1'])).toEqual([])
    expect(store.search('sourdough', ['wiki-ws1'])[0]!.title).toBe('Overview')
    expect(() => store.create('x', 'book', 'wiki-ws1')).toThrow(/taken/)
  })
})
