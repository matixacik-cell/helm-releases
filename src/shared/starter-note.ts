/**
 * Helm's instructions: the system prompt every chat begins with (both brains).
 * The app has a built-in Markdown default.
 * The user edits their own copy in Settings > Instructions (`~/Helm/instructions.md`,
 * see src/main/helm-home.ts), which engines receive as `StartChatOptions.instructions`.
 */
import note from './starter-note.md?raw'
import noteV1 from './starter-note-v1.md?raw'

/** The template. */
export const STARTER_TEMPLATE: string = note.trim()

const DEFAULT_ABOUT = '- They build things with Tinihero. Ask what they are working on when it matters.'

/** The default before 2026-12-08 (twice as long): an unedited copy of it is upgraded (upgradeStarterNote). */
const TEMPLATE_V1: string = noteV1.trim()

/** The defaults as they read before the app was renamed: unedited copies are upgraded too. */
const BEFORE_RENAME = (text: string): string => text.replaceAll('Tinihero', 'Helm')

function renderHelmStarterNote(name?: string, lines: readonly string[] = [], template: string = STARTER_TEMPLATE): string {
  const who = name?.trim() || 'the user'
  return template.replaceAll('{about}', lines.length ? lines.join('\n') : DEFAULT_ABOUT)
    .replaceAll("{name}'s", who === 'the user' ? "the user's" : `${who}'s`)
    .replaceAll('{name}', who)
}

/**
 * An instructions file that is still exactly the old default (with its name and "about" lines) becomes the
 * new, leaner default with the same name and lines. Anything the user changed: null (it stays theirs).
 */
export function upgradeStarterNote(text: string): string | null {
  const t = text.replace(/\r\n?/g, '\n').trim()
  const who = /^You are Helm, (.+?)'s coding helper on their computer\.$/m.exec(t)?.[1]
  if (!who) return null
  const name = who === 'the user' ? undefined : who
  const about = /\nAbout .+\n([\s\S]*?)\n\nHow to talk\n/.exec(t)?.[1]
  if (about === undefined) return null
  const lines = about === BEFORE_RENAME(DEFAULT_ABOUT) ? [] : about.split('\n')
  const old = [STARTER_TEMPLATE, TEMPLATE_V1].map((template) => BEFORE_RENAME(renderHelmStarterNote(name, lines, template)))
  if (!old.includes(t)) return null
  return renderHelmStarterNote(name, lines)
}

/** Every line of the old defaults that calls the app Helm, as a pattern (the name in it is the user's). */
const OLD_NAME_LINES: readonly RegExp[] = [STARTER_TEMPLATE, TEMPLATE_V1, DEFAULT_ABOUT].flatMap((t) => BEFORE_RENAME(t).split('\n'))
  .filter((line) => /\bHelm\b/.test(line))
  .map((line) => new RegExp(`^${line.split(/\{name\}(?:'s)?/).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.+')}$`))

/**
 * Instructions the user changed keep the old defaults' lines, so the AI still read "You are Helm". For the AI
 * those lines carry the app's name of today; the file and the user's own lines stay as they are.
 */
export function currentAppName(text: string): string {
  if (!/\bHelm\b/.test(text)) return text
  return text.split('\n').map((line) => (OLD_NAME_LINES.some((old) => old.test(line.trimEnd())) ? line.replace(/\bHelm\b/g, 'Tinihero') : line)).join('\n')
}

/** The default with any details provided during first-run setup. */
export function renderStarterNote(name?: string, about?: string): string {
  const lines = (about ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 12)
    .map((l) => (l.startsWith('- ') ? l : `- ${l}`))
  return renderHelmStarterNote(name, lines)
}

/** The built-in default instructions (no name known). */
export const STARTER_NOTE: string = renderStarterNote()

/**
 * Instructions (the user's file, or the default) + brain-specific extra sections (e.g.
 * the built-in browser lines) + the project's CLAUDE.md / AGENTS.md (pass its
 * text, or undefined if the project has none).
 */
export function buildStarterContext(projectClaudeMd?: string, extra: readonly string[] = [], instructions?: string): string {
  const base = instructions?.trim() || STARTER_NOTE
  const head = [base, ...extra.map((x) => x.trim()).filter(Boolean)].join('\n\n')
  const project = projectClaudeMd?.trim()
  if (!project) return head
  return `${head}\n\n---\n\n# This project's own instructions (CLAUDE.md / AGENTS.md). Follow them too.\n\n${project}`
}

/** Rough token count (about 4 characters per token, like most tokenizers on English). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4)
}
