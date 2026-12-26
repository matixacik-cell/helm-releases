/**
 * "Ask for approval" for DeepSeek/Pi.
 *
 * Pi has no permission prompts of its own, but an extension can hook `tool_call`
 * (fired after tool_execution_start, before the tool runs) and call
 * `ctx.ui.confirm()`. In RPC mode that becomes an `extension_ui_request`
 * (method "confirm") on stdout and blocks until Helm writes back an
 * `extension_ui_response` {confirmed} on stdin (Pi docs/rpc.md, "Extension UI Protocol").
 *
 * Helm writes the extension below into its own agent dir and loads it with
 * `--no-extensions -e <file>` only on "Ask for approval". The confirm message is a
 * JSON payload tagged `helm: "approval"` so the engine can tell it apart.
 */
import { basename } from 'node:path'
import { DENIED_MESSAGE, type ToolKind } from '@shared/engine'
import { knowledgeAddAsk, knowledgeAddCommand } from '@shared/step-titles'
import { toolKind } from './tools'
import { previewLines } from '../claude/tools'
import { mcpToolParts } from './mcp'

export const APPROVAL_EXTENSION_FILE = 'helm-approval.js'

/**
 * Tools that change things: these ask first. read/grep/find/ls never ask. Neither do Pi's
 * `tool_search` (it only loads tool definitions) and its MCP resource tools (they only read).
 * Every connector tool (`mcp__<server>__<tool>`) asks, like a Claude chat's connector tools.
 */
export const GATED_TOOLS = ['bash', 'edit', 'write'] as const

export const DENY_REASON = DENIED_MESSAGE

/**
 * The extension (plain JS, no imports). A bare `helm-browser ...`
 * or `helm-plan ...` command (no shell operators) runs without asking: browsing
 * cannot touch his files, and the plan
 * is only Helm's checklist file. `helm-knowledge` is only unasked for reading:
 * `add` changes a knowledge base, so it asks like any other change. `helm-automation help` and a `helm-automation propose`
 * (or `propose-instructions`)
 * with its JSON in ONE quoted heredoc (nothing after it) never ask either: it only
 * shows a card the user still has to click.
 */
export const APPROVAL_EXTENSION_SOURCE = `// Written by Tinihero. "Ask for approval": every edit, write and command waits for the user's OK.
const GATED = new Set(${JSON.stringify(GATED_TOOLS)});
// Tinihero's own browser, computer, memory and past-chat tools (only registered when HELM_OWN_MCP is set) never ask here:
// the browser command never did, computer use asks by itself, a memory suggestion is only a card he still has to
// click, and past chats are only read.
const OWN = process.env.HELM_OWN_MCP === "1" ? /^mcp__helm[-_](?:browser|computer|memory|chats)__/ : null;
const gated = (name) => GATED.has(name) || (/^mcp__.+__.+/.test(name) && !(OWN && OWN.test(name)));
function preview(input) {
  try {
    const json = JSON.stringify(input);
    return json && json !== "{}" ? json.slice(0, 600) : undefined;
  } catch {
    return undefined;
  }
}
const BROWSER_ONLY = /^helm-(?:(?:browser|plan|computer)(\\s+[^;&|\`$<>()\\n\\\\]*)?|knowledge(?:\\s+(?:search|find|read|open|list|ls|help)(\\s+[^;&|\`$<>()\\n\\\\]*)?)?)$/;
function proposeOnly(cmd) {
  if (cmd === "helm-automation help") return true;
  const m = /^helm-automation propose(?:-instructions)? <<'([A-Za-z_]+)'\\n/.exec(cmd);
  if (!m) return false;
  const lines = cmd.slice(m[0].length).split("\\n");
  const end = lines.indexOf(m[1]);
  return end >= 0 && end === lines.length - 1;
}
export default function (pi) {
  pi.on("tool_call", async (event, ctx) => {
    if (!gated(event.toolName)) return undefined;
    const input = event.input || {};
    if (event.toolName === "bash" && BROWSER_ONLY.test(String(input.command || "").trim())) return undefined;
    if (event.toolName === "bash" && proposeOnly(String(input.command || "").trim())) return undefined;
    const payload = JSON.stringify({
      helm: "approval",
      toolCallId: event.toolCallId,
      toolName: event.toolName,
      command: typeof input.command === "string" ? input.command : undefined,
      path: typeof input.path === "string" ? input.path : undefined,
      content: typeof input.content === "string" ? input.content.slice(0, 600) : undefined,
      args: event.toolName.startsWith("mcp__") ? preview(input) : undefined
    });
    const ok = await ctx.ui.confirm("Tinihero approval", payload);
    return ok ? undefined : { block: true, reason: ${JSON.stringify(DENY_REASON)} };
  });
}
`

export interface PiApprovalPayload {
  toolCallId?: string
  toolName: string
  command?: string
  path?: string
  /** write: the start of what will be written. */
  content?: string
  /** A connector tool: its arguments as JSON (the start). */
  args?: string
}

/** The payload inside a Helm confirm request, or undefined if it is some other dialog. */
export function parseApprovalMessage(message: unknown): PiApprovalPayload | undefined {
  if (typeof message !== 'string') return undefined
  try {
    const p = JSON.parse(message) as Record<string, unknown>
    if (p.helm !== 'approval' || typeof p.toolName !== 'string') return undefined
    return {
      toolName: p.toolName,
      ...(typeof p.toolCallId === 'string' ? { toolCallId: p.toolCallId } : {}),
      ...(typeof p.command === 'string' ? { command: p.command } : {}),
      ...(typeof p.path === 'string' ? { path: p.path } : {}),
      ...(typeof p.content === 'string' ? { content: p.content } : {}),
      ...(typeof p.args === 'string' ? { args: p.args } : {})
    }
  } catch {
    return undefined
  }
}

const clip = (s: string, max: number) => {
  const one = s.split('\n')[0]!.trim()
  return one.length > max ? `${one.slice(0, max - 1)}…` : one
}

/** Card text: what DeepSeek WANTS to do (present tense). */
export function approvalCard(p: PiApprovalPayload): { kind: ToolKind; title: string; detail?: string } {
  const kind = toolKind(p.toolName)
  const file = p.path ? basename(p.path) || p.path : undefined
  switch (p.toolName) {
    case 'bash': {
      const saving = p.command ? knowledgeAddCommand(p.command) : undefined
      if (saving) return { kind, title: knowledgeAddAsk(saving), detail: p.command! }
      return { kind, title: p.command ? `Run ${clip(p.command, 60)}` : 'Run a command', ...(p.command ? { detail: p.command } : {}) }
    }
    case 'write': {
      const detail = p.content !== undefined ? previewLines(p.content) || '(empty file)' : p.path
      return { kind, title: file ? `Create or overwrite ${file}` : 'Write a file', ...(detail ? { detail } : {}) }
    }
    case 'edit':
      return { kind, title: file ? `Edit ${file}` : 'Edit a file', ...(p.path ? { detail: p.path } : {}) }
    default: {
      const mcp = mcpToolParts(p.toolName)
      if (mcp) return { kind, title: clip(`Use ${mcp.tool} in ${mcp.server}`, 80), ...(p.args ? { detail: p.args } : {}) }
      return { kind, title: `Use ${p.toolName}` }
    }
  }
}
