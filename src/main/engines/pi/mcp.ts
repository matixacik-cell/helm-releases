/**
 * MCP (connectors) for Pi chats, through Pi 1.x's built-in MCP support.
 *
 * Pi runs with `--no-extensions`, so its built-ins are off; Helm turns on exactly two with
 * `-e builtin:mcp -e builtin:tool-search` and loads its own small extension (below) that calls
 * `pi.registerMcpServer()` for this chat's servers. Registrations are never saved (Pi's
 * extensions.md), so a chat keeps exactly the set it started with and nothing is written to
 * `~/.pi` or to Helm's agent dir (no `mcp.json`). Every server is `exposure: "deferred"`: its
 * tool definitions reach the model only through `tool_search`, so a switched-on connector costs
 * a short line in the system prompt, not its whole tool list.
 *
 * The definitions can hold tokens, so they reach Pi through a 0600 file (never argv), whose path
 * is in HELM_MCP_FILE; the extension reads it once at load and deletes it.
 */
import { join } from 'node:path'
import { PROVIDER_ENV_KEYS } from '@shared/providers'
import { expandVars } from '../../connectors/config'

export const MCP_EXTENSION_FILE = 'helm-mcp.js'

/** Pi's built-in extensions a chat with connectors gets (MCP itself + the search that loads deferred tools). */
export const PI_MCP_BUILTINS = ['builtin:mcp', 'builtin:tool-search'] as const

/** Pi's tool that loads deferred tools (named in `--tools`, or Pi never declares it). */
export const TOOL_SEARCH = 'tool_search'

/** Pi's MCP resource tools: they only read, so "Ask for approval" lets them through. */
export const PI_MCP_RESOURCE_TOOLS = ['list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource'] as const

export function mcpExtensionPath(agentDir: string): string {
  return join(agentDir, 'extensions', MCP_EXTENSION_FILE)
}

/**
 * The extension (plain JS). A server Pi refuses is skipped (the others still connect); its
 * name goes to stderr, never its definition.
 */
export const MCP_EXTENSION_SOURCE = `// Written by Tinihero. Connectors: this chat's MCP servers, registered for this run only (Pi saves nothing).
import { readFileSync, rmSync } from "node:fs";
const FILE = process.env.HELM_MCP_FILE;
export default function (pi) {
  if (!FILE) return;
  let servers = {};
  try {
    servers = JSON.parse(readFileSync(FILE, "utf8")).servers || {};
  } catch {
    servers = {};
  }
  try {
    rmSync(FILE, { force: true });
  } catch {}
  for (const [name, config] of Object.entries(servers)) {
    try {
      pi.registerMcpServer(name, config);
    } catch {
      process.stderr.write("helm-mcp: Pi refused the connector " + JSON.stringify(name) + "\\n");
    }
  }
}
`

/** One registration, in Pi's `mcpServers` shape. */
export type PiMcpServer =
  | { command: string; args: string[]; env: Record<string, string>; exposure: 'deferred' | 'direct' }
  | { url: string; headers: Record<string, string>; exposure: 'deferred' | 'direct' }

export interface PiMcpSet {
  servers: Record<string, PiMcpServer>
  /** Connectors Pi cannot run (old SSE / WebSocket servers): left out. */
  skipped: string[]
}

/**
 * Keys Pi's own process holds that an MCP server must never see. Pi starts stdio servers with
 * its whole environment plus the server's `env`, so these are set to empty for every server
 * (a Claude chat's servers never get them either: Claude's environment has no provider keys).
 * The chat adds every other private name of the real Pi environment (`isPrivateEnvName`).
 */
export const MCP_HIDDEN_ENV: readonly string[] = [...new Set([...PROVIDER_ENV_KEYS, 'DEEPSEEK_GATE_TOKEN', 'ANTHROPIC_AUTH_TOKEN', 'HELM_MCP_FILE'])]

/**
 * A variable of Pi's environment a connector must not get: the chat's model key, the gate token,
 * and all of Helm's own (HELM_BROWSER_TOKEN, HELM_COMPUTER_TOKEN, the guard and lock addresses...).
 * A connector keeps the plain ones (HOME, PATH, LANG, TMPDIR...).
 */
export function isPrivateEnvName(name: string): boolean {
  return MCP_HIDDEN_ENV.includes(name) || /^HELM_/i.test(name) || /(?:KEY|TOKEN|SECRET|PASSWORD)$/i.test(name)
}

/** Every stdio server gets these names blanked too (its own `env` still wins). */
export function withHiddenEnv(servers: Record<string, PiMcpServer>, names: readonly string[]): Record<string, PiMcpServer> {
  const blank = Object.fromEntries(names.map((k) => [k, '']))
  return Object.fromEntries(Object.entries(servers).map(([n, s]) => [n, 'command' in s ? { ...s, env: { ...blank, ...s.env } } : s]))
}

/** Helm's own tools as MCP servers for Pi: the browser and computer use. */
export const HELM_OWN_MCP = ['helm-browser', 'helm-computer'] as const

export interface OwnMcpTool {
  /** Folder holding `<name>-mcp.mjs`. */
  binDir: string
  /** Helm's Electron, run as Node. */
  nodePath: string
  /** The HELM_* variables that tool needs (Pi's own are blanked for every server). */
  env: Record<string, string>
}

/**
 * Windows without Git Bash: Pi's bash tool has no shell, so `helm-browser` and `helm-computer` cannot run as
 * commands. Pi gets the MCP servers Claude uses instead, `direct` (declared like built-in tools: nothing to search for).
 */
export function piOwnMcpServers(tools: Partial<Record<(typeof HELM_OWN_MCP)[number], OwnMcpTool>>): Record<string, PiMcpServer> {
  const out: Record<string, PiMcpServer> = {}
  for (const name of HELM_OWN_MCP) {
    const t = tools[name]
    if (!t) continue
    const env = Object.fromEntries(Object.entries({ ...t.env, ELECTRON_RUN_AS_NODE: '1' }).map(([k, v]) => [k, piLiteral(v)]))
    out[name] = { command: t.nodePath, args: [join(t.binDir, `${name}-mcp.mjs`)], env, exposure: 'direct' }
  }
  return out
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * A value Pi will not read as anything else: Pi resolves env and header values itself (`$VAR`,
 * `\${VAR}`, and a leading `!` runs a shell command), so `$` becomes `$$` and a leading `!` `$!`.
 * Helm already expanded `\${VAR}` the way Claude Code does, from the same environment.
 */
export function piLiteral(value: string): string {
  const escaped = value.replace(/\$/g, '$$$$')
  return escaped.startsWith('!') ? `$${escaped}` : escaped
}

/** Pi's server names: letters, digits, `_` and `-`, and two names may not differ only in `-`/`_`. */
function piName(name: string, taken: Set<string>): string {
  const base = name.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'server'
  let out = base
  for (let n = 2; taken.has(out.replace(/-/g, '_').toLowerCase()); n++) out = `${base}-${n}`
  taken.add(out.replace(/-/g, '_').toLowerCase())
  return out
}

function stringMap(raw: unknown, env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {}
  if (!isObject(raw)) return out
  for (const [k, v] of Object.entries(raw)) if (typeof v === 'string' && k) out[k] = piLiteral(expandVars(v, env))
  return out
}

/**
 * This chat's connectors (Claude Code's `mcpServers` shape, as `ConnectorLaunch.servers()` gives
 * them) as Pi registrations. `env` is the environment Claude Code would expand `\${VAR}` from.
 */
export function piMcpServers(servers: Record<string, Record<string, unknown>>, env: Record<string, string | undefined>): PiMcpSet {
  const out: Record<string, PiMcpServer> = {}
  const skipped: string[] = []
  const taken = new Set<string>()
  const hidden = Object.fromEntries(MCP_HIDDEN_ENV.map((k) => [k, '']))
  for (const [name, raw] of Object.entries(servers).sort(([a], [b]) => a.localeCompare(b))) {
    if (!isObject(raw)) continue
    const type = raw.type
    if (typeof raw.command === 'string' && raw.command && (type === undefined || type === 'stdio')) {
      const args = Array.isArray(raw.args) ? raw.args.filter((a): a is string => typeof a === 'string').map((a) => expandVars(a, env)) : []
      out[piName(name, taken)] = { command: expandVars(raw.command, env), args, env: { ...hidden, ...stringMap(raw.env, env) }, exposure: 'deferred' }
    } else if (typeof raw.url === 'string' && raw.url && (type === undefined || type === 'http' || type === 'streamable-http')) {
      out[piName(name, taken)] = { url: expandVars(raw.url, env), headers: stringMap(raw.headers, env), exposure: 'deferred' }
    } else {
      skipped.push(name)
    }
  }
  return { servers: out, skipped }
}

/** A connector's tool (`mcp__figma__get_file`): "get file" and "figma", or undefined for any other tool. */
export function mcpToolParts(toolName: string): { server: string; tool: string } | undefined {
  const m = /^mcp__(.+?)__(.+)$/.exec(toolName)
  return m ? { server: m[1]!, tool: m[2]!.replace(/[_-]+/g, ' ').trim() } : undefined
}
