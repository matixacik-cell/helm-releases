/**
 * Dot memory. Each Dot's own memory.json (purpose, preferences, open
 * loops, facts, dated work log) and ONE owner profile (`about`: name, time zone, language, city, a
 * few stable facts) that every Dot of this Helm profile reads. Privacy filter on every write, import
 * and restore. `context()` is the budgeted, ranked memory a brain gets for one message.
 */
import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  MEMORY_BACKUP_FILE, MEMORY_FILE, MEMORY_SECTIONS, OWNER_MEMORY_BACKUP_FILE, OWNER_MEMORY_FILE, memoryEntryPath,
  type DotMemoryContext, type DotMemorySaved, type MemoryEntry, type MemorySection
} from '@shared/dot-memory'
import type { DotNote } from '@shared/dots'
import type { TurnEndReason } from '@shared/engine'
import { DOT_NAME } from '@shared/edition'

const LIMITS = { about: 16, purpose: 8, preferences: 32, open: 32, work: 40, facts: 100 } satisfies Record<MemorySection, number>
const WEEKS = 26
/** Bytes of the always-on core (owner profile, purpose, rules, open loops) and of the ranked lines per message. */
export const MEMORY_CORE_MAX_BYTES = 1400
export const MEMORY_LINES_MAX_BYTES = 500

const SECRET = /\b(?:password|passphrase|passcode|secret|pin|cvc|cvv|api key|auth(?:entication)? token|otp|verification code|one.time code)\b\s*(?::|=|\bis\b|\bwas\b|\bshould be\b|["'`])|\b(?:code|otp|2fa|pin|password|passcode|cvv|cvc)\b.{0,18}\b\d{3,8}\b|\b\d{5,8}\b|\b(?:Bearer\s+|sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA)[\w.-]{8,}|\beyJ[\w-]{8,}\.[\w-]{8,}|[?&](?:code|password|token|key|secret|auth|session|signature)=|https?:\/\/[^/\s]+:[^/\s]+@/i
const CARD = /\bcard number\b\s*(?::|=|\bis\b)|\b(?:\d[ -]?){12,18}\d\b|\b(?:iban|routing number|account number|sort code)\b\s*(?::|=|\bis\b)?\s*[\dA-Z]/i
// A street line ("12 Oak Street", "4b King St W"), a unit, a postal code, "my address is", a phone number.
const CONTACT = new RegExp([
  String.raw`\b\d{1,6}[A-Za-z]?\s+(?:[A-Z][\w'.-]*\s+){1,3}(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct|Way|Place|Pl|Terrace|Crescent|Cres|Highway|Hwy|Parkway|Pkwy)\b`,
  String.raw`\b(?:[Aa]pt|[Aa]partment|[Ss]uite|[Uu]nit)\.?\s*#?\s*\d+\b`,
  String.raw`\b[A-Za-z]\d[A-Za-z][ -]?\d[A-Za-z]\d\b`,
  String.raw`\b(?:[Mm]y|[Hh]ome|[Oo]ld|[Nn]ew|[Mm]ailing|[Ss]treet|[Pp]ostal|[Bb]illing|[Ss]hipping) address\b\s*(?:is\b|:|=)`,
  String.raw`(?:\+\d{1,3}[\s.-]?)?\(?\b\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b`,
  String.raw`\+\d{1,3}(?:[\s.-]?\d){7,12}\b`,
  String.raw`\b(?:[Pp]hone|[Mm]obile|[Cc]ell)(?: number)?\s*(?::|=|\bis\b)\s*\+?\d`
].join('|'))

export type PrivateKind = 'secret' | 'card' | 'contact'
export const PRIVATE_WHERE: Record<PrivateKind, string> = {
  secret: 'Passwords, sign-in codes and keys stay out of memory. Keep them in your password manager and type them yourself when a sign-in asks.',
  card: `Card and bank numbers stay out of memory. Keep them in your password manager or wallet; your ${DOT_NAME.Dot} asks you at checkout.`,
  contact: 'Street addresses and phone numbers stay out of memory. Keep them in Contacts or your password manager. A city is fine.'
}

export function privateKind(text: string): PrivateKind | undefined {
  if (CARD.test(text)) return 'card'
  if (SECRET.test(text)) return 'secret'
  if (CONTACT.test(text)) return 'contact'
  return undefined
}

// A value that changes: money, a balance, a rate, opening hours, a time, a count. Saved with its date, re-checked.
const CHANGES = /[$€£¥]\s?\d|\b\d[\d,.]*\s?(?:usd|cad|eur|gbp|dollars?|euros?|bucks)\b|\b(?:price[sd]?|costs?|balance|rates?|fees?|in stock|stock|inventory|followers|subscribers|views|visitors|opens?|closes?|opening hours|schedule[sd]?|due|deadline|count)\b|\b\d{1,2}(?::\d{2})?\s?(?:am|pm)\b|\b\d{1,2}:\d{2}\b|\b\d+(?:\.\d+)?\s?%/i
export const changesOften = (text: string): boolean => CHANGES.test(text)

const ID = /^[a-z0-9-]{1,60}$/
const DATE = (at: number) => new Date(at).toISOString().slice(0, 10)
const weekOf = (at: number): string => {
  const d = new Date(at)
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7))
  return DATE(d.getTime())
}

interface Memory { version: 1; entries: MemoryEntry[] }

export function memoryText(input: unknown, length = 400): string {
  if (typeof input !== 'string') return ''
  const clean = input.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  return privateKind(clean) ? '' : clean.slice(0, length)
}

const sectionOf = (value: unknown): MemorySection | undefined => MEMORY_SECTIONS.find(([section]) => section === value)?.[0]

/* ---------------------------------------------------------- words */

const STOP = new Set(('the a an and or but of for to in on at by with from as is are was were be been it its this that these those ' +
  'my our your his her their owner owners user users i me we you he she they them s do does did not no yes so if then than ' +
  'about what when where which who how all any some can will would should could just also very').split(' '))
const stem = (w: string): string => w.length > 4 && w.endsWith('ies') ? `${w.slice(0, -3)}y` : w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w
export function memoryWords(text: string): string[] {
  return (text.toLowerCase().replace(/time\s*zone|\btz\b/g, 'timezone').match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter((w) => w.length > 1 && !STOP.has(w)).map(stem)
}
const sameKey = (a: string, b: string): boolean => {
  const x = [...new Set(memoryWords(a))].sort().join(' ')
  return !!x && x === [...new Set(memoryWords(b))].sort().join(' ')
}
const overlap = (a: string, b: string): number => {
  const x = new Set(memoryWords(a))
  const y = new Set(memoryWords(b))
  if (!x.size || !y.size) return 0
  let both = 0
  for (const w of x) if (y.has(w)) both++
  return both / (x.size + y.size - both)
}

/** The owner profile's fixed labels: "owner's timezone", "TZ" and "time zone" are one entry. */
const ABOUT_KEYS: [string, RegExp][] = [
  ['Name', /^(?:(?:owner|user|my|his|her|their|first|full|preferred)\W*s?\s+)*name$/i],
  ['Time zone', /^(?:(?:owner|user|my|his|her|their|home)\W*s?\s+)*(?:time\s*zone|tz)$/i],
  ['Language', /^(?:(?:owner|user|my|his|her|their|preferred|reply|main)\W*s?\s+)*language$/i],
  ['Location', /^(?:(?:owner|user|my|his|her|their|home|current)\W*s?\s+)*(?:location|city|town|lives in|based in|where (?:i|he|she|they) live)$/i]
]
export const aboutKey = (key: string): string => ABOUT_KEYS.find(([, re]) => re.test(key.trim()))?.[0] ?? key
const isAboutKey = (key: string): boolean => ABOUT_KEYS.some(([, re]) => re.test(key.trim()))

/* ---------------------------------------------------------- files */

/** Apply the current privacy rules to imports and backups as well as live writes. */
export function parseMemory(text: string, shared = false): Memory {
  const raw = JSON.parse(text) as Partial<Memory>
  if (raw?.version !== 1 || !Array.isArray(raw.entries)) throw new Error(`Unsupported ${DOT_NAME.Dot} memory file.`)
  const entries = raw.entries.flatMap((e): MemoryEntry[] => {
    const section = sectionOf(e?.section)
    const key = memoryText(e?.key, 80)
    const body = memoryText(e?.text)
    if (!section || (section === 'about') !== shared || !key || !body || privateKind(`${key}: ${body}`) || !ID.test(e.id) || !Number.isFinite(e.at) || Math.abs(e.at) > 8e15) return []
    const previously = memoryText(e.previously, 180)
    const by = memoryText(e.by, 60)
    return [{ id: e.id, section, key, text: body, at: e.at, ...(e.owner === true ? { owner: true } : {}),
      ...(e.closed === true && section === 'open' ? { closed: true } : {}),
      ...(section === 'work' && Number.isSafeInteger(e.count) && e.count! > 0 ? { count: e.count } : {}),
      ...(previously ? { previously } : {}),
      ...(e.changes === true ? { changes: true } : {}),
      ...(shared && by ? { by } : {}) }]
  })
  return { version: 1, entries: bounded(entries) }
}

function bounded(entries: MemoryEntry[]): MemoryEntry[] {
  return MEMORY_SECTIONS.flatMap(([section]) => {
    const group = entries.filter((e) => e.section === section && !e.count)
      .sort((a, b) => Number(!!b.owner) - Number(!!a.owner) || b.at - a.at)
    if (section !== 'work') return group.slice(0, LIMITS[section])
    const recent = group.slice(0, LIMITS.work)
    const older = new Map<string, MemoryEntry>()
    for (const summary of entries.filter((e) => e.section === 'work' && e.count)) older.set(summary.id, summary)
    for (const e of group.slice(LIMITS.work)) {
      const week = weekOf(e.at)
      const id = `week-${week}`
      const prev = older.get(id)
      const count = (prev?.count ?? 0) + 1
      const summary = prev?.text.split(' · ').slice(1) ?? []
      older.set(id, { id, section: 'work', key: `Week of ${week}`, at: Date.parse(week), count,
        text: [`${count} ${count === 1 ? 'run' : 'runs'}`, `${e.key}: ${e.text}`.slice(0, 100), ...summary.slice(0, 1)].join(' · ') })
    }
    return [...recent, ...[...older.values()].sort((a, b) => b.at - a.at).slice(0, WEEKS)]
  })
}

function utf8Prefix(text: string, budget: number): string {
  let out = ''
  for (const char of text) {
    budget -= Buffer.byteLength(char)
    if (budget < 0) break
    out += char
  }
  return out.trimEnd()
}

/** memory.json + its backup, written atomically, 0600. */
class MemoryFile {
  constructor(private readonly dir: string, private readonly names: [string, string], private readonly shared: boolean) {}

  read(): MemoryEntry[] {
    for (const f of this.names) {
      try { return parseMemory(readFileSync(join(this.dir, f), 'utf8'), this.shared).entries } catch { /* Try the backup. */ }
    }
    return []
  }

  write(entries: MemoryEntry[]): void {
    const json = JSON.stringify({ version: 1, entries: bounded(entries) }, null, 2) + '\n'
    for (const f of this.names) {
      const temp = join(this.dir, `.${f}.${randomUUID()}.tmp`)
      try {
        writeFileSync(temp, json, { mode: 0o600, flag: 'wx' })
        renameSync(temp, join(this.dir, f))
      } finally {
        rmSync(temp, { force: true })
      }
    }
  }

  /** Changes whenever either file is rewritten (the cache key of a context). */
  revision(): string {
    return JSON.stringify(this.names.map((name) => {
      try {
        const s = statSync(join(this.dir, name))
        return [s.ino, s.size, s.mtimeMs]
      } catch {
        return null
      }
    }))
  }
}

export interface WriteInput { section?: unknown; key?: unknown; text?: unknown; close?: unknown; changes?: unknown; /** Replace this entry (from search or read). */ id?: unknown }
export interface WriteOptions {
  /** The owner said it (the user's own turn, or the panel): the entry is the user's and only the user's turn may change
* it. */
  owner?: boolean
  /** The Dot saving to the owner profile (shown as "saved by"). */
  by?: string
}
export interface WriteResult { saved: DotMemorySaved | null; entry: MemoryEntry }

function safeLine(raw: WriteInput, section: MemorySection): { key: string; text: string } {
  const rawKey = typeof raw.key === 'string' ? raw.key : ''
  const rawText = typeof raw.text === 'string' ? raw.text : ''
  const kind = privateKind(`${rawKey}: ${rawText}`)
  if (kind) throw new Error(PRIVATE_WHERE[kind])
  const key = memoryText(section === 'about' ? aboutKey(rawKey) : rawKey, 80)
  const text = memoryText(rawText)
  if (!key || (!text && raw.close !== true)) throw new Error('Give a section, a short label and a safe memory line.')
  return { key, text }
}

/**
 * Save one line: the same label (or nearly the same line) replaces the old entry and keeps ONE
 * "previously" line, so a correction never piles up next to what it corrects.
 */
function upsert(entries: MemoryEntry[], section: MemorySection, key: string, text: string, now: number, o: WriteOptions & { changes?: boolean; sections: readonly MemorySection[]; id?: string }): WriteResult {
  const candidates = entries.filter((e) => !e.count && o.sections.includes(e.section))
  const existing = (o.id ? candidates.find((e) => e.id === o.id) : undefined)
    ?? candidates.find((e) => e.section === section && (e.key.toLowerCase() === key.toLowerCase() || sameKey(e.key, key)))
    ?? candidates.find((e) => e.section !== 'work' && e.section !== 'purpose' && overlap(e.text, text) >= 0.7)
  if (existing?.owner && !o.owner) throw new Error('Your owner saved this entry. Change it only when your owner asks; save anything new under a different label.')
  const changes = o.changes ?? ((section === 'facts' || section === 'about') && changesOften(`${key} ${text}`))
  const next: MemoryEntry = {
    id: existing?.id ?? randomUUID(), section, key, text, at: now,
    ...(o.owner || existing?.owner ? { owner: true } : {}),
    ...(changes ? { changes: true } : {}),
    ...(o.by ? { by: o.by } : {})
  }
  if (existing && existing.text !== text) next.previously = `${existing.text.slice(0, 140)} (until ${DATE(now)})`
  else if (existing?.previously) next.previously = existing.previously
  if (existing) entries.splice(entries.indexOf(existing), 1, next)
  else entries.push(next)
  // Only relabelled (or saved again): nothing new to tell the user.
  if (existing && existing.text === text && existing.section === section) return { saved: null, entry: next }
  return { saved: { action: existing ? 'updated' : 'saved', label: key, ...(section === 'about' ? { shared: true } : {}) }, entry: next }
}

/** Find what "forget X" means: an id, a label, or the one line that best matches the words. */
function pick(entries: MemoryEntry[], target: { id?: unknown; key?: unknown; query?: unknown }): MemoryEntry | undefined {
  if (typeof target.id === 'string' && target.id) return entries.find((e) => e.id === target.id)
  const key = typeof target.key === 'string' ? target.key : ''
  if (key) {
    const byKey = entries.find((e) => e.key.toLowerCase() === key.toLowerCase() || sameKey(e.key, key) || sameKey(e.key, aboutKey(key)))
    if (byKey) return byKey
  }
  const query = `${key} ${typeof target.query === 'string' ? target.query : ''}`
  const words = new Set(memoryWords(query))
  if (!words.size) return undefined
  const scored = entries.map((e) => ({ e, score: memoryWords(`${e.key} ${e.text} ${e.previously ?? ''}`).filter((w) => words.has(w)).length }))
    .filter((x) => x.score > 0).sort((a, b) => b.score - a.score)
  // Two equally good matches: ask which one instead of guessing.
  if (!scored.length || (scored[1] && scored[1].score === scored[0]!.score)) return undefined
  return scored[0]!.e
}

/* ---------------------------------------------------------- the owner profile */

export class OwnerMemory {
  private readonly file: MemoryFile

  constructor(dataDir: string, private readonly now = Date.now) {
    this.file = new MemoryFile(dataDir, [OWNER_MEMORY_FILE, OWNER_MEMORY_BACKUP_FILE], true)
  }

  list(): MemoryEntry[] { return this.file.read() }
  revision(): string { return this.file.revision() }
  export(): string | undefined {
    const entries = this.list()
    return entries.length ? JSON.stringify({ version: 1, entries }) : undefined
  }

  /** Bring in a profile (the dots computer's import): the user's own lines and newer lines win. */
  merge(data: string): void {
    const entries = this.list()
    for (const e of parseMemory(data, true).entries) {
      const mine = entries.find((x) => sameKey(x.key, e.key))
      if (!mine) entries.push(e)
      else if ((e.owner && !mine.owner) || (!!e.owner === !!mine.owner && e.at > mine.at)) entries.splice(entries.indexOf(mine), 1, e)
    }
    this.file.write(entries)
  }

  write(raw: WriteInput, o: WriteOptions = {}): WriteResult {
    const { key, text } = safeLine(raw, 'about')
    if (!text) throw new Error('Give the fact to save.')
    const entries = this.list()
    const result = upsert(entries, 'about', key, text, this.now(), { ...o, sections: ['about'], ...(raw.changes === true ? { changes: true } : {}), ...(typeof raw.id === 'string' ? { id: raw.id } : {}) })
    this.file.write(entries)
    return result
  }

  remove(entry: MemoryEntry): void {
    this.file.write(this.list().filter((e) => e.id !== entry.id))
  }

  edit(id: string, raw: string): void {
    const entries = this.list()
    const entry = entries.find((e) => e.id === id)
    if (!entry) throw new Error('That memory entry is gone.')
    if (!raw.trim()) return this.file.write(entries.filter((e) => e !== entry))
    const kind = privateKind(`${entry.key}: ${raw}`)
    if (kind) throw new Error(PRIVATE_WHERE[kind])
    upsert(entries, 'about', entry.key, memoryText(raw), this.now(), { owner: true, sections: ['about'] })
    this.file.write(entries)
  }
}

/* ---------------------------------------------------------- one Dot */

export class DotMemory {
  private readonly file: MemoryFile

  constructor(dir: string, private readonly now = Date.now, private readonly shared?: OwnerMemory) {
    this.file = new MemoryFile(dir, [MEMORY_FILE, MEMORY_BACKUP_FILE], false)
  }

  private own(): MemoryEntry[] { return this.file.read() }
  private persist(entries: MemoryEntry[]): void { this.file.write(entries.filter((e) => e.section !== 'about')) }

  revision(): string { return `${this.file.revision()}${this.shared?.revision() ?? ''}` }

  export(): string | undefined {
    const entries = this.own()
    return entries.length ? JSON.stringify({ version: 1, entries }) : undefined
  }

  restore(data: string): void {
    this.persist(parseMemory(data).entries)
  }

  import(data: string): void {
    if (Buffer.byteLength(data) > 200_000) throw new Error('Choose a memory file under 200 KB.')
    const incoming: MemoryEntry[] = data.trimStart().startsWith('{')
      ? parseMemory(data).entries.filter((entry) => entry.section !== 'work')
      : data.split(/\r?\n/).flatMap((line): MemoryEntry[] => {
        const text = memoryText(line)
        return text ? [{ id: randomUUID(), section: 'facts', key: text.slice(0, 72), text, at: this.now(), owner: true }] : []
      }).slice(0, LIMITS.facts)
    if (!incoming.length) throw new Error('The file has no memory entries Tinihero can import.')
    const entries = this.own()
    const seen = new Set(entries.map(({ section, text }) => JSON.stringify([section, text])))
    for (const entry of incoming) {
      const key = JSON.stringify([entry.section, entry.text])
      if (seen.has(key)) continue
      seen.add(key)
      entries.push({ ...entry, id: randomUUID(), at: this.now(), owner: true })
    }
    this.persist(entries)
  }

  /** Its own entries and the owner profile (section `about`). */
  list(query = '', section?: MemorySection): MemoryEntry[] {
    const words = memoryWords(query).slice(0, 12)
    const all = section === 'about' ? this.shared?.list() ?? [] : section ? this.own() : [...(this.shared?.list() ?? []), ...this.own()]
    return all.filter((e) => (!section || section === e.section) &&
      words.every((word) => memoryWords(`${e.key} ${e.text} ${e.previously ?? ''}`).includes(word)))
  }

  /** dot_memory search: every query word ranked, not every word required. */
  search(query: string, section?: MemorySection, limit = 18): MemoryEntry[] {
    const all = this.list('', section)
    const words = new Set(memoryWords(query))
    if (!words.size) return all.slice(0, limit)
    return all.map((e) => ({ e, score: score(e, words) })).filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || b.e.at - a.e.at).slice(0, limit).map((x) => x.e)
  }

  notes(): DotNote[] {
    return this.list().map((entry) => ({
      file: memoryEntryPath(entry), title: entry.closed ? `Closed: ${entry.key}` : entry.key,
      text: entry.text, updatedAt: entry.at,
      ...(entry.previously ? { previously: entry.previously } : {}),
      ...(entry.changes ? { changes: true } : {}),
      ...(entry.by ? { by: entry.by } : {})
    }))
  }

  edit(file: string, raw: string): void {
    if (file.startsWith('memory/about/')) {
      if (!this.shared) throw new Error('That memory entry is gone.')
      return this.shared.edit(file.slice('memory/about/'.length), raw)
    }
    const entries = this.own()
    const entry = entries.find((e) => memoryEntryPath(e) === file)
    if (!entry) throw new Error('That memory entry is gone.')
    const kind = raw.trim() ? privateKind(`${entry.key}: ${raw}`) : undefined
    if (kind) throw new Error(PRIVATE_WHERE[kind])
    const text = memoryText(raw)
    if (text) {
      if (entry.text !== text && entry.section !== 'work') entry.previously = `${entry.text.slice(0, 140)} (until ${DATE(this.now())})`
      entry.text = text
      // Editing a log line must preserve its original date and weekly grouping.
      if (entry.section !== 'work') { entry.owner = true; entry.at = this.now() }
    }
    this.persist(text ? entries : entries.filter((e) => e !== entry))
  }

  forget(): void {
    this.persist([])
  }

  write(raw: WriteInput, o: WriteOptions | boolean = {}): WriteResult {
    const opts: WriteOptions = typeof o === 'boolean' ? { owner: o } : o
    // A fix by id keeps the entry's own section and label unless new ones are given.
    const target = typeof raw.id === 'string' && raw.id ? this.list().find((e) => e.id === raw.id) : undefined
    if (typeof raw.id === 'string' && raw.id && !target) throw new Error('That memory entry does not exist. Search first.')
    if (target) raw = { ...raw, section: raw.section ?? target.section, key: raw.key ?? target.key }
    const section = sectionOf(raw.section)
    if (!section || section === 'work') throw new Error('Give a section, a short label and a safe memory line.')
    if (section === 'about') {
      if (!this.shared) throw new Error('The owner profile is not available here.')
      if (!target || target.section === 'about') return this.shared.write(raw, opts)
      // A line of this Dot's own that is really about the owner moves to the shared profile.
      if (target.owner && !opts.owner) throw new Error('Your owner saved this entry. Change it only when your owner asks.')
      const moved = this.shared.write({ ...raw, id: undefined }, opts)
      this.persist(this.own().filter((e) => e.id !== target.id))
      return moved
    }
    const { key, text } = safeLine(raw, section)
    const entries = this.own()
    if (raw.close === true) {
      const existing = entries.find((e) => e.section === 'open' && (e.key.toLowerCase() === key.toLowerCase() || sameKey(e.key, key)))
      if (!existing || section !== 'open') throw new Error('Give the label of an existing open loop.')
      existing.closed = true
      existing.at = this.now()
      this.persist(entries)
      return { saved: { action: 'updated', label: `Closed: ${existing.key}` }, entry: existing }
    }
    // A Dot may not save a line about the owner here that belongs in the shared profile.
    if (section === 'facts' && isAboutKey(key) && this.shared && !target) return this.shared.write({ ...raw, key: aboutKey(key) }, opts)
    // Moved out of the owner profile into this Dot's own memory: the old shared line goes.
    if (target?.section === 'about') this.shared?.remove(target)
    const result = upsert(entries, section, key, text, this.now(), { ...opts, sections: ['purpose', 'preferences', 'open', 'facts'], ...(raw.changes === true ? { changes: true } : {}), ...(target && target.section !== 'about' ? { id: target.id } : {}) })
    this.persist(entries)
    return result
  }

  /** "Forget X": one entry by id, label or matching words (own memory or the owner profile). */
  remove(target: { id?: unknown; key?: unknown; query?: unknown; section?: unknown }, o: WriteOptions = {}): DotMemorySaved {
    const section = sectionOf(target.section)
    const entries = this.list('', section)
    const entry = pick(entries.filter((e) => !e.count), target)
    if (!entry) throw new Error('No single memory entry matches. Search first, then forget it by id.')
    if (entry.owner && !o.owner) throw new Error('Your owner saved this entry. Remove it only when your owner asks.')
    if (entry.section === 'about') this.shared?.remove(entry)
    // Forgotten means gone: the work log's lines that quote it go too, or ranking would bring it back.
    const words = memoryWords(entry.key)
    const quotes = (e: MemoryEntry) => e.section === 'work' && words.length > 0 && words.every((w) => memoryWords(`${e.key} ${e.text}`).includes(w))
    this.persist(this.own().filter((e) => e.id !== entry.id && !quotes(e)))
    return { action: 'forgot', label: entry.key, ...(entry.section === 'about' ? { shared: true } : {}) }
  }

  /** Lines the owner said that are clearly lasting rules ("from now on…", "remember that…"). */
  rememberCorrection(input: string): DotMemorySaved[] {
    const out: DotMemorySaved[] = []
    for (const line of input.split(/\n+/).slice(0, 20)) {
      const said = memoryText(line, 240)
      if (!said || !/^(?:no[, .!]+|actually[, .!]+|correction[: ,]+|i (?:prefer|want you to)\b|please (?:always|never)\b|always\b|never\b|from now on\b|instead[, ]+|next time\b|remember (?:that|to)\b)/i.test(said)) continue
      // "Remember that I'm out on Fridays" is saved as what to remember, not as the request.
      const text = said.replace(/^remember that\s+/i, '').replace(/^\w/, (c) => c.toUpperCase())
      try {
        const { saved } = this.write({ section: 'preferences', key: text.slice(0, 72), text }, { owner: true })
        if (saved) out.push(saved)
      } catch {
        // A line the privacy filter refuses is simply not kept.
      }
    }
    return out
  }

  record(task: string, answer: string, reason: TurnEndReason, purpose: string): void {
    const at = this.now()
    const entries = this.own()
    const job = memoryText(purpose, 220)
    const rememberedJob = entries.find((e) => e.section === 'purpose' && e.key === 'Job')
    if (job && !rememberedJob && !entries.some((e) => e.section === 'purpose')) {
      entries.push({ id: randomUUID(), section: 'purpose', key: 'Job', text: job, at })
    } else if (job && rememberedJob && !rememberedJob.owner && rememberedJob.text !== job) {
      rememberedJob.text = job
      rememberedJob.at = at
    }
    // "Forget that…" is not logged in the user's words (they would bring back what the user asked to forget).
    const key = /^(?:please\s+)?forget\b/i.test(task.trim()) ? 'Forgot a memory entry' : memoryText(task, 78) || `${DOT_NAME.Dot} run`
    const safeAnswer = memoryText(answer, 400)
    const result = reason === 'complete' ? safeAnswer.slice(0, 230) || 'Completed' : reason === 'cancelled' ? 'Stopped' : 'Could not finish'
    const link = /https?:\/\/[^\s<>()\]]+|(?:~\/|\.\/)[\w./-]+/.exec(safeAnswer)?.[0]
    const reference = memoryText(link, 100)
    entries.push({ id: randomUUID(), section: 'work', key, text: `${result}${reference && !result.includes(reference) ? ` · ${reference}` : ''}`.slice(0, 400), at })
    this.persist(entries)
  }

  /** Lift owner facts a Dot saved before the shared profile existed (name, time zone, language, city). */
  liftOwnerFacts(by?: string): void {
    if (!this.shared) return
    const entries = this.own()
    const lift = entries.filter((e) => e.section === 'facts' && isAboutKey(e.key))
    if (!lift.length) return
    const have = new Set(this.shared.list().map((e) => e.key))
    for (const e of lift) {
      if (!have.has(aboutKey(e.key))) {
        try { this.shared.write({ key: e.key, text: e.text }, { owner: !!e.owner, ...(by ? { by } : {}) }) } catch { continue }
      }
    }
    this.persist(entries.filter((e) => !lift.includes(e)))
  }

  /**
   * The memory a brain gets for one message (no model call): always the owner profile, purpose,
   * rules/preferences and open loops (the core), then the facts and work that best match the
   * message. Everything else stays reachable with dot_memory search.
   */
  context(message: string, currentPurpose?: string): DotMemoryContext & { ids: string[] } {
    const entries = this.list()
    const open = (section: MemorySection) => entries.filter((e) => e.section === section && !e.closed)
    const ids: string[] = []
    const line = (e: MemoryEntry) => {
      const head = e.text.toLowerCase().startsWith(e.key.toLowerCase()) || e.section === 'work' ? '' : `${e.key}: `
      const when = e.section === 'work' ? `${DATE(e.at)} ${e.key}: ` : ''
      const dated = e.changes ? ` (as of ${DATE(e.at)}; re-check before relying on it)` : ''
      return `${when}${head}${e.text}${dated}`.replace(/[<>]/g, '').replace(/\[\/?(?:Dot|Hero) memory\]/gi, '')
    }
    let budget = MEMORY_CORE_MAX_BYTES
    const take = (heading: string, list: MemoryEntry[], each: number): string => {
      const out: string[] = []
      for (const e of list) {
        const text = `- ${utf8Prefix(line(e), each)}`
        const bytes = Buffer.byteLength(text) + 1
        if (bytes > budget) break
        budget -= bytes
        out.push(text)
        ids.push(e.id)
      }
      if (!out.length) return ''
      budget -= Buffer.byteLength(heading) + 1
      return `${heading}\n${out.join('\n')}`
    }
    const job = open('purpose')
    const savedJobIsCurrent = (e: MemoryEntry) => e.key === 'Job' && !e.owner && e.text === memoryText(currentPurpose, 220)
    const core = [
      take(`About your owner (shared by all their ${DOT_NAME.Dots}):`, open('about').sort((a, b) => ABOUT_ORDER(a) - ABOUT_ORDER(b)), 160),
      take('Purpose:', job.filter((e) => !savedJobIsCurrent(e)).slice(0, 2), 220),
      take('Rules and preferences:', open('preferences'), 200),
      take('Open loops:', open('open').slice(0, 8), 160)
    ].filter(Boolean).join('\n')

    const words = new Set(memoryWords(message))
    budget = MEMORY_LINES_MAX_BYTES
    const ranked = (section: MemorySection, max: number) => open(section)
      .map((e) => ({ e, score: score(e, words) })).filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || b.e.at - a.e.at).slice(0, max).map((x) => x.e)
    // Only what this message is about: small talk adds nothing; the rest is one dot_memory search away.
    const lines: { id: string; text: string }[] = []
    for (const e of [...ranked('facts', 4), ...ranked('work', 2)]) {
      const text = utf8Prefix(line(e), 240)
      const bytes = Buffer.byteLength(text) + 3
      if (bytes > budget) continue
      budget -= bytes
      lines.push({ id: `${e.id}:${e.at}`, text })
      ids.push(e.id)
    }
    return { core, lines, ids }
  }
}

const ABOUT_ORDER = (e: MemoryEntry): number => {
  const i = ABOUT_KEYS.findIndex(([key]) => key === e.key)
  return i < 0 ? ABOUT_KEYS.length : i
}

function score(e: MemoryEntry, words: Set<string>): number {
  let n = 0
  for (const w of new Set(memoryWords(e.key))) if (words.has(w)) n += 2
  for (const w of new Set(memoryWords(e.text))) if (words.has(w)) n += 1
  return n
}
