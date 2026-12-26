/**
 * Dot memory: each Dot keeps its own memory.json, and
 * a few facts about the owner ("about": name, time zone, language, city, stable personal facts) live
 * in ONE owner profile every one of the user's Dots reads. The brain gets a budgeted, ranked memory block in
 * the user message (never in the system prompt, so the prefix stays byte-stable for caching).
 */
import { DOT_NAME } from './edition'
export const MEMORY_SECTIONS = [
  ['about', 'About you'],
  ['purpose', 'Purpose'],
  ['preferences', 'Preferences'],
  ['open', 'Open loops'],
  ['work', 'Work log'],
  ['facts', 'Facts']
] as const

export type MemorySection = typeof MEMORY_SECTIONS[number][0]

export interface MemoryEntry {
  id: string
  section: MemorySection
  key: string
  text: string
  at: number
  owner?: boolean
  closed?: boolean
  count?: number
  /** The one line this entry replaced ("Thursdays"): never a chain. */
  previously?: string
  /** A value that changes (price, balance, schedule, count): shown with its date, re-checked before use. */
  changes?: boolean
  /** Owner profile only: the Dot that saved it. */
  by?: string
}

export const MEMORY_FILE = 'memory.json'
export const MEMORY_BACKUP_FILE = 'memory.backup.json'
/** The owner profile, in the Dots' data folder (one per Helm profile, shared by all the user's Dots). */
export const OWNER_MEMORY_FILE = 'dot-owner.json'
export const OWNER_MEMORY_BACKUP_FILE = 'dot-owner.backup.json'
export const FORGET_MEMORY = 'memory/forget'

export function memorySection(file: string): MemorySection | undefined {
  return MEMORY_SECTIONS.find(([section]) => file.startsWith(`memory/${section}/`))?.[0]
}

export function memoryEntryPath(entry: Pick<MemoryEntry, 'section' | 'id'>): string {
  return `memory/${entry.section}/${entry.id}`
}
/** A user-selected memory file routed to the authoritative primary Dot. */
export const IMPORT_DOT_MEMORY = 'import-dot-memory'

/** What a Dot saved, fixed or forgot: the quiet line in its chat. */
export interface DotMemorySaved {
  action: 'saved' | 'updated' | 'forgot'
  label: string
  /** The owner profile (every Dot knows it). */
  shared?: boolean
}

export function memoryReceipt(saved: DotMemorySaved): string {
  const where = saved.shared ? `memory for all your ${DOT_NAME.Dots}` : 'memory'
  const verb = saved.action === 'forgot' ? `Removed from ${where}` : saved.action === 'updated' ? `Updated ${where}` : `Saved to ${where}`
  return `${verb} · ${saved.label}`
}

/** One ranked memory line for this message (id = its entry). */
export interface MemoryLine { id: string; text: string }

/** What the brain gets for one message: the always-on core and the lines ranked for this message. */
export interface DotMemoryContext {
  /** Owner profile + purpose + rules/preferences + open loops. Changes only when memory does. */
  core: string
  /** The most relevant facts and work for the current message. */
  lines: MemoryLine[]
}

export const DOT_MEMORY_OPEN = `[${DOT_NAME.Dot} memory]\n`
export const DOT_MEMORY_CLOSE = `\n[/${DOT_NAME.Dot} memory]\n\n`

/**
 * Per brain process: tells the core once and again only when it changes, and each ranked line once
 * per session (the session already holds it). Everything sits in front of the user's words, after
 * the stable system prompt, so a provider's prompt cache keeps the whole prefix.
 */
export class DotMemoryFeed {
  private core: string | undefined
  private readonly told = new Set<string>()

  /** The message with its memory block, and `commit` once the brain accepted it. */
  wrap(text: string, ctx: DotMemoryContext | undefined): { text: string; commit(): void } {
    if (!ctx) return { text, commit: () => undefined }
    const coreChanged = ctx.core !== this.core
    const fresh = ctx.lines.filter((line) => !this.told.has(line.id))
    const parts: string[] = []
    if (coreChanged) parts.push(ctx.core || (this.core ? 'The owner cleared the saved memory.' : ''))
    if (fresh.length) parts.push(`Relevant memory:\n${fresh.map((line) => `- ${line.text}`).join('\n')}`)
    const body = parts.filter(Boolean).join('\n')
    return {
      text: body ? `${DOT_MEMORY_OPEN}${body}${DOT_MEMORY_CLOSE}${text}` : text,
      commit: () => {
        this.core = ctx.core
        for (const line of fresh) this.told.add(line.id)
      }
    }
  }

  /** A new process starts with an empty context. */
  reset(): void {
    this.core = undefined
    this.told.clear()
  }
}
