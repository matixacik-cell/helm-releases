/**
 * What the engines need to give their AI the knowledge tools. Electron-free.
 * Same pattern as the browser:
 *
 *   HELM_KNOWLEDGE_URL    http://127.0.0.1:<port>
 *   HELM_KNOWLEDGE_TOKEN  random per launch (never log it)
 *   HELM_KNOWLEDGE_CHAT   the Helm chat id (its scope: the bases attached to it or its workspace)
 *   HELM_KNOWLEDGE_NODE   a Node runtime for the tools (Helm's own Electron binary)
 *   HELM_KNOWLEDGE_TOOLS  which tools the AI sees: read, add, or both
 * plus `<binDir>` on PATH so `helm-knowledge` is a plain command (Pi's bash).
 * Claude gets an MCP server (`helm-knowledge-mcp`) so it sees real tools.
 */
import { localSocketEnv } from '../local-socket'
import { join } from 'node:path'
import type { KnowledgeAccess } from '@shared/knowledge'
import { helmToolsEnv } from '../native-tools'

export function knowledgeBinDir(appPath: string): string {
  return join(appPath, 'src', 'main', 'knowledge', 'bin')
}

export const KNOWLEDGE_MCP_SERVER = 'helm-knowledge'

/** MCP tool names (must match bin/lib.mjs; a unit test checks). */
export const KNOWLEDGE_TOOL_NAMES = ['knowledge_search', 'knowledge_read', 'knowledge_list'] as const

/** These only read, so "Ask for approval" never asks. The add tool is NOT one of them: saving follows the chat's access. */
export const CLAUDE_KNOWLEDGE_TOOLS: string[] = KNOWLEDGE_TOOL_NAMES.map((t) => `mcp__${KNOWLEDGE_MCP_SERVER}__${t}`)

/** Saves to a knowledge base when the person asks (one tool, on Claude; Pi runs `helm-knowledge add`). */
export const KNOWLEDGE_ADD_TOOL = 'knowledge_add'
export const CLAUDE_KNOWLEDGE_ADD_TOOL = `mcp__${KNOWLEDGE_MCP_SERVER}__${KNOWLEDGE_ADD_TOOL}`

export function knowledgeEnv(access: KnowledgeAccess, chatId: string): Record<string, string> {
  return {
    HELM_KNOWLEDGE_URL: access.url,
    HELM_KNOWLEDGE_TOKEN: access.token,
    ...localSocketEnv('knowledge'),
    HELM_KNOWLEDGE_CHAT: chatId,
    HELM_KNOWLEDGE_NODE: access.nodePath,
    HELM_KNOWLEDGE_TOOLS: [...(access.bases.length ? ['read'] : []), ...(access.add ? ['add'] : [])].join(','),
    ...helmToolsEnv()
  }
}

/** PATH with the knowledge tool in it (first). */
export function pathWithKnowledgeTools(path: string | undefined, binDir: string): string {
  const sep = process.platform === 'win32' ? ';' : ':'
  const rest = (path ?? '').split(sep).filter((p) => p && p !== binDir)
  return [binDir, ...rest].join(sep)
}

/** The `mcpServers` entry for Claude's --mcp-config. No secret inside (the server inherits the env). */
export function knowledgeMcpServers(binDir: string): Record<string, unknown> {
  return { [KNOWLEDGE_MCP_SERVER]: { type: 'stdio', command: join(binDir, 'helm-knowledge-mcp'), args: [] } }
}
