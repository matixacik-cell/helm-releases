// @ts-check
/**
 * Claude Code's `headersHelper` for connectors Helm signed in to: Claude runs this each time it
 * connects to such a server (and again after a 401), with the server's name in
 * CLAUDE_CODE_MCP_SERVER_NAME. It asks Helm's main process for fresh headers and prints them as
 * JSON. The token never sits in a file; refreshing stays in Helm. Usage: helm-mcp-headers.mjs <file>
 * (0600: Helm's 127.0.0.1 address and this chat's ticket, gone when the chat's process ends).
 * Any failure prints nothing and exits 1: Claude then shows the server as not connected.
 */
import { readFileSync } from 'node:fs'

async function main() {
  const file = process.argv[2]
  const name = process.env.CLAUDE_CODE_MCP_SERVER_NAME
  if (!file || !name) throw new Error('missing')
  const { url, ticket } = JSON.parse(readFileSync(file, 'utf8'))
  const res = await fetch(`${url}?server=${encodeURIComponent(name)}`, { headers: { authorization: `Bearer ${ticket}` }, signal: AbortSignal.timeout(9_000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const json = await res.json()
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error('not an object')
  process.stdout.write(JSON.stringify(json))
}

main().catch(() => process.exit(1))
