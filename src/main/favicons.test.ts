import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Favicons, iconHref, validHost } from './favicons'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })))

function fake(routes: Record<string, { body: Buffer | string; type?: string; status?: number }>) {
  const calls: string[] = []
  const f = (async (input: string | URL) => {
    const url = String(input)
    calls.push(url)
    const r = routes[url]
    if (!r) return new Response('no', { status: 404 })
    return new Response(typeof r.body === 'string' ? r.body : new Uint8Array(r.body), { status: r.status ?? 200, headers: { 'content-type': r.type ?? 'image/x-icon' } })
  }) as typeof fetch
  return { f, calls }
}

describe('favicons', () => {
  it('only public hosts', () => {
    expect(validHost('github.com')).toBe(true)
    expect(validHost('docs.slint.dev')).toBe(true)
    expect(validHost('localhost')).toBe(false)
    expect(validHost('127.0.0.1')).toBe(false)
    expect(validHost('192.168.1.10')).toBe(false)
    expect(validHost('printer.local')).toBe(false)
    expect(validHost('box.tail1234.ts.net')).toBe(false)
    expect(validHost('evil.com/../x')).toBe(false)
  })

  it('finds the icon link in a page', () => {
    expect(iconHref('<link rel="stylesheet" href="a.css"><link rel="icon" type="image/png" href="/img/fav.png">', 'https://x.dev/')).toBe('https://x.dev/img/fav.png')
    expect(iconHref('<link href="//cdn.x.dev/i.ico" rel="shortcut icon">', 'https://x.dev/')).toBe('https://cdn.x.dev/i.ico')
    expect(iconHref('<p>none</p>', 'https://x.dev/')).toBeUndefined()
  })

  it('favicon.ico first, then the page icon; cached in memory and on disk, misses too', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'helm-fav-'))
    dirs.push(dir)
    const { f, calls } = fake({
      'https://a.dev/favicon.ico': { body: PNG, type: 'image/png' },
      'https://b.dev/': { body: '<link rel="icon" href="/b.png">', type: 'text/html' },
      'https://b.dev/b.png': { body: PNG, type: 'application/octet-stream' }
    })
    const icons = new Favicons(dir, f)
    expect(await icons.get('a.dev')).toMatch(/^data:image\/png;base64,/)
    expect(await icons.get('www.b.dev')).toMatch(/^data:image\/png;base64,/)
    expect(await icons.get('c.dev')).toBeNull()
    expect(await icons.get('localhost')).toBeNull()
    expect(readFileSync(join(dir, 'c.dev.txt'), 'utf8')).toBe('none')
    const n = calls.length
    await icons.get('a.dev')
    expect(calls.length).toBe(n)
    // A new instance reads the disk cache: no network.
    const again = new Favicons(dir, f)
    expect(await again.get('b.dev')).toMatch(/^data:image\/png/)
    expect(await again.get('c.dev')).toBeNull()
    expect(calls.length).toBe(n)
  })

  it('refuses things that are not images', async () => {
    const { f } = fake({ 'https://a.dev/favicon.ico': { body: '<html>not found page</html>', type: 'text/html' } })
    expect(await new Favicons(undefined, f).get('a.dev')).toBeNull()
  })
})
