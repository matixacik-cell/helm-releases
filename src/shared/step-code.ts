/**
 * The code an edit or write step shows in the chat ("Updated Header.tsx +3 -1" and its
 * red and green lines). Built in main from what the brains really report: Claude's
 * old_string/new_string and structuredPatch, Pi's edit args and details.diff. Pure.
 *
 * Capped here, so a huge write can never reach the renderer or the saved chats whole.
 * A file that looks secret keeps its name and counts only: the lines never leave main.
 */

export type StepCodeLineKind = 'add' | 'del' | 'ctx'

/** Same shape as a line of a parsed git diff (lib/diff.ts), so one component draws both. */
export interface StepCodeLine {
  kind: StepCodeLineKind
  text: string
  oldNo?: number
  newNo?: number
}

export interface StepCodeHunk {
  lines: StepCodeLine[]
}

export interface StepCode {
  /** The file's name (no folders). */
  file: string
  adds: number
  dels: number
  /** true = it did not exist before; undefined = not known yet (Pi never says). */
  isNew?: boolean
  /** Missing on a secret file (the row and counts only). */
  hunks?: StepCodeHunk[]
  /** The file looks secret: its contents were never read into this. */
  secret?: true
  /** Lines the change really has, when more than `hunks` keeps. */
  fullLines?: number
}

/** The most lines kept per step. */
export const MAX_CODE_LINES = 200
/** The most characters of code kept per step. */
export const MAX_CODE_CHARS = 32 * 1024
/** One absurdly long line (minified code) is cut here. */
const MAX_LINE_CHARS = 2000

const leaf = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path

const SECRET_NAMES = [
  /^\.env($|[.-])/i,
  /\.env$/i,
  /\.vars$/i,
  /\.(pem|key|p8|p12|pfx|jks|keystore|asc|gpg|ppk)$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)/i,
  /credential/i,
  /secret/i,
  /(^|[._-])(api[._-]?keys?|tokens?|passwords?|passwd)([._-]|$)/i,
  /^\.?(npmrc|netrc|pypirc)$/i,
  /^auth\.json$/i
]

/** Does this path look like it holds keys or passwords? */
export function isSecretPath(path: string): boolean {
  const name = leaf(path)
  return SECRET_NAMES.some((re) => re.test(name))
}

function splitLines(text: string): string[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  return lines
}

/** Keeps the first MAX_CODE_LINES lines / MAX_CODE_CHARS characters; the counts stay true. */
export function capCode(code: StepCode): StepCode {
  if (!code.hunks) return code
  const total = code.hunks.reduce((n, h) => n + h.lines.length, 0)
  let lines = 0
  let chars = 0
  const hunks: StepCodeHunk[] = []
  outer: for (const h of code.hunks) {
    const kept: StepCodeLine[] = []
    for (const l of h.lines) {
      const text = l.text.length > MAX_LINE_CHARS ? `${l.text.slice(0, MAX_LINE_CHARS)}…` : l.text
      if (lines >= MAX_CODE_LINES || chars + text.length > MAX_CODE_CHARS) {
        if (kept.length) hunks.push({ lines: kept })
        break outer
      }
      kept.push(text === l.text ? l : { ...l, text })
      lines++
      chars += text.length
    }
    if (kept.length) hunks.push({ lines: kept })
  }
  return { ...code, hunks, ...(lines < total ? { fullLines: total } : {}) }
}

const count = (hunks: readonly StepCodeHunk[]): { adds: number; dels: number } => {
  let adds = 0
  let dels = 0
  for (const h of hunks) for (const l of h.lines) l.kind === 'add' ? adds++ : l.kind === 'del' ? dels++ : 0
  return { adds, dels }
}

function finish(path: string, hunks: StepCodeHunk[], isNew?: boolean): StepCode {
  const { adds, dels } = count(hunks)
  const file = leaf(path)
  const flag = isNew === undefined ? {} : { isNew }
  if (isSecretPath(path)) return { file, adds, dels, ...flag, secret: true }
  return capCode({ file, adds, dels, ...flag, hunks })
}

/** A whole file being written: every line green, numbered from 1. */
export function codeFromWrite(path: string, content: string, isNew?: boolean): StepCode {
  return finish(path, [{ lines: splitLines(content).map((text, i) => ({ kind: 'add' as const, text, newNo: i + 1 })) }], isNew)
}

function replacementHunk(oldText: string, newText: string): StepCodeHunk {
  const a = splitLines(oldText)
  const b = splitLines(newText)
  // The lines both sides share at the ends are context; the middle is the change.
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const ctx = (text: string): StepCodeLine => ({ kind: 'ctx', text })
  return {
    lines: [
      ...a.slice(0, head).map(ctx),
      ...a.slice(head, a.length - tail).map((text): StepCodeLine => ({ kind: 'del', text })),
      ...b.slice(head, b.length - tail).map((text): StepCodeLine => ({ kind: 'add', text })),
      ...(tail ? a.slice(a.length - tail).map(ctx) : [])
    ]
  }
}

/** Replacements before they ran: the right lines with no line numbers yet (the real ones come with the result). */
export function codeFromEdits(path: string, edits: readonly { oldText: string; newText: string }[]): StepCode {
  return finish(path, edits.map((e) => replacementHunk(e.oldText, e.newText)))
}

/** Claude's structuredPatch: hunks with real line numbers. Undefined when there is nothing usable. */
export function codeFromPatch(path: string, patch: unknown): StepCode | undefined {
  if (!Array.isArray(patch) || patch.length === 0) return undefined
  const hunks: StepCodeHunk[] = []
  for (const raw of patch) {
    if (!raw || typeof raw !== 'object') continue
    const h = raw as { oldStart?: unknown; newStart?: unknown; lines?: unknown }
    if (!Array.isArray(h.lines)) continue
    let oldNo = typeof h.oldStart === 'number' ? h.oldStart : 1
    let newNo = typeof h.newStart === 'number' ? h.newStart : 1
    const lines: StepCodeLine[] = []
    for (const line of h.lines) {
      if (typeof line !== 'string') continue
      const text = line.slice(1)
      if (line.startsWith('+')) lines.push({ kind: 'add', text, newNo: newNo++ })
      else if (line.startsWith('-')) lines.push({ kind: 'del', text, oldNo: oldNo++ })
      else if (line.startsWith(' ')) lines.push({ kind: 'ctx', text, oldNo: oldNo++, newNo: newNo++ })
      // "\ No newline at end of file" is not a line of the file.
    }
    if (lines.length) hunks.push({ lines })
  }
  return hunks.length ? finish(path, hunks) : undefined
}

/**
 * Pi's details.diff: "+12 text", "-12 text", " 12 text", and " ... " between far-apart
 * changes. It numbers context by the old file, so the new number is worked out as it goes.
 */
export function codeFromPiDiff(path: string, diff: unknown): StepCode | undefined {
  if (typeof diff !== 'string' || diff.length === 0) return undefined
  const hunks: StepCodeHunk[] = []
  let lines: StepCodeLine[] = []
  let shift = 0
  const close = () => {
    if (lines.length) hunks.push({ lines })
    lines = []
  }
  for (const raw of diff.split('\n')) {
    if (/^\s+\.\.\.\s*$/.test(raw)) {
      close()
      continue
    }
    const m = /^([+\- ])\s*(\d+) ?(.*)$/.exec(raw)
    if (!m) continue
    const no = Number(m[2])
    const text = m[3] as string
    if (m[1] === '+') {
      lines.push({ kind: 'add', text, newNo: no })
      shift++
    } else if (m[1] === '-') {
      lines.push({ kind: 'del', text, oldNo: no })
      shift--
    } else lines.push({ kind: 'ctx', text, oldNo: no, newNo: no + shift })
  }
  close()
  return hunks.length ? finish(path, hunks) : undefined
}

/** The same code with every line passed through `fn` (Pi's secret scrubber). */
export function mapCodeText(code: StepCode, fn: (s: string) => string): StepCode {
  if (!code.hunks) return code
  return { ...code, hunks: code.hunks.map((h) => ({ lines: h.lines.map((l) => ({ ...l, text: fn(l.text) })) })) }
}

/** How much of a saved chat this code takes (characters, roughly). */
export function codeSize(code: StepCode): number {
  let n = 0
  for (const h of code.hunks ?? []) for (const l of h.lines) n += l.text.length + 24
  return n
}

/** The words on a code step's row: "Updating Header.tsx" while it runs, then "Updated" / "Created" / "Wrote". */
export function codeRowTitle(kind: string, code: Pick<StepCode, 'file' | 'isNew'>, running: boolean): string {
  if (kind === 'edit') return `${running ? 'Updating' : 'Updated'} ${code.file}`
  if (running) return `Writing ${code.file}`
  if (code.isNew === true) return `Created ${code.file}`
  if (code.isNew === false) return `Updated ${code.file}`
  return `Wrote ${code.file}`
}
