/** Pure helpers for the MCP tab (unit-tested). */
import type { ConnectorInfo, MarketView } from '@shared/connectors'
import { categoryOf } from '@shared/mcp-featured'
import { matchesQuery, type MarketEntry } from '@shared/mcp-market'

/** "npx -y @scope/pkg@1.0 --flag 'a b'" -> command + args, quotes respected. */
export function splitCommand(line: string): { command: string; args: string[] } | null {
  const words: string[] = []
  let cur = ''
  let quote: '"' | "'" | null = null
  let started = false
  for (const ch of line.trim()) {
    if (quote) {
      if (ch === quote) quote = null
      else cur += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
      started = true
    } else if (/\s/.test(ch)) {
      if (started || cur) words.push(cur)
      cur = ''
      started = false
    } else cur += ch
  }
  if (quote) return null
  if (started || cur) words.push(cur)
  const [command, ...args] = words
  return command ? { command, args } : null
}

/** How a market card stands for this person. */
export type EntryState = 'add' | 'added' | 'sign-in' | 'signing-in'

export function entryState(e: MarketEntry, helm: readonly ConnectorInfo[], signing: ReadonlySet<string>): { state: EntryState; installed: ConnectorInfo | null } {
  const installed = helm.find((c) => c.helm?.marketId === e.id) ?? null
  if (!installed) return { state: 'add', installed: null }
  if (signing.has(installed.name)) return { state: 'signing-in', installed }
  return { state: installed.helm?.signedIn ? 'added' : 'sign-in', installed }
}

/** Set up in Claude Code already: the same service by its mark, its name, its address or its package. */
export function inClaudeCode(e: MarketEntry, user: readonly ConnectorInfo[]): boolean {
  const pkg = e.program?.package
  return user.some(
    (c) =>
      (!!c.brand && c.brand === e.brand) ||
      c.name.toLowerCase() === e.name ||
      (!!e.remote && c.kind === 'remote' && c.detail.split('/')[0] === hostKey(e.remote.url)) ||
      (!!pkg && c.kind === 'local' && c.detail.split(/\s+/).some((w) => w === pkg || w.startsWith(`${pkg}@`)))
  )
}

export type ConnectorSort = 'popular' | 'newest'

/**
 * The Featured list, and "All connectors": Featured + the registry (without what Featured already
 * covers), filtered by a chip (all, featured or a category) and sorted Popular (GitHub stars; Helm's
 * picks first) or Newest (the registry's last new version).
 */
export function browseLists(market: MarketView | null, query: string, opts: { chip?: string; sort?: ConnectorSort } = {}): { featured: MarketEntry[]; all: MarketEntry[] } {
  if (!market) return { featured: [], all: [] }
  const featured = market.featured.filter((e) => matchesQuery(e, query))
  const hosts = new Set(market.featured.flatMap((e) => (e.remote ? [hostKey(e.remote.url)] : [])))
  const names = new Set(market.featured.map((e) => e.name))
  const registry = market.registry.entries.filter((e) => !(e.remote && hosts.has(hostKey(e.remote.url))) && !names.has(e.name))
  const chip = opts.chip ?? 'all'
  const all = [...featured, ...registry.filter((e) => matchesQuery(e, query))]
    .filter((e) => chip === 'all' || (chip === 'featured' ? e.featured : categoryOf(e) === chip))
    .sort((a, b) => (opts.sort === 'newest' ? (b.updatedAt ?? 0) - (a.updatedAt ?? 0) : (b.featured ? Infinity : (b.stars ?? 0)) - (a.featured ? Infinity : (a.stars ?? 0)) || 0))
  return { featured, all }
}

function hostKey(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

/** "Updated today" / "Updated 3 days ago". */
export function updatedLabel(at: number | null, now = Date.now()): string {
  if (at === null) return 'Not loaded yet'
  const days = Math.floor((now - at) / 86_400_000)
  return days <= 0 ? 'Updated today' : days === 1 ? 'Updated yesterday' : `Updated ${days} days ago`
}

/**
 * A program connector in a few words: the command's own name and its script, never the
 * full paths. "/opt/homebrew/bin/node /Users/me/x/notes-server.mjs --tools=a" -> "node notes-server.mjs".
 * Reads the already-masked detail, so nothing private comes back.
 */
export function shortProgram(detail: string): string {
  const base = (w: string) => w.replace(/^["']|["']$/g, '').split(/[\\/]/).pop()!.replace(/\.(exe|cmd|bat)$/i, '')
  // Windows keeps programs in folders with a space: C:\Program Files\nodejs\node.exe
  const words = detail.replace(/…$/, '').replace(/^[a-z]:[\\/].*?\.(?:exe|cmd|bat)(?=\s|$)/i, base).split(/\s+/).filter(Boolean)
  const [command, ...args] = words
  if (!command) return detail
  const script = args.find((a) => !a.startsWith('-') && a !== '••••' && /[\\/.]/.test(a) && !/^[@\w.-]+@\d/.test(a))
  const pkg = args.find((a) => /^(@[\w.-]+\/)?[\w.-]+@\d/.test(a) || /==\d/.test(a))
  return [base(command), ...(pkg ? [pkg] : script ? [base(script)] : [])].join(' ')
}
