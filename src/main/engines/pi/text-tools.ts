/**
 * Tool calls written as TEXT.
 *
 * This Pi extension reads every finished assistant reply (`message_end`; Pi swaps in the message a
 * handler returns, before its loop looks for tool calls, so a call added here really runs):
 *  - well-formed text calls (Anthropic XML, Hermes `<tool_call>`, Qwen3-coder `<function=..>`, GLM
 *    `<arg_key>`, Mistral `[TOOL_CALLS]`, Llama `<|python_tag|>`, and JSON for a declared tool in a
 *    ```json fence or bare at the end) become real tool calls; the markup and everything after it
 *    (made-up results) leave the text;
 *  - markup that cannot be read, or a made-up result with no call: the text is cleaned and, once per
 *    request, the model gets one correction and one more try (`agent_before_settle`);
 *  - still text after that: one plain line says so (TEXT_TOOL_GAVE_UP);
 *  - a real computer call whose list of steps arrived as text (DeepSeek, 22.12.2026: one bracket too many or too few in a
 *    long drawing, 2 of 10 jobs, 500 tokens written again): `stepsFromText`. The steps pass every check as usual.
 * The parser is `@shared/text-tool-calls` (embedded below with `.toString()`).
 */
import { TEXT_TOOL_CORRECTION, TEXT_TOOL_GAVE_UP, scanTextToolCalls } from '@shared/text-tool-calls'

/**
 * A list of steps that arrived as text. Only brackets are put right (one that closes nothing is left out, open ones are
 * closed at the end), never a value; text that stops inside a string was cut off and stays refused. Self-contained.
 */
export function stepsFromText(text: string): unknown[] | null {
  const steps = (json: string): unknown[] | null => {
    try {
      const list = JSON.parse(json)
      return Array.isArray(list) && list.length && list.every((s) => s && typeof s === 'object' && typeof s.do === 'string') ? list : null
    } catch {
      return null
    }
  }
  const asWritten = steps(text)
  if (asWritten) return asWritten
  const open: string[] = []
  let out = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (quoted) {
      out += c
      if (c === '\\') out += text[++i] ?? ''
      else if (c === '"') quoted = false
      continue
    }
    if (c === '"') quoted = true
    else if (c === '[' || c === '{') open.push(c === '[' ? ']' : '}')
    else if (c === ']' || c === '}') {
      if (open[open.length - 1] !== c) continue
      open.pop()
    }
    out += c
  }
  return quoted ? null : steps(out + open.reverse().join(''))
}

export const TEXT_TOOLS_EXTENSION_FILE = 'helm-text-tools.js'

export const TEXT_TOOLS_EXTENSION_SOURCE = `// Written by Tinihero. Tool calls a model wrote as text: run them for real, or ask once for a real call.
const scan = ${scanTextToolCalls.toString()};
const stepsFromText = ${stepsFromText.toString()};
const CORRECTION = ${JSON.stringify(TEXT_TOOL_CORRECTION)};
const GAVE_UP = ${JSON.stringify(TEXT_TOOL_GAVE_UP)};
let seq = 0;
export default function (pi) {
  let corrected = false;
  let needCorrection = false;
  // One correction per request the user sent (a continuation after it is not a new request).
  pi.on("before_agent_start", async (event) => {
    if (event && event.messageType === "custom") return undefined;
    corrected = false;
    needCorrection = false;
    return undefined;
  });
  pi.on("message_end", async (event) => {
    const m = event && event.message;
    if (!m || m.role !== "assistant" || !Array.isArray(m.content)) return undefined;
    if (m.stopReason === "error" || m.stopReason === "aborted") return undefined;
    // The tools declared to the model: only those make plain JSON a call.
    let tools = [];
    try {
      tools = typeof pi.getActiveTools === "function" ? pi.getActiveTools() || [] : [];
    } catch {
      tools = [];
    }
    let found = false;
    let mended = false;
    const calls = [];
    const content = [];
    for (const b of m.content) {
      if (b && b.type === "text" && typeof b.text === "string") {
        const s = scan(b.text, tools);
        if (s.found) {
          found = true;
          if (s.clean.trim()) content.push({ ...b, text: s.clean });
          for (const c of s.calls) {
            const call = { type: "toolCall", id: "helm_text_" + Date.now().toString(36) + "_" + seq++, name: c.name, arguments: c.args };
            content.push(call);
            calls.push(call);
          }
          continue;
        }
      }
      if (b && b.type === "toolCall" && /computer$/.test(b.name) && b.arguments && typeof b.arguments.actions === "string" && m.stopReason !== "length") {
        const actions = stepsFromText(b.arguments.actions);
        if (actions) {
          mended = true;
          content.push({ ...b, arguments: { ...b.arguments, actions } });
          continue;
        }
      }
      content.push(b);
    }
    if (!found) return mended ? { message: { ...m, content } } : undefined;
    const real = content.some((b) => b && b.type === "toolCall");
    if (!calls.length && !real) {
      if (!corrected) needCorrection = true;
      else content.push({ type: "text", text: (content.some((b) => b && b.type === "text") ? "\\n\\n" : "") + GAVE_UP });
    }
    const stopReason = real && m.stopReason !== "length" ? "toolUse" : m.stopReason;
    return { message: { ...m, content, stopReason } };
  });
  pi.on("agent_before_settle", async () => {
    if (!needCorrection || corrected) return undefined;
    needCorrection = false;
    corrected = true;
    return { entries: [{ type: "custom_message", customType: "helm-text-tools", content: CORRECTION, display: false }], continue: true };
  });
}
`
