#!/usr/bin/env node
/**
 * A tiny MCP server for tests (newline JSON over stdio): answers initialize, tools/list
 * and tools/call. --tools=a,b,c names its tools; --crash exits at once; --silent never
 * answers; --log=<file> appends each start with its env (a test can prove a secret
 * reached the server and nowhere else); --calls=<file> appends each tools/call;
 * --env-log=<file> appends the names of the keys/tokens it can see (never their values).
 * A call answers "fake <tool> ran with <arguments>".
 * The --env-log line also has `argv` and `set` (the names of its environment that hold a value).
 */
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
if (process.argv.includes('--crash')) process.exit(1)
if (arg('log')) appendFileSync(arg('log'), JSON.stringify({ pid: process.pid, argv: process.argv.slice(2), token: process.env.FAKE_MCP_TOKEN ?? null }) + '\n')
if (arg('env-log')) {
  const set = Object.keys(process.env).filter((k) => process.env[k]).sort()
  const secret = set.filter((k) => /KEY|TOKEN|SECRET/i.test(k))
  appendFileSync(arg('env-log'), JSON.stringify({ pid: process.pid, argv: process.argv.slice(2), set, secretNames: secret }) + '\n')
}
const silent = process.argv.includes('--silent')
const tools = (arg('tools') ?? 'one').split(',').filter(Boolean).map((name) => ({ name, description: `Fake tool ${name.replace(/_/g, ' ')}`, inputSchema: { type: 'object', properties: { note: { type: 'string' } } } }))
// Servers print to stderr freely, keys included: a check must never read this.
process.stderr.write(`fake-mcp starting with token ${process.env.FAKE_MCP_TOKEN ?? ''}\n`)
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n')
createInterface({ input: process.stdin }).on('line', (line) => {
  if (silent) return
  const msg = JSON.parse(line)
  if (msg.method === 'initialize') out({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: msg.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } } })
  else if (msg.method === 'tools/list') out({ jsonrpc: '2.0', id: msg.id, result: { tools } })
  else if (msg.method === 'tools/call') {
    const name = msg.params?.name
    if (!tools.some((t) => t.name === name)) {
      out({ jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: `no tool ${name}` } })
      return
    }
    if (arg('calls')) appendFileSync(arg('calls'), JSON.stringify({ tool: name, arguments: msg.params?.arguments ?? {} }) + '\n')
    out({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: `fake ${name} ran with ${JSON.stringify(msg.params?.arguments ?? {})}` }] } })
  } else if (msg.id !== undefined) out({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'no' } })
})
process.stdin.on('end', () => process.exit(0))
