import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { guardHookCommand } from './engines/claude/launch'
import { htmlToMarkdown as webMarkdown } from './browser/bin/web-lib.mjs'
import { chunkText } from './knowledge/chunk'
import { extractFile, htmlToMarkdown } from './knowledge/extract'
import { writeZip } from './knowledge/zip'
import { helmToolsName } from './native-tools'
import { findGitBash } from './platform'
import { scanWorkspace } from './wiki/scanner'

const binary = join(process.cwd(), 'native', 'helm-tools', 'target', 'release', helmToolsName())
const built = existsSync(binary)

/** Through a file, never `input`: a large one now and then freezes spawnSync on macOS 27 (docs/HANDOFF-hung-step.md). */
function tool(args: string[], input?: string | Buffer) {
  const dir = mkdtempSync(join(tmpdir(), 'helm-tool-'))
  try {
    const file = join(dir, 'input')
    if (input !== undefined) writeFileSync(file, input)
    const r = spawnSync(binary, input === undefined ? args : [...args, '--file', file], { maxBuffer: 1 << 29, windowsHide: true, timeout: 120_000, killSignal: 'SIGKILL' })
    expect(r.status, r.error?.message ?? r.stderr?.toString()).toBe(0)
    return r.stdout.toString('utf8')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** A small seeded generator, so a failure can be reproduced. */
function rng(seed: number) {
  let s = seed
  return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296
}

const FRAGMENTS = [
  '<p>', '</p>', '<div class="a">', '</div>', '<br>', '<BR/>', '<br />', '<li>', '<li class=x>', '</li>', '<ul>', '</ul>', '<td>', '</td>', '<th>', '</th>', '<tr>', '</tr>', '<table>', '</table>',
  '<h1>', '</h1>', '<h2 id="x">', '</h2>', '<H3>', '</H3>', '<h6>', '<pre>', '</pre>', '<pre class="y">', '<code>', '</code>', '<CODE x=1>', '<a href="/rel?a=1&amp;b=2">', '<a href=\'http://x.test/a b\'>', '<a href="#top">', '<a href="javascript:void(0)">', '<a>', '</a>', '<img alt="Pic" src=x>', '<img alt=" ">', '<img src=y>',
  '<script>', '</script>', '<SCRIPT src=x>', '<style>', '</style>', '<nav>', '</nav>', '<footer>', '</footer>', '<aside>', '</aside>', '<form>', '</form>', '<button>', '</button>', '<select>', '</select>', '<svg>', '</svg>', '<head>', '</head>', '<noscript>', '</noscript>', '<template>', '</template>', '<iframe>', '</iframe>', '<canvas>', '</canvas>',
  '<header>', '</header>', '<header class=h>', '<main>', '</main>', '<article>', '</article>', '<body>', '</body>', '<BODY class=z>', '<html>', '</html>', '<title>', '</title>', '<meta property="og:title" content="OG &amp; T">', '<section>', '</section>', '<blockquote>', '</blockquote>', '<figure>', '</figure>', '<figcaption>', '</figcaption>', '<dl>', '<dt>', '<dd>', '</dl>',
  '<!-- c -->', '<!--', '-->', '<', '>', '<>', '< p>', '<hr>', '<preview>', '<link rel=x>', '<header1>', '<scripty>',
  '&amp;', '&lt;', '&gt;', '&quot;', '&apos;', '&nbsp;', '&mdash;', '&hellip;', '&copy;', '&bull;', '&laquo;', '&#65;', '&#x41;', '&#X41;', '&#128512;', '&#0;', '&#x110000;', '&#99999999999999999999;', '&unknown;', '&;', '&#;', '&AMP;',
  'word', 'Two words', ' ', '  ', '\t', '\n', '\n\n', '\n\n\n\n', '\r\n', ' ', ' ', '﻿', '\u0085', 'café', '\u{1F600}', '|', '- ', '#', '`', '```', 'x'.repeat(420)
]

function randomHtml(seed: number, parts: number) {
  const r = rng(seed)
  let out = ''
  for (let i = 0; i < parts; i++) out += FRAGMENTS[Math.floor(r() * FRAGMENTS.length)]
  return out
}

const CHUNK_PARTS = ['# Title', '## Sub', '####### not', '#nope', '# ', '```', '~~~', '   ```js', 'A line.', 'Short', 'x'.repeat(300), 'y'.repeat(1700), 'z'.repeat(3500), '| a | b |', '', '', '   ', '\t', '\r', 'café   x', ' ', '\u{1F600}'.repeat(5), '- item']
function randomText(seed: number, lines: number, sep = '\n') {
  const r = rng(seed)
  return Array.from({ length: lines }, () => CHUNK_PARTS[Math.floor(r() * CHUNK_PARTS.length)]).join(r() < 0.1 ? '\r\n' : sep)
}

const FIXED_HTML = [
  '',
  '<html><head><title>T</title></head><body><main><h1>Hello</h1><p>World &amp; more</p></main></body></html>',
  '<title> a\n b </title><article>short</article><article>a much longer article</article>',
  '<main>m</main><body>b</body>',
  '<body>one</body><body>two</body>',
  '<header><h1>Keep</h1><a>menu</a></header><header><a>drop</a></header><p>x</p>',
  '<pre>a<b>c</b>\n&lt;d&gt;</pre><code>x<i>y</i></code>',
  '<ul><li><li>real</ul>',
  '<table><tr><td>a</td><th>b</th></tr></table>',
  '<script>never closed',
  '<SCRIPT>x</script>after',
  '<h1>one</h2><h2>two</h2>',
  '<a href="https://x.test/a">link <b>bold</b></a> <a href="">none</a> <a href="#x">hash</a>',
  `<article>${'long text '.repeat(60)}</article><article>${'longer text '.repeat(60)}</article>`,
  `<main>${'main text '.repeat(60)}</main>`,
  '<article>too short</article><body><nav>menu</nav><p>body text</p></body>'
]

describe.skipIf(!built)('Rust gives the same text as TypeScript', () => {
  const dir = mkdtempSync(join(tmpdir(), 'helm-parity-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  const nativeMd = (html: string) => JSON.parse(tool(['html-md'], html))
  const nativeWeb = (html: string, base = 'https://example.test/dir/page.html') => JSON.parse(tool(['html-web', '--base', base], html))
  const nativeChunks = (text: string, table = false) =>
    tool(table ? ['chunk', '--table'] : ['chunk'], text)
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l))
  const FUZZ = 400

  it.each(FIXED_HTML.map((h, i) => [i, h] as const))('knowledge html, fixed case %i', (_i, html) => {
    expect(nativeMd(html)).toEqual(htmlToMarkdown(html))
  })
  it.each(FIXED_HTML.map((h, i) => [i, h] as const))('web html, fixed case %i', (_i, html) => {
    expect(nativeWeb(html)).toEqual(webMarkdown(html, 'https://example.test/dir/page.html'))
  })
  it(`knowledge html, ${FUZZ} random documents`, () => {
    for (let seed = 1; seed <= FUZZ; seed++) {
      const html = randomHtml(seed, 5 + (seed % 120))
      expect(nativeMd(html), `seed ${seed}`).toEqual(htmlToMarkdown(html))
    }
  }, 120_000)
  it(`web html, ${FUZZ} random documents`, () => {
    for (let seed = 1; seed <= FUZZ; seed++) {
      const html = randomHtml(seed + 10_000, 5 + (seed % 120))
      expect(nativeWeb(html), `seed ${seed}`).toEqual(webMarkdown(html, 'https://example.test/dir/page.html'))
    }
  }, 120_000)
  it('web html resolves links the way URL does', () => {
    const html = '<body>' + ['/a', 'b/c', '../d', '?q=1', 'http://O.test:80/%7Ex/../y', 'mailto:a@b.c', 'https://example.test/café x', 'http://[bad', '//other.test/z'].map((h, i) => `<a href="${h}">l${i}</a>`).join(' ') + '</body>'
    expect(nativeWeb(html)).toEqual(webMarkdown(html, 'https://example.test/dir/page.html'))
    expect(nativeWeb(html, 'not a url')).toEqual(webMarkdown(html, 'not a url'))
  })

  it.each([
    ['empty', ''],
    ['one line', 'hello'],
    ['headings', '# A\n\ntext\n\n## B\n\nmore'],
    ['fence keeps blank lines', '```\na\n\nb\n```\n\nc'],
    ['crlf and cr', 'a\r\nb\rc\r\n\r\nd'],
    ['long block', Array.from({ length: 200 }, (_, i) => `line ${i} of the block`).join('\n')],
    ['very long line', 'q'.repeat(5000)]
  ])('chunks: %s', (_name, text) => {
    expect(nativeChunks(text)).toEqual(chunkText(text))
    expect(nativeChunks(text, true)).toEqual(chunkText(text, { table: true }))
  })
  it(`chunks, ${FUZZ} random documents, both modes`, () => {
    const noSplitPair = (t: string) => !/[\ud800-\udbff]/.test(t) || !t.split('\n').some((l) => l.length > 1600 && /[\ud800-\udfff]/.test(l))
    let compared = 0
    for (let seed = 1; seed <= FUZZ; seed++) {
      const text = randomText(seed, 5 + (seed % 200))
      if (!noSplitPair(text)) continue
      compared++
      expect(nativeChunks(text), `seed ${seed}`).toEqual(chunkText(text))
      expect(nativeChunks(text, true), `seed ${seed}`).toEqual(chunkText(text, { table: true }))
    }
    expect(compared).toBeGreaterThan(FUZZ / 2)
  }, 120_000)

  const book = (files: Record<string, string>, name: string) => {
    const f = join(dir, name)
    writeFileSync(f, writeZip(files))
    return f
  }
  const nativeXlsx = (path: string) => JSON.parse(tool(['xlsx', path])).text as string
  it('xlsx: shared and inline strings, entities, empty cells, sheet order and names', async () => {
    const f = book(
      {
        'xl/workbook.xml': '<workbook><sheets><sheet name="First &amp; one" sheetId="1"/><sheet name="Two" sheetId="2"/></sheets></workbook>',
        'xl/sharedStrings.xml': '<sst><si><t>Name</t></si><si><r><t xml:space="preserve">Rich </t></r><r><t>text</t></r></si><si><t>a &lt; b &#65; &#x42;</t></si></sst>',
        'xl/worksheets/sheet10.xml': '<sheetData><row r="1"><c r="A1"><v>ten</v></c></row></sheetData>',
        'xl/worksheets/sheet2.xml': '<sheetData><row r="1"><c r="A1"><v>two</v></c><c r="B1"/></row></sheetData>',
        'xl/worksheets/sheet1.xml': '<sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>inl &amp; ine</t></is></c><c r="B2"><v>12.5</v></c><c r="C2" t="s"><v>2</v></c><c r="D2" t="s"><v>99</v></c><c r="E2"/></row><row r="3"><c r="A3"/></row><row/></sheetData>'
      },
      'a.xlsx'
    )
    const text = await extractFile(f, 'xlsx')
    expect(text).toContain('First & one')
    expect(nativeXlsx(f)).toBe(text)
  })
  it('xlsx: a deflated zip reads the same', async () => {
    const { deflateRawSync } = await import('node:zlib')
    const stored = writeZip({ 'xl/worksheets/sheet1.xml': '<row r="1"><c r="A1"><v>deflated</v></c></row>' })
    // Rewrite the only entry as deflated: method 8, sizes and offsets updated.
    const raw = Buffer.from('<row r="1"><c r="A1"><v>deflated</v></c></row>')
    const packed = deflateRawSync(raw)
    const nameLen = 'xl/worksheets/sheet1.xml'.length
    const local = Buffer.alloc(30 + nameLen)
    stored.copy(local, 0, 0, 30 + nameLen)
    local.writeUInt16LE(8, 8)
    local.writeUInt32LE(packed.length, 18)
    const central = Buffer.from(stored.subarray(30 + nameLen + raw.length))
    central.writeUInt16LE(8, 10)
    central.writeUInt32LE(packed.length, 20)
    central.writeUInt32LE(30 + nameLen + packed.length, 46 + nameLen + 16)
    const f = join(dir, 'd.xlsx')
    writeFileSync(f, Buffer.concat([local, packed, central]))
    expect(nativeXlsx(f)).toBe(await extractFile(f, 'xlsx'))
    expect(nativeXlsx(f)).toContain('deflated')
  })
  it('a bad file is refused, so TypeScript writes the error', () => {
    const f = join(dir, 'bad.xlsx')
    writeFileSync(f, 'not a zip')
    expect(spawnSync(binary, ['xlsx', f]).status).toBe(1)
  })

  it('a 50 MB page full of unclosed tags stays linear', () => {
    const html = Buffer.from('<script <style <pre <article <h1 <a href="x" <!-- <code '.repeat(950_000))
    expect(html.length).toBeGreaterThan(50_000_000)
    const t = performance.now()
    expect(JSON.parse(tool(['html-md'], html))).toHaveProperty('markdown')
    const web = JSON.parse(tool(['html-web', '--base', 'https://x.test/'], html))
    expect(web).toHaveProperty('markdown')
    expect(performance.now() - t).toBeLessThan(120_000)
  }, 200_000)
})

describe.skipIf(!built)('the app uses the binary, and falls back', () => {
  const saved = { bin: process.env.HELM_TOOLS_BIN, min: process.env.HELM_NATIVE_MIN }
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'helm-native-'))
    process.env.HELM_NATIVE_MIN = '0'
  })
  afterEach(() => {
    for (const [k, v] of [['HELM_TOOLS_BIN', saved.bin], ['HELM_NATIVE_MIN', saved.min]] as const) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    rmSync(dir, { recursive: true, force: true })
  })
  const useBinary = () => (process.env.HELM_TOOLS_BIN = binary)
  const noBinary = () => delete process.env.HELM_TOOLS_BIN
  const brokenBinary = () => (process.env.HELM_TOOLS_BIN = join(dir, 'no-such-binary.exe'))

  it('extractFile on html: binary, none and broken all agree', async () => {
    const f = join(dir, 'p.html')
    writeFileSync(f, '<title>t</title><main><h1>Head</h1><p>Body</p></main>')
    useBinary()
    const a = await extractFile(f, 'html')
    noBinary()
    const b = await extractFile(f, 'html')
    brokenBinary()
    const c = await extractFile(f, 'html')
    expect(a).toBe(b)
    expect(c).toBe(b)
    expect(a).toContain('# Head')
  })
  it('a spreadsheet the binary refuses still gets TypeScript\'s error', async () => {
    const f = join(dir, 'bad.xlsx')
    writeFileSync(f, writeZip({ 'other.txt': 'x' }))
    useBinary()
    await expect(extractFile(f, 'xlsx')).rejects.toThrow('This spreadsheet has no sheets inside.')
  })

  function tree(root: string) {
    const out: Record<string, string> = {}
    const walk = (d: string, rel: string) => {
      for (const n of readdirSync(d).sort()) {
        const p = join(d, n)
        const r = rel ? `${rel}/${n}` : n
        if (statSync(p).isDirectory()) walk(p, r)
        else out[r] = readFileSync(p, 'utf8')
      }
    }
    walk(root, '')
    return out
  }
  function workspace(root: string) {
    mkdirSync(join(root, 'src', 'deep'), { recursive: true })
    mkdirSync(join(root, 'node_modules', 'x'), { recursive: true })
    mkdirSync(join(root, '.helm', 'wiki'), { recursive: true })
    mkdirSync(join(root, 'empty'))
    writeFileSync(join(root, 'README.md'), 'hello')
    writeFileSync(join(root, 'src', 'a.ts'), 'code')
    writeFileSync(join(root, 'src', 'deep', 'b.txt'), 'x'.repeat(1000))
    writeFileSync(join(root, 'src', 'binary.txt'), Buffer.from([65, 0, 66]))
    writeFileSync(join(root, 'src', 'late-zero.txt'), Buffer.concat([Buffer.alloc(9000, 65), Buffer.from([0])]))
    writeFileSync(join(root, 'src', 'huge.txt'), 'x'.repeat(401 * 1024))
    writeFileSync(join(root, 'src', 'pic.png'), 'x')
    writeFileSync(join(root, '.env'), 'SECRET=1')
    writeFileSync(join(root, 'package-lock.json'), '{}')
    writeFileSync(join(root, 'node_modules', 'x', 'i.js'), 'x')
    writeFileSync(join(root, '.helm', 'wiki', 'p.md'), 'x')
    writeFileSync(join(root, 'café name.txt'), 'x')
    try {
      symlinkSync(join(root, 'README.md'), join(root, 'link.md'))
    } catch {
      // creating links needs a privilege on Windows
    }
  }
  it('scanWorkspace, not a repo: the same result', async () => {
    workspace(dir)
    useBinary()
    const a = await scanWorkspace(dir)
    noBinary()
    const b = await scanWorkspace(dir)
    expect(a).toEqual(b)
    expect(a.files.map((f) => f.path)).toContain('src/deep/b.txt')
    expect(a.files.map((f) => f.path)).not.toContain('src/binary.txt')
    expect(a.isRepo).toBe(false)
  })
  it('scanWorkspace, a git repo: the same result', async () => {
    workspace(dir)
    spawnSync('git', ['init', '-q'], { cwd: dir })
    writeFileSync(join(dir, '.gitignore'), 'src/deep\n')
    useBinary()
    const a = await scanWorkspace(dir)
    noBinary()
    const b = await scanWorkspace(dir)
    brokenBinary()
    const c = await scanWorkspace(dir)
    expect(a).toEqual(b)
    expect(c).toEqual(b)
    expect(a.isRepo).toBe(true)
    expect(a.files.map((f) => f.path)).not.toContain('src/deep/b.txt')
  })

  const sh = process.platform === 'win32' ? findGitBash(process.env) : '/bin/sh'
  it.skipIf(!sh)('the native guard hook blocks with exit 2 when Tinihero is gone', () => {
    const cmd = guardHookCommand('http://127.0.0.1:1/t', { node: 'unused', script: 'unused', native: binary }, process.platform === 'win32')
    expect(cmd).toContain('guard-hook')
    const r = spawnSync(sh!, ['-c', cmd], { input: '{}', encoding: 'utf8', windowsHide: true })
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('could not check')
  })
})
