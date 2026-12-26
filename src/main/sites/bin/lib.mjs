// @ts-check
/**
 * Shared code for the two front doors to Helm's sites API:
 *   helm-sites      (CLI, for DeepSeek/Pi's bash tool)
 *   helm-sites-mcp  (stdio MCP server, for Claude Code)
 * Zero dependencies; runs on plain Node or Electron-as-Node.
 * Reads HELM_SITES_URL and HELM_SITES_TOKEN from the env; sends its working folder
 * so "start" with no path means the site the AI is working in.
 */
import { socketFetch } from '../../browser/bin/local-http.mjs'

export class ToolError extends Error {}

const pathProp = { type: 'string', description: 'The site folder (absolute, or relative to the project). Leave out for the project you are in.' }

/** @type {{name: string, command: string, description: string, inputSchema: object}[]} */
export const TOOLS = [
  {
    name: 'site_start',
    command: 'start',
    description:
      'Start the dev server of a website project (Next.js, Vite, Astro, plain HTML...) through Tinihero: picks a free port, installs packages if needed, waits until it answers, and returns its localhost URL. The user sees it on Tinihero\'s Sites page; Tinihero stops it when it quits. Use this instead of running "npm run dev" yourself.',
    inputSchema: { type: 'object', properties: { path: pathProp, phone: { type: 'boolean', description: 'Also serve it on the Wi-Fi so a phone can open it (returns phoneUrl).' } } }
  },
  {
    name: 'site_stop',
    command: 'stop',
    description: 'Stop a site\'s dev server that Tinihero runs (all=true stops every one).',
    inputSchema: { type: 'object', properties: { path: pathProp, all: { type: 'boolean' } } }
  },
  {
    name: 'site_status',
    command: 'status',
    description: 'Is the site running, and on which URL.',
    inputSchema: { type: 'object', properties: { path: pathProp } }
  },
  {
    name: 'site_logs',
    command: 'logs',
    description: 'The last lines of a site\'s dev server output (build errors show up here).',
    inputSchema: { type: 'object', properties: { path: pathProp, lines: { type: 'number', description: 'How many lines (default 60)' } } }
  },
  {
    name: 'site_list',
    command: 'list',
    description: 'Websites in the project folder and every site Tinihero is running, with their status and URLs.',
    inputSchema: { type: 'object', properties: {} }
  }
]

/** @param {NodeJS.ProcessEnv} env */
export function connection(env) {
  const url = env.HELM_SITES_URL
  const socket = env.HELM_SITES_SOCKET
  const token = env.HELM_SITES_TOKEN
  if (!url || !token) {
    throw new ToolError("Tinihero's sites tools are not available here (HELM_SITES_URL / HELM_SITES_TOKEN are not set). They only work inside a Tinihero chat.")
  }
  return { url: url.replace(/\/+$/, ''), token, ...(socket ? { socket } : {}) }
}

/**
 * @param {{url: string, token: string}} conn
 * @param {string} command
 * @param {object} args
 * @param {string} cwd
 * @param {typeof fetch} [fetchImpl]
 */
export async function callSites(conn, command, args, cwd, fetchImpl = fetch) {
  let res
  try {
    res = await (fetchImpl === fetch ? socketFetch(conn.socket) : fetchImpl)(`${conn.url}/v1/command`, {
      method: 'POST',
      headers: { authorization: `Bearer ${conn.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ command, args, cwd }),
      signal: AbortSignal.timeout(20 * 60_000)
    })
  } catch (err) {
    throw new ToolError(`Could not reach Tinihero (${err instanceof Error ? err.message : String(err)}). Is Tinihero still open?`)
  }
  /** @type {any} */
  let body = null
  try {
    body = await res.json()
  } catch {
    /* fall through */
  }
  if (!res.ok || !body || body.ok !== true) throw new ToolError((body && body.error) || `Tinihero answered HTTP ${res.status}`)
  return body.result
}

/** @param {string} name @param {any} input */
export function toolCall(name, input) {
  const tool = TOOLS.find((t) => t.name === name)
  if (!tool) throw new ToolError(`Unknown tool ${name}`)
  return { command: tool.command, args: input && typeof input === 'object' ? { ...input } : {} }
}

export const CLI_HELP = `helm-sites: run website dev servers through Tinihero (the user sees them on the Sites page).

  helm-sites start [folder] [--phone]   start the site here (or in folder); prints its URL
  helm-sites stop [folder] | --all      stop it (or every site Tinihero runs)
  helm-sites status [folder]            running? which URL?
  helm-sites logs [folder] [lines]      last lines of the dev server output
  helm-sites list                       sites in this folder + every running one

Output is JSON. Errors go to stderr, exit code 1.`

/**
 * @param {string[]} argv
 * @returns {{help: true} | {command: string, args: Record<string, unknown>}}
 */
export function parseCli(argv) {
  const pos = []
  const flags = new Set()
  for (const a of argv) {
    if (a.startsWith('--') || a === '-h') flags.add(a)
    else pos.push(a)
  }
  const cmd = (pos.shift() ?? '').toLowerCase()
  if (!cmd || cmd === 'help' || flags.has('--help') || flags.has('-h')) return { help: true }
  /** @type {Record<string, unknown>} */
  const args = {}
  switch (cmd) {
    case 'start':
    case 'run':
      if (pos[0]) args.path = pos.join(' ')
      if (flags.has('--phone')) args.phone = true
      return { command: 'start', args }
    case 'stop':
      if (flags.has('--all')) args.all = true
      else if (pos[0]) args.path = pos.join(' ')
      return { command: 'stop', args }
    case 'status':
    case 'url':
      if (pos[0]) args.path = pos.join(' ')
      return { command: 'status', args }
    case 'logs':
    case 'log': {
      const last = pos[pos.length - 1]
      if (last !== undefined && /^\d+$/.test(last)) args.lines = Number(pos.pop())
      if (pos[0]) args.path = pos.join(' ')
      return { command: 'logs', args }
    }
    case 'list':
    case 'ls':
      return { command: 'list', args }
    default:
      throw new ToolError(`Unknown command "${cmd}". Run "helm-sites help".`)
  }
}
