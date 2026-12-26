import { createInterface } from 'node:readline'
import { checklistItems, checklistTool } from './checklist.mjs'

const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...result }) + '\n')

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  let message
  try { message = JSON.parse(line) } catch { continue }
  const { id, method, params } = message ?? {}
  if (id === undefined || id === null) continue
  switch (method) {
    case 'initialize':
      reply(id, { result: { protocolVersion: params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'helm-plan', version: '1.0.0' } } })
      break
    case 'ping':
      reply(id, { result: {} })
      break
    case 'tools/list':
      reply(id, { result: { tools: [checklistTool] } })
      break
    case 'tools/call': {
      const valid = params?.name === checklistTool.name && checklistItems(params.arguments)
      reply(id, { result: { content: [{ type: 'text', text: valid ? 'Checklist updated.' : 'Provide up to 12 steps with text and a valid status.' }], ...(!valid ? { isError: true } : {}) } })
      break
    }
    default:
      reply(id, { error: { code: -32601, message: 'Method not found' } })
  }
}
