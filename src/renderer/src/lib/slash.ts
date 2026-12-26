/**
 * The "/" command menu: which commands exist, what the typed text means, how
 * the list is filtered, and what the keys do. Pure logic (unit-tested); the
 * Composer draws it and runs the picked command.
 */

import { ACCESS_TEXT, type BrainId } from '@shared/engine'
import { effortsFor } from '@shared/models'
import type { CommandCatalog } from '@shared/ipc'
import { quotedPath } from '@shared/starter-skills'

export type BuiltinName = 'new' | 'model' | 'effort' | 'access' | 'plan' | 'goal' | 'clear' | 'compact' | 'undo' | 'review' | 'browser' | 'stop' | 'join' | 'mcp' | 'connectors' | 'skills' | 'help'

export interface BuiltinCommand {
  kind: 'builtin'
  name: BuiltinName
  description: string
  /** Shown after the name, e.g. "<level>". */
  argHint?: string
  /** Picking it inserts "/name " so the user can type or pick an argument. */
  wantsArg?: boolean
  /** The argument is optional: Enter on "/name" alone runs it. */
  argOptional?: boolean
}

export type SlashItem =
  | BuiltinCommand
  | { kind: 'skill'; name: string; description: string; path: string; publisher?: string; publisherKind?: 'company' | 'person'; helmOwn?: boolean }
  | { kind: 'custom'; name: string; description: string; path: string; body: string }
  /** An argument row ("/effort" -> High). */
  | { kind: 'arg'; command: BuiltinName; name: string; value: string; description: string; selected?: boolean }

export const BUILTINS: readonly BuiltinCommand[] = ([
  { kind: 'builtin', name: 'new', description: 'Start a new task' },
  { kind: 'builtin', name: 'model', description: 'Pick the model and effort' },
  { kind: 'builtin', name: 'effort', description: 'How hard the AI thinks', argHint: '<level>', wantsArg: true, argOptional: true },
  { kind: 'builtin', name: 'plan', description: 'Plan first, build after you approve (⇧Tab)', argHint: '[task]', wantsArg: true, argOptional: true },
  { kind: 'builtin', name: 'goal', description: 'Keep going by itself until it is done', argHint: '[goal]', wantsArg: true, argOptional: true },
  { kind: 'builtin', name: 'access', description: 'Ask for approval, or bypass permissions', argHint: 'ask | bypass', wantsArg: true },
  { kind: 'builtin', name: 'clear', description: 'Start a fresh conversation in this task' },
  { kind: 'builtin', name: 'compact', description: 'Shrink the conversation to save context' },
  { kind: 'builtin', name: 'undo', description: "Undo the last turn's file changes" },
  { kind: 'builtin', name: 'review', description: 'Open Changes' },
  { kind: 'builtin', name: 'browser', description: 'Open the browser, at an address if you give one', argHint: '[url]', wantsArg: true, argOptional: true },
  { kind: 'builtin', name: 'stop', description: 'Stop the AI where it is' },
  { kind: 'builtin', name: 'join', description: 'Join a friend’s project with their code', argHint: '[code]', wantsArg: true, argOptional: true },
  { kind: 'builtin', name: 'mcp', description: 'Add and switch connectors (MCP servers)' },
  { kind: 'builtin', name: 'connectors', description: 'Same as /mcp: your connectors' },
  { kind: 'builtin', name: 'skills', description: 'Browse and switch skills' },
  { kind: 'builtin', name: 'help', description: 'What every / command does' }
] as const)

/** Built-ins first, then the user's skills, then the user's own commands. A file can never shadow a built-in. */
export function buildItems(catalog: CommandCatalog | null): SlashItem[] {
  const taken = new Set<string>(BUILTINS.map((b) => b.name))
  const items: SlashItem[] = [...BUILTINS]
  for (const s of catalog?.skills ?? []) {
    if (taken.has(s.name)) continue
    taken.add(s.name)
    items.push({ kind: 'skill', name: s.name, description: s.description, path: s.path, ...(s.publisher ? { publisher: s.publisher } : {}), ...(s.publisherKind ? { publisherKind: s.publisherKind } : {}), ...(s.helm && !s.publisher ? { helmOwn: true } : {}) })
  }
  for (const c of catalog?.commands ?? []) {
    if (taken.has(c.name)) continue
    taken.add(c.name)
    items.push({ kind: 'custom', name: c.name, description: c.description, path: c.path, body: c.body })
  }
  return items
}

export type SlashState =
  /** Typing the command name: "/", "/co". */
  | { stage: 'name'; query: string }
  /** Typing its argument: "/effort hi", "/browser localhost:3000". */
  | { stage: 'arg'; command: string; query: string }

/** What the composer text means for the menu. null = not a command (menu closed). */
export function parseSlash(text: string): SlashState | null {
  if (!text.startsWith('/') || text.includes('\n')) return null
  const name = /^\/(\S*)$/.exec(text)
  if (name) return { stage: 'name', query: name[1]!.toLowerCase() }
  const arg = /^\/(\S+) (.*)$/.exec(text)
  if (arg) return { stage: 'arg', command: arg[1]!.toLowerCase(), query: arg[2]! }
  return null
}

/**
 * Filter by what the user typed: names that start with it first, then names that
 * contain it, then descriptions that contain it. Same group keeps list order.
 */
export function filterItems(items: readonly SlashItem[], query: string): SlashItem[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...items]
  const starts: SlashItem[] = []
  const contains: SlashItem[] = []
  const desc: SlashItem[] = []
  for (const it of items) {
    const name = it.name.toLowerCase()
    if (name.startsWith(q)) starts.push(it)
    else if (name.includes(q)) contains.push(it)
    else if (it.description.toLowerCase().includes(q)) desc.push(it)
  }
  return [...starts, ...contains, ...desc]
}

/** Argument rows for "/effort " and "/access " (filtered by what the user typed after the space). */
export function argItems(command: string, query: string, ctx: { brain: BrainId; model?: string; effort: string; access: string }): SlashItem[] {
  let rows: Extract<SlashItem, { kind: 'arg' }>[] = []
  if (command === 'effort') {
    rows = effortsFor(ctx.brain, ctx.model).map((e) => ({
      kind: 'arg' as const,
      command: 'effort' as const,
      name: e.label,
      value: e.id,
      description: e.id === ctx.effort ? 'Current' : '',
      selected: e.id === ctx.effort
    }))
  } else if (command === 'access') {
    rows = [
      { kind: 'arg', command: 'access', name: ACCESS_TEXT.full.label, value: 'full', description: ACCESS_TEXT.full.hint, selected: ctx.access === 'full' },
      { kind: 'arg', command: 'access', name: ACCESS_TEXT.ask.label, value: 'ask', description: ACCESS_TEXT.ask.hint, selected: ctx.access === 'ask' }
    ]
  }
  const q = query.trim().toLowerCase().replace(/[\s_-]+/g, '')
  if (!q) return rows
  return rows.filter((r) => r.value.toLowerCase().startsWith(q) || r.name.toLowerCase().replace(/\s+/g, '').startsWith(q))
}

/** The rows the menu shows for the composer text (empty = nothing to show). */
export function menuRows(text: string, items: readonly SlashItem[], ctx: { brain: BrainId; model?: string; effort: string; access: string }): SlashItem[] {
  const st = parseSlash(text)
  if (!st) return []
  if (st.stage === 'name') return filterItems(items, st.query)
  return argItems(st.command, st.query, ctx)
}

export type KeyResult =
  | { action: 'none' }
  | { action: 'move'; index: number }
  | { action: 'pick'; index: number }
  /** Tab on a command that takes an argument: fill in "/name ". */
  | { action: 'complete'; index: number }
  | { action: 'close' }

/**
 * A key pressed in the composer while the menu shows `count` rows with row
 * `active` highlighted. Arrows wrap; Enter picks; Tab completes (or picks when
 * there is nothing to complete); Escape closes. 'none' = let the key through.
 */
export function menuKey(key: string, active: number, count: number, opts: { shift?: boolean; composing?: boolean } = {}): KeyResult {
  if (count <= 0 || opts.composing) return { action: 'none' }
  const i = Math.min(Math.max(active, 0), count - 1)
  switch (key) {
    case 'ArrowDown':
      return { action: 'move', index: (i + 1) % count }
    case 'ArrowUp':
      return { action: 'move', index: (i - 1 + count) % count }
    case 'Enter':
      return opts.shift ? { action: 'none' } : { action: 'pick', index: i }
    case 'Tab':
      return opts.shift ? { action: 'move', index: (i - 1 + count) % count } : { action: 'complete', index: i }
    case 'Escape':
      return { action: 'close' }
    default:
      return { action: 'none' }
  }
}

/** The text the brain gets when the user sends with skill chips: read the SKILL.md first, then the user's message. */
export function withSkills(text: string, skills: readonly { name: string; path: string }[]): string {
  if (skills.length === 0) return text
  const lines = skills.map((s) => `Use the skill "${s.name}" for this message: first read ${quotedPath(s.path)} and follow it.`)
  return `${lines.join('\n')}\n\n${text}`
}

/** "localhost:3000" -> "http://localhost:3000"; empty stays empty. */
export function browserUrl(input: string): string {
  const t = input.trim()
  if (!t) return ''
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t) || t.startsWith('about:')) return t
  return /^(localhost|127\.|\[::1\]|0\.0\.0\.0)/i.test(t) ? `http://${t}` : `https://${t}`
}
