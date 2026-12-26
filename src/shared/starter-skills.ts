/**
 * The skills Helm ships for everyone (files in `skills/`, packed to Resources/skills).
 * Pure: the main process lists them and tells the AI, the renderer hides a person's
 * own copy. Same names as in the / menu.
 */
import type { CommandCatalog, SkillInfo } from './ipc'

export interface StarterSkill {
  /** What follows "/" in the message box. */
  name: string
  /** Its folder inside the built-in skills folder. */
  folder: string
  /** One short line for the card and the / menu. */
  description: string
  /** The side sheet's text. */
  details: string
  /** The AI's list: when this one fits. */
  when: string
  /** Names a person's own copy may go by (frontmatter name or folder name). */
  aliases: readonly string[]
  /** The AI never starts it on its own judgment of the job, only when the person asks (upstream's disable-model-invocation). */
  onlyWhenAsked?: boolean
  /** Its SKILL.md has the AI run Node, so a computer with no Node gets Helm's stand-in. */
  runsNode?: boolean
  /** Uses programs a person may not have (Helm installs none): adds the "if one is missing" line to the note. */
  needsPrograms?: boolean
}

export const STARTER_SKILLS: readonly StarterSkill[] = [
  {
    name: 'taste',
    folder: 'taste',
    description: 'Websites and landing pages that do not look templated',
    details: 'A full kit for building and reviewing websites and landing pages: layout, type, real photos, motion, and a final check in a real browser. From the open-source taste-skill project.',
    when: 'websites and landing pages',
    aliases: ['taste', 'taste-skill', 'design-taste-frontend'],
    runsNode: true
  },
  {
    name: 'design',
    folder: 'design',
    description: 'Clear, distinctive design for apps and other interfaces',
    details: 'Picks an aesthetic direction and typography for apps, dashboards and any interface that is not a website or landing page, so the result does not look like a template. From Anthropic.',
    when: 'apps and any interface that is not a website or landing page',
    aliases: ['design', 'frontend-design']
  },
  {
    name: 'ui-ux',
    folder: 'ui-ux',
    description: 'Looks up colors, fonts, styles and UX rules for any screen',
    details: 'A small offline collection of color palettes, font pairings, layouts and usability checks. Search uses Python and the UI/UX Pro Max search engine.',
    when: 'a lookup, not a main skill: colors, fonts, styles or UX rules for one question, with its scripts/search.py (python3); taste stays the skill for websites, design for apps',
    aliases: ['ui-ux', 'ui-ux-pro-max'],
    needsPrograms: true
  },
  {
    name: 'writing',
    folder: 'writing',
    description: 'Plain writing with a point of view, for emails, posts and docs',
    details: 'For emails, posts, site copy and docs: short plain sentences, a real point of view, nothing invented, and none of the phrases that make text read as machine-written.',
    when: 'anything people will read: emails, posts, site copy, docs',
    aliases: ['writing']
  },
  {
    name: 'grill-me',
    folder: 'grill-me',
    description: 'Questions you hard about a plan until it holds up',
    details: 'Interviews you about a plan, decision or idea, round by round, with a recommended answer for every question, until nothing is left assumed. It only starts when you ask for it. From the open-source mattpocock/skills project.',
    when: 'only when the person asks to be questioned about a plan or to stress-test an idea',
    aliases: ['grill-me', 'grilling'],
    onlyWhenAsked: true
  },
  {
    name: 'diagnosing-bugs',
    folder: 'diagnosing-bugs',
    description: 'Finds the real cause when something is broken or slow',
    details: 'A step-by-step way through hard bugs and slowdowns: first build a quick check that shows the problem, then test one idea at a time, and fix only what was proven. From the open-source mattpocock/skills project.',
    when: 'something is broken, failing, throwing errors or slow',
    aliases: ['diagnosing-bugs', 'diagnose']
  },
  {
    name: 'pdf',
    folder: 'pdf',
    description: 'Reads, makes and edits PDF files',
    details: 'Pulls out text and tables, merges, splits and rotates pages, fills in forms and makes new PDFs. Uses Python and a few free tools: if your computer is missing one, the AI tells you which and how to get it. From Anthropic.',
    when: 'reading, making or editing PDF files',
    aliases: ['pdf'],
    needsPrograms: true
  },
  {
    name: 'word',
    folder: 'word',
    description: 'Reads, makes and edits Word documents',
    details: 'Writes new .docx files, edits existing ones, and handles tracked changes and comments. Uses free tools like Node, Python, Pandoc and LibreOffice: if your computer is missing one, the AI tells you which and how to get it. From Anthropic.',
    when: 'reading, making or editing Word documents (.docx)',
    aliases: ['word', 'docx'],
    runsNode: true,
    needsPrograms: true
  },
  {
    name: 'excel',
    folder: 'excel',
    description: 'Reads, makes and edits spreadsheets',
    details: 'Builds and fixes spreadsheets with real formulas, cleans up messy data and checks the numbers add up. Uses Python and LibreOffice: if your computer is missing one, the AI tells you which and how to get it. From Anthropic.',
    when: 'reading, making or editing spreadsheets (.xlsx, .csv)',
    aliases: ['excel', 'xlsx'],
    needsPrograms: true
  },
  {
    name: 'powerpoint',
    folder: 'powerpoint',
    description: 'Reads, makes and edits PowerPoint slides',
    details: 'Builds decks from scratch or from your template, edits existing slides and checks how they really look. Uses free tools like Node, Python and LibreOffice: if your computer is missing one, the AI tells you which and how to get it. From Anthropic.',
    when: 'reading, making or editing PowerPoint slides (.pptx)',
    aliases: ['powerpoint', 'pptx'],
    runsNode: true,
    needsPrograms: true
  }
]

/**
 * A built-in's name in `settings.commands.disabledSkills`. Its own namespace, so switching off
 * Helm's `taste` does not also switch off someone's own skill that is called `taste`.
 */
export const starterSettingName = (name: string): string => `helm:${name}`

/** The name a skill goes by in `disabledSkills` (a market skill: `market/<name>`, = @shared/skill-market `marketSettingName`). */
export function skillSettingName(s: Pick<SkillInfo, 'name' | 'helm' | 'market'>): string {
  return s.helm ? starterSettingName(s.name) : s.market ? `market/${s.name}` : s.name
}

export function starterEnabled(name: string, disabled: readonly string[]): boolean {
  return !disabled.includes(starterSettingName(name))
}

const folderOf = (path: string): string => path.split(/[\\/]/).slice(-2, -1)[0] ?? ''

/**
 * The catalog with a person's own copies hidden while Helm's is on. Matches a personal
 * skill's frontmatter name AND its folder name (an older `taste` is folder `taste`, name
 * `design-taste-frontend`). Switch Helm's off and theirs is back. Plugin skills keep their
 * own `plugin:name`, so they never clash.
 */
export function withoutShadowed<T extends Pick<CommandCatalog, 'skills' | 'commands'>>(catalog: T, disabled: readonly string[]): T {
  const on = STARTER_SKILLS.filter((s) => catalog.skills.some((k) => k.helm && k.name === s.name) && starterEnabled(s.name, disabled))
  const aliases = new Set(on.flatMap((s) => s.aliases))
  const names = new Set(on.map((s) => s.name))
  return {
    ...catalog,
    skills: catalog.skills.filter((k) => k.helm || k.market || k.source || !(aliases.has(k.name) || aliases.has(folderOf(k.path)))),
    commands: catalog.commands.filter((c) => !names.has(c.name))
  }
}

/** A path for the AI, quoted when it has a space (a Windows user folder often does). */
export const quotedPath = (p: string): string => (/\s/.test(p) ? `"${p}"` : p)

/**
 * Upstream's office skills were written for a sandbox with everything preinstalled, and say so. Here nothing is:
 * Helm installs nothing, so the AI must not either, and must say what is missing instead of failing quietly.
 */
export const MISSING_PROGRAMS_NOTE =
  'A SKILL.md may say packages or programs (LibreOffice, Pandoc, Poppler) are preinstalled; here they may not be (try `python3` if `python` is missing). If one is missing or a script fails, never install anything without asking: say what is missing and the exact command to get it, then wait for a yes or do what you can without it.'

/** The folder that holds every one of these as <folder>/<name>/SKILL.md, or null (then each line names its own path). */
function skillsRoot(list: readonly { name: string; path: string }[]): string | null {
  let root: string | null = null
  for (const s of list) {
    const m = /^(.*)[\\/]([^\\/]+)[\\/]SKILL\.md$/.exec(s.path)
    if (!m || m[2] !== s.name || (root !== null && m[1] !== root)) return null
    root = m[1]!
  }
  return root
}

/**
 * The few lines every chat is told (every request carries them: keep it lean). One folder for all, not a
 * long path per skill. Empty list = nothing to say.
 */
export function starterSkillsNote(list: readonly { name: string; when: string; path: string; needsPrograms?: boolean }[]): string {
  if (list.length === 0) return ''
  const root = skillsRoot(list)
  const sep = root?.includes('\\') && !root.includes('/') ? '\\' : '/'
  return [
    root
      ? `Tinihero's built-in skills, each at ${quotedPath(`${root}${sep}<name>${sep}SKILL.md`)}. When the job fits one, first read its SKILL.md (file-reading tool, no permission needed) and follow it:`
      : "Tinihero's built-in skills. When the job fits one, first read its SKILL.md (file-reading tool, no permission needed) and follow it:",
    ...list.map((s) => (root ? `- ${s.name}: ${s.when}` : `- ${s.name}: ${s.when}. ${quotedPath(s.path)}`)),
    ...(list.some((s) => s.needsPrograms) ? [MISSING_PROGRAMS_NOTE] : [])
  ].join('\n')
}
