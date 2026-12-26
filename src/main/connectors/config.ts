/**
 * Claude Code's MCP config, read-only: user scope (~/.claude.json `mcpServers`) and
 * project scope (<folder>/.mcp.json). Nothing here writes to either file, and nothing
 * here logs: a JSON parse error quotes the file, so it is dropped, not passed on.
 */
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { connectorBrand, type ConnectorInfo, type ConnectorKind, type ConnectorScope, type ConnectorSelection } from '@shared/connectors'
import { maskCommand, maskUrl } from './mask'

export type Transport = 'stdio' | 'http' | 'sse' | 'ws'

export interface ParsedServer {
  name: string
  kind: ConnectorKind
  transport: Transport
  fingerprint?: string
  /** The user's definition, as written. Secrets inside: never log it or send it to the renderer. */
  raw: Record<string, unknown>
}

export interface ReadResult {
  servers: ParsedServer[]
  /** The file exists but could not be read as JSON. */
  problem: boolean
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** One entry of `mcpServers`, or null for a shape Helm cannot pass on (an SDK server, junk). */
export function parseServer(name: string, value: unknown): ParsedServer | null {
  if (!name || name.length >= 200 || !isObject(value)) return null
  const type = value.type
  if (typeof value.command === 'string' && value.command && (type === undefined || type === 'stdio')) {
    return { name, kind: 'local', transport: 'stdio', raw: value }
  }
  if (typeof value.url === 'string' && value.url) {
    if (type === 'sse' || type === 'ws') return { name, kind: 'remote', transport: type, raw: value }
    if (type === undefined || type === 'http') return { name, kind: 'remote', transport: 'http', raw: { ...value, type: 'http' } }
  }
  return null
}

export function parseServers(text: string): ReadResult {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    return { servers: [], problem: true }
  }
  const map = isObject(json) && isObject(json.mcpServers) ? json.mcpServers : {}
  const servers = Object.entries(map)
    .map(([name, value]) => parseServer(name, value))
    .filter((s): s is ParsedServer => s !== null)
    .sort((a, b) => a.name.localeCompare(b.name))
  return { servers, problem: false }
}

function readConfig(path: string): ReadResult {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (e) {
    // Not there = nothing set up. Anything else (permissions, a folder) = could not read it.
    return { servers: [], problem: (e as NodeJS.ErrnoException).code !== 'ENOENT' }
  }
  return parseServers(text)
}

export const readUserServers = (home: string): ReadResult => readConfig(join(home, '.claude.json'))

// Hash the whole parsed entry, including transport, arguments, env, headers and helper commands.
// Object key order and whitespace do not matter. Argument order and the actual project folder do.
export function readProjectServers(dir: string): ReadResult {
  try {
    const root = realpathSync.native(dir)
    const result = readConfig(join(root, '.mcp.json'))
    for (const server of result.servers) {
      const definition = JSON.stringify([root, server.name, server.raw], (_key, value: unknown) =>
        isObject(value) ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]])) : value)
      server.fingerprint = createHash('sha256').update(definition).digest('hex')
    }
    return result
  } catch (e) {
    return { servers: [], problem: (e as NodeJS.ErrnoException).code !== 'ENOENT' }
  }
}

const VAR = /\$\{([A-Za-z_][A-Za-z0-9_]*)(:-[^}]*)?\}/g

/** Every string of a definition Claude Code expands `${VAR}` in. */
function expandable(raw: Record<string, unknown>): string[] {
  const out: string[] = []
  for (const key of ['command', 'url'] as const) if (typeof raw[key] === 'string') out.push(raw[key] as string)
  if (Array.isArray(raw.args)) out.push(...raw.args.filter((a): a is string => typeof a === 'string'))
  for (const key of ['env', 'headers'] as const) {
    const map = raw[key]
    if (isObject(map)) out.push(...Object.values(map).filter((v): v is string => typeof v === 'string'))
  }
  return out
}

/** `${VAR}` references without a default that this environment cannot fill. */
export function missingVars(server: ParsedServer, env: Record<string, string | undefined>): string[] {
  const missing = new Set<string>()
  for (const text of expandable(server.raw)) {
    for (const m of text.matchAll(VAR)) if (!m[2] && env[m[1] ?? ''] === undefined) missing.add(m[1] ?? '')
  }
  return [...missing]
}

/** Claude Code's `${VAR}` / `${VAR:-default}`. */
export function expandVars(text: string, env: Record<string, string | undefined>): string {
  return text.replace(VAR, (_m, name: string, def?: string) => env[name] ?? (def ? def.slice(2) : ''))
}

/** How many private values it carries (shown as a count; the values stay here). */
function hiddenValues(raw: Record<string, unknown>): number {
  return (isObject(raw.env) ? Object.keys(raw.env).length : 0) + (isObject(raw.headers) ? Object.keys(raw.headers).length : 0)
}

export function connectorInfo(server: ParsedServer, scope: ConnectorScope, home: string, env: Record<string, string | undefined>): Omit<ConnectorInfo, 'check'> {
  const detail =
    server.kind === 'local'
      ? maskCommand(String(server.raw.command), Array.isArray(server.raw.args) ? server.raw.args.map(String) : [], home)
      : maskUrl(String(server.raw.url))
  return {
    scope,
    name: server.name,
    ...(server.fingerprint ? { fingerprint: server.fingerprint } : {}),
    kind: server.kind,
    detail,
    hiddenValues: hiddenValues(server.raw),
    brand: connectorBrand(server.name, detail),
    missingVars: missingVars(server, env)
  }
}

/**
 * The definitions for --mcp-config: only what is on, only what can start. Project scope
 * wins a name clash, like Claude Code (both were switched on by the user). Read fresh per launch.
 */
export function pickServers(
  sel: ConnectorSelection,
  user: readonly ParsedServer[],
  project: readonly ParsedServer[],
  env: Record<string, string | undefined>
): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {}
  const add = (names: readonly string[], servers: readonly ParsedServer[]) => {
    for (const name of names) {
      const server = servers.find((s) => s.name === name)
      if (!server || missingVars(server, env).length) continue
      out[name] = server.raw
    }
  }
  add(sel.user, user)
  add(sel.project, project.filter((s) => s.fingerprint && sel.projectPins?.[s.name] === s.fingerprint))
  return out
}

