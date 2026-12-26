/**
 * Helm's instructions file (~/Helm/instructions.md) as groups. The file stays ONE plain text file, read by both
 * brains exactly as before; this module only splits it by its headings into
 * About you / How Helm talks / How Helm works / Safety / Anything else, and joins
 * it back. Nothing edited = the very same bytes.
 *
 * Also the `propose_instructions` tool's checks and reply (the AI suggests new
 * instructions as a card the user saves). Pure, no imports: scripts/gen-automation-tool.mjs
 * also writes it to src/main/automations/bin/instructions.gen.mjs for the tool.
 */

export type SectionKey = 'about' | 'talk' | 'work' | 'safety' | 'other'
export type Sections = Record<SectionKey, string>

export const SECTION_KEYS: readonly SectionKey[] = ['about', 'talk', 'work', 'safety', 'other']

/** The cards on the page: title, one muted hint, and the heading a new section gets in the file. */
export const SECTION_INFO: Record<SectionKey, { title: string; hint: string; heading: string }> = {
  about: { title: 'About you', hint: 'Who you are, your business, your usual stack.', heading: 'About me' },
  talk: { title: 'How Tinihero talks', hint: 'How you like answers: length, words, tone.', heading: 'How to talk' },
  work: { title: 'How Tinihero works', hint: 'How it should do the work: saves, checks, proof.', heading: 'How to work' },
  safety: { title: 'Safety', hint: 'What it must never do without your yes.', heading: 'Safety' },
  other: { title: 'Anything else', hint: 'Everything outside those headings (the opening line, design rules).', heading: '' }
}

/** Which group a heading belongs to (only the first match of each group is that group). */
function groupOf(heading: string): SectionKey {
  const h = heading.replace(/^#+\s*/, '').trim().toLowerCase()
  if (/^about\b/.test(h)) return 'about'
  if (/^(how (to|tinihero|helm|you) talks?|talking|tone|communication|answers)\b/.test(h)) return 'talk'
  if (/^(how (to|tinihero|helm|you) works?|working|workflow)\b/.test(h)) return 'work'
  if (/^(safety|security|guardrails)\b/.test(h)) return 'safety'
  return 'other'
}

const isListLine = (l: string) => /^\s*([-*+]\s|\d+[.)]\s)/.test(l)

/** A heading: "# Title", or a short plain line after a blank line that a list starts under. */
function isHeading(lines: readonly string[], i: number): boolean {
  const l = lines[i]!
  const t = l.trim()
  if (!t || (i > 0 && lines[i - 1]!.trim() !== '')) return false
  if (/^#{1,6}\s+\S/.test(t)) return true
  if (isListLine(l) || t.length > 60 || /[.:!?]$/.test(t)) return false
  const next = lines[i + 1]
  return next !== undefined && isListLine(next)
}

interface Block {
  /** The heading line as written, or null for the text before the first heading. */
  heading: string | null
  group: SectionKey
  /** The block's lines, heading included, exactly as in the file. */
  lines: string[]
}

function blocksOf(text: string): Block[] {
  const lines = text.split('\n')
  const blocks: Block[] = []
  let cur: Block = { heading: null, group: 'other', lines: [] }
  const taken = new Set<SectionKey>()
  lines.forEach((l, i) => {
    if (isHeading(lines, i)) {
      blocks.push(cur)
      let group = groupOf(l)
      if (group !== 'other' && taken.has(group)) group = 'other'
      if (group !== 'other') taken.add(group)
      cur = { heading: l, group, lines: [l] }
    } else cur.lines.push(l)
  })
  blocks.push(cur)
  return blocks
}

const trimLines = (lines: readonly string[]) => lines.join('\n').trim()
const bodyOf = (b: Block) => trimLines(b.heading === null ? b.lines : b.lines.slice(1))

/** The file as the five cards' texts (headings stay in the file, not in the cards). */
export function splitInstructions(text: string): Sections {
  const out: Sections = { about: '', talk: '', work: '', safety: '', other: '' }
  const other: string[] = []
  for (const b of blocksOf(text.replace(/\r\n?/g, '\n'))) {
    if (b.group === 'other') {
      const raw = trimLines(b.lines)
      if (raw) other.push(raw)
    } else out[b.group] = bodyOf(b)
  }
  out.other = other.join('\n\n')
  return out
}

/**
 * The file with these card texts. Unchanged cards = `text` untouched (byte for
 * byte). Otherwise: the opening text, then About / talk / work / safety under their
 * own headings (a new one gets a plain heading), then the other headed sections.
 * An emptied card drops its section.
 */
export function joinInstructions(text: string, sections: Partial<Sections>): string {
  const norm = text.replace(/\r\n?/g, '\n')
  const before = splitInstructions(norm)
  const next: Sections = { ...before, ...Object.fromEntries(Object.entries(sections).map(([k, v]) => [k, (v ?? '').replace(/\r\n?/g, '\n').trim()])) }
  if (SECTION_KEYS.every((k) => next[k] === before[k])) return text
  const blocks = blocksOf(norm)
  const headingOf = (k: SectionKey) => blocks.find((b) => b.group === k)?.heading ?? SECTION_INFO[k].heading
  // "Anything else": its own opening text goes on top, its headed sections at the end.
  const otherBlocks = blocksOf(next.other)
  const opening = trimLines(otherBlocks[0]!.heading === null ? otherBlocks[0]!.lines : [])
  const tail = otherBlocks.filter((b) => b.heading !== null).map((b) => trimLines(b.lines))
  const parts = [opening, ...(['about', 'talk', 'work', 'safety'] as const).map((k) => (next[k] ? `${headingOf(k)}\n${next[k]}` : '')), ...tail]
  return parts.filter((p) => p.trim()).join('\n\n')
}

/* ---------------------------------------------------------------- the diff on the card */

export type DiffLine = { op: 'same' | 'add' | 'del'; text: string }

/** Line diff (LCS): what the card marks as added / removed. */
export function lineDiff(a: string, b: string): DiffLine[] {
  const x = a ? a.split('\n') : []
  const y = b ? b.split('\n') : []
  const n = x.length
  const m = y.length
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i]![j] = x[i] === y[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!)
  const out: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (x[i] === y[j]) out.push({ op: 'same', text: x[i++]! }), j++
    else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) out.push({ op: 'del', text: x[i++]! })
    else out.push({ op: 'add', text: y[j++]! })
  }
  while (i < n) out.push({ op: 'del', text: x[i++]! })
  while (j < m) out.push({ op: 'add', text: y[j++]! })
  return out
}

/* ---------------------------------------------------------------- propose_instructions */

export interface InstructionsProposal {
  /** Only the sections the AI suggests; a missing one stays as it is. */
  sections: Partial<Sections>
}

/** About 400 words is the aim; past this the tool asks the AI to shorten. */
export const MAX_PROPOSAL_WORDS = 650
export const LONG_INSTRUCTIONS_TOKENS = 900

const words = (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0)

/** The tool's arguments, checked. Throws a message the AI can act on. */
export function validateInstructionsProposal(raw: unknown): InstructionsProposal {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
  const s = r?.sections && typeof r.sections === 'object' && !Array.isArray(r.sections) ? (r.sections as Record<string, unknown>) : null
  if (!s) throw new Error('Give sections: an object with any of about, talk, work, safety, other (each plain text).')
  const unknown = Object.keys(s).filter((k) => !(SECTION_KEYS as readonly string[]).includes(k))
  if (unknown.length) throw new Error(`Unknown section ${unknown.map((k) => `"${k}"`).join(', ')}. Use about, talk, work, safety, other.`)
  const sections: Partial<Sections> = {}
  for (const k of SECTION_KEYS) {
    const v = s[k]
    if (v === undefined || v === null) continue
    if (typeof v !== 'string') throw new Error(`sections.${k} must be text.`)
    sections[k] = v.replace(/\r\n?/g, '\n').trim()
  }
  if (!Object.values(sections).some((v) => v)) throw new Error('Give at least one section with text.')
  const total = Object.values(sections).reduce((n, v) => n + words(v ?? ''), 0)
  if (total > MAX_PROPOSAL_WORDS) throw new Error(`Too long (${total} words): keep the instructions under about 400 words. Every word is sent with each task.`)
  return { sections }
}

/** The line the tool's answer ends with; the mappers read the proposal back from it. */
export const INSTRUCTIONS_MARKER = '[helm-instructions-proposal]'

export function instructionsReply(p: InstructionsProposal): string {
  const names = SECTION_KEYS.filter((k) => p.sections[k] !== undefined).map((k) => SECTION_INFO[k].title)
  return [
    `Shown to the user as an instructions card (${names.join(', ')}), with the changed lines marked.`,
    'Nothing is saved yet: they click Save instructions, or Edit first. Do not write the file yourself. Tell them in one short line what changed.',
    `${INSTRUCTIONS_MARKER} ${JSON.stringify(p)}`
  ].join('\n')
}

export function parseInstructionsReply(text: string): InstructionsProposal | undefined {
  const lines = text.replace(/\r/g, '').split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!.trim()
    if (!l.startsWith(INSTRUCTIONS_MARKER)) continue
    try {
      return validateInstructionsProposal(JSON.parse(l.slice(INSTRUCTIONS_MARKER.length)))
    } catch {
      return undefined
    }
  }
  return undefined
}
