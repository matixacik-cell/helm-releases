import { createInterface } from 'node:readline'
import { readFile, stat } from 'node:fs/promises'
import { createDocument } from './create'

const HELP = `Write an Office document or PDF using Tinihero's built-in tools.
Usage: <tool> input.json output.xlsx|output.docx|output.pdf
Use a path relative to the chat's working folder for the output.
Excel JSON: {"columns":["Item","Qty","Price","Total"],"rows":[["Paper",2,7.5,"=B2*C2"],["Ink",1,12,"=B3*C3"]],"totals":true} (styled header, sized columns, 2 decimals in money columns; text starting with = is a formula; "totals": true adds a Total row summing the money columns, or list the column names to sum)
Word / PDF JSON: {"title":"Monthly report","paragraphs":["First paragraph.","Second paragraph."]}
Pass - instead of input.json to read JSON from standard input.`

async function readInput(path: string): Promise<unknown> {
  const limit = 8 * 1024 * 1024
  if (path !== '-') {
    const info = await stat(path)
    if (!info.isFile() || info.size > limit) throw new Error('Provide a regular JSON input file up to 8 MB.')
    return JSON.parse(await readFile(path, 'utf8'))
  }
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of process.stdin) {
    bytes += chunk.length
    if (bytes > limit) throw new Error('Provide JSON input up to 8 MB.')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

async function serve(dir: string): Promise<void> {
  const write = (value: object) => process.stdout.write(JSON.stringify(value) + '\n')
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    let request: { id?: string | number; method?: string; params?: { protocolVersion?: string; name?: string; arguments?: { path?: string; content?: unknown } } }
    try { request = JSON.parse(line) } catch { continue }
    if (request?.id === undefined) continue
    const { id, method, params } = request
    const respond = (result: object) => write({ jsonrpc: '2.0', id, result })
    if (method === 'initialize') {
      respond({ protocolVersion: params?.protocolVersion ?? '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'helm-document', version: '1.0.0' } })
    } else if (method === 'ping') {
      respond({})
    } else if (method === 'tools/list') {
      respond({ tools: [{
        name: 'create_document',
        description: 'Create a real .xlsx, .docx or .pdf in the working folder. ' + HELP.split('\n').slice(3, 5).join(' '),
        inputSchema: { type: 'object', required: ['path', 'content'], properties: { path: { type: 'string' }, content: { type: 'object' } } }
      }] })
    } else if (method === 'tools/call' && params?.name === 'create_document') {
      try {
        const path = await createDocument(dir, params.arguments?.path ?? '', params.arguments?.content)
        respond({ content: [{ type: 'text', text: `Created ${path}` }] })
      } catch (error) {
        respond({ isError: true, content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }] })
      }
    } else {
      write({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } })
    }
  }
}

async function main() {
  const [input, output] = process.argv.slice(2)
  if (input === '--mcp' && output) return serve(output)
  if (!input || input === '--help') return console.log(HELP)
  if (!output) throw new Error(HELP)
  console.log(await createDocument(process.cwd(), output, await readInput(input)))
}
void main().catch((error: unknown) => {
  process.stderr.write((error instanceof Error ? error.message : String(error)) + '\n')
  process.exitCode = 1
})
