import { createElement, Fragment } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { describe, expect, it } from 'vitest'
import { splitMarkdown } from './markdown-blocks'

const html = (md: string) => renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: [remarkGfm] }, md))
const htmlOfBlocks = (blocks: string[]) => renderToStaticMarkup(createElement(Fragment, null, ...blocks.map((b, i) => createElement(ReactMarkdown, { key: i, remarkPlugins: [remarkGfm] }, b))))
/** The newlines react-markdown puts between top-level blocks are not content. */
const norm = (s: string) => s.replace(/>\n+(?=<|&lt;)/g, '>').trim()

const DOCS: Record<string, string> = {
  paragraphs: 'One line\nstill one.\n\nTwo **bold** and `code`.\n\n\nThree.\n',
  headings: '# A\n\nText\n\n## B\n\nSetext\n===\n\nmore\n---\n\nend',
  'tight list then text': '- a\n- b\n\nAfter the list.\n\n1. x\n2. y\n',
  'loose list': '- a\n\n- b\n\n- c\n\nAfter.\n',
  'numbered list with gaps': '1. first\n\n2. second\n\n3. third\n\nDone.\n',
  'list with paragraphs and code': '- item\n\n  more of the item\n\n  ```js\n  const a = 1\n\n  const b = 2\n  ```\n\n- next\n\nOutside.\n',
  'nested list': '- a\n  - b\n\n    deep\n\n  - c\n- d\n\nx\n',
  'indented code': 'text\n\n    code\n\n    more code\n\nafter\n',
  'fence with blank lines': 'before\n\n```ts\nconst a = 1\n\n# not a heading\n\n- not a list\n```\n\nafter\n',
  'tilde and long fences': '~~~\na\n\n```\nb\n~~~\n\n````md\n```\nx\n\ny\n```\n````\n\nend\n',
  'unclosed fence': 'before\n\n```\ncode\n\nstill code\n',
  'backtick info string is not a fence': '``` a`b\n\nparagraph\n',
  blockquote: '> a\n> b\n\n> c\n\nd\n',
  table: '| a | b |\n|---|---|\n| 1 | 2 |\n\nafter **x**\n\n| c |\n|---|\n| 3 |\n',
  'thematic breaks': 'a\n\n---\n\nb\n\n***\n\n* * *\n\nc\n',
  'link reference across blocks': 'See [the docs][d].\n\nMore text.\n\n[d]: https://example.com\n',
  footnote: 'Claim[^1].\n\nMore.\n\n[^1]: The note.\n',
  'html comment across blanks': 'a\n\n<!-- x\n\ny -->\n\nb\n',
  'pre across blanks': 'a\n\n<pre>\n\nx\n\n</pre>\n\nb\n',
  'gfm bits': '~~gone~~ and https://example.com\n\n- [x] done\n- [ ] open\n\nend\n',
  'windows line endings': 'one\r\n\r\ntwo\r\n\r\n- a\r\n\r\n- b\r\n\r\nthree\r\n',
  'real answer': '## Fix\n\nHere is the change:\n\n```diff\n- old\n\n+ new\n```\n\n1. Run it.\n2. Check it:\n\n   ```sh\n   npm test\n   ```\n\nThat is **all**.\n'
}

describe('splitMarkdown', () => {
  it.each(Object.keys(DOCS))('%s: joined blocks are the text, at every length', (name) => {
    const doc = DOCS[name]!
    for (let n = 0; n <= doc.length; n++) expect(splitMarkdown(doc.slice(0, n)).join('')).toBe(doc.slice(0, n))
  })
  it.each(Object.keys(DOCS))('%s: blocks render exactly like the whole, at every length', (name) => {
    const doc = DOCS[name]!
    for (let n = 0; n <= doc.length; n++) {
      const text = doc.slice(0, n)
      expect(norm(htmlOfBlocks(splitMarkdown(text)))).toBe(norm(html(text)))
    }
  })
  it('really does cut, so finished blocks are not parsed again', () => {
    expect(splitMarkdown('# A\n\nText\n\n```\nx\n\ny\n```\n\nEnd')).toEqual(['# A\n\n', 'Text\n\n', '```\nx\n\ny\n```\n\n', 'End'])
  })
  it('earlier blocks do not change as text arrives', () => {
    const doc = DOCS['real answer']!
    let done: string[] = []
    for (let n = 0; n <= doc.length; n++) {
      const blocks = splitMarkdown(doc.slice(0, n)).slice(0, -1)
      expect(blocks.slice(0, Math.max(0, done.length - 1))).toEqual(done.slice(0, Math.max(0, done.length - 1)))
      done = blocks
    }
  })
  it('does not cut what reaches across blank lines', () => {
    for (const name of ['link reference across blocks', 'footnote', 'html comment across blanks', 'pre across blanks']) {
      expect(splitMarkdown(DOCS[name]!)).toEqual([DOCS[name]!])
    }
  })
  it('the empty answer is one empty block', () => expect(splitMarkdown('')).toEqual(['']))
})
