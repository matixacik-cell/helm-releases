// @ts-check
/**
 * helm-web: fast, read-only web tools for DeepSeek/Pi's bash (Claude has its own
 * WebFetch / WebSearch). Plain Node, no packages, no API keys, no paid service.
 *
 *   helm-web fetch <url> [<url>...]   readable markdown of each page (size-capped).
 *                                     A GitHub repo URL gives the repo's facts (description,
 *                                     license, language, stars, topics, last push, platforms
 *                                     from the latest releases), recent issues/PRs, the
 *                                     top-level files and the README's key parts in ONE call.
 *   helm-web search <query>           web results (title, link, snippet) from DuckDuckGo's
 *                                     HTML page (its robots.txt allows it); spaced >= 1.5 s apart.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Helm/1.0 helm-web'
export const DEFAULT_MAX = 12_000
const MAX_DOWNLOAD = 3_000_000
const TIMEOUT_MS = 15_000

export class WebError extends Error {}

export const WEB_HELP = `helm-web: read the web fast (read-only).

  helm-web fetch <url> [<url> ...]   Readable text of each page (markdown). Several URLs are
                                     fetched at the same time. A GitHub repo URL gives its facts,
                                     platforms, recent issues, files and README in one go.
  helm-web search <query>            Web search results: title, link and a snippet each.

Options: --max <chars> (default ${DEFAULT_MAX} per page), --raw (no GitHub summary, the page itself).`

/**
 * @param {string[]} argv
 * @returns {{ help: true } | { command: 'fetch', urls: string[], max: number, raw: boolean } | { command: 'search', query: string, max: number }}
 */
export function parseWebCli(argv) {
  const rest = []
  let max = DEFAULT_MAX
  let raw = false
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? ''
    if (a === '--max') {
      const n = Number(argv[++i])
      if (Number.isFinite(n) && n > 200) max = Math.min(60_000, Math.floor(n))
    } else if (a === '--raw') raw = true
    else if (a === '-h' || a === '--help') return { help: true }
    else rest.push(a)
  }
  const [cmd, ...args] = rest
  if (!cmd || cmd === 'help') return { help: true }
  if (cmd === 'fetch' || cmd === 'read' || cmd === 'get' || cmd === 'open') {
    if (!args.length) throw new WebError('fetch needs a URL: helm-web fetch https://example.com')
    return { command: 'fetch', urls: args, max, raw }
  }
  if (cmd === 'search') {
    const query = args.join(' ').trim()
    if (!query) throw new WebError('search needs words: helm-web search "how to ..."')
    return { command: 'search', query, max }
  }
  throw new WebError(`unknown command "${cmd}". Run: helm-web help`)
}

/** "github.com/a/b" -> "https://github.com/a/b"; refuses non-web schemes. */
export function normalizeUrl(raw) {
  const s = String(raw).trim()
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`
  let u
  try {
    u = new URL(withScheme)
  } catch {
    throw new WebError(`not a web address: ${s}`)
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new WebError(`only http(s) pages: ${s}`)
  return u.toString()
}

// ---------------------------------------------------------------- HTML -> readable markdown

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', copy: '©', reg: '®', trade: '™', middot: '·', bull: '•', laquo: '«', raquo: '»' }

export function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m
    }
    return ENTITIES[e.toLowerCase()] ?? m
  })
}

/** Inner HTML of the first <tag ...>...</tag> whose text is long enough, else undefined. */
function pickBlock(html, tag) {
  const re = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'gi')
  let best
  for (const m of html.matchAll(re)) {
    const inner = m[1] ?? ''
    if (inner.replace(/<[^>]+>/g, '').trim().length > 400 && (!best || inner.length > best.length)) best = inner
  }
  return best
}

/**
 * Readable markdown from a web page: title, headings, paragraphs, lists, links
 * (absolute), code. Scripts, styles, menus and footers go.
 * @param {string} html
 * @param {string} baseUrl
 * @returns {{ title: string, markdown: string }}
 */
export function htmlToMarkdown(html, baseUrl) {
  const title = decodeEntities((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '').replace(/\s+/g, ' ').trim())
  let h = html.replace(/<!--[\s\S]*?-->/g, '')
  h = h.replace(/<(script|style|noscript|svg|template|iframe|head|canvas|select|button)\b[\s\S]*?<\/\1>/gi, '')
  const main = pickBlock(h, 'article') ?? pickBlock(h, 'main')
  if (main) h = main
  else h = (/<body\b[^>]*>([\s\S]*)<\/body>/i.exec(h)?.[1] ?? h).replace(/<(nav|footer|header|aside|form)\b[\s\S]*?<\/\1>/gi, '')
  const abs = (href) => {
    try {
      return new URL(decodeEntities(href), baseUrl).toString()
    } catch {
      return ''
    }
  }
  h = h.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_, code) => `\n\n\`\`\`\n${decodeEntities(code.replace(/<[^>]+>/g, '')).trim()}\n\`\`\`\n\n`)
  h = h.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, code) => `\`${code.replace(/<[^>]+>/g, '').trim()}\``)
  h = h.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, n, t) => `\n\n${'#'.repeat(Number(n))} ${t.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()}\n\n`)
  h = h.replace(/<a\b[^>]*href\s*=\s*("([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>/gi, (_, _q, d, s, text) => {
    const href = d ?? s ?? ''
    const t = text.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
    if (!t) return ''
    if (!href || href.startsWith('#') || /^javascript:/i.test(href)) return t
    const url = abs(href)
    return url ? `[${t}](${url})` : t
  })
  h = h.replace(/<img\b[^>]*alt\s*=\s*"([^"]+)"[^>]*>/gi, (_, alt) => (alt.trim() ? `(image: ${alt.trim()})` : ''))
  h = h.replace(/<li\b[^>]*>/gi, '\n- ')
  h = h.replace(/<(br|hr)\b[^>]*>/gi, '\n')
  h = h.replace(/<\/(p|div|section|tr|ul|ol|table|blockquote|dl|dd|dt|h\d)>/gi, '\n')
  h = h.replace(/<(p|div|section|tr|ul|ol|table|blockquote)\b[^>]*>/gi, '\n')
  h = h.replace(/<(td|th)\b[^>]*>/gi, ' | ')
  h = h.replace(/<[^>]+>/g, '')
  const markdown = decodeEntities(h)
    .split('\n')
    .map((l) => l.replace(/[ \t ]+/g, ' ').trim())
    .filter((l, i, all) => l || (all[i - 1] ?? '') !== '')
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return { title, markdown }
}

/**
 * A large page through Helm's native binary when there is one (linear time on any page), else htmlToMarkdown.
 * @param {string} html
 * @param {string} baseUrl
 * @returns {{ title: string, markdown: string }}
 */
export function htmlToMarkdownFast(html, baseUrl) {
  const exe = process.env.HELM_TOOLS_BIN
  const min = process.env.HELM_NATIVE_MIN ? Number(process.env.HELM_NATIVE_MIN) : 128 * 1024
  if (exe && html.length >= min) {
    // Sync is fine here: this runs in the tool's own process, not in Helm. The page goes through a file, never
    // `input`: a large one now and then freezes spawnSync on macOS 27.
    let dir
    try {
      dir = mkdtempSync(join(tmpdir(), 'helm-web-'))
      const file = join(dir, 'page.html')
      writeFileSync(file, html, { mode: 0o600 })
      const r = spawnSync(exe, ['html-web', '--base', baseUrl, '--file', file], { maxBuffer: 256 * 1024 * 1024, windowsHide: true, timeout: 20_000, killSignal: 'SIGKILL' })
      if (r.status === 0) return JSON.parse(r.stdout.toString('utf8'))
    } catch {
      // the JavaScript version below
    } finally {
      if (dir) rmSync(dir, { recursive: true, force: true })
    }
  }
  return htmlToMarkdown(html, baseUrl)
}

/** Cut to `max` characters at a line end, with a note saying how much was left out. */
export function capText(text, max) {
  if (text.length <= max) return text
  const cut = text.lastIndexOf('\n', max)
  const at = cut > max * 0.6 ? cut : max
  return `${text.slice(0, at).trimEnd()}\n\n[... ${text.length - at} more characters cut. Use --max to see more.]`
}

// ---------------------------------------------------------------- fetching

/**
 * GET (or POST) with a timeout and a size cap.
 * @param {string} url
 * @param {{ fetchImpl?: typeof fetch, headers?: Record<string,string>, method?: string, body?: string }} [o]
 */
export async function getText(url, o = {}) {
  const f = o.fetchImpl ?? fetch
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS)
  try {
    const res = await f(url, {
      method: o.method ?? 'GET',
      headers: { 'user-agent': USER_AGENT, accept: 'text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.5', 'accept-language': 'en', ...(o.headers ?? {}) },
      ...(o.body !== undefined ? { body: o.body } : {}),
      redirect: 'follow',
      signal: ctl.signal
    })
    let text = ''
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader()
      const dec = new TextDecoder()
      let size = 0
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        text += dec.decode(value, { stream: true })
        if (size > MAX_DOWNLOAD) {
          await reader.cancel().catch(() => undefined)
          break
        }
      }
      text += dec.decode()
    } else text = await res.text()
    return { status: res.status, ok: res.ok, type: res.headers.get('content-type') ?? '', url: res.url || url, text, headers: res.headers }
  } catch (err) {
    const msg = err && typeof err === 'object' && 'name' in err && err.name === 'AbortError' ? `timed out after ${TIMEOUT_MS / 1000} s` : String(err instanceof Error ? (err.cause instanceof Error ? err.cause.message : err.message) : err)
    throw new WebError(`could not reach ${new URL(url).host}: ${msg}`)
  } finally {
    clearTimeout(timer)
  }
}

/** A GitHub repo URL -> { owner, repo, rest } (rest = the path after the repo). */
export function githubRepo(raw) {
  let u
  try {
    u = new URL(normalizeUrl(raw))
  } catch {
    return undefined
  }
  if (u.hostname !== 'github.com' && u.hostname !== 'www.github.com') return undefined
  const [owner, repo, ...rest] = u.pathname.split('/').filter(Boolean)
  if (!owner || !repo || ['orgs', 'topics', 'search', 'settings', 'marketplace', 'features', 'sponsors'].includes(owner)) return undefined
  return { owner, repo: repo.replace(/\.git$/, ''), rest }
}

/** Platforms a release supports, from its download names. */
export function platformsFromAssets(names) {
  const has = (re) => names.some((n) => re.test(n))
  const arch = (re) => {
    const hits = names.filter((n) => re.test(n))
    const a = []
    if (hits.some((n) => /arm64|aarch64|apple-?silicon/i.test(n))) a.push('Apple Silicon/ARM')
    if (hits.some((n) => /x86_64|x64|amd64|intel|win64/i.test(n))) a.push('Intel/x64')
    if (hits.some((n) => /universal/i.test(n))) a.push('universal')
    return a.length ? ` (${a.join(', ')})` : ''
  }
  const out = []
  const mac = /mac|darwin|osx|apple|\.dmg$|\.pkg$/i
  const win = /win(dows|32|64)?[^a-z]|\.exe$|\.msi$|\.msix$|windows/i
  const linux = /linux|\.appimage$|\.deb$|\.rpm$|\.pkg\.tar|flatpak|\.snap$/i
  if (has(mac)) out.push(`macOS${arch(mac)}`)
  if (has(win)) out.push(`Windows${arch(win)}`)
  if (has(linux)) out.push(`Linux${arch(linux)}`)
  return out
}

/** READMEs mix HTML into markdown (centered logos, badges, tables): keep the words, drop the markup. */
export function cleanReadmeHtml(md) {
  return decodeEntities(
    md
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/\r\n?/g, '\n')
      .replace(/<img\b[^>]*>/gi, '')
      .replace(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href, t) => {
        const text = t.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
        return text ? `[${text}](${href})` : ''
      })
      .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, n, t) => `${'#'.repeat(Number(n))} ${t.replace(/<[^>]+>/g, '').trim()}`)
      .replace(/<\/?(tr)\b[^>]*>/gi, '\n')
      .replace(/<(td|th)\b[^>]*>/gi, ' | ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/?[a-z][a-z0-9]*\b[^>]*>/gi, '')
  )
    .split('\n')
    .map((l) => l.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/(\n\s*){3,}/g, '\n\n')
    .replace(/^(?:\s*\|\s*)+$/gm, '')
    .trim()
}

/** Key parts of a long README: the start, then sections about platforms, install, build, license, customising. */
export function readmeExcerpt(md, max = 7000) {
  const text = cleanReadmeHtml(md)
  if (text.length <= max) return text.trim()
  const lines = text.split('\n')
  /** @type {{ head: string, body: string[] }[]} */
  const sections = [{ head: '', body: [] }]
  for (const line of lines) {
    if (/^#{1,4}\s/.test(line)) sections.push({ head: line, body: [] })
    else sections[sections.length - 1]?.body.push(line)
  }
  const important = /platform|support|install|download|build|requir|mac|windows|linux|os\b|compat|licen[cs]e|custom|config|theme|plugin|extension|fork|contribut|faq|question|limitation|not there|not for|ban\b|status|roadmap|known|get started|usage|privacy|where your/i
  const parts = []
  let used = 0
  const add = (s) => {
    if (used >= max) return
    const piece = s.length + used > max ? `${s.slice(0, max - used)}…` : s
    parts.push(piece)
    used += piece.length
  }
  const first = sections[0] ? [sections[0].head, ...sections[0].body].join('\n').trim() : ''
  add(capText(first, 1800).replace(/\n\n\[\.\.\. .*$/s, '\n…'))
  sections.slice(1, 3).forEach((s) => add(`\n${s.head}\n${s.body.join('\n').trim().slice(0, 700)}`))
  for (const s of sections.slice(3)) if (important.test(s.head)) add(`\n${s.head}\n${s.body.join('\n').trim().slice(0, 1400)}`)
  const others = sections.slice(3).filter((s) => !important.test(s.head)).map((s) => s.head.replace(/^#+\s*/, ''))
  if (others.length) add(`\n(Other README sections: ${others.join(' · ')})`)
  return parts.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

const daysAgo = (iso) => {
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return ''
  const d = Math.round((Date.now() - t) / 86_400_000)
  return d <= 0 ? 'today' : d === 1 ? 'yesterday' : d < 60 ? `${d} days ago` : d < 730 ? `${Math.round(d / 30)} months ago` : `${Math.round(d / 365)} years ago`
}

/**
 * One call, everything a "can I use / change this repo" question needs.
 * Uses GitHub's public API (60 calls an hour without a key); when that limit is
 * hit it reads the repo's web page and raw README instead.
 */
export async function githubRepoReport(owner, repo, o = {}) {
  const api = `https://api.github.com/repos/${owner}/${repo}`
  const gh = { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' }
  const json = async (url) => {
    const r = await getText(url, { ...o, headers: gh })
    return r.ok ? { ok: true, data: JSON.parse(r.text) } : { ok: false, status: r.status, limited: r.status === 403 || r.status === 429 }
  }
  const platformQuery = `repo:${owner}/${repo} in:title mac OR macos OR darwin OR windows OR linux`
  const [info, readme, releases, contents, issues, platform] = await Promise.all([
    json(api),
    getText(`${api}/readme`, { ...o, headers: { ...gh, accept: 'application/vnd.github.raw' } }).catch(() => undefined),
    json(`${api}/releases?per_page=3`).catch(() => undefined),
    json(`${api}/contents`).catch(() => undefined),
    json(`${api}/issues?state=all&per_page=10&sort=updated`).catch(() => undefined),
    json(`https://api.github.com/search/issues?q=${encodeURIComponent(platformQuery)}&per_page=8&sort=updated`).catch(() => undefined)
  ])
  if (!info.ok) {
    if (info.status === 404) throw new WebError(`GitHub has no public repo ${owner}/${repo} (404). Check the address.`)
    return githubPageReport(owner, repo, o, info.limited ? "GitHub's free API limit was reached, so this comes from the repo's web page." : `GitHub's API answered ${info.status}; this comes from the repo's web page.`)
  }
  const d = info.data
  const out = [`# ${d.full_name} (GitHub)`, '', d.description ? `${d.description}` : '(no description)', '']
  const facts = [
    ['Link', d.html_url],
    d.homepage ? ['Website', d.homepage] : null,
    ['Main language', d.language ?? 'unknown'],
    ['License', d.license?.spdx_id && d.license.spdx_id !== 'NOASSERTION' ? `${d.license.name} (${d.license.spdx_id})` : d.license?.name ?? 'none stated (all rights reserved by default)'],
    ['Stars / forks / open issues', `${d.stargazers_count} / ${d.forks_count} / ${d.open_issues_count}`],
    d.topics?.length ? ['Topics', d.topics.join(', ')] : null,
    ['Last push', `${(d.pushed_at ?? '').slice(0, 10)} (${daysAgo(d.pushed_at)})`],
    ['Created', (d.created_at ?? '').slice(0, 10)],
    d.archived ? ['Archived', 'yes: read-only, no longer maintained'] : null,
    d.fork && d.parent ? ['Fork of', d.parent.full_name] : null
  ].filter(Boolean)
  for (const [k, v] of facts) out.push(`- ${k}: ${v}`)
  if (releases?.ok && Array.isArray(releases.data) && releases.data.length) {
    out.push('', '## Releases (newest first)')
    for (const r of releases.data) {
      const names = (r.assets ?? []).map((a) => a.name)
      const plats = platformsFromAssets(names)
      out.push(`- ${r.tag_name}${r.name && r.name !== r.tag_name ? ` "${r.name}"` : ''}, ${(r.published_at ?? '').slice(0, 10)}${r.prerelease ? ' (pre-release)' : ''}: ${plats.length ? `downloads for ${plats.join(', ')}` : 'no ready-made downloads (source only)'}`)
      if (names.length) out.push(`  files: ${names.slice(0, 12).join(', ')}${names.length > 12 ? `, +${names.length - 12} more` : ''}`)
    }
  } else if (releases?.ok) out.push('', '## Releases', '- none published (build from source)')
  const issueLine = (i) => {
    const pr = !!i.pull_request
    const state = pr ? (i.pull_request.merged_at ? 'merged' : i.state === 'closed' ? 'closed without merging' : 'open') : i.state
    const who = i.user?.login ? ` by ${i.user.login}` : ''
    const when = i.updated_at ? `, ${String(i.updated_at).slice(0, 10)}` : ''
    return `- #${i.number} ${pr ? 'PR' : 'issue'} (${state}${who}${when}): ${i.title} ${i.html_url ?? ''}`.trimEnd()
  }
  const platformItems = platform?.ok && Array.isArray(platform.data?.items) ? platform.data.items : []
  if (platformItems.length) {
    out.push('', '## Issues and pull requests about platforms (Mac, Windows, Linux)')
    for (const i of platformItems.slice(0, 8)) out.push(issueLine(i))
  }
  if (issues?.ok && Array.isArray(issues.data) && issues.data.length) {
    out.push('', '## Recently active issues and pull requests')
    const shown = new Set(platformItems.map((i) => i.number))
    for (const i of issues.data.filter((i) => !shown.has(i.number)).slice(0, 8)) out.push(issueLine(i))
  }
  if (contents?.ok && Array.isArray(contents.data)) {
    const items = contents.data.map((c) => (c.type === 'dir' ? `${c.name}/` : c.name)).sort((a, b) => Number(b.endsWith('/')) - Number(a.endsWith('/')) || a.localeCompare(b))
    out.push('', '## Top-level files', items.join('  '))
  }
  if (readme?.ok && readme.text.trim()) {
    out.push('', `## README (key parts; full file: https://raw.githubusercontent.com/${owner}/${repo}/HEAD/README.md)`, '', readmeExcerpt(readme.text, 6000))
  } else out.push('', '## README', '(none)')
  out.push('', '---', 'That is the whole picture for "does it run on my computer / can I use or change it". Answer from it now; open single issues, docs or code only if the user asks for that detail.')
  return out.join('\n')
}

/** Fallback when the API limit is hit: the repo page (about + README) and the raw README. */
async function githubPageReport(owner, repo, o, note) {
  const [page, raw] = await Promise.all([
    getText(`https://github.com/${owner}/${repo}`, o).catch(() => undefined),
    getText(`https://raw.githubusercontent.com/${owner}/${repo}/HEAD/README.md`, o).catch(() => undefined)
  ])
  const out = [`# ${owner}/${repo} (GitHub)`, '', `(${note})`, '']
  if (page?.ok) {
    const meta = (name) => decodeEntities(new RegExp(`<meta[^>]+(?:property|name)="${name}"[^>]+content="([^"]*)"`, 'i').exec(page.text)?.[1] ?? '')
    const desc = meta('og:description') || meta('description')
    if (desc) out.push(desc, '')
    const license = /<a[^>]+href="[^"]*\/blob\/[^"]*LICEN[CS]E[^"]*"[^>]*>([\s\S]*?)<\/a>/i.exec(page.text)?.[1]?.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
    if (license) out.push(`- License: ${license}`)
    const stars = /id="repo-stars-counter-star"[^>]*title="([\d,]+)"/i.exec(page.text)?.[1]
    if (stars) out.push(`- Stars: ${stars}`)
    const files = [...page.text.matchAll(/class="[^"]*react-directory-row-name-cell[\s\S]*?title="([^"]+)"/g)].map((m) => m[1]).slice(0, 40)
    if (files.length) out.push('', '## Top-level files', files.join('  '))
  }
  if (raw?.ok) out.push('', '## README (key parts)', '', readmeExcerpt(raw.text))
  else if (page?.ok) {
    const article = pickBlock(page.text, 'article')
    if (article) out.push('', '## README (key parts)', '', readmeExcerpt(htmlToMarkdown(`<article>${article}</article>`, `https://github.com/${owner}/${repo}`).markdown))
  }
  if (!page?.ok && !raw?.ok) throw new WebError(`could not read github.com/${owner}/${repo} (${note})`)
  return out.join('\n')
}

/** One page as readable text (GitHub repos get the repo report unless `raw`). */
export async function fetchPage(rawUrl, opts = {}) {
  const url = normalizeUrl(rawUrl)
  const max = opts.max ?? DEFAULT_MAX
  const repo = opts.raw ? undefined : githubRepo(url)
  if (repo && (repo.rest.length === 0 || ['releases', 'issues', 'pulls', 'tree'].includes(repo.rest[0] ?? '') && repo.rest.length <= 2)) {
    return capText(await githubRepoReport(repo.owner, repo.repo, opts), Math.max(max, 9000))
  }
  // A file on GitHub: read the raw file, not the page around it.
  let target = url
  if (repo && (repo.rest[0] === 'blob' || repo.rest[0] === 'raw') && repo.rest.length >= 3) {
    target = `https://raw.githubusercontent.com/${repo.owner}/${repo.repo}/${repo.rest.slice(1).join('/')}`
  }
  const r = await getText(target, opts)
  if (!r.ok) throw new WebError(`${new URL(target).host} answered ${r.status}${r.status === 404 ? ' (page not found)' : r.status === 403 ? ' (blocked or needs a login)' : ''} for ${target}`)
  const type = r.type.toLowerCase()
  if (type.includes('json')) {
    let pretty = r.text
    try {
      pretty = JSON.stringify(JSON.parse(r.text), null, 1)
    } catch {
      // keep as is
    }
    return capText(`# ${r.url}\n\n\`\`\`json\n${pretty}\n\`\`\``, max)
  }
  if (type.includes('html') || /^\s*<(!doctype|html)/i.test(r.text)) {
    const { title, markdown } = htmlToMarkdownFast(r.text, r.url)
    return capText(`# ${title || r.url}\n${r.url}\n\n${markdown || '(no readable text on this page; it may need a browser: helm-browser navigate it)'}`, max)
  }
  if (type.startsWith('text/') || type.includes('markdown') || type.includes('xml') || type === '') return capText(`# ${r.url}\n\n${r.text}`, max)
  return `# ${r.url}\n\n(${type || 'a file'} that is not text, ${r.text.length} bytes. Download it with curl if you need it.)`
}

// ---------------------------------------------------------------- search

/**
 * Results out of DuckDuckGo's HTML page.
 * @returns {{ title: string, url: string, snippet: string }[]}
 */
export function parseDuckDuckGo(html) {
  const out = []
  const blocks = html.split(/<div[^>]+class="[^"]*\bresult\b[^"]*"/i).slice(1)
  for (const b of blocks) {
    if (/result--ad\b/.test(b.slice(0, 200)) || /badge--ad/.test(b)) continue
    const a = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(b) ?? /<a[^>]+href="([^"]+)"[^>]+class="[^"]*result__a[^"]*"[^>]*>([\s\S]*?)<\/a>/i.exec(b)
    if (!a) continue
    let url = decodeEntities(a[1] ?? '')
    const redirect = /[?&]uddg=([^&]+)/.exec(url)
    if (redirect?.[1]) url = decodeURIComponent(redirect[1])
    if (url.startsWith('//')) url = `https:${url}`
    if (!/^https?:\/\//.test(url) || /duckduckgo\.com\/y\.js/.test(url)) continue
    const title = decodeEntities((a[2] ?? '').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim()
    const sn = /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(a|div|td)>/i.exec(b)
    const snippet = decodeEntities((sn?.[1] ?? '').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim()
    if (title && !out.some((r) => r.url === url)) out.push({ title, url, snippet })
  }
  return out
}

/**
 * Search the web. `wait` spaces searches apart (DuckDuckGo limits fast repeats).
 * @param {string} query
 * @param {{ fetchImpl?: typeof fetch, wait?: () => Promise<void>, limit?: number }} [o]
 */
export async function searchWeb(query, o = {}) {
  await (o.wait ?? (async () => undefined))()
  const r = await getText('https://html.duckduckgo.com/html/', {
    ...o,
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', referer: 'https://html.duckduckgo.com/' },
    body: `q=${encodeURIComponent(query)}&kl=us-en`
  })
  const results = parseDuckDuckGo(r.text)
  if (!results.length) {
    if (r.status === 202 || /anomaly|challenge|captcha/i.test(r.text)) {
      throw new WebError('the search engine (DuckDuckGo) did not answer: it asked for a robot check or is limiting searches. Wait a minute and try again, or helm-web fetch a page you already know.')
    }
    if (!r.ok) throw new WebError(`the search engine answered ${r.status}. Try again in a minute.`)
    return `# Web search: ${query}\n\nNo results. Try other words.`
  }
  const lines = [`# Web search: ${query}`, '']
  results.slice(0, o.limit ?? 8).forEach((res, i) => {
    lines.push(`${i + 1}. ${res.title}`, `   ${res.url}`)
    if (res.snippet) lines.push(`   ${res.snippet}`)
  })
  lines.push('', 'Read a result with: helm-web fetch <url>')
  return lines.join('\n')
}
