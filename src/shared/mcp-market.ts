/**
 * The MCP tab's market: one shape for Helm's Featured list (`mcp-featured.ts`) and for
 * "Browse all" (GitHub's MCP registry, read in main and cached at most daily), plus what
 * the short card shows before Install. Pure data and functions (unit-tested).
 */

/** How a connector gets in: none = open, oauth = sign in on the service's own page, key = a pasted key,
 *  gh = the gh program's own GitHub sign-in (else a pasted token), auto = Helm finds out when it adds it. */
export type MarketAuth = 'none' | 'oauth' | 'key' | 'gh' | 'auto'
export type ProgramRunner = 'npx' | 'uvx' | 'docker'

/** One private value a server needs: an environment value of a program, or a header of a remote server. */
export interface MarketKey {
  /** The environment variable or header name. */
  name: string
  /** Plain words for the field ("Firecrawl API key"). */
  label: string
  /** Where to get it. */
  url?: string
  /** A header's value is `prefix + key` ("Bearer "). */
  prefix?: string
  /** false = not a secret (shown as typed). Default true. */
  secret?: boolean
  /** false = may be left empty. Default true. */
  required?: boolean
}

export interface MarketEntry {
  /** Stable id: the Featured id, or `registry:<name>`. */
  id: string
  /** The name it gets in a chat's config (mcp__<name>__tool). */
  name: string
  title: string
  /** One plain sentence. */
  description: string
  /** Who made it. */
  publisher: string
  /** Where it comes from (a repo or the service's own docs page). */
  source: string
  /** The licence, or for a hosted service whose terms apply. */
  licence: string
  featured: boolean
  /** A brand mark Helm has (features/connectors/marks.ts). */
  brand?: string
  /** Which account it touches ("Your Notion workspace"). Remote ones only. */
  account?: string
  remote?: { url: string; auth: MarketAuth }
  program?: { runner: ProgramRunner; package: string; version: string; args?: string[] }
  keys?: MarketKey[]
  /** GitHub stars of its repo (the registry's order). */
  stars?: number
  /** Its own logo's https address (registry `icons[]`, else its GitHub organization's picture). Main fetches it. */
  icon?: string
  /** A company (GitHub organization) or a person: a person's entry shows the GitHub logo. */
  publisherKind?: 'org' | 'person'
  /** For "Newest": when the registry last saw a new version (ms). */
  updatedAt?: number
  /** One of CONNECTOR_CATEGORIES (mcp-featured.ts); registry entries get one from their words. */
  category?: string
}

/** What a program server needs on the computer. Helm never installs these. */
export const PROGRAM_NEEDS: Record<ProgramRunner, { program: string; command: string; url: string; site: string }> = {
  npx: { program: 'Node.js', command: 'npx', url: 'https://nodejs.org', site: 'nodejs.org' },
  uvx: { program: 'uv (for Python)', command: 'uvx', url: 'https://docs.astral.sh/uv/', site: 'docs.astral.sh/uv' },
  docker: { program: 'Docker', command: 'docker', url: 'https://www.docker.com/products/docker-desktop/', site: 'docker.com' }
}

/** The one plain line shown when a program is missing. */
export function missingProgramLine(runner: ProgramRunner): string {
  const n = PROGRAM_NEEDS[runner]
  return `Needs ${n.program} on this computer. Get it from ${n.site}, then come back. Tinihero never installs it for you.`
}

/** An exact version only: never latest, a range or a tag. */
export function isExactVersion(v: unknown): v is string {
  return typeof v === 'string' && /^v?\d+(\.\d+){0,3}((a|b|rc|\.post|\.dev)\d+)?([-+][0-9A-Za-z.-]+)?$/.test(v) && v.length < 60
}

const SAFE_PACKAGE = /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i
const SAFE_IMAGE = /^[a-z0-9][\w./-]*$/i

/** The command a program server runs as, pinned. null when the entry is not safe to run. */
export function programLaunch(p: NonNullable<MarketEntry['program']>, keys: readonly MarketKey[] = []): { command: string; args: string[] } | null {
  if (!isExactVersion(p.version)) return null
  const extra = p.args ?? []
  if (p.runner === 'npx') return SAFE_PACKAGE.test(p.package) ? { command: 'npx', args: ['-y', `${p.package}@${p.version}`, ...extra] } : null
  if (p.runner === 'uvx') return SAFE_PACKAGE.test(p.package) ? { command: 'uvx', args: [`${p.package}==${p.version}`, ...extra] } : null
  if (!SAFE_IMAGE.test(p.package)) return null
  // Docker passes each key through by name (-e NAME), so the value is never on the command line.
  return { command: 'docker', args: ['run', '-i', '--rm', ...keys.flatMap((k) => ['-e', k.name]), `${p.package}:${p.version}`, ...extra] }
}

/** The exact thing that runs or the address it talks to, for the card. */
export function pinnedLabel(e: MarketEntry): string {
  if (e.program) {
    const run = programLaunch(e.program, e.keys)
    return run ? [run.command, ...run.args].join(' ') : `${e.program.package} ${e.program.version}`
  }
  return e.remote ? hostOf(e.remote.url) : ''
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

/** The service's site without its mcp. subdomain: mcp.notion.com -> notion.com. */
export function siteOf(url: string): string {
  return hostOf(url).replace(/^(mcp|api|bindings|docs)\./, '')
}

/** "What it can reach", in plain words, for the card. */
export function reachLine(e: MarketEntry): string {
  if (e.program) {
    const n = PROGRAM_NEEDS[e.program.runner]
    return `Runs a program on this computer with ${n.program}. It can do what that program does, with your permissions.`
  }
  if (!e.remote) return ''
  const site = siteOf(e.remote.url)
  const account = e.account ? ` ${e.account}` : ''
  switch (e.remote.auth) {
    case 'oauth':
      return `Talks to ${site} for you.${account} You sign in on ${e.title}’s own page; Tinihero never sees your password.`
    case 'gh':
      return `Talks to GitHub for you.${account} It uses the sign-in of the gh program on this computer, or a token you paste.`
    case 'key':
      return `Talks to ${site} with a key you paste.${account} Tinihero keeps the key private and never shows it again.`
    case 'none':
      return `Talks to ${site}. No account or sign-in needed.`
    default:
      return `Talks to ${site}. If it asks for a sign-in, Tinihero opens its page for you.`
  }
}

/** The connector's name as a chat config key: lowercase letters, digits, - and _. */
export function serverNameOf(raw: string): string {
  const last = raw.split('/').pop() ?? raw
  const name = last
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  return name || 'server'
}

/** A free name: `notion`, then `notion-2`... */
export function freeName(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base
  for (let i = 2; i < 1000; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`
  return `${base}-${Date.now()}`
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown, max = 400): string => (typeof v === 'string' ? v.trim().slice(0, max) : '')

/**
 * One entry of GitHub's MCP registry (`{ server, _meta }`, the official server.json shape) as a
 * market entry, or null when Helm cannot add it safely: a remote over streamable HTTP is
 * preferred; else an npm / PyPI / OCI package with an exact version; SSE, mcpb files, floating
 * versions and packages that need arguments Helm cannot fill are left out.
 */
export function fromRegistry(item: unknown, opts: { allowLoopback?: boolean } = {}): MarketEntry | null {
  if (!isObject(item) || !isObject(item.server)) return null
  const s = item.server
  const name = str(s.name, 200)
  if (!name) return null
  const official = isObject(item._meta) ? item._meta['io.modelcontextprotocol.registry/official'] : undefined
  if (isObject(official) && official.status && official.status !== 'active') return null
  const meta = isObject(s._meta) ? s._meta['io.modelcontextprotocol.registry/publisher-provided'] : undefined
  const gh = isObject(meta) && isObject(meta.github) ? meta.github : {}
  const repo = isObject(s.repository) ? str(s.repository.url) : ''
  const title = str(s.title, 80) || str(gh.displayName, 80) || (name.split('/').pop() ?? name)
  const owner = str(gh.nameWithOwner).split('/')[0] || (/^io\.github\.([^/]+)\//.exec(name)?.[1] ?? name.split('/')[0] ?? '')
  const base: MarketEntry = {
    id: `registry:${name}`,
    name: serverNameOf(name),
    title,
    description: str(s.description, 300) || 'No description.',
    publisher: owner || 'Unknown',
    source: repo || str(s.websiteUrl) || '',
    licence: str(gh.license, 80) || 'No licence found',
    featured: false,
    ...(typeof gh.stargazerCount === 'number' ? { stars: gh.stargazerCount } : {}),
    ...iconOf(s, gh),
    ...(typeof gh.isInOrganization === 'boolean' ? { publisherKind: gh.isInOrganization ? ('org' as const) : ('person' as const) } : {}),
    ...updatedOf(official)
  }
  const remotes = Array.isArray(s.remotes) ? s.remotes.filter(isObject) : []
  const okUrl = (u: string) => /^https:\/\//.test(u) || (!!opts.allowLoopback && /^http:\/\/127\.0\.0\.1:\d+\//.test(u))
  const remote = remotes.find((r) => r.type === 'streamable-http' && okUrl(str(r.url)))
  if (remote && !str(remote.url).includes('{')) {
    const headers = Array.isArray(remote.headers) ? remote.headers.filter(isObject) : []
    const keys: MarketKey[] = []
    for (const h of headers) {
      const hName = str(h.name, 100)
      if (!/^[A-Za-z0-9-]+$/.test(hName)) return null
      const value = str(h.value, 200)
      const prefix = /^(Bearer|Token|Basic)\s+\{[A-Za-z0-9_]+\}$/.exec(value)?.[1]
      if (value && !prefix && !/^\{[A-Za-z0-9_]+\}$/.test(value)) continue // a fixed header Helm does not need to ask for
      keys.push({ name: hName, label: str(h.description, 120) || hName, ...(prefix ? { prefix: `${prefix} ` } : {}), required: h.isRequired === true })
    }
    const required = keys.filter((k) => k.required !== false)
    return { ...base, remote: { url: str(remote.url), auth: required.length ? 'key' : 'auto' }, ...(keys.length ? { keys: required.length ? required : keys } : {}) }
  }
  const packages = Array.isArray(s.packages) ? s.packages.filter(isObject) : []
  for (const p of packages) {
    const transport = isObject(p.transport) ? p.transport.type : undefined
    if (transport !== 'stdio' || !isExactVersion(p.version)) continue
    const runner: ProgramRunner | null = p.registryType === 'npm' ? 'npx' : p.registryType === 'pypi' ? 'uvx' : p.registryType === 'oci' ? 'docker' : null
    if (!runner) continue
    // Helm runs the package with no extra arguments, so one that requires any is left out.
    const argsOk = [p.packageArguments, p.runtimeArguments].every((list) => !Array.isArray(list) || list.every((a) => !isObject(a) || a.isRequired !== true))
    if (!argsOk) continue
    let pkg = str(p.identifier, 200)
    let version = str(p.version, 60)
    // OCI identifiers often carry their tag: use it only when it is the same exact version.
    if (runner === 'docker') {
      const m = /^(.+):([^:/]+)$/.exec(pkg.replace(/^docker\.io\//, ''))
      if (m) {
        pkg = m[1]!
        if (!isExactVersion(m[2])) continue
        version = m[2]!
      } else pkg = pkg.replace(/^docker\.io\//, '')
    }
    const env = Array.isArray(p.environmentVariables) ? p.environmentVariables.filter(isObject) : []
    const keys: MarketKey[] = env
      .filter((v) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(str(v.name, 100)) && (v.isRequired === true || v.isSecret === true))
      .map((v) => ({ name: str(v.name, 100), label: str(v.description, 120) || str(v.name, 100), secret: v.isSecret !== false, required: v.isRequired === true }))
    const program = { runner, package: pkg, version }
    if (!programLaunch(program, keys)) continue
    return { ...base, program, ...(keys.length ? { keys } : {}) }
  }
  return null
}

/**
 * The entry's logo: an https icon it lists, else its company's GitHub picture. A person's
 * picture is no logo: their entry shows the GitHub mark instead (`publisherKind: 'person'`).
 */
function iconOf(s: Record<string, unknown>, gh: Record<string, unknown>): { icon?: string } {
  const icons = Array.isArray(s.icons) ? s.icons.filter(isObject) : []
  const listed = icons.map((i) => str(i.src, 500)).find((src) => /^https:\/\//.test(src))
  if (listed) return { icon: listed }
  if (gh.isInOrganization !== true) return {}
  const owner = str(gh.ownerAvatarUrl, 500) || str(gh.preferredImage, 500)
  return /^https:\/\//.test(owner) ? { icon: owner } : {}
}

function updatedOf(official: unknown): { updatedAt?: number } {
  if (!isObject(official)) return {}
  const t = Date.parse(str(official.updatedAt) || str(official.publishedAt))
  return Number.isFinite(t) ? { updatedAt: t } : {}
}

/** Search over title, name, description and publisher. */
export function matchesQuery(e: Pick<MarketEntry, 'title' | 'name' | 'description' | 'publisher'>, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return [e.title, e.name, e.description, e.publisher].some((x) => x.toLowerCase().includes(q))
}

/** The registry list as main keeps it (the cache file and what the renderer gets). */
export interface RegistrySnapshot {
  entries: MarketEntry[]
  /** ms since epoch, null = never fetched. */
  fetchedAt: number | null
  /** The last refresh did not work (offline, rate limit): a fixed sentence. */
  problem: string | null
  /** How many registry entries Helm left out (no safe way to add them). */
  skipped: number
}
