import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { isScreenIn, shownAddress } from '@shared/dot-screen'
import { DESKTOP_START_URL, START_MANIFEST, RECENT_MAX, addRecent, botSvg, keepSite, siteHost, startPageHtml } from './start-page'

describe('a dot’s start page', () => {
  it('is dark, with its bot, its name, "Nothing open yet" and a box to search or type an address', () => {
    const html = startPageHtml({ name: 'Jeff', look: { color: 'pink', body: 'heart' }, recent: [] })
    expect(html).toMatch(/background:#161616/)
    expect(html).toContain('<h1>Jeff</h1>')
    expect(html).toContain('Nothing open yet')
    expect(html).toContain('placeholder="Search or type a web address"')
    expect(html).toContain('window.helmGo(value)')
    // The bot: its colour and two eyes.
    expect(html).toContain('fill="#ff2692"')
    expect(html.match(/<path [^>]*stroke-width="2"/g)?.length).toBe(1)
    // No Recent heading without sites.
    expect(html).not.toContain('Recent')
  })

  it('uses the same private page for the Chromium extension and native new tabs', () => {
    const manifest = JSON.parse(START_MANIFEST)
    const id = createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex').slice(0, 32)
      .replace(/./g, (digit) => String.fromCharCode(97 + Number.parseInt(digit, 16)))
    expect(DESKTOP_START_URL).toBe(`chrome-extension://${id}/${manifest.chrome_url_overrides.newtab}`)
    const html = startPageHtml({ name: 'Jeff', recent: [] }, true)
    expect(html).toContain('<script src="home.js"></script>')
    expect(html).not.toContain('window.helmGo(value)')
  })

  it('lists the sites it used last, escaped, with their host', () => {
    const html = startPageHtml({
      name: '<b>Bad</b>',
      recent: [
        { url: 'https://www.github.com/helm', title: 'Tinihero on GitHub' },
        { url: 'https://example.com/a?x="y"', title: '' }
      ]
    })
    expect(html).toContain('<h1>&#60;b&#62;Bad&#60;/b&#62;</h1>')
    expect(html).toContain('Recent')
    expect(html).toContain('Tinihero on GitHub')
    expect(html).toContain('<span class="h">github.com</span>')
    expect(html).toContain('href="https://example.com/a?x=&#34;y&#34;"')
    expect(html).not.toContain('x="y"')
  })

  it('draws every bot shape and colour without failing (unknown ones as the white circle)', () => {
    expect(botSvg(undefined, 40)).toContain('fill="#ffffff"')
    expect(botSvg({ color: 'nope', body: 'nope' }, 40)).toMatch(/^<svg /)
    expect(botSvg({ color: 'blue', body: 'splat' }, 40)).toContain('<path d="M')
  })

  it('keeps the newest web pages, one per address, at most six', () => {
    let list = addRecent([], { url: 'about:blank', title: 'x' })
    expect(list).toEqual([])
    list = addRecent(list, { url: 'chrome://settings', title: 'Settings' })
    expect(list).toEqual([])
    for (let i = 0; i < 8; i++) list = addRecent(list, { url: `https://site${i}.com/`, title: `Site ${i}` })
    expect(list).toHaveLength(RECENT_MAX)
    expect(list[0]!.url).toBe('https://site7.com/')
    list = addRecent(list, { url: 'https://site4.com/#top', title: 'Site 4 again' })
    expect(list[0]).toEqual({ url: 'https://site4.com/', title: 'Site 4 again' })
    expect(list.filter((s) => s.url === 'https://site4.com/')).toHaveLength(1)
    expect(keepSite('file:///etc/passwd')).toBe(false)
    expect(siteHost('not a url')).toBe('not a url')
  })
})

describe('the address bar and tabs on the screen socket', () => {
  it('accepts an address or words, and a tab id; nothing empty or huge', () => {
    expect(isScreenIn({ k: 'go', to: 'github.com' })).toBe(true)
    expect(isScreenIn({ k: 'go', to: 'best pizza near me' })).toBe(true)
    expect(isScreenIn({ k: 'go', to: '   ' })).toBe(false)
    expect(isScreenIn({ k: 'go', to: 'x'.repeat(3000) })).toBe(false)
    expect(isScreenIn({ k: 'tab', id: 'A1B2' })).toBe(true)
    expect(isScreenIn({ k: 'tab', id: '' })).toBe(false)
  })

  it('shows the start page as an empty field (the placeholder speaks)', () => {
    expect(shownAddress('about:blank')).toBe('')
    expect(shownAddress('')).toBe('')
    expect(shownAddress('https://github.com/')).toBe('https://github.com/')
  })
})
