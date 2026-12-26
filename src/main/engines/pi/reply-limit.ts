/**
 * A model's reply has a size cap (`maxTokens` in config.ts: 32,000 on the gate, 16,000 on a custom
 * server). When a reply is cut there, Pi throws away every tool call in it and tells the model
 * "Re-issue the tool call with complete arguments", which hits the same wall: a DeepSeek chat lost
 * 6.4 minutes writing one big file, then got that line.
 *
 * This extension rewrites that one answer to say what happened and what works: write the first part,
 * then add the rest with edit. Pi fails those calls without running a tool, so `tool_result` never
 * fires for them; `message_end` does, and Pi swaps in the message a handler returns (same role).
 * The words come from @shared/waits (reply-limit.test.ts checks Pi's own line still matches).
 */
import { LONG_FILE_PART_LINES, PI_REPLY_CUT } from '@shared/waits'

export const REPLY_LIMIT_EXTENSION_FILE = 'helm-reply-limit.js'

export const REPLY_LIMIT_EXTENSION_SOURCE = `// Written by Tinihero. A tool call cut off by the reply-size limit: say what happened and what works instead.
const CUT = ${PI_REPLY_CUT.toString()};
const PART_LINES = ${LONG_FILE_PART_LINES};
function answer(tool, maxTokens) {
  const cap = typeof maxTokens === "number" && maxTokens > 0 ? " (about " + maxTokens.toLocaleString("en-US") + " tokens, thinking included)" : "";
  const files = tool === "write" || tool === "edit";
  const start = "Not run: your reply hit the size limit for one reply" + cap + " before this " + tool + " call was complete, so nothing was " + (files ? "written" : "done") + ". Sending the same call again will be cut off the same way.";
  if (files) return start + " Do it in parts: write the first part of the file (at most about " + PART_LINES + " lines) with write, then add the rest in further steps with edit (replace the file's last line with that line plus the next part).";
  return start + " Split it into smaller steps. For a long file: write the first part (at most about " + PART_LINES + " lines) with write, then add the rest with edit.";
}
export default function (pi) {
  pi.on("message_end", async (event, ctx) => {
    const m = event && event.message;
    if (!m || m.role !== "toolResult" || !m.isError) return undefined;
    const parts = Array.isArray(m.content) ? m.content : [];
    const text = parts.map((b) => (b && b.type === "text" ? String(b.text || "") : "")).join("");
    const hit = CUT.exec(text);
    if (!hit) return undefined;
    let maxTokens;
    try {
      maxTokens = ctx && ctx.model ? ctx.model.maxTokens : undefined;
    } catch {
      maxTokens = undefined;
    }
    return { message: { ...m, content: [{ type: "text", text: answer(hit[1], maxTokens) }] } };
  });
}
`
