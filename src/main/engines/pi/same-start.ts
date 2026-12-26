export const SAME_START_EXTENSION_FILE = 'helm-same-start.js'

/**
 * DeepSeek's server re-uses what it has already read as long as a request starts with exactly the same text, and it
 * reads the system prompt first, the tool list after it. Pi ends the system prompt with the chat's folder, and a chat
 * without a project has a folder of its own, so every such chat made the server read the whole tool list again (about
 * 2,600 tokens, measured 2026-12-22). The folder moves to the start of the first message: same words, later place.
 * With a connector on, Pi writes its list of connectors after the folder, and adds a connector's own description once it
 * has connected, so the list moves along with the folder.
 *
 * With a connector on, Pi's tool search says "for MCP tools always search", and DeepSeek then searched for the computer
 * tool it already had (6 of 24 first calls, measured): one more line says what the search is for.
 */
export const SAME_START_EXTENSION_SOURCE = `// Written by Tinihero. Requests of different chats start with the same text, so the server can re-use it.
const SEARCH = "\\n\\nOnly for tools of the <mcp_servers> list. Every tool you were given, the mcp__helm_* ones too, is ready to call: never search for it.";
const search = (t) => (t && t.function && t.function.name === "tool_search" ? { ...t, function: { ...t.function, description: (t.function.description || "") + SEARCH } } : t);
export default function (pi) {
  pi.on("before_provider_request", ({ payload }) => {
    const messages = payload && payload.messages;
    if (!Array.isArray(messages) || !messages[0] || messages[0].role !== "system" || typeof messages[0].content !== "string") return undefined;
    const found = /\\n*(<cwd>\\n[^\\n]*\\n<\\/cwd>(?:\\s*<mcp_servers>\\n[\\s\\S]*\\n<\\/mcp_servers>)?)\\s*$/.exec(messages[0].content);
    const first = messages.findIndex((m) => m.role === "user");
    if (!found || first < 0) return undefined;
    const { content } = messages[first];
    const next = [...messages];
    next[0] = { ...messages[0], content: messages[0].content.slice(0, found.index) };
    next[first] = { ...messages[first], content: Array.isArray(content) ? [{ type: "text", text: found[1] }, ...content] : found[1] + "\\n\\n" + content };
    return { ...payload, messages: next, ...(Array.isArray(payload.tools) ? { tools: payload.tools.map(search) } : {}) };
  });
}
`
