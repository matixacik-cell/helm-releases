import { describe, expect, it } from 'vitest'
import { extractSources, isWebSource, sourceLabel } from './sources'

describe('source chips', () => {
  it('labels links in a few words', () => {
    expect(sourceLabel('https://github.com/yapfast/yapfast')).toBe('yapfast/yapfast')
    expect(sourceLabel('https://github.com/yapfast/yapfast/pull/1')).toBe('yapfast/yapfast #1')
    expect(sourceLabel('https://github.com/yapfast/yapfast/releases/latest')).toBe('yapfast/yapfast releases')
    expect(sourceLabel('https://github.com/a/b/blob/main/docs/macos.md')).toBe('a/b/macos.md')
    expect(sourceLabel('https://www.yapfast.com/')).toBe('yapfast.com')
    expect(sourceLabel('https://docs.slint.dev/latest/docs/slint/guide/platforms/desktop/')).toBe('docs.slint.dev')
    expect(sourceLabel('https://vesktop.dev/install')).toBe('vesktop.dev/install')
    expect(sourceLabel('https://github.com/yapfast/yapfast', 'the README')).toBe('the README')
    expect(sourceLabel('https://github.com/yapfast/yapfast', 'https://github.com/yapfast/yapfast')).toBe('yapfast/yapfast')
  })

  it('only web pages count, not local servers', () => {
    expect(isWebSource('https://github.com')).toBe(true)
    expect(isWebSource('http://localhost:3000')).toBe(false)
    expect(isWebSource('mailto:a@b.c')).toBe(false)
    expect(isWebSource('#section')).toBe(false)
    expect(isWebSource(undefined)).toBe(false)
  })

  it('collects every web link once, in order, skipping code', () => {
    const md = [
      'The [README](https://github.com/yapfast/yapfast#macos) says no Mac build.',
      'Releases: https://github.com/yapfast/yapfast/releases.',
      'See <https://www.yapfast.com/>, and again https://yapfast.com',
      'Local: http://localhost:5173/',
      '```sh\ncurl https://api.github.com/repos/yapfast/yapfast\n```',
      'Inline `https://example.com/code` is code.',
      'Repo: https://github.com/yapfast/yapfast (GPL-3.0)'
    ].join('\n')
    expect(extractSources(md)).toEqual([
      { url: 'https://github.com/yapfast/yapfast#macos', host: 'github.com', label: 'README' },
      { url: 'https://github.com/yapfast/yapfast/releases', host: 'github.com', label: 'yapfast/yapfast releases' },
      { url: 'https://www.yapfast.com/', host: 'yapfast.com', label: 'yapfast.com' }
    ])
  })

  it('caps the list', () => {
    const md = Array.from({ length: 12 }, (_, i) => `https://site${i}.dev/`).join(' ')
    expect(extractSources(md)).toHaveLength(8)
  })
})
