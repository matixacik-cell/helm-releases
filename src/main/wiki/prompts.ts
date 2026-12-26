/**
 * Repo Wiki: the task each page writer gets, and how its answer becomes a page.
 * Pure functions (unit-tested).
 */
import { WIKI_LANGUAGES, type WikiLanguage, type WikiPage } from '@shared/wiki'

/** First line of every writer task (the fake model in tests keys on it). */
export const WRITER_MARK = 'HELM REPO WIKI PAGE'

export interface WriterContext {
  /** Project (folder) name. */
  name: string
  language: WikiLanguage
  /** Every page of the wiki (to link and to avoid repeating). */
  pages: readonly WikiPage[]
  /** A short listing of the project's folders and file counts. */
  outline: string
  /** Recent changes only: `git log` lines. */
  commits?: readonly string[]
}

const FOR_BUILDERS: Record<WikiLanguage, string> = { en: 'For builders', sk: 'Pre vývojárov' }
const SOURCES: Record<WikiLanguage, string> = { en: 'Sources', sk: 'Zdroje' }

export function writerTask(page: WikiPage, ctx: WriterContext): string {
  const lang = WIKI_LANGUAGES.find((l) => l.id === ctx.language)?.promptName ?? 'English'
  const others = ctx.pages
    .filter((p) => p.id !== page.id)
    .map((p) => `- ${p.title}`)
    .join('\n')
  const lines = [
    WRITER_MARK,
    `Page id: ${page.id}`,
    '',
    `Write ONE page of the Repo Wiki for the project "${ctx.name}" (the folder you are in).`,
    `Page: ${page.title}`,
    `Goal: ${page.goal}`,
    '',
    page.sources.length
      ? `Read these files first (paths from the project folder), then look at others only if you need to:\n${page.sources.map((s) => `- ${s}`).join('\n')}`
      : 'You do not need to read files for this page unless it helps.',
    ...(ctx.commits?.length ? ['', 'Commit history (newest first: short hash, date, message):', ...ctx.commits.map((c) => `  ${c}`)] : []),
    '',
    'Project outline (folders and how many files each holds):',
    ctx.outline,
    '',
    'Other pages of this wiki (do not repeat them; you may mention them by name):',
    others || '- (none)',
    '',
    'How to write it:',
    `- Language: ${lang}. Write the whole page in ${lang}${ctx.language === 'en' ? '' : ' (keep code, file names and commands as they are)'}.`,
    '- Start with one line: "# " and the page title. For a folder page, use a short plain title that says what the folder does.',
    '- First part: plain words for a non-coder (the owner is a beginner). Short paragraphs, everyday analogies, explain any technical word the first time. No code there.',
    `- Then a section "## ${FOR_BUILDERS[ctx.language]}" with the technical detail: important files and what they do, how the pieces call each other, commands, gotchas. Code blocks and a small table are welcome; a mermaid diagram only if it really helps.`,
    '- Cite files as markdown links with their path from the project folder, like [src/app.ts](src/app.ts). Only cite files that exist.',
    `- End with "## ${SOURCES[ctx.language]}": a list of the files you cited, as links.`,
    '- Never copy secret values (keys, tokens, passwords). Name a setting, never its value.',
    '- Be accurate: if you are not sure about something, say so rather than guess.',
    '- Your final message must be ONLY the finished page in markdown: no preamble, no notes about what you did.'
  ]
  return lines.join('\n')
}

/** "src (42 files)\n  src/main (20)..." for the writer's orientation. Two levels, capped. */
export function outlineOf(paths: readonly string[], maxLines = 40): string {
  const counts = new Map<string, number>()
  let rootFiles = 0
  for (const p of paths) {
    const parts = p.split('/')
    if (parts.length === 1) {
      rootFiles++
      continue
    }
    counts.set(parts[0]!, (counts.get(parts[0]!) ?? 0) + 1)
    if (parts.length > 2) {
      const two = `${parts[0]}/${parts[1]}`
      counts.set(two, (counts.get(two) ?? 0) + 1)
    }
  }
  const lines = [...counts.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([dir, n]) => `${dir.includes('/') ? '  ' : ''}${dir}/ (${n} ${n === 1 ? 'file' : 'files'})`)
  const shown = lines.slice(0, maxLines)
  if (lines.length > maxLines) shown.push(`  ... and ${lines.length - maxLines} more folders`)
  shown.push(`(top level: ${rootFiles} ${rootFiles === 1 ? 'file' : 'files'})`)
  return shown.join('\n')
}

export interface WrittenPage {
  markdown: string
  /** The page's own "# " title (folder pages take it). */
  title?: string
  /** Known files the page names (links or `code`). */
  cites: string[]
}

/** Clean a writer's final message into the page, and find the files it cites. */
export function parseWrittenPage(raw: string, knownFiles: ReadonlySet<string>): WrittenPage {
  let text = raw.replace(/\r\n/g, '\n').trim()
  // A whole answer wrapped in ```markdown ... ```.
  const fenced = /^```(?:markdown|md)?\n([\s\S]*?)\n```$/i.exec(text)
  if (fenced) text = fenced[1]!.trim()
  // Chatter before the page ("Here is the page:").
  const h1 = text.search(/^# \S/m)
  if (h1 > 0 && h1 < 400) text = text.slice(h1)
  const title = /^# (.+)$/m.exec(text)?.[1]?.trim().replace(/[*_`]/g, '')
  const cites = new Set<string>()
  const consider = (candidate: string) => {
    const clean = candidate
      .trim()
      .replace(/^<|>$/g, '')
      .replace(/^\.\//, '')
      .replace(/[#?].*$/, '')
      .replace(/:\d+(-\d+)?$/, '')
    if (knownFiles.has(clean)) cites.add(clean)
  }
  for (const m of text.matchAll(/\]\(([^)\s]+)\)/g)) consider(decodeSafe(m[1]!))
  for (const m of text.matchAll(/`([^`\n]{2,200})`/g)) consider(m[1]!)
  return { markdown: `${text}\n`, ...(title ? { title: title.slice(0, 120) } : {}), cites: [...cites].sort() }
}

function decodeSafe(s: string): string {
  try {
    return decodeURI(s)
  } catch {
    return s
  }
}
