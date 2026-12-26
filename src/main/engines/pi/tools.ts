/**
 * Friendly titles and one-line summaries for Pi's tools (read, bash, edit,
 * write, grep, find, ls), matching the FakeEngine's style ("Read package.json",
 * "Ran npm test", "42 lines").
 */
import { basename } from 'node:path'
import type { ToolKind } from '@shared/engine'
import { chatSearchStepTitle } from '@shared/chat-search'
import { memoryStepTitle } from '@shared/memory'
import { commandTitle, cutOffFrom, DOT_TEAM_TOOLS, dotMessageTitle, dotTeamTitle } from '@shared/step-titles'
import { planCommandTitle } from '../../plan'
import { codeFromEdits, codeFromPiDiff, codeFromWrite, type StepCode } from '@shared/step-code'
import { mcpToolParts } from './mcp'

type Args = Record<string, unknown>

const MAX_TITLE = 80
const MAX_SUMMARY = 100

export function toolKind(toolName: string): ToolKind {
  switch (toolName) {
    case 'read':
      return 'read'
    case 'write':
      return 'write'
    case 'edit':
      return 'edit'
    case 'bash':
      return 'bash'
    case 'grep':
    case 'find':
    case 'ls':
    // Pi's tool search and MCP resource tools only look things up.
    case 'tool_search':
    case 'list_mcp_resources':
    case 'list_mcp_resource_templates':
    case 'read_mcp_resource':
      return 'search'
    default:
      return 'other'
  }
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : undefined
}

function clip(s: string, max: number): string {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length > max ? `${one.slice(0, max - 1)}…` : one
}

function fileName(path: string | undefined): string {
  if (!path) return 'a file'
  return basename(path) || path
}

export { browserCommandTitle, knowledgeCommandTitle } from '@shared/step-titles'

export function toolTitle(toolName: string, args: Args): string {
  const path = str(args.path)
  const team = DOT_TEAM_TOOLS.find((name) => name === toolName)
  if (team) return dotTeamTitle(team, args)
  switch (toolName) {
    case 'dot_setup':
      return 'Prepared setup cards'
    case 'dot_note':
    case 'dot_memory':
      return 'Checked notes'
    case 'dot_desktop':
      return 'Used the desktop'
    case 'dot_terminal':
      return 'Ran a terminal command'
    case 'dot_message':
    case 'dot_group':
      return dotMessageTitle(toolName, args)
    case 'dot_approval':
      return 'Asked for approval'
    case 'dot_apps':
      return 'Checked connected apps'
    case 'dot_app':
      return clip(`Used ${str(args.app) ?? 'a connected app'}`, MAX_TITLE)
    case 'read':
      return clip(`Read ${fileName(path)}`, MAX_TITLE)
    case 'write':
      return clip(`Wrote ${fileName(path)}`, MAX_TITLE)
    case 'edit':
      return clip(`Edited ${fileName(path)}`, MAX_TITLE)
    case 'bash': {
      // Plain English, never the raw command (that stays in the detail).
      const cmd = str(args.command)
      return clip(cmd ? (planCommandTitle(cmd) ?? commandTitle(cmd)) : 'Ran a command', MAX_TITLE)
    }
    case 'grep': {
      const pattern = str(args.pattern)
      return clip(pattern ? `Searched for "${pattern}"` : 'Searched files', MAX_TITLE)
    }
    case 'find': {
      const pattern = str(args.pattern)
      return clip(pattern ? `Found files matching ${pattern}` : 'Found files', MAX_TITLE)
    }
    case 'ls':
      return clip(path && path !== '.' && path !== './' ? `Looked through ${fileName(path)}` : 'Looked through the folder', MAX_TITLE)
    case 'tool_search': {
      const query = str(args.query)
      return clip(query ? `Looked for tools: ${query}` : 'Looked for tools', MAX_TITLE)
    }
    case 'list_mcp_resources':
    case 'list_mcp_resource_templates': {
      const server = str(args.server)
      return clip(server ? `Listed what ${server} offers` : 'Listed what the connectors offer', MAX_TITLE)
    }
    case 'read_mcp_resource': {
      const server = str(args.server)
      return clip(server ? `Read from ${server}` : 'Read from a connector', MAX_TITLE)
    }
    default: {
      // A connector's tool, like a Claude chat's: `mcp__figma__get_file` reads "Used get file in figma".
      const mcp = mcpToolParts(toolName)
      return memoryStepTitle(toolName) ?? chatSearchStepTitle(toolName) ?? clip(mcp ? `Used ${mcp.tool} in ${mcp.server}` : `Used ${toolName || 'a tool'}`, MAX_TITLE)
    }
  }
}

/** Optional longer detail: the full command / path / pattern + where. */
export function toolDetail(toolName: string, args: Args): string | undefined {
  const path = str(args.path)
  switch (toolName) {
    case 'bash':
      return str(args.command)
    case 'read':
    case 'write':
    case 'edit':
    case 'ls':
      return path
    case 'grep':
    case 'find': {
      const parts = [str(args.pattern), path && `in ${path}`, str(args.glob) && `(${String(args.glob)})`]
      const d = parts.filter(Boolean).join(' ')
      return d || undefined
    }
    default: {
      try {
        const json = JSON.stringify(args)
        return json && json !== '{}' ? clip(json, 300) : undefined
      } catch {
        return undefined
      }
    }
  }
}

/** All text blocks of a Pi tool result, joined. */
export function resultText(result: unknown): string {
  if (!result || typeof result !== 'object') return ''
  const content = (result as { content?: unknown }).content
  if (!Array.isArray(content)) return ''
  return content
    .map((b) => (b && typeof b === 'object' && (b as { type?: unknown }).type === 'text' ? String((b as { text?: unknown }).text ?? '') : ''))
    .join('')
}

function hasImage(result: unknown): boolean {
  const content = (result as { content?: unknown } | undefined)?.content
  return Array.isArray(content) && content.some((b) => (b as { type?: unknown })?.type === 'image')
}

function countLines(text: string): number {
  const t = text.replace(/\n+$/, '')
  return t.length === 0 ? 0 : t.split('\n').length
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

function firstLine(text: string): string | undefined {
  const line = text.split('\n').find((l) => l.trim().length > 0)
  return line ? clip(line, MAX_SUMMARY) : undefined
}

function lastLine(text: string): string | undefined {
  const lines = text.split('\n').filter((l) => l.trim().length > 0)
  const line = lines[lines.length - 1]
  return line ? clip(line, MAX_SUMMARY) : undefined
}

/** "+3 -1" from Pi's edit `details.diff` ("-1 hello\n+1 bye"). */
function diffSummary(details: unknown): string | undefined {
  const diff = (details as { diff?: unknown } | undefined)?.diff
  if (typeof diff !== 'string' || diff.length === 0) return undefined
  let plus = 0
  let minus = 0
  for (const line of diff.split('\n')) {
    if (line.startsWith('+')) plus++
    else if (line.startsWith('-')) minus++
  }
  return plus || minus ? `+${plus} -${minus}` : undefined
}

export function toolSummary(toolName: string, args: Args, result: unknown, isError: boolean): string | undefined {
  const text = resultText(result)
  if (isError) return cutOffFrom(text) ?? lastLine(text) ?? 'failed'
  switch (toolName) {
    case 'read':
      return hasImage(result) ? 'image' : plural(countLines(text), 'line')
    case 'write': {
      const content = str(args.content)
      return content !== undefined ? plural(countLines(content), 'line') : firstLine(text)
    }
    case 'edit':
      return diffSummary((result as { details?: unknown } | undefined)?.details) ?? firstLine(text)
    case 'bash':
      return firstLine(text) ?? 'no output'
    case 'grep':
      return /^no matches/i.test(text.trim()) ? 'no matches' : plural(countLines(text), 'match')
    case 'find':
      return /^no files/i.test(text.trim()) ? 'no files' : plural(countLines(text), 'file')
    case 'ls':
      return plural(countLines(text), 'item')
    case 'tool_search': {
      const loaded = (result as { details?: { loaded?: unknown } } | undefined)?.details?.loaded
      if (Array.isArray(loaded)) return loaded.length ? `${plural(loaded.length, 'tool')} ready` : 'nothing found'
      return firstLine(text)
    }
    default:
      return firstLine(text)
  }
}

/** The code card for an edit / write the moment the call arrives (undefined for every other tool). */
export function toolCode(toolName: string, args: Args): StepCode | undefined {
  const path = str(args.path)
  if (!path) return undefined
  if (toolName === 'write') return typeof args.content === 'string' ? codeFromWrite(path, args.content) : undefined
  if (toolName !== 'edit') return undefined
  const list = Array.isArray(args.edits) ? (args.edits as Args[]) : [args]
  const edits = list.flatMap((e) => (typeof e?.oldText === 'string' && typeof e.newText === 'string' ? [{ oldText: e.oldText, newText: e.newText }] : []))
  return edits.length ? codeFromEdits(path, edits) : undefined
}

/** The same card once the edit ran: real line numbers from Pi's details.diff. */
export function toolResultCode(toolName: string, args: Args, result: unknown): StepCode | undefined {
  const path = str(args.path)
  if (!path || toolName !== 'edit') return undefined
  return codeFromPiDiff(path, (result as { details?: { diff?: unknown } } | undefined)?.details?.diff)
}
