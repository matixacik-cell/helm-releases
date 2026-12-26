/**
 * A local stand-in for Anthropic's Messages API, so the REAL Claude CLI can run end to end with no login, no model and no
 * usage (ANTHROPIC_BASE_URL=<url>, a made-up key, under a temp HOME). Answers "Hello from the fake API." and, when asked
 * for a summary, a short one. A line "usage <n>" in the newest message adds n to the tokens it reports. A line
 * "read-file <path>" asks for the Read tool; "call-tool <name> <json>" asks for any tool (when it is deferred behind ToolSearch it first asks ToolSearch for
 * "select:<name>", like a real model; each request's tool names are in `toolNames`); the next reply says "TOOL OUTPUT: <what came back>". A line "live-edit <path>"
 * asks for Write ("hello\nkeep\n"), then Edit (hello -> bye + again), then says "Edited.".
 */
import { createServer } from 'node:http'

const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => b.text ?? '').join('\n') : '')
const toolResult = (m) => (Array.isArray(m?.content) ? m.content.find((b) => b.type === 'tool_result') : undefined)

/** `keepBodies`: every request's whole JSON body is kept on its record (`body`), e.g. to measure the prompt and tool definitions. */
export async function startFakeAnthropic({ keepBodies = false } = {}) {
  const requests = []
  /** What a summary request gets: ok, a refusal (400), nothing usable (empty), a dead connection (down), or ok after `delayMs`. */
  const api = { url: '', requests, summary: 'ok', delayMs: 0, close: () => undefined }
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (d) => (raw += d))
    req.on('end', () => {
      const json = (code, o) => {
        res.writeHead(code, { 'content-type': 'application/json' })
        res.end(JSON.stringify(o))
      }
      if (!req.url.startsWith('/v1/messages')) return json(404, { type: 'error', error: { type: 'not_found_error', message: 'fake' } })
      let b
      try {
        b = JSON.parse(raw)
      } catch {
        return json(400, { type: 'error', error: { type: 'invalid_request_error', message: 'bad json' } })
      }
      const size = Math.ceil(JSON.stringify([b.system, b.messages]).length / 4)
      // "usage <n>" counts only while that message is still part of what the CLI sends.
      const extra = Math.max(0, ...(b.messages ?? []).flatMap((m) => [...textOf(m.content).matchAll(/^usage (\d+)$/gm)].map((x) => Number(x[1]))))
      if (req.url.includes('count_tokens')) return json(200, { input_tokens: size + extra })
      const last = textOf(b.messages?.at(-1)?.content)
      const summary = /summary/i.test(last) && /conversation/i.test(last)
      // The CLI may add its own "system" message after the user's, so look at the last user message.
      const lastUser = (b.messages ?? []).filter((m) => m.role === 'user').at(-1)
      const result = toolResult(lastUser)
      const readPath = result ? undefined : /^read-file (.+)$/m.exec(textOf(lastUser?.content))?.[1]
      const toolNames = (b.tools ?? []).map((t) => t.name)
      // "call-tool <name> <json>": anywhere in the conversation's user text, until that tool has answered.
      const wanted = (b.messages ?? []).filter((m) => m.role === 'user').map((m) => /^call-tool (\S+) (.+)$/m.exec(textOf(m.content))).filter(Boolean).at(-1)
      const prevAssistant = (b.messages ?? []).filter((m) => m.role === 'assistant').at(-1)
      const prevTool = Array.isArray(prevAssistant?.content) ? prevAssistant.content.find((x) => x.type === 'tool_use')?.name : undefined
      let use = readPath ? { name: 'Read', input: { file_path: readPath } } : null
      if (!use && wanted && prevTool !== wanted[1]) {
        const [, name, json] = wanted
        if (toolNames.includes(name) || prevTool === 'ToolSearch') use = { name, input: JSON.parse(json) }
        else if (toolNames.includes('ToolSearch') && !result) use = { name: 'ToolSearch', input: { query: `select:${name}`, max_results: 5 } }
      }
      const editPath = (b.messages ?? []).map((m) => (m.role === 'user' ? /^live-edit (.+)$/m.exec(textOf(m.content))?.[1] : undefined)).filter(Boolean).at(-1)
      const toolsDone = (b.messages ?? []).filter((m) => m.role === 'user' && toolResult(m)).length
      if (!use && editPath && toolsDone === 0) use = { name: 'Write', input: { file_path: editPath, content: 'hello\nkeep\n' } }
      else if (!use && editPath && toolsDone === 1) use = { name: 'Edit', input: { file_path: editPath, old_string: 'hello', new_string: 'bye\nagain' } }
      requests.push({ thinking: b.thinking, system: textOf(b.system), result: result ? textOf(result.content) || String(result.content ?? '') : undefined, summary, last: last.slice(0, 200), messages: b.messages?.length ?? 0, model: b.model, tools: b.tools?.length ?? 0, toolNames, toolDefs: (b.tools ?? []).filter((t) => /knowledge/.test(t.name)), stream: !!b.stream, size, extra, shape: (b.messages ?? []).map((m) => `${m.role}:${textOf(m.content).replace(/\s+/g, ' ').slice(0, 70)}`), ...(keepBodies ? { body: b } : {}) })
      if (summary && api.summary === 'down') return void req.socket.destroy()
      if (summary && api.summary === 'refuse') return json(400, { type: 'error', error: { type: 'invalid_request_error', message: 'prompt is too long: 1200000 tokens > 1000000 maximum' } })
      const reply = () => {
      const text = summary && api.summary === 'empty' ? '' : summary ? '<summary>The user said hello a few times. Nothing else happened.</summary>' : editPath && !use ? 'Edited.' : result ? `TOOL OUTPUT: ${(textOf(result.content) || String(result.content ?? '')).slice(0, 400)}` : 'Hello from the fake API.'
      const usage = { input_tokens: summary ? size : size + extra, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
      const id = `msg_fake_${requests.length}`
      if (!b.stream) return void json(200, { id, type: 'message', role: 'assistant', model: b.model, content: [{ type: 'text', text }], stop_reason: 'end_turn', stop_sequence: null, usage: { ...usage, output_tokens: 12 } })
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
      ev('message_start', { message: { id, type: 'message', role: 'assistant', model: b.model, content: [], stop_reason: null, stop_sequence: null, usage: { ...usage, output_tokens: 1 } } })
      if (use) {
        ev('content_block_start', { index: 0, content_block: { type: 'tool_use', id: `toolu_fake_${requests.length}`, name: use.name, input: {} } })
        ev('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(use.input) } })
      } else {
        ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
        ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text } })
      }
      ev('content_block_stop', { index: 0 })
      ev('message_delta', { delta: { stop_reason: use ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { ...usage, output_tokens: 12 } })
      ev('message_stop', {})
      res.end()
      }
      if (summary && api.delayMs) setTimeout(reply, api.delayMs)
      else reply()
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  api.url = `http://127.0.0.1:${server.address().port}`
  api.close = () => server.close()
  return api
}
