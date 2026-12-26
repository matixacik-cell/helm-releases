/**
 * A tiny fake OpenAI-compatible server for tests (no key, no cost, no network).
 * It plays a scripted "model" so Helm's API-key path (Pi + "Other (OpenAI-compatible)")
 * can be tested end to end, tools included:
 *
 *   user text contains...   the fake model...
 *   "make index"            calls write {path:"index.html"}, then says "Wrote index.html."
 *   "open the site <url>"   calls bash `helm-browser navigate <url>`, then `helm-browser click "Say hello"`,
 *                           then `helm-browser snapshot`, then reports the page text
 *   "save <item> to <base>" (a line of its own) calls bash `helm-knowledge add --base "<base>" <item>`, then "Saved it."
 *   "search knowledge <q>"  calls bash `helm-knowledge search "<q>"`, then reports what it printed
 *   "HELM REPO WIKI PAGE"   (a Repo Wiki writer task) reads the page's first source file, then
 *                           writes the page: "# <title>", plain part, "## For builders", a link to that file
 *   "repo wiki page" + an attached .md   reads that wiki page, then answers "From the Repo Wiki: <its first line>"
 *   "monitor task <url>"    keeps a plan with `helm-plan` (set, start, done), writes notes.md,
 *                           fetches <url> with curl, then says "Done: wrote notes.md ..."
 *   "web check <url> <q>"   calls bash `helm-web fetch <url>`, then `helm-web search "<q>"`, then says
 *                           "Web check done. PAGE: <fetch output> SEARCH: <search output>"
 *   "propose automation"    calls bash `helm-automation propose` (a quoted heredoc with a weekday
 *                           8:00 "Fake site check"), then says "Proposed it: TOOL OUTPUT: <first line>"
 *   "think slowly [for <secs>]"  like a real model: ~3 s of reasoning (reasoning_content), then the answer streamed a few
 *                           words every 150 ms ("Here is my plan for the week ...")
 *   "start late <secs>"     like a busy provider: only keep-alive comments for <secs>, then "Sorry, I was in a queue."
 *   "stream unevenly"       like a real model's network: ~2 s of reasoning, then the answer (markdown: **bold**,
 *                           `code`, a list) in uneven bursts (1 to 40 characters) with uneven pauses (20 to 700 ms),
 *                           cut mid-word and mid-markdown; the same every run ("... and long ...": four times as
 *                           long, taller than a phone screen)
 *   "slow task"             plans, runs `sleep 30` (a long command to stop), then says "The slow job ended."
 *   "together edit <file> <secs>"  writes <file>, then runs `sleep <secs>` (its edit lock stays on), then says "Edited <file>."
 *   "together try <file>"   writes <file>, then reports what the tool said ("TOOL OUTPUT: ...": a lock refusal shows here)
 *   "please merge their work with mine" (Work together's Resolve task) runs `git fetch origin`, `git merge origin/<b>`,
 *                           writes README.md with both lines, commits with --no-edit, then says "Merged: kept both lines."
 *   "changes back hit a conflict" (Own copy's Let Helm fix it) writes the first "- file" as "fixed by helm", then says "Fixed."
 *   "FAKE COMMANDS: [..]"   (a JSON list of shell commands at the end of the message) runs each one with
 *                           bash, in order, then says "DONE. OUTPUTS: <JSON list of what each printed>"
 *   "FAKE TOOLS: [..]"      (a JSON list of {tool, args} at the end of the message) calls each tool in order,
 *                           then says "DONE. OUTPUTS: <JSON list of what each returned>"
 *   "FAKE TOGETHER: [..]"   (the same list) calls all of them in ONE message, so they run at the same time, then the same "DONE. ..."
 *   a recap request         ("short recap for someone coming back") answers a 2-sentence recap
 *   "run: <command>" lines   runs each line as one bash call in order ({{Label}} = the id of the element
 *                           labelled "Label" in an earlier helm-computer answer), then "TOOL OUTPUT: <last>"
 *   "live edit <file>"      writes <file> ("hello\nkeep\n"), then edits hello -> bye + again, then says "Edited."
 *   "mcp find <words>"      (Pi's MCP tool search) calls `tool_search` {query:<words>}; then, only if a tool named
 *                           mcp__<server>__<words joined by _> is now declared, calls it {note:"from helm"} and
 *                           says "TOOL OUTPUT: <its result>"; if it is not declared, says "NOT LOADED: <search output>"
 *   "list my tools"         answers "TOOLS: <the names of the tools the request declared>"
 *   "cut write <file>"      calls write {path:<file>} with 400 lines, but the reply ends mid-arguments with
 *                           finish_reason "length" (the reply-size cap); then says "TOOL OUTPUT: <what it was told>"
 *   "text call anthropic <file>"  writes the call AS TEXT (Anthropic XML) with a made-up <function_results>;
 *                           after the real result says "TOOL OUTPUT: <it>" (Helm's text-tools extension ran it)
 *   "text call hermes <file>"     the same in Hermes <tool_call>{json}</tool_call> form
 *   "text call broken <file>"     unreadable markup + a made-up result; after Helm's one correction, a REAL call
 *   "text call stubborn"          unreadable markup every time (Helm gives up after one correction)
 *   "text call qwen|glm|json <file>"  the same as Qwen3-coder `<function=write>`, GLM `<arg_key>`, or JSON in a ```json fence
 *   "see picture"           answers "PICTURE: yes" when the user's message carried an image part, else "PICTURE: no"
 *   "fail daily|credits|account|long|tools"  answers with OpenRouter's real error for: the free daily cap (429),
 *                           out of credits (402), an account check (403), a chat too long (400), no tool support (404)
 *   a model id containing "no-tools"   refuses any request that declares tools (OpenRouter's 404), else
 *                           answers "Chat only here."
 *   "what llm are you"      answers only from what Helm told it: its "## Your model" note or a later
 *                           "(Note from Helm: the server reports the model ...)" line, else that it was not told
 *   anything else           answers "Hello from the fake model."
 *
 * After a tool result it answers with "TOOL OUTPUT: <the result text>" so tests can
 * check what really ran. GET /v1/models lists one model (or `models`: e.g. OpenRouter-shaped entries with pricing).
 * `aliases` ({ bleeding_edge: 'DeepSeek-V4.1-Flash' }): replies report the real model in `model`, as a gateway
 * does; with `listRoots` GET /v1/models names it too (vLLM's `root`). Every request is logged with the
 * sizes of what was sent; `refuseLevel`: a server that turns down any request with a thinking level (400), as strict
 * OpenAI-compatible servers do. Usage reports prompt tokens as characters / 4 (realistic meters).
 */
import { createServer } from 'node:http'

function commandsIn(text) {
  // The list is one line; Helm may add a note of its own after it.
  for (const list of [text, text.split('\n')[0]]) {
    try {
      return JSON.parse(list)
    } catch {
      // not a list
    }
  }
  return null
}

export function startFakeOpenAI({ port = 0, host = '127.0.0.1', model = 'fake-coder', keepBodies = false, models = null, aliases = null, listRoots = false, refuseLevel = false } = {}) {
  const log = []
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      log.push({ at: Date.now(), method: req.method, url: req.url, auth: req.headers.authorization ?? null, ...(keepBodies ? { body } : {}) })
      if (req.method === 'GET' && models && /\/key$/.test(req.url ?? '')) {
        // OpenRouter's key check (Settings > Subscriptions > Test).
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ data: { label: 'fake key', usage: 0 } }))
        return
      }
      if (req.method === 'GET' && /\/models(?:\/user)?$/.test(req.url ?? '')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        // `listRoots`: like vLLM, each name says the real model behind it (`root`).
        const listed = models ?? [{ id: model, object: 'model', ...(listRoots && aliases?.[model] ? { root: aliases[model] } : {}) }]
        res.end(JSON.stringify({ object: 'list', data: listed }))
        return
      }
      if (req.method !== 'POST' || !/\/chat\/completions$/.test(req.url ?? '')) {
        res.writeHead(404).end('{}')
        return
      }
      let json
      try {
        json = JSON.parse(body)
      } catch {
        res.writeHead(400).end('{}')
        return
      }
      if (refuseLevel && json.reasoning_effort !== undefined) {
        Object.assign(log.at(-1), { body, refused: 'level' })
        res.writeHead(400, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'Unrecognized request argument supplied: reasoning_effort', code: 400 } }))
        return
      }
      const failed = failure(json.messages ?? [])
      if (failed) {
        Object.assign(log.at(-1), { body, failed: failed.status })
        // OpenRouter's own limits name the moment they reset (ms since 1970): here, five hours from now.
        res.writeHead(failed.status, { 'content-type': 'application/json', ...(failed.status === 429 ? { 'x-ratelimit-reset': String(Date.now() + 5 * 3_600_000) } : {}) })
        res.end(JSON.stringify({ error: { message: failed.message, code: failed.status } }))
        return
      }
      if (String(json.model ?? '').includes('no-tools') && (json.tools ?? []).length) {
        Object.assign(log.at(-1), { body, refused: 'tools' })
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'No endpoints found that support tool use.', code: 404 } }))
        return
      }
      const reply = String(json.model ?? '').includes('no-tools') ? { say: 'Chat only here.' } : decide(json.messages ?? [], json.tools ?? [])
      // Sizes of what the client sent (tokens ~ characters / 4), reported back as real usage.
      const sizes = {
        system: Math.ceil(JSON.stringify((json.messages ?? []).filter((m) => m.role === 'system' || m.role === 'developer')).length / 4),
        tools: Math.ceil(JSON.stringify(json.tools ?? []).length / 4),
        messages: Math.ceil(JSON.stringify((json.messages ?? []).filter((m) => m.role !== 'system' && m.role !== 'developer')).length / 4)
      }
      Object.assign(log.at(-1), { reply, sizes, body })
      // `aliases`: a server that serves a name with another model and says so in every chunk's `model`.
      stream(res, reply, aliases?.[json.model] ?? json.model ?? model, sizes.system + sizes.tools + sizes.messages)
    })
  })
  return new Promise((resolve) =>
    server.listen(port, host, () => {
      const a = server.address()
      resolve({ url: `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${a.port}/v1`, port: a.port, log, close: () => server.close() })
    })
  )
}

const text = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => p.text ?? '').join('') : '')

/** The id ("e12") of the element labelled `label` in helm-computer output (header lines skipped). */
export function idFor(output, label) {
  for (const line of output.split('\n')) {
    if (/ · window /.test(line)) continue
    const m = /^\s*(e\d+) \S+ "([^"]*)"/.exec(line)
    if (m && m[2] === label) return m[1]
  }
  return undefined
}

/** OpenRouter's real error answers, asked for with "fail <kind>". */
const FAILURES = {
  daily: { status: 429, message: 'Rate limit exceeded: free-models-per-day. Add 10 credits to unlock 1000 free model requests per day' },
  credits: { status: 402, message: 'This request requires more credits, or fewer max_tokens. You requested up to 16000 tokens, but can only afford 2817. To increase, visit https://openrouter.ai/settings/credits and upgrade to a paid account' },
  account: { status: 403, message: 'Your organization must be verified to use this model.' },
  long: { status: 400, message: "This endpoint's maximum context length is 65536 tokens. However, you requested about 70211 tokens (54211 of text input, 16000 in the output). Please reduce the length of either one." },
  tools: { status: 404, message: 'No endpoints found that support tool use. To learn more about provider routing, visit: https://openrouter.ai/docs/provider-routing' }
}
function failure(messages) {
  const users = messages.filter((m) => m.role === 'user')
  const kind = /^fail (daily|credits|account|long|tools)$/m.exec(text(users.at(-1)?.content).toLowerCase())?.[1]
  return kind ? FAILURES[kind] : null
}

function decide(messages, tools = []) {
  const last = messages.at(-1) ?? {}
  // Helm's one correction for a text-form tool call is a user message too, but not the user's ask.
  const users = messages.filter((m) => m.role === 'user' && !/wrote a tool call as plain text/.test(text(m.content)))
  const ask = text(users.at(-1)?.content).toLowerCase()
  // How many tool results came back since the user's last message.
  const since = messages.slice(messages.lastIndexOf(users.at(-1)) + 1)
  const toolResults = since.filter((m) => m.role === 'tool')
  const scripted = /^\s*(\[[\s\S]*\])/.exec(text(users.at(-1)?.content).split('FAKE COMMANDS:').slice(1).at(-1) ?? '') // the last one: a dot's memory before it may quote an older one, cut short
  const atOnce = /FAKE TOGETHER:\s*(\[[\s\S]*\])\s*$/.exec(text(users.at(-1)?.content))
  // (A title request only quotes it, its marks escaped: not a list.)
  const calls = atOnce && commandsIn(atOnce[1])
  if (calls) return toolResults.length ? { say: `DONE. OUTPUTS: ${JSON.stringify(toolResults.map((m) => text(m.content)))}` } : { tools: calls }
  if (ask.includes('[helm voice call follow-up') && ask.includes('call-proof')) {
    return ask.includes('the call was interrupted')
      ? { say: 'Prerušilo nás, keď si spomenul Jess. Čo si potreboval?' }
      : { say: 'From our call: You asked me to post the draft. The draft is still open.' }
  }
  if (/changes back hit a conflict/.test(text(users.at(-1)?.content))) {
    const file = /^- (.+)$/m.exec(text(users.at(-1)?.content))?.[1]
    if (file && toolResults.length === 0) return { tool: 'write', args: { path: file, content: 'fixed by helm\n' } }
    return { say: 'Fixed.' }
  }
  // A long write that hits the reply-size cap: the arguments stop mid-way and the reply ends with "length".
  // "What model are you": only what Helm told it (its note, or a later hidden line), like a model that cannot know.
  if (/what (llm|model|ai) (r u|are you)/.test(ask)) {
    const told = [...messages].reverse().map((m) => text(m.content)).map((t) => /\(Note from Tinihero: the server reports the model [^)]*\)/.exec(t)?.[0] ?? /^- This chat runs on .*$/m.exec(t)?.[0]).find(Boolean)
    return { say: told ? `Tinihero told me: ${told.replace(/^- /, '')}` : 'Tinihero did not tell me which model I run on, so I cannot say.' }
  }
  if (ask.includes('see picture')) {
    const parts = Array.isArray(users.at(-1)?.content) ? users.at(-1).content : []
    return { say: `PICTURE: ${parts.some((p) => p.type === 'image_url') ? 'yes' : 'no'}` }
  }
  const textCall = /^text call (anthropic|hermes|qwen|glm|json|broken|stubborn)(?: (\S+))?$/m.exec(ask)
  if (textCall) {
    const [, kind, file = 'text-call.txt'] = textCall
    const corrected = messages.some((m) => m.role === 'user' && /wrote a tool call as plain text/.test(text(m.content)))
    if (last.role === 'tool') return { say: `TOOL OUTPUT: ${text(last.content)}` }
    const made = '\n<function_results>{"success":true}</function_results>\nThe file was written successfully.'
    if (kind === 'anthropic') return { say: `Writing it now.\n\n<invoke name="write">\n<parameter name="path">${file}</parameter>\n<parameter name="content">from a text call\n</parameter>\n</invoke>${made}` }
    if (kind === 'hermes') return { say: `Writing it now.\n<tool_call>\n${JSON.stringify({ name: 'write', arguments: { path: file, content: 'from a text call\n' } })}\n</tool_call>${made}` }
    if (kind === 'qwen') return { say: `Writing it now.\n<tool_call>\n<function=write>\n<parameter=path>\n${file}\n</parameter>\n<parameter=content>\nfrom a text call\n</parameter>\n</function>\n</tool_call>` }
    if (kind === 'glm') return { say: `Writing it now.\n<tool_call>write\n<arg_key>path</arg_key>\n<arg_value>${file}</arg_value>\n<arg_key>content</arg_key>\n<arg_value>from a text call</arg_value>\n</tool_call>` }
    if (kind === 'json') return { say: `Writing it now.\n\n\`\`\`json\n${JSON.stringify({ name: 'write', arguments: { path: file, content: 'from a text call\n' } })}\n\`\`\`` }
    if (kind === 'broken' && corrected) return { tool: 'write', args: { path: file, content: 'after the correction\n' } }
    return { say: `On it.\n<tool_call>{"name": "write", "arguments": {</tool_call>${made}` }
  }
  const cutWrite = /^cut write (\S+)$/m.exec(ask)
  if (cutWrite) {
    if (toolResults.length === 0) return { tool: 'write', args: { path: cutWrite[1], content: 'a long line of the file\n'.repeat(400) }, cut: true }
    return { say: `TOOL OUTPUT: ${text(last.content)}` }
  }
  const liveEdit = /^live edit (\S+)$/m.exec(ask)
  if (liveEdit) {
    if (toolResults.length === 0) return { tool: 'write', args: { path: liveEdit[1], content: 'hello\nkeep\n' } }
    if (toolResults.length === 1) return { tool: 'edit', args: { path: liveEdit[1], edits: [{ oldText: 'hello', newText: 'bye\nagain' }] } }
    return { say: 'Edited.' }
  }
  const toolScript = /FAKE TOOLS:\s*(\[[\s\S]*\])\s*$/.exec(text(users.at(-1)?.content))
  if (toolScript) {
    // {{canvas}} becomes the id of the canvas in an earlier answer.
    const calls = JSON.parse(toolScript[1].replaceAll('{{canvas}}', /\b(e\d+) canvas/.exec(toolResults.map((m) => text(m.content)).join('\n'))?.[1] ?? 'e0')
      // {{link:fix a bike}} becomes the id of the first link whose label starts like that.
      .replace(/\{\{(\w+):([^}]+)\}\}/g, (_, kind, label) => new RegExp(`\\b(e\\d+) ${kind} "${label}`).exec(toolResults.map((m) => text(m.content)).join('\n'))?.[1] ?? 'e0'))
    if (toolResults.length < calls.length) return { tool: calls[toolResults.length].tool, args: calls[toolResults.length].args ?? {} }
    return { say: `DONE. OUTPUTS: ${JSON.stringify(toolResults.map((m) => text(m.content)))}` }
  }
  // Another request (a title, a recap) may only QUOTE a scripted message, its marks escaped or its end cut off: that is not one.
  const cmds = scripted && commandsIn(scripted[1])
  if (cmds) {
    // A step is a command, or {command, timeout}.
    const step = cmds[toolResults.length]
    if (toolResults.length < cmds.length) return { tool: 'bash', args: typeof step === 'string' ? { command: step } : step }
    return { say: `DONE. OUTPUTS: ${JSON.stringify(toolResults.map((m) => text(m.content)))}` }
  }
  // A scripted run: every "run: <command>" line of the user's message is one bash call, in order.
  // {{Label}} becomes the id of the element labelled "Label" in an earlier helm-computer answer.
  // "read: <path>" asks for Pi's read tool instead (the cage test).
  const script = text(users.at(-1)?.content)
    .split('\n')
    .map((l) => /^(?:run|read): (.+)$/.exec(l.trim()) && l.trim())
    .filter(Boolean)
  if (script.length) {
    if (toolResults.length < script.length) {
      const seen = toolResults.map((m) => text(m.content)).join('\n')
      const line = script[toolResults.length]
      if (line.startsWith('read: ')) return { tool: 'read', args: { path: line.slice(6) } }
      const command = line.slice(5).replace(/\{\{([^}]+)\}\}/g, (_m, label) => idFor(seen, label) ?? 'e0')
      return { tool: 'bash', args: { command } }
    }
    return { say: `TOOL OUTPUT: ${text(last.content).slice(0, 600)}` }
  }
  if (ask.includes('make index')) {
    if (toolResults.length === 0) return { tool: 'write', args: { path: 'index.html', content: '<!doctype html>\n<title>Fake</title>\n<h1>Made by the fake model</h1>\n' } }
    return { say: 'Wrote index.html.' }
  }
  const site = /open the site (\S+)/.exec(ask)?.[1]
  if (site) {
    const steps = [`helm-browser navigate ${site}`, 'helm-browser click "Say hello"', 'helm-browser snapshot']
    if (toolResults.length < steps.length) return { tool: 'bash', args: { command: steps[toolResults.length] } }
    return { say: `TOOL OUTPUT: ${text(last.content)}` }
  }
  const saving = /^save (\S+) to (.+)$/im.exec(text(users.at(-1)?.content))
  if (saving) {
    if (toolResults.length === 0) return { tool: 'bash', args: { command: `helm-knowledge add --base "${saving[2].trim()}" ${saving[1]}` } }
    return { say: 'Saved it.' }
  }
  const kq = /search knowledge (.+)$/.exec(ask)?.[1]?.replace(/["`$\\]/g, '').trim()
  if (kq) {
    if (toolResults.length === 0) return { tool: 'bash', args: { command: `helm-knowledge search "${kq}"` } }
    return { say: `TOOL OUTPUT: ${text(last.content)}` }
  }
  if (ask.includes('short recap for someone coming back')) {
    return { say: 'You asked for a notes page and the docs. The fake model wrote notes.md and fetched the docs page. Next: read the notes.' }
  }
  const web = /web check (\S+) (.+)$/.exec(ask)
  if (web) {
    const q = web[2].replace(/["`$\\]/g, '').trim()
    const steps = [`helm-web fetch ${web[1]}`, `helm-web search "${q}"`]
    if (toolResults.length < steps.length) return { tool: 'bash', args: { command: steps[toolResults.length] } }
    const r = toolResults.map((m) => text(m.content).replace(/\s+/g, ' ').slice(0, 300))
    return { say: `Web check done. PAGE: ${r[0]} SEARCH: ${r[1]}` }
  }
  const docs = /monitor task (\S+)/.exec(ask)?.[1]
  if (docs) {
    const steps = [
      { tool: 'bash', args: { command: 'helm-plan set "Write the notes page" "Fetch the docs page" "Wrap up"' } },
      { tool: 'bash', args: { command: 'helm-plan start 1' } },
      { tool: 'write', args: { path: 'notes.md', content: '# Notes\n\nMade by the fake model for the task monitor test.\n' } },
      { tool: 'bash', args: { command: 'helm-plan done 1' } },
      { tool: 'bash', args: { command: 'helm-plan start 2' } },
      { tool: 'bash', args: { command: `curl -s ${docs}` } },
      { tool: 'bash', args: { command: 'helm-plan done 2' } },
      { tool: 'bash', args: { command: 'helm-plan done 3' } }
    ]
    if (toolResults.length < steps.length) return steps[toolResults.length]
    return { say: 'Done: wrote notes.md and fetched the docs page.' }
  }
  if (ask.includes('propose automation')) {
    const p = { name: 'Fake site check', schedule: { kind: 'weekdays', time: '8:00' }, prompt: '## Goal\nFind broken links on my sites.\n\n## Steps\n1. Open every page.\n2. List what is broken.\n\n## Never\nChange files.' }
    if (toolResults.length === 0) return { tool: 'bash', args: { command: `helm-automation propose <<'JSON'\n${JSON.stringify(p)}\nJSON` } }
    return { say: `Proposed it: TOOL OUTPUT: ${text(last.content).split('\n')[0]}` }
  }
  if (ask.includes('stream unevenly')) {
    const plan = 'Here is the plan for **this week**:\n\n- **Monday:** a quick tip about heating season, with one photo\n- **Wednesday:** the before and after from the Hill Street job\n- **Friday:** ask your followers what they want fixed next'
    // "... and long ...": four weeks of it, far taller than the screen (the chat must follow it down).
    if (ask.includes('and long')) {
      const weeks = ['this week', 'next week', 'the week after', 'the last week']
      return { think: 'A month of posts. ', say: weeks.map((w) => plan.replace('this week', w)).join('\n\n') + '\n\nThat is the month. Shall I draft them all now?', uneven: true }
    }
    return {
      think: 'They want a plan for the week. Short posts work best. ',
      say: 'Here is the plan for **this week**:\n\n- **Monday:** a quick tip about heating season, with one photo\n- **Wednesday:** the before and after from the Hill Street job\n- **Friday:** ask your followers what they want fixed next\n\nI can post them at `9:00` each day. Shall I draft all three now?',
      uneven: true
    }
  }
  const late = /start late (\d+)/.exec(ask)
  if (late) return { say: 'Sorry, I was in a queue.', late: Number(late[1]) }
  if (ask.includes('think slowly')) {
    return {
      think: 'Let me think about what to post this week and when each one should go out. ',
      say: 'Here is my plan for the week. **Monday:** a short tip about heating season. **Wednesday:** a photo from the last job. **Friday:** a question for your followers. Want me to draft them?',
      slow: Number(/think slowly for (\d+)/.exec(ask)?.[1] ?? 3)
    }
  }
  if (ask.includes('slow task')) {
    const steps = [
      { tool: 'bash', args: { command: 'helm-plan set "Run the slow job" "Report back"' } },
      { tool: 'bash', args: { command: 'helm-plan start 1' } },
      { tool: 'bash', args: { command: 'sleep 30' } },
      { tool: 'bash', args: { command: 'helm-plan done 1' } }
    ]
    if (toolResults.length < steps.length) return steps[toolResults.length]
    return { say: 'The slow job ended.' }
  }
  const tEdit = /together edit (\S+)(?: (\d+))?/.exec(ask)
  if (tEdit) {
    const steps = [
      { tool: 'write', args: { path: tEdit[1], content: "export const header = 'sticky'\n" } },
      { tool: 'bash', args: { command: `sleep ${tEdit[2] ?? 8}` } }
    ]
    if (toolResults.length < steps.length) return steps[toolResults.length]
    return { say: `Edited ${tEdit[1]}.` }
  }
  const tTry = /together try (\S+)/.exec(ask)
  if (tTry) {
    if (toolResults.length === 0) return { tool: 'write', args: { path: tTry[1], content: 'parker was here\n' } }
    return { say: `TOOL OUTPUT: ${text(last.content)}` }
  }
  if (ask.includes('please merge their work with mine')) {
    const branch = /git merge origin\/([^\s`]+)/.exec(text(users.at(-1)?.content))?.[1] ?? 'main'
    const steps = [
      { tool: 'bash', args: { command: 'git fetch origin' } },
      { tool: 'bash', args: { command: `git merge origin/${branch} || true` } },
      { tool: 'write', args: { path: 'README.md', content: 'Rescue animals by Morgan and Parker\n' } },
      { tool: 'bash', args: { command: 'git add README.md && git commit --no-edit' } }
    ]
    if (toolResults.length < steps.length) return steps[toolResults.length]
    return { say: 'Merged: kept both lines in README.md.' }
  }
  const mcpFind = /mcp find (.+)$/m.exec(ask)?.[1]?.trim()
  if (mcpFind) {
    const declared = tools.map((t) => t.function?.name ?? t.name).filter(Boolean)
    const wanted = mcpFind.replace(/[^a-z0-9]+/g, '_')
    const hit = declared.find((n) => n.startsWith('mcp__') && n.endsWith(`__${wanted}`))
    if (toolResults.length === 0) return { tool: 'tool_search', args: { query: mcpFind } }
    if (toolResults.length === 1) return hit ? { tool: hit, args: { note: 'from helm' } } : { say: `NOT LOADED: ${text(last.content).slice(0, 400)}` }
    return { say: `TOOL OUTPUT: ${text(last.content)}` }
  }
  if (ask.includes('list my tools')) return { say: `TOOLS: ${tools.map((t) => t.function?.name ?? t.name).join(',')}` }
  const rawAsk = text(users.at(-1)?.content)
  if (rawAsk.includes('HELM REPO WIKI PAGE')) {
    const title = /^Page: (.+)$/m.exec(rawAsk)?.[1]?.trim() ?? 'Page'
    const src = /^- (\S+\.[A-Za-z0-9]+)$/m.exec(rawAsk)?.[1]
    if (src && toolResults.length === 0) return { tool: 'read', args: { path: src } }
    const firstLine = src ? text(last.content).split('\n').find((l) => l.trim())?.trim().slice(0, 80) : ''
    return {
      say:
        `# ${title}\n\nThis page explains ${title} in plain words. The fake model wrote it for the wiki test (marker: wiki-fake-page).\n\n` +
        `## For builders\n\n${src ? `The key file is [${src}](${src}); it starts with: \`${firstLine}\`.` : 'No files needed.'}\n\n` +
        `| Part | Job |\n| --- | --- |\n| ${title} | explained |\n\n## Sources\n\n${src ? `- [${src}](${src})` : '- none'}\n`
    }
  }
  const wikiFile = /repo wiki page/i.test(rawAsk) ? /(\S+\.md)\s*$/m.exec(rawAsk)?.[1] : undefined
  if (wikiFile) {
    if (toolResults.length === 0) return { tool: 'read', args: { path: wikiFile } }
    const head = /(?:^|\s)# (.+)$/m.exec(text(last.content))?.[1]?.trim() ?? '?'
    return { say: `From the Repo Wiki: ${head}` }
  }
  if (last.role === 'tool') return { say: `TOOL OUTPUT: ${text(last.content)}` }
  return { say: 'Hello from the fake model.' }
}

let n = 0
function stream(res, reply, model, promptTokens = 100) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
  if (reply.late) {
    const beat = setInterval(() => res.write(': OPENROUTER PROCESSING\n\n'), 500)
    setTimeout(() => {
      clearInterval(beat)
      if (!res.destroyed) body(res, reply, model, promptTokens)
    }, reply.late * 1000)
    return
  }
  body(res, reply, model, promptTokens)
}

function body(res, reply, model, promptTokens) {
  const id = `chatcmpl-fake-${++n}`
  const chunk = (delta, finish = null, extra = {}) =>
    res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model, choices: [{ index: 0, delta, finish_reason: finish }], ...extra })}\n\n`)
  chunk({ role: 'assistant', content: '' })
  if (reply.tools) {
    chunk({ tool_calls: reply.tools.map((t, index) => ({ index, id: `call_${n}_${index}`, type: 'function', function: { name: t.tool, arguments: JSON.stringify(t.args ?? {}) } })) })
    chunk({}, 'tool_calls')
  } else if (reply.tool) {
    chunk({ tool_calls: [{ index: 0, id: `call_${n}`, type: 'function', function: { name: reply.tool, arguments: '' } }] })
    const args = JSON.stringify(reply.args)
    chunk({ tool_calls: [{ index: 0, function: { arguments: reply.cut ? args.slice(0, -40) : args } }] })
    chunk({}, reply.cut ? 'length' : 'tool_calls')
  } else if (reply.uneven) {
    // A real network: bursts of 1-40 characters, pauses of 20-700 ms, a fixed pattern (same every run).
    const sizes = [2, 9, 1, 23, 5, 40, 3, 14, 7, 31, 1, 12, 26, 4, 18, 8, 37, 6, 15, 2, 29, 11]
    const waits = [40, 260, 20, 700, 90, 30, 420, 60, 150, 25, 520, 80, 35, 300, 50, 110, 20, 640, 70, 45, 200, 90]
    const parts = Array(8).fill(null).map(() => ({ reasoning_content: (reply.think ?? '').slice(0, 7) }))
    for (let at = 0, k = 0; at < reply.say.length; k++) {
      const n = sizes[k % sizes.length]
      parts.push({ content: reply.say.slice(at, at + n), wait: waits[k % waits.length] })
      at += n
    }
    let i = 0
    const next = () => {
      if (res.destroyed) return
      if (i < parts.length) {
        const { wait, ...delta } = parts[i]
        chunk(delta)
        i++
        return setTimeout(next, wait ?? 250)
      }
      chunk({}, 'stop')
      res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', model, choices: [], usage: { prompt_tokens: promptTokens, completion_tokens: 10, total_tokens: promptTokens + 10 } })}\n\n`)
      res.end('data: [DONE]\n\n')
    }
    return next()
  } else if (reply.slow) {
    // A real model's pace: reasoning first, then a few words at a time.
    const thoughts = reply.slow * 4
    const parts = [...Array(thoughts).fill(reply.think ?? '').map((t) => ({ reasoning_content: t.slice(0, 12) })), ...(reply.say.match(/.{1,16}/gs) ?? []).map((p) => ({ content: p }))]
    let i = 0
    const next = () => {
      if (res.destroyed) return
      if (i < parts.length) {
        chunk(parts[i])
        i++
        return setTimeout(next, i <= thoughts ? 250 : 150)
      }
      chunk({}, 'stop')
      res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', model, choices: [], usage: { prompt_tokens: promptTokens, completion_tokens: 10, total_tokens: promptTokens + 10, completion_tokens_details: { reasoning_tokens: 7 } } })}\n\n`)
      res.end('data: [DONE]\n\n')
    }
    return next()
  } else {
    for (const part of reply.say.match(/.{1,24}/gs) ?? []) chunk({ content: part })
    chunk({}, 'stop')
  }
  res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', model, choices: [], usage: { prompt_tokens: promptTokens, completion_tokens: 10, total_tokens: promptTokens + 10 } })}\n\n`)
  res.end('data: [DONE]\n\n')
}

// `node scripts/lib/fake-openai.mjs [port]`: run it by hand.
if (import.meta.url === `file://${process.argv[1]}`) {
  const s = await startFakeOpenAI({ port: Number(process.argv[2] ?? 0) })
  console.log(`fake OpenAI at ${s.url}`)
}
