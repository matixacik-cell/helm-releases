/**
 * Plain-English step titles, shared by both engines (and the task monitor).
 *
 * A raw shell command never becomes a step title: `curl -s https://api.github.com/repos/a/b | head`
 * reads as "Checked GitHub (a/b)", `cat Cargo.toml` as "Read Cargo.toml", `npm test` as
 * "Ran the tests". The exact command stays in the step's `detail` (the expanded row and the
 * tooltip), and "Ask for approval" cards keep showing it word for word.
 */

import { canonicalComputerInput, canonicalDo, keyLabel } from './computer'
import { DOT_NAME } from './edition'

const MAX = 50

/** Cut to `max` characters with an ellipsis. */
export function clipTitle(text: string, max = MAX): string {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one
}

/** Native agents share a single ordinary tool row from launch through their final report. */
export function subagentTitle(description: string, done = false): string {
  const task = clipTitle(description, 64)
  return `${done ? 'Ran' : 'Running'} a subagent${task ? ': ' + task : ''}`
}

/** Last part of a path ("src/a/Cargo.toml" -> "Cargo.toml"); Windows backslashes too. */
export function baseName(path: string): string {
  const parts = path.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? path
}

// ---------------------------------------------------------------- shell words

type Token = { word: string } | { op: string }

/** Shell-ish words: quotes respected, operators (&& || | ; > >> < newline) split out. Good enough for titles. */
export function shellTokens(cmd: string): Token[] {
  const out: Token[] = []
  let cur = ''
  let has = false
  const push = () => {
    if (has) out.push({ word: cur })
    cur = ''
    has = false
  }
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i]!
    if (c === "'" || c === '"') {
      const end = cmd.indexOf(c, i + 1)
      const stop = end === -1 ? cmd.length : end
      cur += cmd.slice(i + 1, stop)
      has = true
      i = stop
      continue
    }
    // A backslash escapes shell characters only; elsewhere it is a Windows path separator.
    if (c === '\\' && i + 1 < cmd.length && ' \'"\\$|&;()<>\t'.includes(cmd[i + 1]!)) {
      cur += cmd[i + 1]
      has = true
      i++
      continue
    }
    if (c === '\\' && cmd[i + 1] === '\n') {
      push()
      i++
      continue
    }
    if (c === ' ' || c === '\t') {
      push()
      continue
    }
    const two = cmd.slice(i, i + 2)
    if (two === '&&' || two === '||' || two === '>>' || two === '<<') {
      push()
      out.push({ op: two })
      i++
      continue
    }
    if (c === '|' || c === ';' || c === '\n' || c === '&') {
      push()
      out.push({ op: c === '\n' ? ';' : c })
      continue
    }
    if (c === '>' || c === '<') {
      // "2>&1", "2>/dev/null": a digit glued to a redirect is not a word.
      if (/^\d+$/.test(cur)) {
        cur = ''
        has = false
      } else push()
      if (cmd[i + 1] === '&') i++
      out.push({ op: c })
      continue
    }
    cur += c
    has = true
  }
  push()
  return out
}

interface Simple {
  /** The program and its arguments. */
  argv: string[]
  /** Files written with > or >>. */
  writes: string[]
  /** The next command in a pipeline reads this one's output. */
  piped: boolean
  /** Fed by a heredoc (`<<EOF`). */
  heredoc: boolean
  /** That heredoc's lines (`bash <<EOF` runs them). */
  body?: string
}

/** The command without heredoc bodies and comment lines: what follows a heredoc is still part of the command. */
function withoutBodies(cmd: string): { text: string; bodies: Map<string, string> } {
  const bodies = new Map<string, string>()
  const kept: string[] = []
  const lines = cmd.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (/^\s*#/.test(line)) continue
    kept.push(line)
    const end = /(?<!<)<<-?\s*(['"]?)([A-Za-z_]\w*)\1/.exec(line)?.[2]
    if (!end) continue
    const from = i + 1
    for (i = from; i < lines.length && lines[i]!.trim() !== end; ) i++
    if (!bodies.has(end)) bodies.set(end, lines.slice(from, i).join('\n'))
  }
  // "for ((i=0; i<3; i++))": its semicolons do not end a command.
  return { text: kept.join('\n').replace(/\bfor\s*\(\([^)]*\)\)/g, 'for'), bodies }
}

/** Shell words in front of a command that are not a program ("do node a.mjs", "! curl ...", "{ npm test"). */
const LEAD = new Set(['do', 'then', 'else', 'elif', 'if', 'while', 'until', '!', '{', '('])

/**
 * The command inside shell syntax: "do node a.mjs" -> "node a.mjs", "(cd x" -> "cd x",
 * "OUT=$(node a.mjs" -> "node a.mjs". `open` counts brackets a later part closes.
 */
function bareCommand(words: string[], open: { n: number }): string[] {
  let a = words
  for (;;) {
    const w = a[0]
    if (w === undefined) break
    if (LEAD.has(w) || /^[\w-]+\(\)$/.test(w)) {
      if (w === '(') open.n++
      a = a.slice(1)
    } else if (/^\(+[^()]/.test(w)) {
      open.n += w.length - w.replace(/^\(+/, '').length
      a = [w.replace(/^\(+/, ''), ...a.slice(1)]
    } else {
      const sub = /^\w+=\$\(([^(][\s\S]*)$/.exec(w)?.[1]
      if (sub === undefined) break
      const close = sub.endsWith(')') ? 0 : a.findIndex((x, i) => i > 0 && x.endsWith(')') && !x.includes('('))
      if (close >= 0 && close < a.length - 1) a = a.slice(close + 1) // "X=$(date) node a.mjs"
      else if (close === 0) return shellTokens(sub.slice(0, -1)).flatMap((t, i, all) => ('word' in t && !all.slice(0, i).some((o) => 'op' in o) ? [t.word] : []))
      else {
        open.n++
        a = [sub, ...a.slice(1)]
      }
    }
  }
  const last = a[a.length - 1]
  if (open.n > 0 && last?.endsWith(')')) {
    const cut = last.replace(/\)+$/, '')
    open.n = Math.max(0, open.n - (last.length - cut.length))
    a = cut ? [...a.slice(0, -1), cut] : a.slice(0, -1)
  }
  return a
}

/** Split into simple commands; heredoc bodies are not commands. */
function simpleCommands(cmd: string): Simple[] {
  const { text, bodies } = withoutBodies(cmd)
  const open = { n: 0 }
  const list: Simple[] = []
  let cur: Simple = { argv: [], writes: [], piped: false, heredoc: false }
  let redirect: string | undefined
  const flush = () => {
    cur.argv = bareCommand(cur.argv, open)
    if (cur.argv.length) list.push(cur)
    cur = { argv: [], writes: [], piped: false, heredoc: false }
  }
  for (const t of shellTokens(text)) {
    if ('op' in t) {
      if (t.op === '>' || t.op === '>>' || t.op === '<' || t.op === '<<') {
        redirect = t.op
        continue
      }
      if (t.op === '|') cur.piped = true
      flush()
      continue
    }
    if (redirect) {
      if (redirect === '>' || redirect === '>>') {
        if (!/^\/dev\/null$/.test(t.word) && !/^&?\d$/.test(t.word)) cur.writes.push(t.word)
      }
      const body = redirect === '<<' ? bodies.get(t.word.replace(/^-/, '')) : undefined
      if (body !== undefined) {
        cur.heredoc = true
        cur.body = body
      }
      redirect = undefined
      continue
    }
    cur.argv.push(t.word)
  }
  flush()
  return list
}

/** Programs that only set up the real work ("cd x && ..."): skipped when picking the main command. */
const SETUP = new Set([
  'cd', 'pushd', 'popd', 'export', 'set', 'unset', 'source', '.', 'true', 'false', ':', 'sleep', 'clear', 'wait', 'trap', 'local', 'declare',
  'typeset', 'readonly', 'shopt', 'setopt', 'unsetopt', 'umask', 'ulimit', 'alias', 'eval', 'test', '[', '[[', 'for', 'select', 'case', 'function',
  'done', 'fi', 'esac', '}', ')', 'return', 'exit', 'break', 'continue'])
/** Wrappers that run the next word as the program. */
const WRAPPERS = new Set(['sudo', 'time', 'nohup', 'exec', 'command', 'builtin', 'nice', 'caffeinate', 'stdbuf'])
/** Their flags that take the next word ("nice -n 10 node a.mjs"). */
const WRAPPER_VALUES: Record<string, string[]> = { nice: ['-n'], sudo: ['-u', '-g'], caffeinate: ['-t', '-w'], timeout: ['-k', '-s'], gtimeout: ['-k', '-s'] }

function dropFlags(argv: string[], valued: string[] = []): string[] {
  let a = argv
  while (a.length && a[0]!.startsWith('-')) a = a.slice(valued.includes(a[0]!) ? 2 : 1)
  return a
}

function unwrap(argv: string[]): string[] {
  let a = argv
  for (;;) {
    while (a.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(a[0]!)) a = a.slice(1)
    const p = a[0]
    if (!p) return a
    if (WRAPPERS.has(p)) {
      a = dropFlags(a.slice(1), WRAPPER_VALUES[p])
      continue
    }
    if (p === 'env') {
      a = a.slice(1)
      while (a.length && (a[0]!.startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(a[0]!))) a = a.slice(1)
      continue
    }
    if (p === 'timeout' || p === 'gtimeout') {
      a = dropFlags(a.slice(1), WRAPPER_VALUES[p]).slice(1) // the duration
      continue
    }
    if (p === 'xargs') {
      a = a.slice(1)
      while (a.length && a[0]!.startsWith('-')) a = a.slice(a[0] === '-I' || a[0] === '-n' || a[0] === '-P' ? 2 : 1)
      continue
    }
    return a
  }
}

const program = (argv: string[]): string => baseName(argv[0] ?? '').replace(/\.(exe|cmd|bat)$/i, '').toLowerCase()
/** Arguments that are not flags. */
const operands = (argv: string[]): string[] => argv.slice(1).filter((a) => !a.startsWith('-') && a !== '')

// ---------------------------------------------------------------- URLs

/** "https://api.github.com/repos/a/b/releases" -> "Checked GitHub (a/b)"; any page -> "Read <host/path>". */
export function urlTitle(raw: string, verb: 'read' | 'open' = 'read'): string {
  let u: URL
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`)
  } catch {
    return clipTitle(`Read ${raw}`)
  }
  const host = u.hostname.replace(/^www\./, '')
  const parts = u.pathname.split('/').filter(Boolean)
  if (host === 'api.github.com') {
    if (parts[0] === 'repos' && parts[1] && parts[2]) return clipTitle(`Checked GitHub (${parts[1]}/${parts[2]})`)
    if (parts[0] === 'search') return 'Searched GitHub'
    if (parts[0] === 'users' && parts[1]) return clipTitle(`Checked GitHub (${parts[1]})`)
    return 'Checked GitHub'
  }
  if (host === 'raw.githubusercontent.com' || host === 'gist.githubusercontent.com') {
    const file = parts[parts.length - 1] ?? ''
    if (/^readme(\.\w+)?$/i.test(file)) return 'Read the README'
    return file ? clipTitle(`Read ${file}`) : 'Read a file on GitHub'
  }
  if (host === 'github.com') {
    const [owner, repo, kind, , ...rest] = parts
    if (owner && repo) {
      const file = rest[rest.length - 1]
      if ((kind === 'blob' || kind === 'raw') && file) return /^readme(\.\w+)?$/i.test(file) ? 'Read the README' : clipTitle(`Read ${file}`)
      if (kind === 'releases') return clipTitle(`Checked the releases (${owner}/${repo.replace(/\.git$/, '')})`)
      if (kind === 'issues' || kind === 'pulls' || kind === 'pull') return clipTitle(`Checked GitHub (${owner}/${repo})`)
      return clipTitle(`Checked GitHub (${owner}/${repo.replace(/\.git$/, '')})`)
    }
    return 'Checked GitHub'
  }
  if (host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0') return verb === 'open' ? 'Opened the local site' : 'Checked the local site'
  const path = u.pathname === '/' ? '' : u.pathname.replace(/\/$/, '')
  const where = path.length > 24 ? `${host}/…${path.slice(path.lastIndexOf('/'))}` : `${host}${path}`
  return clipTitle(`${verb === 'open' ? 'Opened' : 'Read'} ${where}`)
}

// ---------------------------------------------------------------- Helm's own CLIs

/** `helm-browser navigate localhost:3000` -> "Opened localhost:3000 in the browser". */
export function browserCommandTitle(cmd: string): string | undefined {
  const m = /^\s*helm-browser(?:\.cmd)?\s+([a-z-]+)\s*(.*)$/.exec(cmd.split('\n')[0] ?? '')
  if (!m) return undefined
  const arg = (m[2] ?? '').split(/\s+(?:&&|;|\|)\s+/)[0]!.replace(/^["']|["']$/g, '').trim()
  switch (m[1]) {
    case 'navigate':
      return arg ? `Opened ${arg} in the browser` : 'Opened a page in the browser'
    case 'snapshot':
      return 'Read the page in the browser'
    case 'page-text':
    case 'read':
    case 'text':
      return 'Read the whole page in the browser'
    case 'batch':
      return 'Did several steps in the browser'
    case 'click':
      return arg && !/^e\d+$/.test(arg) ? `Clicked ${arg} in the browser` : 'Clicked a button or link in the browser'
    case 'type':
      return 'Typed in the browser'
    case 'press':
      return arg ? `Pressed ${arg} in the browser` : 'Pressed a key in the browser'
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
    case 'network-errors':
      return 'Checked the page for network errors'
    case 'wait-for':
      return 'Waited for the page'
    case 'dot-create':
    case 'dot-update':
    case 'dot-group-create':
    case 'dot-group-add':
    case 'dot-group-remove': {
      let input: Record<string, unknown> = {}
      try { input = JSON.parse(arg || (m[2] ?? '').trim().replace(/^'|'$/g, '')) as Record<string, unknown> } catch { /* the plain line below */ }
      return dotTeamTitle(m[1]!.replace(/-/g, '_') as (typeof DOT_TEAM_TOOLS)[number], input && typeof input === 'object' ? input : {})
    }
    case 'dot-message':
    case 'dot-group': {
      let input: Record<string, unknown> = {}
      try { input = JSON.parse(arg || (m[2] ?? '').trim().replace(/^'|'$/g, '')) as Record<string, unknown> } catch { /* the plain line below */ }
      return dotMessageTitle(m[1] === 'dot-message' ? 'dot_message' : 'dot_group', input && typeof input === 'object' ? input : {})
    }
    default:
      return `Used the browser (${m[1]})`
  }
}

/**
 * A dot's message to another dot or a group (dot_message / dot_group): one quiet line, never a card (messages between
 * dots stay inside Helm and never ask).
 */
export function dotMessageTitle(tool: 'dot_message' | 'dot_group', input: Record<string, unknown>): string {
  const s = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 60) : '')
  if (tool === 'dot_message') return s(input.to) ? `Messaged ${s(input.to)}` : `Messaged another ${DOT_NAME.dot}`
  const members = Array.isArray(input.members) ? input.members.map(s).filter(Boolean) : []
  return s(input.name) ? `Messaged the group ${s(input.name)}` : members.length ? `Messaged the group with ${members.join(', ')}` : 'Messaged the group'
}

/** A dot setting up dots and groups (dot_create, dot_update, dot_group_*): one plain line, Claude and Pi alike. */
export const DOT_TEAM_TOOLS = ['dot_create', 'dot_update', 'dot_group_create', 'dot_group_add', 'dot_group_remove'] as const
export function dotTeamTitle(tool: (typeof DOT_TEAM_TOOLS)[number], input: Record<string, unknown>): string {
  const s = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 60) : '')
  switch (tool) {
    case 'dot_create':
      return s(input.name) ? `Created ${s(input.name)}` : `Created a ${DOT_NAME.dot}`
    case 'dot_update':
      return s(input.dot) ? `Updated ${s(input.dot)}` : `Updated a ${DOT_NAME.dot}`
    case 'dot_group_create':
      return s(input.name) ? `Made the group ${s(input.name)}` : 'Made a group'
    case 'dot_group_add':
      return s(input.dot) && s(input.group) ? `Added ${s(input.dot)} to ${s(input.group)}` : `Added a ${DOT_NAME.dot} to a group`
    case 'dot_group_remove':
      return s(input.dot) && s(input.group) ? `Took ${s(input.dot)} out of ${s(input.group)}` : `Took a ${DOT_NAME.dot} out of a group`
  }
}

/** What a knowledge save is about, for titles and approval cards (both brains). */
export interface KnowledgeAddWords {
  base: string
  items: string[]
  made: boolean
}

const knowledgeItem = (item: string): string => {
  if (/^(https?:\/\/|www\.)/i.test(item)) {
    try {
      const u = new URL(/^www\./i.test(item) ? `https://${item}` : item)
      return `${u.hostname.replace(/^www\./, '')}${u.pathname === '/' ? '' : u.pathname}`.slice(0, 40)
    } catch {
      return item.slice(0, 40)
    }
  }
  return baseName(item).slice(0, 50)
}

const shortBase = (name: string): string => (name.length > 40 ? `${name.slice(0, 39)}…` : name)
const itemWords = (n: number): string => `${n} item${n === 1 ? '' : 's'}`

/** The finished step: `Added "rules.pdf" to Hackathon`, `Made Junction ideas and added 2 items`. */
export function knowledgeAddDone(w: KnowledgeAddWords): string {
  const base = shortBase(w.base)
  if (w.made) return `Made ${base} and added ${itemWords(w.items.length)}`
  if (w.items.length === 1) return `Added "${knowledgeItem(w.items[0]!)}" to ${base}`
  return w.items.length ? `Added ${itemWords(w.items.length)} to ${base}` : `Saved to ${base}`
}

/** The approval card: what it wants to do, naming the items and the base. */
export function knowledgeAddAsk(w: KnowledgeAddWords): string {
  const base = shortBase(w.base)
  const what = w.items.length === 1 ? `"${knowledgeItem(w.items[0]!)}"` : itemWords(w.items.length)
  return w.made ? `Add ${what} to ${base} (a new knowledge base if it does not exist)` : `Add ${what} to ${base}`
}

/** The step when nothing went in (refused, denied, or the base does not exist). */
export function knowledgeAddFailed(w: KnowledgeAddWords): string {
  return `Did not save to ${shortBase(w.base)}`
}

/** knowledge_add's input in plain words. */
export function knowledgeAddInput(input: { base?: unknown; paths?: unknown; urls?: unknown; note?: unknown; title?: unknown; create?: unknown }): KnowledgeAddWords {
  const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : [])
  const note = typeof input.note === 'string' && input.note.trim() ? [typeof input.title === 'string' && input.title.trim() ? input.title.trim() : 'a note'] : []
  return { base: typeof input.base === 'string' && input.base.trim() ? input.base.trim() : 'knowledge', items: [...list(input.paths), ...list(input.urls), ...note], made: input.create === true || input.create === 'true' }
}

/** The words of one plain shell command; undefined when it has operators, a redirect, a line break or a substitution. */
function plainShellWords(s: string): string[] | undefined {
  const words: string[] = []
  let word: string | null = null
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!
    if (c === ' ' || c === '\t') {
      if (word !== null) words.push(word)
      word = null
    } else if (c === "'") {
      const end = s.indexOf("'", i + 1)
      if (end < 0) return undefined
      word = (word ?? '') + s.slice(i + 1, end)
      i = end
    } else if (c === '"') {
      let inner = ''
      for (i++; i < s.length && s[i] !== '"'; i++) {
        if (s[i] === '$' || s[i] === '`') return undefined
        if (s[i] === '\\') i++
        inner += s[i] ?? ''
      }
      if (i >= s.length) return undefined
      word = (word ?? '') + inner
    } else if (/[;&|<>()$`\\\n]/.test(c)) return undefined
    else word = (word ?? '') + c
  }
  if (word !== null) words.push(word)
  return words
}

/** `helm-knowledge add --base "X" a.pdf https://y.z` in plain words; undefined for any other command, or more than a plain add. */
export function knowledgeAddCommand(cmd: string): KnowledgeAddWords | undefined {
  if (!/^\s*helm-knowledge(?:\.cmd)?\s+add(?:\s|$)/.test(cmd)) return undefined
  // A single quoted heredoc feeds --note -; nothing may follow it.
  const heredoc = /^([^\n]*?)<<'([A-Za-z_]+)'\n[\s\S]*\n\2\s*$/.exec(cmd)
  const words = plainShellWords(heredoc ? heredoc[1]! : cmd)
  // Chained commands, a redirect or $(...): no friendly words, the card shows the real command.
  if (!words) return undefined
  let base = ''
  let title = ''
  let note = false
  let made = false
  const items: string[] = []
  for (let i = 2; i < words.length; i++) {
    const w = words[i]!
    if (w === '--base') base = words[++i] ?? ''
    else if (w === '--title') title = words[++i] ?? ''
    else if (w === '--note') {
      note = true
      i++
    } else if (w === '--create') made = true
    else items.push(w)
  }
  if (note) items.push(title || 'a note')
  return { base: base || 'knowledge', items, made }
}

/** `helm-knowledge search "refund policy"` -> 'Searched knowledge for "refund policy"'. */
export function knowledgeCommandTitle(cmd: string): string | undefined {
  const adding = knowledgeAddCommand(cmd)
  if (adding) return knowledgeAddDone(adding)
  const m = /^\s*helm-knowledge(?:\.cmd)?\s+([a-z-]+)\s*(.*)$/.exec(cmd.split('\n')[0] ?? '')
  if (!m) return undefined
  const arg = (m[2] ?? '').replace(/--(?:base|limit|offset)\s+(?:"[^"]*"|'[^']*'|\S+)/g, '').trim().replace(/^["']|["']$/g, '')
  switch (m[1]) {
    case 'search':
    case 'find':
      return arg ? `Searched knowledge for "${arg}"` : 'Searched knowledge'
    case 'read':
    case 'open':
      return arg ? `Read ${baseName(arg)} from knowledge` : 'Read a knowledge source'
    case 'add':
      return 'Ran a knowledge command'
    default:
      return 'Listed knowledge sources'
  }
}

/** `helm-sites start my-app --phone` -> "Started the site my-app for the phone" (Claude's Sites tools say the same). */
export function sitesCommandTitle(cmd: string): string | undefined {
  const m = /^\s*helm-sites(?:\.cmd)?\s+([a-z-]+)\s*(.*)$/.exec(cmd.split('\n')[0] ?? '')
  if (!m) return m === null && /^\s*helm-sites(?:\.cmd)?\s*$/.test(cmd) ? 'Listed the sites' : undefined
  const rest = (m[2] ?? '').split(/\s+(?:&&|;|\|)\s+/)[0]!.trim()
  const folder = rest
    .split(/\s+/)
    .filter((a) => a && !a.startsWith('-'))
    .map((a) => a.replace(/^["']|["']$/g, ''))[0]
  const where = folder && folder !== '.' ? ` ${baseName(folder)}` : ''
  switch (m[1]) {
    case 'start':
      return /--phone\b/.test(rest) ? `Started the site${where} for the phone` : `Started the site${where}`
    case 'stop':
      return /--all\b/.test(rest) ? 'Stopped every site' : `Stopped the site${where}`
    case 'status':
      return 'Checked the site'
    case 'logs':
      return "Read the site's log"
    default:
      return 'Listed the sites'
  }
}

/** `helm-web fetch <url>` / `helm-web search <query>` (one or several in one step). */
export function webCommandTitle(cmd: string): string | undefined {
  const calls = simpleCommands(cmd)
    .map((c) => unwrap(c.argv))
    .filter((a) => /^helm-web(\.cmd)?$/i.test(baseName(a[0] ?? '')))
  if (!calls.length) return undefined
  const titles = calls.map((a) => {
    const [, sub, ...rest] = a
    // Flags and their values (--max 30000) are not part of the target.
    const arg = rest.filter((x, i) => !x.startsWith('--') && rest[i - 1] !== '--max').join(' ')
    if (sub === 'search') return arg ? `Searched the web for "${clipTitle(arg, 30)}"` : 'Searched the web'
    if (sub === 'fetch' || sub === 'read' || sub === 'get') return arg ? urlTitle(arg) : 'Read a web page'
    return 'Used the web tool'
  })
  return titles.length === 1 ? titles[0] : `${titles[0]} + ${titles.length - 1} more`
}

// ---------------------------------------------------------------- the main mapping

export interface CommandDescription {
  title: string
  /** false = the generic fallback ("Ran ffmpeg on clip.mp4"); an engine may prefer the AI's own description then. */
  known: boolean
}

/** The title of a command with nothing to name. */
export const GENERIC_COMMAND = 'Ran a command'

const TEST_RUNNERS = new Set(['pytest', 'vitest', 'jest', 'mocha', 'rspec', 'phpunit', 'playwright'])
const READERS = new Set(['cat', 'head', 'tail', 'less', 'more', 'bat', 'nl', 'strings', 'hexdump', 'xxd', 'od', 'file', 'stat', 'plutil'])
const LISTERS = new Set(['ls', 'find', 'tree', 'du', 'fd', 'exa', 'eza', 'dir'])
const SEARCHERS = new Set(['rg', 'grep', 'egrep', 'fgrep', 'ag', 'ack', 'git-grep'])
const PROCESSORS = new Set(['jq', 'yq', 'awk', 'sort', 'uniq', 'cut', 'tr', 'wc', 'column', 'base64', 'shasum', 'md5'])

function firstFile(args: string[]): string | undefined {
  return args.find((a) => !/^[+-]/.test(a) && !/^\d+(,\d+)?p?$/.test(a) && !/^\d+$/.test(a))
}

function pkgScript(pm: string, args: string[]): CommandDescription | undefined {
  const ops = operands([pm, ...args])
  let sub = ops[0]
  let script = sub
  if (sub === 'run' || sub === 'run-script') script = ops[1]
  if (!sub) return { title: pm === 'npm' ? 'Ran npm' : `Ran ${pm}`, known: false }
  if (['install', 'i', 'ci', 'add'].includes(sub)) {
    const pkgs = ops.slice(1)
    return { title: pkgs.length ? clipTitle(`Installed ${pkgs.length === 1 ? pkgs[0] : `${pkgs[0]} and ${pkgs.length - 1} more`}`) : 'Installed packages', known: true }
  }
  if (['uninstall', 'remove', 'rm'].includes(sub)) return { title: 'Removed packages', known: true }
  if (sub === 'test' || sub === 't' || /^test(:|$)/.test(script ?? '')) return { title: 'Ran the tests', known: true }
  switch (script) {
    case 'dev':
    case 'start':
    case 'serve':
    case 'preview':
      return { title: 'Started the site', known: true }
    case 'build':
      return { title: 'Built the project', known: true }
    case 'lint':
      return { title: 'Checked the code style', known: true }
    case 'typecheck':
    case 'tsc':
    case 'check':
      return { title: 'Checked the code for errors', known: true }
    case 'format':
    case 'fmt':
      return { title: 'Tidied the code formatting', known: true }
    case 'deploy':
      return { title: 'Deployed the site', known: true }
  }
  if (sub === 'outdated') return { title: 'Checked for package updates', known: true }
  if (sub === 'audit') return { title: 'Checked packages for security issues', known: true }
  if (sub === 'view' || sub === 'info' || sub === 'show') return { title: clipTitle(`Looked up ${ops[1] ?? 'a package'}`), known: true }
  return { title: clipTitle(`Ran the ${script ?? sub} script`), known: true }
}

function gitTitle(args: string[]): CommandDescription {
  const ops = args.filter((a, i) => !(a.startsWith('-') || (i > 0 && args[i - 1] === '-C')))
  const sub = ops[0]
  const t = (title: string) => ({ title: clipTitle(title), known: true })
  switch (sub) {
    case 'clone': {
      const url = args.find((x) => /:\/\/|^git@|\.git$/.test(x))
      const repo = url ? /([^/:]+\/[^/]+?)(?:\.git)?\/?$/.exec(url)?.[1] : undefined
      return t(repo ? `Downloaded the code (${repo})` : 'Downloaded the code')
    }
    case 'status':
      return t('Checked what changed')
    case 'diff':
    case 'show':
      return t('Looked at the changes')
    case 'log':
    case 'shortlog':
    case 'reflog':
      return t('Looked at the history')
    case 'add':
      return t('Got files ready to save')
    case 'commit':
      return t('Made a git save')
    case 'push':
      return t('Pushed to GitHub')
    case 'pull':
    case 'fetch':
      return t('Got the latest code')
    case 'checkout':
    case 'switch':
      return t(args.includes('-b') || args.includes('-c') ? 'Made a new branch' : 'Switched branch')
    case 'branch':
      return t('Checked the branches')
    case 'merge':
    case 'rebase':
      return t('Merged changes')
    case 'stash':
      return t('Set changes aside')
    case 'reset':
    case 'restore':
    case 'revert':
      return t('Undid changes')
    case 'remote':
      return t('Checked where the code lives')
    case 'init':
      return t('Started a git repo')
    case 'grep':
      return t(ops[1] ? `Searched for "${clipTitle(ops[1], 30)}"` : 'Searched the code')
    case 'ls-files':
    case 'ls-tree':
      return t('Looked through the files')
    case 'rev-parse':
    case 'config':
    case 'describe':
      return t('Checked the git setup')
    default:
      return t(sub ? `Ran git ${sub}` : 'Ran git')
  }
}

/** Node and Python flags whose next word is not the script ("node --import ./hook.mjs check.mjs"). */
const SCRIPT_VALUES = new Set(['--import', '--require', '-r', '--loader', '--experimental-loader', '--env-file', '-W', '-X'])

/** Python/Node one-liners: what the script is for. */
function scriptTitle(prog: string, args: string[], whole: string, heredoc: boolean): CommandDescription {
  const inline = args.includes('-c') || args.includes('-e') || args.includes('--eval') || args.includes('-') || heredoc
  if (args[0] === '-m') {
    const mod = args[1] ?? ''
    if (mod === 'pytest' || mod === 'unittest') return { title: 'Ran the tests', known: true }
    if (mod === 'pip') return { title: 'Installed Python packages', known: true }
    if (mod === 'http.server') return { title: 'Started the site', known: true }
    if (mod === 'venv') return { title: 'Made a Python environment', known: true }
    if (mod === 'json.tool') return { title: 'Processed the results', known: true }
    return { title: clipTitle(`Ran ${mod}`), known: true }
  }
  if (inline) {
    if (/json|csv|yaml|\bloads?\(|JSON\.parse|sys\.stdin|readFileSync|process\.stdin/.test(whole)) return { title: 'Processed the results', known: true }
    return { title: prog.startsWith('node') ? 'Ran a quick script' : 'Ran a quick Python script', known: true }
  }
  if (prog === 'node' && args.includes('--test')) return { title: 'Ran the tests', known: true }
  const file = operands([prog, ...args.filter((a, i) => !SCRIPT_VALUES.has(args[i - 1] ?? '') || a.startsWith('-'))])[0]
  return { title: file ? clipTitle(`Ran ${baseName(file)}`) : prog.startsWith('node') ? 'Ran Node' : 'Ran Python', known: true }
}

function filesTitle(verb: string, files: string[]): string {
  if (!files.length) return `${verb} files`
  const [a, ...rest] = files.map(baseName)
  return clipTitle(rest.length ? `${verb} ${a} and ${rest.length} more` : `${verb} ${a}`)
}

/** One simple command -> a title (undefined = not worth a title on its own, e.g. `echo ---`). */
function describeSimple(c: Simple, whole: string): CommandDescription | undefined {
  const argv = unwrap(c.argv)
  const prog = program(argv)
  const args = argv.slice(1)
  const ops = operands(argv)
  if (!prog) return undefined
  if (c.writes.length && (READERS.has(prog) || prog === 'echo' || prog === 'printf')) return { title: filesTitle('Wrote', c.writes), known: true }
  if (args.length === 1 && (args[0] === '--version' || args[0] === '-V' || args[0] === 'version' || (args[0] === '-v' && !LISTERS.has(prog)))) {
    return { title: 'Checked the installed tools', known: true }
  }

  // Their titles read flags with quotes (--name "Read the header"): use the original text.
  const raw = (name: string) => whole.slice(Math.max(0, whole.indexOf(name)))
  if (prog === 'helm-browser') return { title: browserCommandTitle(raw('helm-browser')) ?? 'Used the browser', known: true }
  if (prog === 'helm-sites') return { title: sitesCommandTitle(raw('helm-sites')) ?? 'Listed the sites', known: true }
  if (prog === 'helm-knowledge') return { title: knowledgeCommandTitle(raw('helm-knowledge')) ?? 'Used knowledge', known: true }
  if (prog === 'helm-web') return { title: webCommandTitle(argv.join(' ')) ?? 'Used the web tool', known: true }
  if (prog === 'helm-computer') return { title: computerCommandTitle(raw('helm-computer')) ?? 'Used the computer', known: true }

  if (prog === 'curl' || prog === 'wget' || prog === 'http' || prog === 'https' || prog === 'xh') {
    const url = args.find((a) => /^(https?:\/\/|localhost|127\.0\.0\.1|[\w-]+\.[\w.-]+\/)/i.test(a)) ?? args.find((a) => /^[\w-]+(\.[\w-]+)+(:\d+)?(\/|$)/.test(a))
    const method = args[args.indexOf('-X') + 1] ?? args[args.indexOf('--request') + 1]
    if (url && args.some((a) => a === '-X' || a === '--request') && method && !/^get$/i.test(method)) {
      try {
        const host = new URL(/^https?:/.test(url) ? url : `https://${url}`).hostname
        return { title: clipTitle(`Sent a request to ${host}`), known: true }
      } catch {
        return { title: 'Sent a web request', known: true }
      }
    }
    // A program or archive being saved is a download; a text file saved to read later is still "Read".
    if (url && /\.(zip|dmg|pkg|tar|tgz|gz|xz|bz2|7z|exe|msi|appimage|deb|rpm|iso|png|jpe?g|gif|webp|mp4|mov|mp3|wav|pdf|ttf|otf|woff2?)(\?|$)/i.test(url)) {
      return { title: clipTitle(`Downloaded ${baseName(url.split('?')[0]!)}`), known: true }
    }
    return { title: url ? urlTitle(url) : 'Read a web page', known: true }
  }
  if (prog === 'git') return gitTitle(args)
  if (prog === 'gh') {
    const repo = args.find((a) => /^[\w.-]+\/[\w.-]+$/.test(a))
    if (args[0] === 'repo' && args[1] === 'clone') return { title: repo ? `Downloaded the code (${repo})` : 'Downloaded the code', known: true }
    if (args[0] === 'api') {
      const path = args.find((a) => /^\/?repos\//.test(a))
      if (path) return { title: urlTitle(`https://api.github.com/${path.replace(/^\//, '')}`), known: true }
    }
    if (args[0] === 'pr') return { title: 'Checked pull requests', known: true }
    if (args[0] === 'issue') return { title: 'Checked issues', known: true }
    if (args[0] === 'release') return { title: 'Checked the releases', known: true }
    if (args[0] === 'search') return { title: 'Searched GitHub', known: true }
    return { title: repo ? clipTitle(`Checked GitHub (${repo})`) : 'Checked GitHub', known: true }
  }
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(prog)) {
    if (!operands(argv).length && prog === 'yarn') return { title: 'Installed packages', known: true }
    return pkgScript(prog, args)
  }
  if (prog === 'npx' || prog === 'bunx' || prog === 'pnpx') {
    const tool = operands(argv)[0]
    if (!tool) return { title: 'Ran a tool', known: true }
    if (TEST_RUNNERS.has(tool)) return { title: 'Ran the tests', known: true }
    if (tool === 'tsc') return { title: 'Checked the code for errors', known: true }
    if (tool === 'vite' || tool === 'next' || tool === 'serve' || tool === 'http-server') return operands(argv)[1] === 'build' ? { title: 'Built the project', known: true } : { title: 'Started the site', known: true }
    if (tool === 'prettier') return { title: 'Tidied the code formatting', known: true }
    if (tool === 'eslint') return { title: 'Checked the code style', known: true }
    if (tool === 'vercel' || tool === 'netlify') return { title: 'Deployed the site', known: true }
    return { title: clipTitle(`Ran ${tool}`), known: true }
  }
  if (TEST_RUNNERS.has(prog)) return { title: 'Ran the tests', known: true }
  if (prog === 'cargo' || prog === 'go' || prog === 'swift' || prog === 'dotnet' || prog === 'mvn' || prog === 'gradle' || prog === 'flutter') {
    const sub = ops[0]
    if (sub === 'test') return { title: 'Ran the tests', known: true }
    if (sub === 'build' || sub === 'compile') return { title: 'Built the project', known: true }
    if (sub === 'run') return { title: 'Ran the app', known: true }
    if (sub === 'install' || sub === 'add' || sub === 'get') return { title: 'Installed packages', known: true }
    return { title: clipTitle(`Ran ${prog}${sub ? ` ${sub}` : ''}`), known: true }
  }
  if (prog === 'make' || prog === 'cmake' || prog === 'ninja' || prog === 'xcodebuild') {
    return ops[0] === 'test' ? { title: 'Ran the tests', known: true } : { title: 'Built the project', known: true }
  }
  if (prog === 'tsc') return { title: 'Checked the code for errors', known: true }
  if (prog === 'eslint') return { title: 'Checked the code style', known: true }
  if (prog === 'prettier') return { title: 'Tidied the code formatting', known: true }
  if (/^python(\d(\.\d+)?)?$/.test(prog) || prog === 'py' || prog === 'node' || prog === 'deno' || prog === 'bun' || prog === 'ruby' || prog === 'perl') {
    return scriptTitle(prog, args, whole, c.heredoc)
  }
  if (prog === 'pip' || prog === 'pip3' || prog === 'uv' || prog === 'pipx') return { title: ops[0] === 'install' || ops[0] === 'add' || ops[0] === 'pip' ? 'Installed Python packages' : clipTitle(`Ran ${prog} ${ops[0] ?? ''}`), known: true }
  if (prog === 'brew' || prog === 'apt' || prog === 'apt-get' || prog === 'winget' || prog === 'choco' || prog === 'port') {
    if (ops[0] === 'install' || ops[0] === 'reinstall') return { title: clipTitle(ops[1] ? `Installed ${ops.slice(1).join(', ')}` : 'Installed a program'), known: true }
    if (ops[0] === 'list' || ops[0] === 'info' || ops[0] === 'search') return { title: 'Checked installed programs', known: true }
    return { title: clipTitle(`Ran ${prog} ${ops[0] ?? ''}`), known: true }
  }
  if (READERS.has(prog) || (prog === 'sed' && !args.some((a) => a.startsWith('-i')))) {
    const files = prog === 'sed' ? args.filter((a) => !a.startsWith('-')).slice(1) : args.filter((a) => !a.startsWith('-') && !/^\d+$/.test(a))
    const clean = files.filter((f) => firstFile([f]))
    if (!clean.length) return c.heredoc ? undefined : prog === 'sed' ? { title: 'Processed the results', known: true } : undefined
    if (c.writes.length) return { title: filesTitle('Wrote', c.writes), known: true }
    return { title: filesTitle('Read', clean), known: true }
  }
  if (prog === 'sed' || prog === 'perl') return { title: filesTitle('Edited', args.filter((a) => !a.startsWith('-')).slice(1)), known: true }
  if (prog === 'wc') {
    const files = ops
    return { title: files.length ? filesTitle('Counted lines in', files) : 'Counted the results', known: true }
  }
  if (LISTERS.has(prog)) {
    const dir = ops.find((a) => !/^[*.]?\*/.test(a) && a !== '.' && a !== './' && !/^\d+$/.test(a))
    if (prog === 'du') return { title: 'Checked folder sizes', known: true }
    return { title: dir && prog !== 'find' ? clipTitle(`Looked through ${baseName(dir)}`) : 'Looked through the folder', known: true }
  }
  if (SEARCHERS.has(prog)) {
    const valued = new Set(['-e', '--regexp', '-g', '--glob', '-t', '--type', '-A', '-B', '-C', '-m', '--max-count', '--include', '--exclude', '-f', '--max-depth'])
    let pattern: string | undefined
    for (let i = 1; i < argv.length; i++) {
      const a = argv[i]!
      if (a === '-e' || a === '--regexp') {
        pattern = argv[i + 1]
        break
      }
      if (valued.has(a)) {
        i++
        continue
      }
      if (a.startsWith('-')) continue
      pattern = a
      break
    }
    if (!pattern) return c.piped || operands(argv).length === 0 ? undefined : { title: 'Searched the files', known: true }
    const plain = pattern.replace(/\\\|/g, ' or ').replace(/\|/g, ' or ').replace(/\\b|\\s\+?|\\w\+?|\\\.|\^|\$|\\/g, '').trim()
    return { title: `Searched for "${clipTitle(plain || pattern, 30)}"`, known: true }
  }
  if (PROCESSORS.has(prog)) return { title: 'Processed the results', known: true }
  if (prog === 'rm' || prog === 'rmdir' || prog === 'trash' || prog === 'unlink' || prog === 'del') return { title: filesTitle('Deleted', ops), known: true }
  if (prog === 'mv' || prog === 'move' || prog === 'ren') return { title: filesTitle('Moved', ops.slice(0, -1)), known: true }
  if (prog === 'cp' || prog === 'copy' || prog === 'rsync' || prog === 'ditto') return { title: filesTitle('Copied', ops.slice(0, -1)), known: true }
  if (prog === 'mkdir') return { title: ops.length ? filesTitle('Made the folder', ops) : 'Made a folder', known: true }
  if (prog === 'touch') return { title: filesTitle('Made', ops), known: true }
  if (prog === 'chmod' || prog === 'chown' || prog === 'xattr') return { title: 'Changed file permissions', known: true }
  if (prog === 'ln') return { title: 'Linked a file', known: true }
  if (prog === 'tar' || prog === 'unzip' || prog === 'gunzip' || prog === '7z' || prog === 'zip') {
    const archive = ops.find((a) => /\.(zip|tar|tgz|gz|bz2|xz|7z)$/i.test(a))
    if (prog === 'zip' || args.some((a) => /^-?c/.test(a) && prog === 'tar')) return { title: archive ? clipTitle(`Packed ${baseName(archive)}`) : 'Packed files', known: true }
    return { title: archive ? clipTitle(`Unpacked ${baseName(archive)}`) : 'Unpacked files', known: true }
  }
  if (prog === 'echo' || prog === 'printf' || prog === 'tee') {
    if (c.writes.length) return { title: filesTitle('Wrote', c.writes), known: true }
    if (prog === 'tee' && ops.length) return { title: filesTitle('Wrote', ops), known: true }
    return undefined
  }
  if (prog === 'open' || prog === 'xdg-open' || prog === 'start') {
    const t = ops[0]
    if (!t) return { title: 'Opened something', known: true }
    if (/^https?:/.test(t)) return { title: urlTitle(t, 'open'), known: true }
    return { title: clipTitle(`Opened ${baseName(t)}`), known: true }
  }
  if (prog === 'kill' || prog === 'pkill' || prog === 'killall' || prog === 'taskkill') return { title: 'Stopped a running program', known: true }
  if (prog === 'ps' || prog === 'lsof' || prog === 'pgrep' || prog === 'top' || prog === 'netstat') return { title: "Checked what's running", known: true }
  if (prog === 'type' && ops[0] && /[\\/]|\.\w+$/.test(ops[0])) return { title: filesTitle('Read', ops), known: true }
  if (prog === 'which' || prog === 'whereis' || prog === 'type' || prog === 'where') return { title: ops[0] ? clipTitle(`Checked for ${ops[0]}`) : 'Checked installed programs', known: true }
  if (prog === 'pwd') return { title: 'Checked the folder', known: true }
  if (prog === 'date' || prog === 'cal') return { title: 'Checked the date', known: true }
  if (prog === 'uname' || prog === 'sw_vers' || prog === 'sysctl' || prog === 'system_profiler' || prog === 'arch' || prog === 'df' || prog === 'free' || prog === 'hostname' || prog === 'whoami') return { title: 'Checked the computer', known: true }
  if (prog === 'diff' || prog === 'cmp') return { title: 'Compared files', known: true }
  if (prog === 'ssh' || prog === 'scp') return { title: 'Connected to another computer', known: true }
  if (prog === 'docker' || prog === 'docker-compose' || prog === 'podman') return { title: clipTitle(`Ran Docker${ops[0] ? ` ${ops[0]}` : ''}`), known: true }
  if (prog === 'sqlite3' || prog === 'psql' || prog === 'mysql') return { title: 'Queried the database', known: true }
  if (prog === 'ffmpeg' || prog === 'ffprobe' || prog === 'sips' || prog === 'convert' || prog === 'magick') {
    const input = args[args.indexOf('-i') + 1] ?? ops.find((a) => /\.\w{2,4}$/.test(a))
    const verb = prog === 'ffprobe' ? 'Checked' : 'Converted'
    return { title: input ? clipTitle(`${verb} ${baseName(input)}`) : `${verb} a media file`, known: true }
  }
  if (prog === 'vercel' || prog === 'netlify') return { title: 'Deployed the site', known: true }
  if (prog === 'supabase') return { title: 'Ran Supabase', known: true }
  if (prog === 'claude' || prog === 'pi') return { title: 'Asked another AI', known: true }
  if (prog === 'bash' || prog === 'sh' || prog === 'zsh' || prog === 'pwsh' || prog === 'powershell' || prog === 'cmd') {
    const file = ops.find((a) => /\.(sh|ps1|bat|cmd)$/i.test(a))
    if (file) return { title: clipTitle(`Ran ${baseName(file)}`), known: true }
    // "-c", "-lc", "-Command", "/c": the command itself comes next.
    const at = args.findIndex((a) => /^(-[a-z]*c|-command|\/c)$/i.test(a))
    if (at >= 0) return args[at + 1] ? describeCommand(prog === 'cmd' ? args.slice(at + 1).join(' ') : args[at + 1]!) : undefined
    if (c.body?.trim()) return describeCommand(c.body)
    const script = args.find((a, i) => !/^[-+]/.test(a) && !/^[-+]\w*[oO]$/.test(args[i - 1] ?? ''))
    return script && PLAIN_WORD.test(baseName(script)) ? { title: scriptName(script), known: true } : undefined
  }
  if (prog.startsWith('./') || /\.(sh|py|js|mjs|rb)$/.test(prog)) return { title: clipTitle(`Ran ${prog.replace(/^\.\//, '')}`), known: true }
  if (/^(get-childitem|ls|dir)$/i.test(prog)) return { title: 'Looked through the folder', known: true }
  if (/^get-content$/i.test(prog)) return { title: filesTitle('Read', ops), known: true }
  // Fallback: the program + its main target, short.
  const target = safeTarget(argv)
  // "$NODE check.mjs": the program's own name is not known here.
  if (!PLAIN_WORD.test(prog)) return target ? { title: clipTitle(`Ran ${target}`), known: false } : undefined
  if (!target && /^\.{1,2}\/|(^|\/)scripts\//.test(argv[0]!)) return { title: scriptName(argv[0]!), known: false }
  return { title: clipTitle(target ? `Ran ${prog} on ${target}` : `Ran ${prog}`), known: false }
}

const PLAIN_WORD = /^[\w.@+-]+$/

/** A script with no file ending: "scripts/build" -> "Ran the build script". */
function scriptName(path: string): string {
  const name = baseName(path)
  return clipTitle(name.includes('.') ? `Ran ${name}` : `Ran the ${name} script`)
}

/** Programs and flags that take a password or key: what follows them is never shown. */
const SECRET_WORD = /pass|pwd|secret|token|key|auth|cred|login|bearer|header|^-[puH]$/i

/**
 * The first argument that is safe to show: a file, a plain word or a site's name. Never a flag's
 * value (unless it is clearly a file), never anything near a password or key, never a random-looking word.
 */
function safeTarget(argv: string[]): string | undefined {
  if (SECRET_WORD.test(program(argv))) return undefined
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i]!
    const before = argv[i - 1]!
    if (SECRET_WORD.test(a) && !/[\\/.]/.test(a)) {
      if (!a.startsWith('-')) return undefined // "tool login ..."
      continue
    }
    if (!a || /^[-+]/.test(a) || /^\d+$/.test(a) || (i > 1 && SECRET_WORD.test(before) && before.startsWith('-'))) continue
    if (/^https?:\/\//.test(a)) {
      try {
        return new URL(a).hostname.replace(/^www\./, '')
      } catch {
        continue
      }
    }
    const name = baseName(a)
    if (!/^[\w.@ +-]+$/.test(name) || /^(sk|pk|ghp|gho|xox\w|github_pat)[-_]/i.test(name)) continue
    if (/^[\w@ +-][\w.@ +-]*\.[a-z]\w{0,4}$/i.test(name) && name.length <= 60) return name
    if (before.startsWith('-') && i > 1) continue
    if (/^[A-Za-z][A-Za-z_-]{0,23}$/.test(name) || (/[\\/]/.test(a) && name.length <= 24)) return name
  }
  return undefined
}

/**
 * The short form of a command Helm has no title for: its program and first plain argument
 * ("source shop.env"), for the "Still running" line. Undefined when there is nothing safe to name.
 */
export function shortCommand(command: string): string | undefined {
  const list = simpleCommands(command).map((c) => unwrap(c.argv)).filter((a) => a.length > 0)
  const argv = list.find((a) => !SETUP.has(program(a))) ?? list.find((a) => !['set', 'cd', 'export'].includes(program(a))) ?? list[0]
  if (!argv) return undefined
  const prog = program(argv)
  if (!/^\w[\w.+-]*$/.test(prog)) return undefined
  const target = safeTarget(argv)
  return clipTitle(target ? `${prog} ${target}` : prog)
}

/**
 * A shell command in plain English. The main command of a chain wins ("cd x && cat a"
 * -> "Read a"); a pipeline is named after its first command ("curl ... | python3 -c"
 * -> "Checked GitHub (a/b)"). Several reads in a row are counted ("Read a.md and 2 more").
 */
export function describeCommand(command: string): CommandDescription {
  const cmd = command.trim()
  if (!cmd) return { title: GENERIC_COMMAND, known: false }
  const web = /^\s*(?:cd\s+\S+\s*&&\s*)?helm-web(?:\.cmd)?\s/.test(cmd) ? webCommandTitle(cmd) : undefined
  if (web) return { title: web, known: true }
  const list = simpleCommands(cmd)
  const titles: Ranked[] = []
  // The part that names the pipeline being read: later parts count only when they do the work ("cat a.json | ./import").
  let pipe: Ranked | undefined
  let inPipe = false
  for (const c of list) {
    const head = inPipe ? pipe : undefined
    inPipe = c.piped
    if (!head) pipe = undefined
    const prog = program(unwrap(c.argv))
    if (SETUP.has(prog)) continue
    const d = describeSimple(c, cmd)
    if (!d) continue
    const t = { ...d, rank: rank(d, prog, unwrap(c.argv)) }
    if (head && (head.rank >= WORK || t.rank < WORK)) continue
    pipe = t
    titles.push(t)
  }
  if (!titles.length) {
    // Nothing but preparing parts: the one that takes the longest names it.
    const progs = list.map((c) => program(unwrap(c.argv)))
    if (progs.includes('sleep') || progs.includes('wait')) return { title: 'Waited a moment', known: true }
    if (progs.includes('echo') || progs.includes('printf')) return { title: 'Printed a note', known: true }
    if (progs.length && progs.every((p) => p === 'cd' || p === 'pushd' || p === 'popd')) return { title: 'Changed folder', known: true }
    return { title: GENERIC_COMMAND, known: false }
  }
  const first = titles[0]!
  // "Read a.md" + "Read b.md" -> "Read a.md and 1 more"; mixed steps keep the first title.
  const sameVerb = titles.filter((t) => t.title.split(' ')[0] === first.title.split(' ')[0])
  if (titles.length > 1 && sameVerb.length === titles.length && first.title.startsWith('Read ') && !/ and \d+ more$/.test(first.title) && first.title !== 'Read the README') {
    return { title: clipTitle(`${first.title} and ${titles.length - 1} more`), known: first.known }
  }
  // The main step of a chain: "rm -rf x && git clone ..." is a download, not a delete.
  let best = first
  for (const t of titles) if (t.rank > best.rank) best = t
  return { title: best.title, known: best.known }
}

type Ranked = CommandDescription & { rank: number }

/** Parts that only look at something or write a small file: over in a moment, so a part that does the work names the step. */
const QUICK = new Set([...READERS, ...LISTERS, ...SEARCHERS, ...PROCESSORS, 'sed', 'echo', 'printf', 'tee', 'pwd', 'date', 'cal', 'which', 'whereis', 'where', 'type',
  'uname', 'sw_vers', 'sysctl', 'arch', 'df', 'free', 'hostname', 'whoami', 'xcode-select', 'ps', 'lsof', 'pgrep', 'kill', 'pkill', 'killall', 'chmod', 'chown', 'xattr', 'ln', 'diff', 'cmp'])
const SLOW_GIT = new Set(['clone', 'fetch', 'pull', 'push', 'merge', 'rebase', 'commit', 'bisect', 'gc', 'submodule', 'lfs'])
const WORK = 3

/** How much a step says about the work (higher wins in a chain; the first one on a tie). */
function rank(d: CommandDescription, prog: string, argv: string[]): number {
  if (d.known && /^(Downloaded|Checked GitHub|Checked the releases|Searched GitHub|Searched the web|Ran the tests|Built|Installed|Started the site|Deployed|Made a git save|Pushed)/.test(d.title)) return 4
  if (/^(Deleted|Moved|Copied|Made the folder|Made |Printed|Waited|Changed folder)/.test(d.title)) return 1
  if (QUICK.has(prog) || /^(Checked the installed tools|Processed the results)$/.test(d.title)) return 2
  if (prog === 'git' && !argv.some((a) => SLOW_GIT.has(a))) return 2
  return WORK
}

/** Just the title (see describeCommand). */
/** The words on a shell step's row when its time limit stopped it. */
export function cutOffLabel(seconds: number): string {
  const s = Math.round(seconds)
  const when = s < 60 ? `${s}s` : s % 60 === 0 ? `${s / 60}m` : `${Math.floor(s / 60)}m ${s % 60}s`
  return `Cut off after ${when}: it stopped responding`
}

/** That label, when a step's error text carries it. */
export function cutOffFrom(text: string): string | undefined {
  return /Cut off after [^:\n]+: it stopped responding/.exec(text)?.[0]
}

export function commandTitle(command: string): string {
  return describeCommand(command).title
}

/** Title for Claude's WebFetch / WebSearch and Pi's helm-web (shared wording). */
export function webToolTitle(kind: 'fetch' | 'search', arg: string | undefined): string {
  if (kind === 'search') return arg ? `Searched the web for "${clipTitle(arg, 30)}"` : 'Searched the web'
  return arg ? urlTitle(arg) : 'Read a web page'
}

// ---------------------------------------------------------------- computer use (helm-computer / mcp__helm-computer__computer)

/** One action of a computer batch, with the element's name when Helm knows it (after the helper resolved it). */
export interface ComputerStepAction {
  do: string
  label?: string | null
  keys?: string
  path?: string[] | string
  app?: string
}

const lowerFirst = (s: string) => (s ? s.charAt(0).toLowerCase() + s.slice(1) : s)

function computerPhrase(a: ComputerStepAction): string {
  switch (canonicalDo(a.do, a as { id?: unknown; x?: unknown })) {
    case 'draw': return 'Drew'
    case 'drag': return 'Dragged'
    case 'click':
      return 'Clicked'
    case 'double_click':
      return 'Double-clicked'
    case 'right_click':
      return 'Right-clicked'
    case 'type':
      return 'Typed'
    case 'key':
      return a.keys ? `Pressed ${keyLabel(a.keys)}` : 'Pressed a key'
    case 'scroll':
      return 'Scrolled'
    case 'menu': {
      const path = Array.isArray(a.path) ? a.path : typeof a.path === 'string' ? a.path.split('>').map((x) => x.trim()) : []
      return path.length ? `Chose ${clipTitle(path.join(' > '), 28)}` : 'Chose a menu item'
    }
    case 'open_app':
      return `Opened ${a.app ?? 'an app'}`
    case 'focus_app':
      return `Switched to ${a.app ?? 'an app'}`
    case 'wait_for':
    case 'wait':
      return 'Waited'
    default:
      return 'Used the computer'
  }
}

/** "A", "A and b", "A, b and c", "A, b, c and more". */
function joinPhrases(phrases: string[]): string {
  const [first, ...rest] = phrases
  const tail = rest.slice(0, 2).map(lowerFirst)
  if (rest.length > 2) return `${[first, ...tail].join(', ')} and more`
  if (tail.length === 0) return first ?? ''
  return `${[first, ...tail.slice(0, -1)].join(', ')} and ${tail[tail.length - 1]}`
}

/**
 * A computer step in plain words: "Looked at Notes", "Clicked in Notes",
 * "Typed and pressed ⌘S in TextEdit", "Opened TextEdit", "Took a screenshot of Notes".
 * While it runs the chat shows it in the present tense (computerLiveTitle).
 */
export function computerTitle(raw: { action?: string; app?: string; words?: string; actions?: ComputerStepAction[] } | undefined): string {
  const input = canonicalComputerInput(raw) as { action?: string; app?: string; words?: string; actions?: ComputerStepAction[] } | undefined
  const app = input?.app?.trim()
  const where = app ? ` in ${app}` : ''
  switch (input?.action) {
    case 'do':
      return app ? `Used ${app}` : 'Used the computer'
    case 'apps':
      return 'Checked the open apps'
    case 'sign_in':
      return 'Sign in'
    case 'find':
      return clipTitle(`Looked for ${input.words?.trim() || 'something'}${where}`, 60)
    case 'tree':
      return app ? `Looked at ${app}` : 'Looked at the app in front'
    case 'shot':
      return app ? `Took a screenshot of ${app}` : 'Looked at the screen'
    case 'act': {
      const acts = (input?.actions ?? []).filter((a) => canonicalDo(a.do) !== 'wait')
      if (!acts.length) return app ? `Used ${app}` : 'Used the computer'
      const phrases: string[] = []
      for (const a of acts) {
        const p = computerPhrase({ ...a, app: a.app ?? app })
        if (!phrases.includes(p)) phrases.push(p)
      }
      // "Opened Notes" needs no "in Notes".
      const first = canonicalDo(acts[0]!.do)
      const opensApp = first === 'open_app' || first === 'focus_app'
      const title = joinPhrases(phrases)
      const appName = (opensApp ? (acts[0]!.app ?? app) : app) ?? ''
      return clipTitle(opensApp && phrases.length === 1 ? title : `${title}${appName ? ` in ${appName}` : where}`, 60)
    }
    default:
      return 'Used the computer'
  }
}

const LIVE: Record<string, string> = {
  looked: 'looking',
  checked: 'checking',
  took: 'taking',
  drew: 'drawing',
  dragged: 'dragging',
  clicked: 'clicking',
  'double-clicked': 'double-clicking',
  'right-clicked': 'right-clicking',
  typed: 'typing',
  pressed: 'pressing',
  scrolled: 'scrolling',
  chose: 'choosing',
  opened: 'opening',
  switched: 'switching',
  waited: 'waiting',
  used: 'using'
}

/** A running computer step in the present tense: "Clicked in Notes" -> "Clicking in Notes". */
export function computerLiveTitle(title: string): string {
  return title.replace(/(^|, | and )(double-clicked|right-clicked|looked|checked|took|drew|dragged|clicked|typed|pressed|scrolled|chose|opened|switched|waited|used)(?=[ ,])/gi, (_m, lead: string, verb: string) => {
    const live = LIVE[verb.toLowerCase()] ?? verb
    return lead + (verb[0] === verb[0]!.toUpperCase() ? live.charAt(0).toUpperCase() + live.slice(1) : live)
  })
}

const PAST_TO_NOW: Record<string, string> = {
  Asked: 'Asking', Built: 'Building', Checked: 'Checking', Clicked: 'Clicking', Compared: 'Comparing', Created: 'Creating',
  Deployed: 'Deploying', Downloaded: 'Downloading', Edited: 'Editing', Found: 'Finding', Installed: 'Installing', Listed: 'Listing',
  Looked: 'Looking', Made: 'Making', Opened: 'Opening', Packed: 'Packing', Pressed: 'Pressing', Printed: 'Printing', Ran: 'Running',
  Read: 'Reading', Reloaded: 'Reloading', Removed: 'Removing', Scrolled: 'Scrolling', Searched: 'Searching', Sent: 'Sending',
  Started: 'Starting', Stopped: 'Stopping', Switched: 'Switching', Took: 'Taking', Typed: 'Typing', Unpacked: 'Unpacking',
  Used: 'Using', Waited: 'Waiting', Went: 'Going', Wrote: 'Writing'
}

/** A step's title as something happening now: "Read Header.tsx" -> "Reading Header.tsx". Unknown verbs stay as they are. */
export function liveTitle(title: string): string {
  const live = computerLiveTitle(title)
  if (live !== title) return live
  const at = title.indexOf(' ')
  const verb = PAST_TO_NOW[at === -1 ? title : title.slice(0, at)]
  return verb ? verb + (at === -1 ? '' : title.slice(at)) : title
}

/** Shortens at a word boundary, for one line. */
export function clipWords(text: string, max: number): string {
  const one = text.replace(/\s+/g, ' ').trim()
  if (one.length <= max) return one
  const cut = one.slice(0, max - 1)
  const space = cut.lastIndexOf(' ')
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.-]+$/, '')}…`
}

/** `helm-computer act '{"app":"Notes",...}'` / `helm-computer tree Notes` -> its input (undefined = not one). */
export function computerCommandInput(cmd: string): { action?: string; app?: string; actions?: ComputerStepAction[] } | undefined {
  const words = shellTokens(cmd.split('\n')[0] ?? '').filter((t): t is { word: string } => 'word' in t).map((t) => t.word)
  const at = words.findIndex((w) => /^helm-computer(\.cmd)?$/.test(baseName(w)))
  if (at < 0) return undefined
  const action = words[at + 1]
  const rest = words.slice(at + 2).join(' ').trim()
  let json: Record<string, unknown> = {}
  if (rest.startsWith('{')) {
    try {
      json = JSON.parse(rest) as Record<string, unknown>
    } catch {
      json = {}
    }
  } else if (rest && action !== 'do') json = { app: rest }
  return { ...(json as object), action } as { action?: string; app?: string; actions?: ComputerStepAction[] }
}

/** Pi's `helm-computer ...` command -> its step title. */
export function computerCommandTitle(cmd: string): string | undefined {
  const input = computerCommandInput(cmd)
  return input ? computerTitle(input) : undefined
}

/**
 * The plain title main put on the first line of a computer result (the step's title
 * once it finished: "Clicked in Finder"). Undefined when the line is not one.
 */
export function computerResultTitle(text: string): string | undefined {
  const first = (text.split('\n')[0] ?? '').trim()
  return first && first.length <= 80 && !/[.!?]$/.test(first) ? first : undefined
}

// ---------------------------------------------------------------- skills

/** A skill's instructions file: ".../skills/<name>/SKILL.md" (Helm's built-in skills, ~/.claude/skills, plugin skills). */
const SKILL_FILE = /(?:^|[\\/])skills[\\/]([^\\/]+)[\\/]SKILL\.md$/i

/** The folder name of a skill whose SKILL.md is at `path` (undefined = not a skill file). */
export function skillFolderOf(path: string): string | undefined {
  return SKILL_FILE.exec(path.trim())?.[1]
}

/**
 * The SKILL.md a step reads, when it is a brain reading a skill: a read tool on the file, or
 * a shell command that only reads it (cat, head, sed -n ...). Undefined for anything else.
 */
export function skillFileOf(step: { kind: string; detail?: string }): string | undefined {
  const d = step.detail?.trim()
  if (!d) return undefined
  if (step.kind === 'read') return skillFolderOf(d) ? d : undefined
  if (step.kind !== 'bash') return undefined
  let words: string[] = []
  const check = (): string | undefined => {
    const prog = program(words)
    if (!(READERS.has(prog) || prog === 'sed')) return undefined
    return words.slice(1).find((w) => skillFolderOf(w))
  }
  for (const t of shellTokens(d)) {
    if ('op' in t) {
      if (t.op === '|' || t.op === '>' || t.op === '>>') return check()
      const hit = check()
      if (hit) return hit
      words = []
    } else words.push(t.word)
  }
  return check()
}
