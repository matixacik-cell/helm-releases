/**
 * What fills the AI's context window, for the context popover (the
 * "Context window" card under the composer).
 *
 * The engines report ONE number: how many tokens the last call used. Helm splits
 * it like this, and says "about" wherever it is an estimate:
 *
 * - The FIXED part (instructions + tool definitions) is measured from the chat's
 *   first usage report: that call held the fixed part plus the first message, so
 *   fixed = first report - the first message's estimate (`measureFixed`). Chats
 *   without that measurement (older chats, a brain switch) use a reference size
 *   measured once per brain (`REF`).
 * - Tools = the brain's tool definitions (a reference size, they do not change),
 *   Instructions = the rest of the fixed part.
 * - Attachments and skills sent since the last fresh start / compaction are
 *   estimated; Messages = everything else the engine reports (measured).
 */
import type { BrainId } from '@shared/engine'
import type { Chat, TimelineItem, Usage } from '../types'
import { contextMeter, formatTokens, type Meter } from './meter'

export type RowKey = 'instructions' | 'tools' | 'skills' | 'messages' | 'attachments'

export interface BreakdownRow {
  key: RowKey
  label: string
  tokens: number
  /** Share of the whole context window, 0-1. */
  share: number
  /** Right-hand text: "about 3.7k · 2%", "0 loaded, load on use". */
  value: string
  /** One plain line under the label (tooltip / second line). */
  hint: string
}

export interface CompressState {
  enabled: boolean
  /** Why it is off, in plain English (shown under the button). */
  reason?: string
  busy?: boolean
}

export interface Breakdown {
  meter: Meter
  usedTokens: number
  limitTokens: number
  /** The fixed part came from this chat's own first usage report. */
  measured: boolean
  rows: BreakdownRow[]
  compress: CompressState
}

/**
 * Reference sizes in tokens of a plain chat's first request (instructions + tool definitions + the brain's
 * own first-message notes), measured with the real programs against local stand-ins
 * (scripts/measure-context.mjs, Helm's default instructions):
 * - Claude Code 2.1.337: its own prompt 3.8k, Helm's 1.6k, first-message notes 0.7k; built-in tools 4.4k,
 *   Helm's browser + computer 1.7k (sites and automations wait behind ToolSearch).
 * - Pi 1.5 (bundled): its own prompt 0.6k, Helm's 2.1k, tools 1.3k.
 * - Codex 0.173 (the subscription programs): its own prompt 6.6k, Helm's 0.6k, environment 0.1k, tools 2.2k.
 */
export const REF: Record<'claude' | 'pi' | 'cli', { tools: number; fixed: number }> = {
  claude: { tools: 6_100, fixed: 12_200 },
  pi: { tools: 1_300, fixed: 4_000 },
  cli: { tools: 2_200, fixed: 9_600 }
}

/** A typical image costs about this many tokens (Claude: ~ width x height / 750). */
export const IMAGE_TOKENS = 1_600
/** A non-image attachment we cannot measure from here. */
export const FILE_TOKENS = 1_000
/** A loaded skill (the brain reads its SKILL.md). */
export const SKILL_TOKENS = 1_500
/** Below this many message tokens there is nothing worth compressing. */
export const MIN_COMPRESS_TOKENS = 600
/**
 * Pi's /compact keeps the newest ~20k tokens word for word (its default
 * keepRecentTokens), so below that it has "nothing to compact".
 */
export const PI_KEEP_RECENT_TOKENS = 20_000

const IMAGE_RE = /\.(png|jpe?g|gif|webp|heic|bmp|tiff?)$/i

export function pendingAttachmentTokens(paths: readonly string[]): number {
  return paths.reduce((total, path) => total + (IMAGE_RE.test(path) ? IMAGE_TOKENS : FILE_TOKENS), 0)
}

export function familyOf(brain: BrainId): 'claude' | 'pi' | 'cli' {
  return brain === 'claude' ? 'claude' : brain === 'cli' ? 'cli' : 'pi'
}

/** Rough tokens of plain text (about 4 characters per token). */
export function textTokens(text: string): number {
  return Math.ceil(text.length / 4)
}

/** The quiet lines after an AI lost its conversation: it was told the recent messages again, or there were none to tell. */
export const RELOADED_LABEL = 'Older messages reloaded from this chat'
export const LOST_LABEL = 'The earlier conversation was gone, so this one starts fresh'

/** Timeline items the brain still sees: everything after the last fresh start or compaction. */
export function liveItems(timeline: TimelineItem[]): TimelineItem[] {
  for (let i = timeline.length - 1; i >= 0; i--) {
    const it = timeline[i]!
    // "Compacted" = the divider's wording in chats saved before it became "Conversation compressed".
    if (it.kind === 'marker' && /^(Started a fresh conversation|Compacted|Conversation compressed|Older messages reloaded|The earlier conversation was gone)/.test(it.label)) return timeline.slice(i + 1)
  }
  return timeline
}

function attachmentTokens(items: TimelineItem[]): { count: number; tokens: number } {
  let count = 0
  let tokens = 0
  for (const it of items) {
    if (it.kind !== 'user') continue
    for (const a of it.attachments ?? []) {
      count++
      tokens += IMAGE_RE.test(a) ? IMAGE_TOKENS : FILE_TOKENS
    }
  }
  return { count, tokens }
}

/** Skill names sent in these items (each loaded once). */
export function loadedSkills(items: TimelineItem[]): string[] {
  const out: string[] = []
  for (const it of items) if (it.kind === 'user') for (const s of it.skills ?? []) if (!out.includes(s)) out.push(s)
  return out
}

/** Rough tokens of what the conversation holds (text, tool lines, attachments, skills). */
export function conversationTokens(items: TimelineItem[]): number {
  let n = 0
  for (const it of items) {
    if (it.kind === 'user' || it.kind === 'text' || it.kind === 'plan') n += textTokens(it.text)
    else if (it.kind === 'tools') for (const s of it.steps) n += textTokens(`${s.title} ${s.detail ?? ''} ${s.summary ?? ''}`)
  }
  return n + attachmentTokens(items).tokens + loadedSkills(items).length * SKILL_TOKENS
}

/**
 * The fixed part from a chat's FIRST usage report of a fresh session:
 * the report minus what the conversation already holds. Never below zero.
 */
export function measureFixed(usedTokens: number, timeline: TimelineItem[]): number {
  return Math.max(0, usedTokens - conversationTokens(liveItems(timeline)))
}

/** The fixed part for this chat: measured when the brain matches, else the reference. */
export function fixedOf(usage: Usage | undefined, brain: BrainId): { fixed: number; measured: boolean } {
  if (usage?.fixed !== undefined && usage.fixedBrain === brain) return { fixed: usage.fixed, measured: true }
  return { fixed: REF[familyOf(brain)].fixed, measured: false }
}

function pct(tokens: number, limit: number): string {
  if (limit <= 0 || tokens <= 0) return '0%'
  const p = (tokens / limit) * 100
  return p < 1 ? '<1%' : `${Math.round(p)}%`
}

export interface BreakdownInput {
  chat: Pick<Chat, 'brain' | 'timeline' | 'usage' | 'running' | 'compacting' | 'sessionId'> | null
}

export function contextBreakdown({ chat }: BreakdownInput): Breakdown {
  const meter = contextMeter(chat?.usage)
  const used = chat?.usage?.usedTokens ?? 0
  const limit = chat?.usage?.limitTokens ?? 0
  const brain: BrainId = chat?.brain ?? 'claude'
  const { fixed: rawFixed, measured } = fixedOf(chat?.usage, brain)
  const live = liveItems(chat?.timeline ?? [])
  const skills = loadedSkills(live)
  const att = attachmentTokens(live)

  // Nothing used yet: every row is zero (the fixed part loads with the first message).
  const fixed = used > 0 ? Math.min(rawFixed, used) : 0
  // Tool definitions are a known size; a smaller fixed part (a lighter model or setup) splits in the same ratio.
  const ref = REF[familyOf(brain)]
  const tools = fixed >= ref.fixed ? ref.tools : Math.round((fixed * ref.tools) / ref.fixed)
  const instructions = fixed - tools
  let rest = used - fixed
  const attachments = Math.min(rest, att.tokens)
  rest -= attachments
  const skillTokens = Math.min(rest, skills.length * SKILL_TOKENS)
  rest -= skillTokens
  const messages = Math.max(0, rest)

  const about = (n: number, exact = false) => (n <= 0 ? '0' : `${exact ? '' : 'about '}${formatTokens(n)}`)
  const value = (n: number, exact = false) => (n <= 0 ? '0%' : `${about(n, exact)} · ${pct(n, limit)}`)
  const brainName = brain === 'claude' ? 'Claude Code' : brain === 'cli' ? 'The AI program' : 'Pi'
  const rows: BreakdownRow[] = [
    {
      key: 'instructions',
      label: 'Instructions',
      tokens: instructions,
      share: limit ? instructions / limit : 0,
      value: value(instructions, false),
      hint: `${brainName}’s own rules, Tinihero’s instructions and the project’s CLAUDE.md`
    },
    {
      key: 'tools',
      label: 'Tools',
      tokens: tools,
      share: limit ? tools / limit : 0,
      value: value(tools, false),
      hint: brain === 'claude' ? 'Files, commands, search, the built-in browser and its own agents' : 'Files and commands (the browser runs through them)'
    },
    {
      key: 'skills',
      label: 'Skills',
      tokens: skillTokens,
      share: limit ? skillTokens / limit : 0,
      value: skills.length === 0 ? '0 loaded, load on use' : `${skills.length} loaded · ${about(skillTokens)}`,
      hint: skills.length === 0 ? 'Tinihero loads a skill only when you pick it' : skills.join(', ')
    },
    {
      key: 'messages',
      label: 'Messages',
      tokens: messages,
      share: limit ? messages / limit : 0,
      // The remainder of a real engine number: exact only when the fixed part was measured.
      value: value(messages, measured && skillTokens === 0 && attachments === 0),
      hint: 'What you and the AI said, plus what its tools read and ran'
    }
  ]
  if (att.count > 0) {
    rows.push({
      key: 'attachments',
      label: 'Attachments',
      tokens: attachments,
      share: limit ? attachments / limit : 0,
      value: value(attachments),
      hint: `${att.count} ${att.count === 1 ? 'file' : 'files'} you added`
    })
  }

  return { meter, usedTokens: used, limitTokens: limit, measured, rows, compress: compressState(chat, messages + attachments + skillTokens) }
}

export function compressState(chat: BreakdownInput['chat'], compressible: number): CompressState {
  const min = chat && familyOf(chat.brain) === 'pi' ? PI_KEEP_RECENT_TOKENS : MIN_COMPRESS_TOKENS
  if (!chat) return { enabled: false, reason: 'Start a task first.' }
  if (chat.compacting) return { enabled: false, busy: true, reason: 'Compressing the conversation…' }
  if (chat.running) return { enabled: false, reason: 'Wait for the AI to finish (or stop it) first.' }
  if (!chat.sessionId || !chat.usage || chat.usage.usedTokens <= 0) return { enabled: false, reason: 'Nothing to compress yet: no conversation.' }
  if (compressible < min)
    return {
      enabled: false,
      reason: min === PI_KEEP_RECENT_TOKENS ? `Not enough conversation to compress. Pi keeps the newest ${formatTokens(min)} tokens.` : 'Not enough conversation to compress.'
    }
  return { enabled: true }
}
