import { describe, expect, it } from 'vitest'
import { isLocalUrl, linkifyText, webHref } from './links'

describe('isLocalUrl', () => {
  it('local dev servers open in the panel', () => {
    for (const u of ['http://localhost:3000', 'http://127.0.0.1:8000/x', 'https://localhost/', 'http://0.0.0.0:5173', 'http://app.localhost:3000']) {
      expect(isLocalUrl(u)).toBe(true)
    }
  })
  it('everything else goes to the user\'s normal browser', () => {
    for (const u of [undefined, '', 'https://example.com', 'mailto:a@b.c', 'file:///etc/hosts', 'localhost:3000', 'http://localhost.evil.com']) {
      expect(isLocalUrl(u)).toBe(false)
    }
  })
})

describe('links in a person\'s message', () => {
  const links = (t: string) => linkifyText(t).filter((p) => p.href).map((p) => p.href)
  it('http, https and www. addresses', () => {
    expect(links('see https://example.com/a?b=1#c and http://x.io and www.example.org/y')).toEqual(['https://example.com/a?b=1#c', 'http://x.io/', 'https://www.example.org/y'])
  })
  it('no bare domains or file names', () => {
    expect(links('example.com README.md foo.bar/baz me@www.example.com xhttp://a.b')).toEqual([])
    expect(links('www. is not a link')).toEqual([])
  })
  it('trailing punctuation stays out of the link', () => {
    expect(links('(see https://a.io/b).')).toEqual(['https://a.io/b'])
    expect(links('go to https://a.io/b, then www.c.io.')).toEqual(['https://a.io/b', 'https://www.c.io/'])
  })
  it('an underscore at the end stays part of the address', () => {
    expect(links('https://a.io/b_')).toEqual(['https://a.io/b_'])
  })
  it('the parts join back to exactly the text', () => {
    const t = 'one (https://a.io/b), two www.c.io. three'
    expect(linkifyText(t).map((p) => p.text).join('')).toBe(t)
    expect(linkifyText('no links here')).toEqual([{ text: 'no links here' }])
  })
  it('only http and https ever open, shown as the real address', () => {
    expect(webHref('https://EXAMPLE.com/a b')).toBe('https://example.com/a%20b')
    for (const u of ['javascript:alert(1)', 'file:///etc/passwd', 'mailto:a@b.c', '/relative', '', undefined]) expect(webHref(u)).toBeNull()
  })
})
