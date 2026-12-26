/**
 * Friendly names for Claude's tool calls: the icon kind, a short title
 * ("Read index.html", "Ran npm test", 'Searched for "theme"'), a detail line,
 * and a one-line summary of the result ("42 lines", "+3 -1", "exit 1").
 */
import { memoryStepTitle } from '@shared/memory'
import { DENIED_MESSAGE, DENIED_SUMMARY, type ToolKind } from '@shared/engine'
import { NO_ANSWER_START, NO_ANSWER_SUMMARY } from '@shared/waits'
import { clipTitle, computerTitle, describeCommand, DOT_TEAM_TOOLS, dotMessageTitle, dotTeamTitle, knowledgeAddAsk, knowledgeAddDone, knowledgeAddInput, webToolTitle } from '@shared/step-titles'
import { CLAUDE_COMPUTER_TOOL } from '@shared/computer'
import { codeFromEdits, codeFromPatch, codeFromWrite, type StepCode } from '@shared/step-code'

type Input = Record<string, unknown>

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined)
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

export function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`
}

export function firstLine(text: string): string {
  return (text.split('\n').find((l) => l.trim().length > 0) ?? '').trim()
}

export function basename(path: string): string {
  const parts = path.split('/').filter(Boolean)
  return parts[parts.length - 1] ?? path
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

export function toolKind(name: string): ToolKind {
  switch (name) {
    case 'Read':
      return 'read'
    case 'Write':
      return 'write'
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return 'edit'
    case 'Bash':
      return 'bash'
    case 'Grep':
    case 'Glob':
      return 'search'
    default:
      if (name === CLAUDE_COMPUTER_TOOL) return 'computer'
      // Saving to a knowledge base changes something (but no file of the project): never a search step.
      if (name === KNOWLEDGE_ADD) return 'other'
      // The other knowledge tools only read: a search step (never counted as a file change).
      if (name.startsWith('mcp__helm-chats__')) return 'search'
      if (name.startsWith('mcp__helm-knowledge__')) return 'search'
      return 'other'
  }
}

/** A connector's tool: `mcp__figma__get_file` reads "Used get file in figma". */
function connectorToolTitle(name: string): string {
  const m = /^mcp__(.+?)__(.+)$/.exec(name)
  return memoryStepTitle(name) ?? (m ? `Used ${(m[2] ?? '').replace(/[_-]+/g, ' ')} in ${m[1]}` : `Used ${name}`)
}

export function toolTitle(name: string, input: Input): string {
  const path = str(input.file_path) ?? str(input.notebook_path)
  const file = path ? basename(path) : undefined
  switch (name) {
    case 'mcp__helm-chats__search_chats': return 'Searched past chats'
    case 'mcp__helm-chats__read_chat_passage': return 'Read a past chat'
    case 'Read':
      return file ? `Read ${file}` : 'Read a file'
    case 'Write':
      return file ? `Wrote ${file}` : 'Wrote a file'
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return file ? `Edited ${file}` : 'Edited a file'
    case 'Bash': {
      // Plain English, never the raw command (that stays in the detail). An unknown
      // command uses Claude's own description of it when it gave one.
      const command = str(input.command)
      if (!command) return 'Ran a command'
      const d = describeCommand(command)
      const own = str(input.description)
      return !d.known && own ? clipTitle(own) : d.title
    }
    case 'Grep': {
      const pattern = str(input.pattern)
      return pattern ? `Searched for "${truncate(pattern, 50)}"` : 'Searched the files'
    }
    case 'Glob': {
      const pattern = str(input.pattern)
      return pattern ? `Found files matching "${truncate(pattern, 50)}"` : 'Listed files'
    }
    case 'WebFetch':
      return webToolTitle('fetch', str(input.url))
    case 'WebSearch':
      return webToolTitle('search', str(input.query))
    case CLAUDE_COMPUTER_TOOL:
      return computerTitle(input as Parameters<typeof computerTitle>[0])
    default:
      if (name === 'mcp__helm-browser__dot_message' || name === 'mcp__helm-browser__dot_group') return dotMessageTitle(name.endsWith('dot_message') ? 'dot_message' : 'dot_group', input)
      if (name.startsWith('mcp__helm-browser__dot_') && (DOT_TEAM_TOOLS as readonly string[]).includes(name.slice('mcp__helm-browser__'.length))) return dotTeamTitle(name.slice('mcp__helm-browser__'.length) as (typeof DOT_TEAM_TOOLS)[number], input)
      return browserToolTitle(name, input) ?? siteToolTitle(name, input) ?? knowledgeToolTitle(name, input) ?? connectorToolTitle(name)
  }
}

const SITES_PREFIX = 'mcp__helm-sites__site_'

/** Friendly titles for the Sites MCP tools ("Started the site in my-app"). */
export function siteToolTitle(name: string, input: Input): string | undefined {
  if (!name.startsWith(SITES_PREFIX)) return undefined
  const where = str(input.path) ? ` ${truncate(str(input.path)!.split(/[\\/]/).filter(Boolean).pop() ?? '', 40)}` : ''
  switch (name.slice(SITES_PREFIX.length)) {
    case 'start':
      return input.phone === true ? `Started the site${where} for the phone` : `Started the site${where}`
    case 'stop':
      return input.all === true ? 'Stopped every site' : `Stopped the site${where}`
    case 'status':
      return 'Checked the site'
    case 'logs':
      return "Read the site's log"
    default:
      return 'Listed the sites'
  }
}

const KNOWLEDGE_PREFIX = 'mcp__helm-knowledge__'
const KNOWLEDGE_ADD = `${KNOWLEDGE_PREFIX}knowledge_add`

/** Friendly titles for the knowledge tools ("Searched knowledge for "refund policy""). */
export function knowledgeToolTitle(name: string, input: Input): string | undefined {
  if (!name.startsWith(KNOWLEDGE_PREFIX)) return undefined
  switch (name.slice(KNOWLEDGE_PREFIX.length)) {
    case 'knowledge_search': {
      const q = str(input.query)
      return q ? `Searched knowledge for "${truncate(q, 50)}"` : 'Searched knowledge'
    }
    case 'knowledge_read': {
      const p = str(input.path)
      return p ? `Read ${truncate(basename(p), 60)} from knowledge` : 'Read a knowledge source'
    }
    case 'knowledge_add':
      return knowledgeAddDone(knowledgeAddInput(input))
    default:
      return 'Listed knowledge sources'
  }
}

const BROWSER_PREFIX = 'mcp__helm-browser__browser_'

/** Friendly titles for the built-in browser's MCP tools ("Opened localhost:3000 in the browser"). */
export function browserToolTitle(name: string, input: Input): string | undefined {
  if (!name.startsWith(BROWSER_PREFIX)) return undefined
  // `element` is visible text ("Say hello"); a bare ref ("e3") means nothing to the user.
  const target = str(input.element)
  switch (name.slice(BROWSER_PREFIX.length)) {
    case 'navigate': {
      const url = str(input.url)
      return url ? `Opened ${truncate(url, 60)} in the browser` : 'Opened a page in the browser'
    }
    case 'snapshot':
      return 'Read the page in the browser'
    case 'page_text':
      return 'Read the whole page in the browser'
    case 'batch':
      return 'Did several steps in the browser'
    case 'click':
      return target ? `Clicked "${truncate(target, 40)}" in the browser` : 'Clicked a button or link in the browser'
    case 'type':
      return target ? `Typed into "${truncate(target, 40)}" in the browser` : 'Typed into a field in the browser'
    case 'press':
      return str(input.key) ? `Pressed ${str(input.key)} in the browser` : 'Pressed a key in the browser'
    case 'scroll':
      return 'Scrolled the page in the browser'
    case 'screenshot':
      return 'Took a screenshot of the browser'
    case 'back':
      return 'Went back in the browser'
    case 'forward':
      return 'Went forward in the browser'
    case 'reload':
      return 'Reloaded the browser page'
    case 'console':
      return 'Checked the page console'
    case 'network_errors':
      return 'Checked the page for network errors'
    case 'wait_for':
      return 'Waited for the page'
    default:
      return 'Used the browser'
  }
}

/** "Ask for approval" card title: what Claude WANTS to do (present tense). */
export function approvalTitle(name: string, input: Input): string {
  const path = str(input.file_path) ?? str(input.notebook_path)
  const file = path ? basename(path) : undefined
  switch (name) {
    case 'Write':
      return file ? `Create or overwrite ${file}` : 'Write a file'
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return file ? `Edit ${file}` : 'Edit a file'
    case 'Bash': {
      const command = str(input.command)
      return command ? `Run ${truncate(firstLine(command), 60)}` : 'Run a command'
    }
    case 'Read':
      return file ? `Read ${file}` : 'Read a file'
    default:
      if (name === KNOWLEDGE_ADD) return knowledgeAddAsk(knowledgeAddInput(input))
      return browserToolTitle(name, input) ?? `Use ${name}`
  }
}

/** First lines of a text, for a preview. */
export function previewLines(text: string, maxLines = 6, maxChars = 400): string {
  const lines = text.replace(/\s+$/, '').split('\n')
  let out = lines.slice(0, maxLines).join('\n')
  if (out.length > maxChars) out = `${out.slice(0, maxChars - 1)}…`
  else if (lines.length > maxLines) out += '\n…'
  return out
}

/** Card detail: the command for Bash, what will be written for Write, old -> new for Edit, else the path. */
export function approvalDetail(name: string, input: Input): string | undefined {
  if (name === 'Bash') return str(input.command)
  if (name === 'Write' && typeof input.content === 'string') return previewLines(input.content) || '(empty file)'
  if (name === 'Edit' && typeof input.old_string === 'string' && typeof input.new_string === 'string') {
    const side = (sign: string, t: string) => previewLines(t, 3, 180).split('\n').map((l) => `${sign} ${l}`).join('\n')
    return `${side('-', input.old_string)}\n${side('+', input.new_string)}`
  }
  if (name === KNOWLEDGE_ADD) {
    // A note's own words are on the card: the user is approving what gets saved.
    const note = str(input.note) ? previewLines(str(input.note)!, 4, 240) : undefined
    return [...knowledgeAddInput({ ...input, note: undefined }).items, ...(note ? [note] : [])].join('\n') || undefined
  }
  return str(input.file_path) ?? str(input.notebook_path) ?? str(input.url)
}

export function toolDetail(name: string, input: Input): string | undefined {
  switch (name) {
    case 'Bash':
      // The exact command: the step's expanded row and tooltip show it word for word.
      return str(input.command)
    case 'Grep': {
      const where = [str(input.path), str(input.glob)].filter(Boolean).join(' ')
      return where || str(input.pattern)
    }
    case 'Glob':
      return str(input.path) ?? str(input.pattern)
    default:
      if (name === KNOWLEDGE_ADD) return knowledgeAddInput(input).items.join('\n') || undefined
      return str(input.file_path) ?? str(input.notebook_path) ?? str(input.url) ?? str(input.query)
  }
}

/** Text out of a tool_result `content` (a string, or an array of text blocks). */
export function resultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((b) => (b && typeof b === 'object' && typeof (b as Input).text === 'string' ? (b as Input).text : ''))
      .join('\n')
  }
  return ''
}

const cleanError = (text: string): string =>
  truncate(firstLine(text.replace(/<\/?tool_use_error>/g, '').replace(/^Error:\s*/, '')), 120)

/**
 * One short line for a finished tool. `structured` is the CLI's `tool_use_result`
 * (keys verified in the probe report, section A3), `content` the tool_result content.
 */
export function toolSummary(name: string, ok: boolean, structured: unknown, content: unknown): string | undefined {
  const text = resultText(content)
  if (!ok && text.includes(DENIED_MESSAGE)) return DENIED_SUMMARY
  if (!ok && text.includes(NO_ANSWER_START)) return NO_ANSWER_SUMMARY
  if (!ok) return cleanError(text || (typeof structured === 'string' ? structured : '')) || 'Failed'
  const s = structured && typeof structured === 'object' ? (structured as Input) : undefined
  // Computer steps: line 1 is the title (see computerResultTitle), line 2 the short status.
  if (name === CLAUDE_COMPUTER_TOOL) return text.split('\n')[1]?.trim() || undefined
  if (name === KNOWLEDGE_ADD) return text.split('\n')[1]?.trim() || undefined
  switch (name) {
    case 'Read': {
      const file = s?.file && typeof s.file === 'object' ? (s.file as Input) : undefined
      const lines = num(file?.numLines)
      return lines !== undefined ? plural(lines, 'line') : undefined
    }
    case 'Bash': {
      const background = /did not complete within its (\d+)s timeout and was moved to the background/.exec(text)
      if (background) return `Still running after ${Number(background[1]) / 60}m: moved to the background`
      const out = str(s?.stdout) ?? str(s?.stderr) ?? text
      return out ? truncate(firstLine(out), 80) : 'No output'
    }
    case 'Glob': {
      const n = num(s?.numFiles)
      return n !== undefined ? plural(n, 'file') : undefined
    }
    case 'Grep': {
      if (s?.mode === 'content') {
        const lines = num(s.numLines)
        if (lines !== undefined) return plural(lines, 'matching line')
      }
      const n = num(s?.numFiles)
      return n !== undefined ? plural(n, 'file') : undefined
    }
    case 'Write':
      return s?.type === 'update' ? 'Updated' : 'Created'
    case 'Edit':
    case 'MultiEdit': {
      const counts = patchCounts(s?.structuredPatch)
      return counts ?? 'Edited'
    }
    default:
      return text ? truncate(firstLine(text), 120) : undefined
  }
}

/** "+3 -1" from a structuredPatch (array of hunks with `lines`). */
function patchCounts(patch: unknown): string | undefined {
  if (!Array.isArray(patch)) return undefined
  let added = 0
  let removed = 0
  for (const hunk of patch) {
    const lines = hunk && typeof hunk === 'object' ? (hunk as Input).lines : undefined
    if (!Array.isArray(lines)) continue
    for (const line of lines) {
      if (typeof line !== 'string') continue
      if (line.startsWith('+')) added++
      else if (line.startsWith('-')) removed++
    }
  }
  return `+${added} -${removed}`
}

/** The code card for an Edit / MultiEdit / Write the moment the call arrives (undefined for every other tool). */
export function toolCode(name: string, input: Input): StepCode | undefined {
  const path = str(input.file_path)
  if (!path) return undefined
  if (name === 'Write') return typeof input.content === 'string' ? codeFromWrite(path, input.content) : undefined
  if (name === 'Edit') return typeof input.old_string === 'string' && typeof input.new_string === 'string' ? codeFromEdits(path, [{ oldText: input.old_string, newText: input.new_string }]) : undefined
  if (name === 'MultiEdit' && Array.isArray(input.edits)) {
    const edits = input.edits.flatMap((e) => {
      const x = e as Input | null
      return typeof x?.old_string === 'string' && typeof x.new_string === 'string' ? [{ oldText: x.old_string, newText: x.new_string }] : []
    })
    return edits.length ? codeFromEdits(path, edits) : undefined
  }
  return undefined
}

/** The same card once the tool ran: real line numbers from `tool_use_result`, and whether a Write made a new file. */
export function toolResultCode(name: string, input: Input, structured: unknown): StepCode | undefined {
  const path = str(input.file_path)
  if (!path || !(name === 'Edit' || name === 'MultiEdit' || name === 'Write')) return undefined
  const s = structured && typeof structured === 'object' ? (structured as Input) : undefined
  const patched = codeFromPatch(path, s?.structuredPatch)
  if (name !== 'Write') return patched
  if (patched) return { ...patched, isNew: false }
  // Written over with the very same text: nothing changed, nothing to show.
  if (s?.type === 'update' && Array.isArray(s.structuredPatch)) return { file: path.split(/[\\/]/).filter(Boolean).pop() ?? path, adds: 0, dels: 0, isNew: false }
  return typeof input.content === 'string' ? codeFromWrite(path, input.content, s?.type === 'create' ? true : s?.type === 'update' ? false : undefined) : undefined
}
