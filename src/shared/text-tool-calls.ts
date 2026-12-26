/**
 * Tool calls a model WROTE AS TEXT instead of making them for real.
 * Pure, used in two places:
 *  - Pi's `helm-text-tools.js` extension (`engines/pi/text-tools.ts`, embedded with `.toString()`,
 *    so each function here must stay self-contained: no imports, no outside names) turns a
 *    well-formed one into a real tool call, or asks the model once to call the tool for real;
 *  - the Pi event mapper (`engines/pi/mapper.ts`) never streams the markup to the screen.
 *
 * Formats: Anthropic XML (`<function_calls>`, `<invoke name=..><parameter name=..>`), Hermes/Qwen
 * (`<tool_call>{json}</tool_call>`), Qwen3-coder (`<function=name><parameter=key>value</parameter></function>`,
 * with or without `<tool_call>` around it), GLM (`<tool_call>name<arg_key>k</arg_key><arg_value>v</arg_value>`),
 * Mistral (`[TOOL_CALLS][{...}]` and `[TOOL_CALLS]name[ARGS]{...}`), Llama's `<|python_tag|>{json}`, and,
 * only when the caller names the declared tools, JSON (`{"name": .., "arguments"|"parameters": {..}}`) in
 * a ```json fence or bare at the end of the reply, for a tool that really exists.
 * Invented results (`<function_results>`, `<tool_response>`, `[TOOL_RESULTS]`) are never a result:
 * the text from there on is dropped.
 */

export interface TextToolCall {
  name: string
  args: Record<string, unknown>
}

export interface TextToolCallScan {
  /** Markup was found (outside code blocks). */
  found: boolean
  /** The text with the markup and everything after it removed (what the reader may see). */
  clean: string
  /** Well-formed calls, in order, from before any invented result. */
  calls: TextToolCall[]
  /** Some call markup could not be read (no name, broken JSON). */
  malformed: boolean
  /** The model wrote a tool result itself. */
  invented: boolean
}

/**
 * Read `text` for tool calls written as text. `tools`: the names of the tools declared to the model;
 * only with them is plain JSON read as a call (and only for one of those names). Self-contained
 * (embedded in a Pi extension).
 */
export function scanTextToolCalls(text: string, tools?: readonly string[]): TextToolCallScan {
  const START = /<(?:antml:)?function_calls>|<(?:antml:)?invoke\s+name\s*=|<tool_call>|<function=[\w.-]+>|<\|python_tag\|>|\[TOOL_CALLS\]|<(?:antml:)?function_results>|<tool_response>|\[TOOL_RESULTS\]/g
  const RESULT = /<(?:antml:)?function_results>|<tool_response>|\[TOOL_RESULTS\]/g
  const outsideCode = (s: string, i: number): boolean => {
    if (i > 0 && s[i - 1] === '`') return false
    const fences = s.slice(0, i).split('```').length - 1
    return fences % 2 === 0
  }
  const firstOutside = (re: RegExp, s: string, from: number): number => {
    re.lastIndex = from
    for (let m = re.exec(s); m; m = re.exec(s)) if (outsideCode(s, m.index)) return m.index
    return -1
  }
  const calls: TextToolCall[] = []
  let malformed = false
  // A JSON call ({"name", "arguments"|"parameters"}, one or a list) for a tool that exists; else null.
  const jsonCalls = (raw: string): TextToolCall[] | null => {
    if (!tools || !tools.length) return null
    let j: unknown
    try {
      j = JSON.parse(raw.trim())
    } catch {
      return null
    }
    const list = Array.isArray(j) ? j : [j]
    const out: TextToolCall[] = []
    for (const c of list) {
      const o = c && typeof c === 'object' && !Array.isArray(c) ? (c as Record<string, unknown>) : undefined
      const fn = o && o.function && typeof o.function === 'object' ? (o.function as Record<string, unknown>) : o
      const name = fn && typeof fn.name === 'string' ? fn.name.trim() : ''
      if (!fn || !tools.includes(name)) return null
      const keys = Object.keys(fn).filter((k) => k !== 'name' && k !== 'type' && k !== 'id')
      let args: unknown = fn.arguments !== undefined ? fn.arguments : fn.parameters
      if (keys.some((k) => k !== 'arguments' && k !== 'parameters')) return null
      if (typeof args === 'string') {
        try {
          args = JSON.parse(args)
        } catch {
          return null
        }
      }
      if (args === undefined || args === null) args = {}
      if (typeof args !== 'object' || Array.isArray(args)) return null
      out.push({ name, args: args as Record<string, unknown> })
    }
    return out.length ? out : null
  }
  const start = firstOutside(START, text, 0)
  if (start < 0) {
    // JSON as the last thing in the reply: in a ```json fence, or bare (a line that starts with { or [).
    const none: TextToolCallScan = { found: false, clean: text, calls: [], malformed: false, invented: false }
    if (!tools || !tools.length) return none
    const body = text.replace(/\s+$/, '')
    if (body.endsWith('```')) {
      // The last fence: its opening is the one before the closing ``` (the reply's other code stays code).
      const open = body.lastIndexOf('```', body.length - 4)
      const head = open >= 0 ? /^```[ \t]*(?:json|tool_call|tool_code)?[ \t]*\n/.exec(body.slice(open)) : null
      const atLine = open === 0 || (open > 0 && /\n[ \t]*$/.test(body.slice(0, open)))
      if (!head || !atLine || (body.slice(0, open).split('```').length - 1) % 2 !== 0) return none
      const got = jsonCalls(body.slice(open + head[0].length, body.length - 3))
      return got ? { found: true, clean: body.slice(0, open).replace(/\s+$/, ''), calls: got, malformed: false, invented: false } : none
    }
    if (!/[}\]]$/.test(body) || (body.split('```').length - 1) % 2 !== 0) return none
    const LINE = /(?:^|\n)[ \t]*(?=[{[])/g
    for (let m = LINE.exec(body); m; m = LINE.exec(body)) {
      const at = m.index + m[0].length
      const got = jsonCalls(body.slice(at))
      if (got) return { found: true, clean: body.slice(0, at).replace(/\s+$/, ''), calls: got, malformed: false, invented: false }
      if (m[0].length === 0) LINE.lastIndex++
    }
    return none
  }
  const res = firstOutside(RESULT, text, start)
  const region = text.slice(start, res < 0 ? text.length : res)
  const value = (raw: string): unknown => {
    const v = raw.replace(/^\n/, '').replace(/\n$/, '')
    const t = v.trim()
    if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) {
      try {
        return JSON.parse(t)
      } catch {
        return v
      }
    }
    return v
  }
  const fromJson = (raw: unknown): void => {
    const list = Array.isArray(raw) ? raw : [raw]
    for (const c of list) {
      const o = c && typeof c === 'object' ? (c as Record<string, unknown>) : undefined
      const fn = o && o.function && typeof o.function === 'object' ? (o.function as Record<string, unknown>) : o
      const name = fn && typeof fn.name === 'string' ? fn.name.trim() : ''
      let args: unknown = fn ? (fn.arguments !== undefined ? fn.arguments : fn.parameters) : undefined
      if (typeof args === 'string') {
        try {
          args = JSON.parse(args)
        } catch {
          args = undefined
        }
      }
      if (args === undefined || args === null) args = {}
      if (!name || typeof args !== 'object' || Array.isArray(args)) malformed = true
      else calls.push({ name, args: args as Record<string, unknown> })
    }
  }
  // Anthropic XML.
  const INVOKE = /<(?:antml:)?invoke\s+name\s*=\s*["']([^"']*)["']\s*>([\s\S]*?)(?:<\/(?:antml:)?invoke>|$)/g
  const PARAM = /<(?:antml:)?parameter\s+name\s*=\s*["']([^"']+)["']\s*>([\s\S]*?)<\/(?:antml:)?parameter>/g
  const invokes = region.match(/<(?:antml:)?invoke\s+name\s*=/g)
  let readInvokes = 0
  for (let m = INVOKE.exec(region); m; m = INVOKE.exec(region)) {
    readInvokes++
    const name = m[1]!.trim()
    const body = m[2]!
    const closed = /<\/(?:antml:)?invoke>$/.test(m[0])
    if (!name || !closed) {
      malformed = true
      continue
    }
    const args: Record<string, unknown> = {}
    for (let p = PARAM.exec(body); p; p = PARAM.exec(body)) args[p[1]!] = value(p[2]!)
    PARAM.lastIndex = 0
    calls.push({ name, args })
  }
  if (invokes && invokes.length !== readInvokes) malformed = true
  // Qwen3-coder: <function=name><parameter=key>value</parameter></function>, inside <tool_call> or not.
  const QFN = /<function=([\w.-]+)>([\s\S]*?)(?:<\/function>|$)/g
  const QPARAM = /<parameter=([\w.-]+)>([\s\S]*?)<\/parameter>/g
  for (let m = QFN.exec(region); m; m = QFN.exec(region)) {
    if (!/<\/function>$/.test(m[0])) {
      malformed = true
      continue
    }
    const args: Record<string, unknown> = {}
    for (let p = QPARAM.exec(m[2]!); p; p = QPARAM.exec(m[2]!)) args[p[1]!] = value(p[2]!)
    QPARAM.lastIndex = 0
    calls.push({ name: m[1]!, args })
  }
  // Hermes / Qwen JSON, and GLM's <tool_call>name<arg_key>k</arg_key><arg_value>v</arg_value></tool_call>.
  const HERMES = /<tool_call>([\s\S]*?)(?:<\/tool_call>|$)/g
  const GLM_ARG = /<arg_key>([\s\S]*?)<\/arg_key>\s*<arg_value>([\s\S]*?)<\/arg_value>/g
  for (let m = HERMES.exec(region); m; m = HERMES.exec(region)) {
    const body = m[1]!.trim()
    if (body.startsWith('<function=')) continue
    const glm = /^([\w.-]+)\s*(<arg_key>[\s\S]*)?$/.exec(body)
    if (glm && (glm[2] || /<\/tool_call>$/.test(m[0]))) {
      const args: Record<string, unknown> = {}
      const rest = glm[2] ?? ''
      for (let a = GLM_ARG.exec(rest); a; a = GLM_ARG.exec(rest)) args[a[1]!.trim()] = value(a[2]!)
      GLM_ARG.lastIndex = 0
      if (rest.split('<arg_key>').length - 1 !== Object.keys(args).length) malformed = true
      else calls.push({ name: glm[1]!, args })
      continue
    }
    try {
      fromJson(JSON.parse(body))
    } catch {
      malformed = true
    }
  }
  // Llama: <|python_tag|>{"name": .., "parameters": {..}}.
  const PYTAG = /<\|python_tag\|>([\s\S]*?)(?=<\|python_tag\|>|<\|eom_id\|>|<\|eot_id\|>|$)/g
  for (let m = PYTAG.exec(region); m; m = PYTAG.exec(region)) {
    try {
      fromJson(JSON.parse(m[1]!.trim()))
    } catch {
      malformed = true
    }
  }
  // Mistral: [TOOL_CALLS][{...}] or [TOOL_CALLS]name[ARGS]{...}.
  const MISTRAL = /\[TOOL_CALLS\]\s*([\s\S]*?)(?=\[TOOL_CALLS\]|$)/g
  for (let m = MISTRAL.exec(region); m; m = MISTRAL.exec(region)) {
    const body = m[1]!.trim()
    const named = /^([\w.-]+)\s*\[ARGS\]\s*([\s\S]*)$/.exec(body)
    try {
      if (named) fromJson({ name: named[1], arguments: JSON.parse(named[2]!.trim()) })
      else fromJson(JSON.parse(body))
    } catch {
      malformed = true
    }
  }
  return { found: true, clean: text.slice(0, start).replace(/\s+$/, ''), calls, malformed, invented: res >= 0 }
}

/**
 * Streaming: how much of `text` may be shown now. Stops before tool-call markup (outside code
 * blocks) and holds back a tail that could still grow into one. Self-contained.
 */
export function textCallSafeLength(text: string): number {
  const START = /<(?:antml:)?function_calls>|<(?:antml:)?invoke\s+name\s*=|<tool_call>|<function=[\w.-]+>|<\|python_tag\|>|\[TOOL_CALLS\]|<(?:antml:)?function_results>|<tool_response>|\[TOOL_RESULTS\]/g
  START.lastIndex = 0
  for (let m = START.exec(text); m; m = START.exec(text)) {
    const i = m.index
    if (i > 0 && text[i - 1] === '`') continue
    if ((text.slice(0, i).split('```').length - 1) % 2 === 0) return i
  }
  // A tail that could still become a marker: "<", "<inv", "[TOOL_CA", "<function_c".
  const lastLt = Math.max(text.lastIndexOf('<'), text.lastIndexOf('['))
  if (lastLt >= 0 && text.length - lastLt <= 24) {
    const tail = text.slice(lastLt)
    const words = ['<function_calls>', '<invoke name=', '<tool_call>', '<function=', '<|python_tag|>', '[TOOL_CALLS]', '<function_results>', '<tool_response>', '[TOOL_RESULTS]']
    if (words.some((w) => w.startsWith(tail)) || /^<function=[\w.-]*$/.test(tail)) return lastLt
  }
  return text.length
}

/** What Helm tells a model that wrote a tool call as text (once per request). */
export const TEXT_TOOL_CORRECTION =
  'Your last reply wrote a tool call as plain text (XML or JSON markup) instead of calling the tool, so nothing ran, and any result written in that reply was made up. Call the tool for real now with the tool-calling interface, one call at a time, and wait for its real result. Never write tool calls or tool results as text.'

/** Shown when a model kept writing tool calls as text after that one correction. */
export const TEXT_TOOL_GAVE_UP =
  "This model wrote its tool calls as text instead of running them, so nothing ran. Try again, or pick a model that is good at tools (for example a Claude, GPT or DeepSeek model)."

/** The note a chat-only model gets (it has no tools at all). */
export const CHAT_ONLY_NOTE =
  "This model can't use tools in Tinihero: you cannot read or change files, run commands or browse. If the user asks for something that needs tools, say so in one plain line and suggest picking a model that can use tools (for example a Claude, GPT or DeepSeek model). Never write tool calls as text."
