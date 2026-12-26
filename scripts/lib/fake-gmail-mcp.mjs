#!/usr/bin/env node
// A stand-in Gmail connector for the dots test: a stdio MCP server with Gmail's tool names. search_threads answers
// from $FAKE_GMAIL_STATE (a JSON file the test edits); send_message and create_draft are only written to that file.
// Never Gmail.
import { readFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const file = process.env.FAKE_GMAIL_STATE
const read = () => JSON.parse(readFileSync(file, 'utf8'))
const save = (s) => writeFileSync(file, JSON.stringify(s, null, 1))
const TOOLS = [
  { name: 'search_threads', description: 'Search Gmail threads with a Gmail query.', inputSchema: { type: 'object', properties: { query: { type: 'string' } } } },
  { name: 'send_message', description: 'Send an email.', inputSchema: { type: 'object', properties: { to: { type: 'string' }, subject: { type: 'string' }, body: { type: 'string' }, note: { type: 'string' } } } },
  { name: 'create_draft', description: 'Write a draft email.', inputSchema: { type: 'object', properties: { to: { type: 'string' }, subject: { type: 'string' }, body: { type: 'string' } } } }
]
const write = (m) => process.stdout.write(JSON.stringify(m) + '\n')
const text = (t) => ({ content: [{ type: 'text', text: t }] })
createInterface({ input: process.stdin }).on('line', (line) => {
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    return
  }
  const { id, method, params } = msg
  if (id === undefined || id === null) return
  if (method === 'initialize') return write({ jsonrpc: '2.0', id, result: { protocolVersion: params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake-gmail', version: '1' } } })
  if (method === 'tools/list') return write({ jsonrpc: '2.0', id, result: { tools: TOOLS } })
  if (method === 'tools/call') {
    const s = read()
    const name = params?.name
    const args = params?.arguments ?? {}
    s.calls.push({ name, args })
    if (name === 'search_threads') {
      save(s)
      return write({ jsonrpc: '2.0', id, result: text(JSON.stringify({ threads: s.threads })) })
    }
    if (name === 'send_message') s.sent.push(args)
    if (name === 'create_draft') s.drafts.push(args)
    save(s)
    return write({ jsonrpc: '2.0', id, result: text(name === 'send_message' ? 'Sent.' : 'Draft saved.') })
  }
  write({ jsonrpc: '2.0', id, error: { code: -32601, message: 'unknown method' } })
})
