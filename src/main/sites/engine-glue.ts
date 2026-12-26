/**
 * What the engines need to give their AI the sites tools. Electron-free.
 * Same pattern as the browser:
 *   HELM_SITES_URL / HELM_SITES_TOKEN (never log it) / HELM_SITES_NODE
 * plus `<binDir>` on PATH so `helm-sites` is a plain command (Pi's bash).
 * Claude gets an MCP server (`helm-sites-mcp`) so it sees real tools.
 */
import { localSocketEnv } from '../local-socket'
import { join } from 'node:path'
import type { SitesAccess } from '../../shared/sites'
import { helmToolsEnv } from '../native-tools'

export function sitesBinDir(appPath: string): string {
  return join(appPath, 'src', 'main', 'sites', 'bin')
}

export const SITES_MCP_SERVER = 'helm-sites'

/** MCP tool names (must match bin/lib.mjs; a unit test checks). */
export const SITE_TOOL_NAMES = ['site_start', 'site_stop', 'site_status', 'site_logs', 'site_list'] as const

export const CLAUDE_SITE_TOOLS: string[] = SITE_TOOL_NAMES.map((t) => `mcp__${SITES_MCP_SERVER}__${t}`)
/** Reading tools never ask, even on "Ask for approval" (starting/stopping runs his code, so those ask). */
export const CLAUDE_SITE_READ_TOOLS: string[] = ['site_status', 'site_logs', 'site_list'].map((t) => `mcp__${SITES_MCP_SERVER}__${t}`)

export function sitesEnv(access: SitesAccess): Record<string, string> {
  return { HELM_SITES_URL: access.url, HELM_SITES_TOKEN: access.token, HELM_SITES_NODE: access.nodePath, ...localSocketEnv('sites'), ...helmToolsEnv() }
}

export function pathWithSitesTools(path: string | undefined, binDir: string): string {
  const sep = process.platform === 'win32' ? ';' : ':'
  const rest = (path ?? '').split(sep).filter((p) => p && p !== binDir)
  return [binDir, ...rest].join(sep)
}

/** The `mcpServers` entry for Claude's --mcp-config. No secret inside (the server inherits the env). */
export function sitesMcpServers(binDir: string): Record<string, unknown> {
  return { [SITES_MCP_SERVER]: { type: 'stdio', command: join(binDir, 'helm-sites-mcp'), args: [] } }
}

export const SITES_NOTE_CLAUDE = `## Running websites (Sites)
- Run a website's dev server with site_start (mcp__helm-sites__site_start), not "npm run dev" yourself: it returns the URL ({phone: true} also serves it on the Wi-Fi); site_logs shows build errors. Check it with browser_navigate. Never deploy anything.`

export const SITES_NOTE_PI = `## Running websites (Sites)
- Run a website's dev server with \`helm-sites start [<folder>]\`, not "npm run dev" yourself: it prints the URL (\`--phone\` also serves it on the Wi-Fi); \`helm-sites logs\` shows build errors, \`helm-sites stop\` stops it. Check it with \`helm-browser navigate\`. Never deploy anything.`
