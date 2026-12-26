import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { renderMarkdown } from './Markdown'

describe('markdown parse cache', () => {
  it('a finished answer is parsed once: the same text gives the same tree', () => {
    const text = '## Hello\n\nSome **bold** text and `code`.\n\n```ts\nconst a = 1\n```'
    expect(renderMarkdown(text)).toBe(renderMarkdown(text))
  })
  it('a streaming answer (cache off) is parsed fresh every time', () => {
    const text = 'Still typing...'
    expect(renderMarkdown(text, false)).not.toBe(renderMarkdown(text, false))
  })
})

describe('answer formatting', () => {
  it('lets each paragraph choose its direction without replacing literal punctuation', () => {
    const body = renderToStaticMarkup(renderMarkdown('¡Hola! ‼ !! ❤️ “Ahoj, Ľubo.”\n\nمرحبا Tinihero 123!'))
    expect(body).toContain('<p dir="auto">¡Hola! ‼ !! ❤️ “Ahoj, Ľubo.”</p>')
    expect(body).toContain('<p dir="auto">مرحبا Tinihero 123!</p>')
  })

  it('keeps table overflow local and footnote targets usable', () => {
    const body = renderToStaticMarkup(renderMarkdown('See note.[^one]\n\n| Label | Value |\n| --- | --- |\n| Žilina | 12 |\n\n[^one]: A footnote.'))
    expect(body).toContain('data-md-table')
    expect(body).toContain('data-footnote-ref')
    expect(body).toContain('id="user-content-fnref-one"')
    expect(body).toContain('data-footnote-backref')
  })
})
