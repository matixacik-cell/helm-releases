import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  WebError,
  capText,
  cleanReadmeHtml,
  fetchPage,
  githubRepo,
  githubRepoReport,
  htmlToMarkdown,
  parseDuckDuckGo,
  parseWebCli,
  platformsFromAssets,
  readmeExcerpt,
  searchWeb
} from './web-lib.mjs'

/** A fake fetch: url (prefix) -> response. */
function fakeFetch(routes: Record<string, { status?: number; body: string; type?: string }>): typeof fetch {
  return (async (input: string | URL) => {
    const url = String(input)
    const key = Object.keys(routes)
      .sort((a, b) => b.length - a.length)
      .find((k) => url.startsWith(k))
    const r = key ? routes[key]! : { status: 404, body: 'not found' }
    return new Response(r.body, { status: r.status ?? 200, headers: { 'content-type': r.type ?? 'application/json' } })
  }) as typeof fetch
}

describe('helm-web CLI parsing', () => {
  it('fetch, search, help and errors', () => {
    expect(parseWebCli(['fetch', 'github.com/a/b'])).toEqual({ command: 'fetch', urls: ['github.com/a/b'], max: 12000, raw: false })
    expect(parseWebCli(['fetch', 'a.com', 'b.com', '--max', '3000', '--raw'])).toEqual({ command: 'fetch', urls: ['a.com', 'b.com'], max: 3000, raw: true })
    expect(parseWebCli(['search', 'is', 'yapfast', 'on', 'mac'])).toEqual({ command: 'search', query: 'is yapfast on mac', max: 12000 })
    expect(parseWebCli([])).toEqual({ help: true })
    expect(parseWebCli(['help'])).toEqual({ help: true })
    expect(() => parseWebCli(['fetch'])).toThrow(WebError)
    expect(() => parseWebCli(['search'])).toThrow(/needs words/)
    expect(() => parseWebCli(['download', 'x'])).toThrow(/unknown command/)
  })
})

describe('HTML to readable markdown', () => {
  it('keeps headings, paragraphs, lists, links (absolute) and code; drops scripts and menus', () => {
    const html = `<!doctype html><html><head><title>Yapfast &amp; friends</title><style>body{}</style></head><body>
      <nav><a href="/">Home</a><a href="/docs">Docs</a></nav>
      <h1>Yapfast</h1><p>A <b>native</b> Discord client. See <a href="/download">downloads</a>.</p>
      <script>alert(1)</script>
      <ul><li>Windows</li><li>Linux</li></ul>
      <pre><code>cargo build --release</code></pre>
      <footer>© 2026</footer></body></html>`
    const { title, markdown } = htmlToMarkdown(html, 'https://yapfast.com/')
    expect(title).toBe('Yapfast & friends')
    expect(markdown).toContain('# Yapfast')
    expect(markdown).toContain('A native Discord client. See [downloads](https://yapfast.com/download).')
    expect(markdown).toContain('- Windows\n- Linux')
    expect(markdown).toContain('```\ncargo build --release\n```')
    expect(markdown).not.toContain('alert(1)')
    expect(markdown).not.toContain('Home')
    expect(markdown).not.toContain('© 2026')
  })

  it('prefers the article when the page has one', () => {
    const body = 'Real words. '.repeat(60)
    const { markdown } = htmlToMarkdown(`<body><div>Sidebar junk</div><article><p>${body}</p></article></body>`, 'https://x.dev/')
    expect(markdown).not.toContain('Sidebar junk')
    expect(markdown.startsWith('Real words.')).toBe(true)
  })

  it('caps long text at a line end and says how much is left', () => {
    const text = Array.from({ length: 100 }, (_, i) => `line ${i}`).join('\n')
    const out = capText(text, 100)
    expect(out.length).toBeLessThan(200)
    expect(out).toMatch(/more characters cut/)
    expect(capText('short', 100)).toBe('short')
  })
})

describe('GitHub', () => {
  it('recognises repo URLs', () => {
    expect(githubRepo('https://github.com/yapfast/yapfast')).toEqual({ owner: 'yapfast', repo: 'yapfast', rest: [] })
    expect(githubRepo('github.com/a/b.git')).toEqual({ owner: 'a', repo: 'b', rest: [] })
    expect(githubRepo('https://github.com/a/b/blob/main/README.md')?.rest).toEqual(['blob', 'main', 'README.md'])
    expect(githubRepo('https://github.com/topics/rust')).toBeUndefined()
    expect(githubRepo('https://example.com/a/b')).toBeUndefined()
  })

  it('reads platforms from release downloads', () => {
    expect(platformsFromAssets(['Yapfast-0.3.0-windows-x64-setup.exe', 'Yapfast-0.3.0-x86_64.AppImage', 'yapfast-0.3.0-1-x86_64.pkg.tar.zst', 'Yapfast-0.3.0-source.zip'])).toEqual([
      'Windows (Intel/x64)',
      'Linux (Intel/x64)'
    ])
    expect(platformsFromAssets(['App-1.0-arm64.dmg', 'App-1.0-x64.dmg', 'App Setup 1.0.exe'])).toEqual(['macOS (Apple Silicon/ARM, Intel/x64)', 'Windows'])
    expect(platformsFromAssets(['SHA256SUMS.txt'])).toEqual([])
  })

  it('README: HTML markup goes, the platform/license sections stay', () => {
    const intro = `<p align="center"><img src="logo.svg"></p>\n<h1 align="center">Yapfast</h1>\n<p><a href="https://x.dev">Site</a></p>\n\n${'Intro words. '.repeat(100)}`
    const filler = (n: number) => Array.from({ length: n }, (_, i) => `## Feature ${i}\n${'Details. '.repeat(120)}`).join('\n\n')
    const md = `${intro}\n\n${filler(8)}\n\n### macOS\nNot yet, sorry.\n\n## License\nGPL-3.0 or later.\n`
    expect(cleanReadmeHtml('<p align="center"><b>Hi</b> <a href="/a">there</a></p>')).toBe('Hi [there](/a)')
    const out = readmeExcerpt(md, 5000)
    expect(out).toContain('# Yapfast')
    expect(out).toContain('[Site](https://x.dev)')
    expect(out).not.toContain('<img')
    expect(out).toContain('### macOS\nNot yet, sorry.')
    expect(out).toContain('## License\nGPL-3.0 or later.')
    expect(out).toMatch(/Other README sections: .*Feature 7/)
    expect(out.length).toBeLessThanOrEqual(5200)
  })

  const api = 'https://api.github.com/repos/yapfast/yapfast'
  const repoJson = {
    full_name: 'yapfast/yapfast',
    html_url: 'https://github.com/yapfast/yapfast',
    description: 'A Discord client without the web browser.',
    homepage: 'https://yapfast.com',
    language: 'Rust',
    license: { name: 'GNU General Public License v3.0', spdx_id: 'GPL-3.0' },
    stargazers_count: 242,
    forks_count: 33,
    open_issues_count: 62,
    topics: ['discord', 'rust'],
    pushed_at: '2026-11-07T10:00:00Z',
    created_at: '2026-10-16T10:00:00Z'
  }

  it('one report: facts, platforms, issues, files, README', async () => {
    const fetchImpl = fakeFetch({
      [api]: { body: JSON.stringify(repoJson) },
      [`${api}/readme`]: { body: '# Yapfast\n\n### macOS\nNot yet, sorry :(\n', type: 'text/plain' },
      [`${api}/releases`]: {
        body: JSON.stringify([{ tag_name: 'v0.3.0', name: 'Yapfast 0.3.0', published_at: '2026-11-05T00:00:00Z', assets: [{ name: 'Yapfast-0.3.0-windows-x64-setup.exe' }, { name: 'Yapfast-0.3.0-x86_64.AppImage' }] }])
      },
      [`${api}/contents`]: { body: JSON.stringify([{ name: 'src', type: 'dir' }, { name: 'Cargo.toml', type: 'file' }, { name: 'README.md', type: 'file' }]) },
      [`${api}/issues`]: { body: JSON.stringify([{ number: 7, title: 'Dark theme', state: 'open' }, { number: 42, title: 'Mac support?', state: 'open' }]) },
      'https://api.github.com/search/issues': {
        body: JSON.stringify({ items: [{ number: 1, title: 'macOS build', state: 'closed', user: { login: 'dwelle' }, updated_at: '2026-10-20T00:00:00Z', html_url: 'https://github.com/yapfast/yapfast/pull/1', pull_request: { merged_at: null } }, { number: 42, title: 'Mac support?', state: 'open' }] })
      }
    })
    const out = await githubRepoReport('yapfast', 'yapfast', { fetchImpl })
    expect(out).toContain('# yapfast/yapfast (GitHub)')
    expect(out).toContain('- License: GNU General Public License v3.0 (GPL-3.0)')
    expect(out).toContain('- Main language: Rust')
    expect(out).toContain('- Stars / forks / open issues: 242 / 33 / 62')
    expect(out).toContain('v0.3.0 "Yapfast 0.3.0", 2026-11-05: downloads for Windows (Intel/x64), Linux (Intel/x64)')
    expect(out).toContain('## Issues and pull requests about platforms (Mac, Windows, Linux)\n- #1 PR (closed without merging by dwelle, 2026-10-20): macOS build https://github.com/yapfast/yapfast/pull/1\n- #42 issue (open): Mac support?')
    // Not listed twice; the other recent ones follow.
    expect(out.match(/Mac support\?/g)).toHaveLength(1)
    expect(out).toContain('## Recently active issues and pull requests\n- #7 issue (open): Dark theme')
    expect(out).toMatch(/Answer from it now/)
    expect(out).toContain('src/  Cargo.toml  README.md')
    expect(out).toContain('### macOS\nNot yet, sorry :(')
    // fetchPage routes a repo URL to the report.
    expect(await fetchPage('github.com/yapfast/yapfast', { fetchImpl })).toContain('# yapfast/yapfast (GitHub)')
  })

  it('API limit hit: falls back to the repo page and the raw README', async () => {
    const fetchImpl = fakeFetch({
      [api]: { status: 403, body: '{"message":"API rate limit exceeded"}' },
      'https://github.com/yapfast/yapfast': { body: '<html><head><meta property="og:description" content="A Discord client without the web browser."></head><body></body></html>', type: 'text/html' },
      'https://raw.githubusercontent.com/yapfast/yapfast/HEAD/README.md': { body: '# Yapfast\n\nWindows and Linux.\n', type: 'text/plain' }
    })
    const out = await githubRepoReport('yapfast', 'yapfast', { fetchImpl })
    expect(out).toContain("GitHub's free API limit was reached")
    expect(out).toContain('A Discord client without the web browser.')
    expect(out).toContain('Windows and Linux.')
  })

  it('a missing repo says so', async () => {
    const fetchImpl = fakeFetch({ [api]: { status: 404, body: '{}' } })
    await expect(githubRepoReport('yapfast', 'yapfast', { fetchImpl })).rejects.toThrow(/no public repo/)
  })

  it('a file on GitHub is read raw', async () => {
    const fetchImpl = fakeFetch({ 'https://raw.githubusercontent.com/a/b/main/Cargo.toml': { body: '[package]\nname = "b"\n', type: 'text/plain' } })
    expect(await fetchPage('https://github.com/a/b/blob/main/Cargo.toml', { fetchImpl })).toContain('name = "b"')
  })
})

describe('pages and errors', () => {
  it('JSON is pretty-printed; a 404 is an error that says so', async () => {
    const fetchImpl = fakeFetch({ 'https://x.dev/data': { body: '{"a":1}' }, 'https://x.dev/gone': { status: 404, body: 'nope', type: 'text/html' } })
    expect(await fetchPage('https://x.dev/data', { fetchImpl })).toContain('"a": 1')
    await expect(fetchPage('https://x.dev/gone', { fetchImpl })).rejects.toThrow(/answered 404 \(page not found\)/)
    await expect(fetchPage('file:///etc/passwd', { fetchImpl })).rejects.toThrow(/only http/)
  })
})

/** The shape of DuckDuckGo's HTML results page (structure only, our own words). */
const DDG = `<div id="links" class="results">
<div class="result results_links results_links_deep result--ad "><div class="links_main"><h2 class="result__title"><a rel="nofollow" class="result__a" href="https://duckduckgo.com/y.js?ad_domain=ads.example">Buy stuff</a></h2></div></div>
<div class="result results_links results_links_deep web-result "><div class="links_main links_deep result__body">
  <h2 class="result__title"><a rel="nofollow" class="result__a" href="https://example.org/one">First &amp; best</a></h2>
  <a class="result__snippet" href="https://example.org/one">A <b>native</b> client for Windows and Linux.</a></div></div>
<div class="result results_links results_links_deep web-result "><div class="links_main links_deep result__body">
  <h2 class="result__title"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Ftwo%3Fa%3D1&amp;rut=abc">Second</a></h2>
  <a class="result__snippet" href="x">Second snippet.</a></div></div>
</div>`

describe('web search', () => {
  it('parses results, skips ads, unwraps redirect links', () => {
    expect(parseDuckDuckGo(DDG)).toEqual([
      { title: 'First & best', url: 'https://example.org/one', snippet: 'A native client for Windows and Linux.' },
      { title: 'Second', url: 'https://example.com/two?a=1', snippet: 'Second snippet.' }
    ])
  })

  it('prints a numbered list; a robot check is an error that says what to do', async () => {
    let waited = false
    const out = await searchWeb('yapfast mac', { fetchImpl: fakeFetch({ 'https://html.duckduckgo.com/html/': { body: DDG, type: 'text/html' } }), wait: async () => void (waited = true) })
    expect(waited).toBe(true)
    expect(out).toContain('1. First & best\n   https://example.org/one\n   A native client for Windows and Linux.')
    expect(out).toContain('2. Second')
    await expect(searchWeb('x', { fetchImpl: fakeFetch({ 'https://html.duckduckgo.com/html/': { status: 202, body: '<div class="anomaly-modal">', type: 'text/html' } }) })).rejects.toThrow(/robot check/)
    expect(await searchWeb('zzz', { fetchImpl: fakeFetch({ 'https://html.duckduckgo.com/html/': { body: '<div id="links"></div>', type: 'text/html' } }) })).toMatch(/No results/)
  })
})

describe('the helm-web command', () => {
  it('prints help and fails clearly on a bad command (no network)', () => {
    const bin = join(__dirname, 'helm-web.mjs')
    const help = spawnSync(process.execPath, [bin, 'help'], { encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })
    expect(help.status).toBe(0)
    expect(help.stdout).toContain('helm-web fetch <url>')
    const bad = spawnSync(process.execPath, [bin, 'download', 'x'], { encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })
    expect(bad.status).toBe(1)
    expect(bad.stderr).toMatch(/^Error: unknown command/)
  })
})
