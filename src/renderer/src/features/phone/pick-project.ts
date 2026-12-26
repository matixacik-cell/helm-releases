/**
 * A chat started from the user's phone's Home names no folder (no picker there: the user just says
 * what the user wants). Helm works the project out from the user's words:
 * - one project named in the message (its whole name, "fernhill-site" / "fernhill site", or the
 *   one distinctive first word of a longer name, "fernhill") -> the chat runs in that project;
 * - otherwise the chat starts with no folder and the AI gets ONE hidden note listing the user's projects:
 *   work in the one the message is about, ask the user once if it is truly unclear.
 * A one-word name counts only after "in / on / for / ..." or before "project / repo / app / ...":
 * "Helm, fix the footer" talks TO Helm, "fix the footer in helm" names the project. A miss costs
 * little (the AI still has the list), a wrong folder costs a lot. Pure: no React.
 */

export interface ProjectRef {
  id: string
  name: string
  /** Absolute folder path. */
  path: string
}

const words = (s: string): string[] =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean)

/** Words that put a one-word name in a sentence as a place, not as someone spoken to. */
const BEFORE = new Set(['in', 'on', 'for', 'into', 'inside', 'at', 'to', 'from', 'of', 'with', 'about', 'the', 'my', 'our'])
const AFTER = new Set(['project', 'repo', 'repository', 'app', 'site', 'website', 'folder', 'code', 'codebase'])
/** First words too plain to stand for a project on their own. */
const PLAIN = new Set(['the', 'my', 'new', 'old', 'test', 'tests', 'demo', 'app', 'apps', 'site', 'web', 'website', 'project', 'code', 'helm', 'tinihero', 'main', 'work'])

function namedAt(said: readonly string[], name: readonly string[]): number[] {
  const at: number[] = []
  for (let i = 0; i + name.length <= said.length; i++) if (name.every((w, k) => said[i + k] === w)) at.push(i)
  return at
}

/** The one project the user's message names, or null (none, or more than one). */
export function projectInText(text: string, projects: readonly ProjectRef[]): string | null {
  const said = words(text)
  const hits = new Map<string, number>()
  for (const p of projects) {
    const name = words(p.name)
    if (!name.length) continue
    let found = false
    if (name.length > 1) {
      // "fernhill-site", "fernhill site", "FernhillSite".
      found = namedAt(said, name).length > 0 || said.includes(name.join(''))
    } else {
      found = namedAt(said, name).some((i) => BEFORE.has(said[i - 1] ?? '') || AFTER.has(said[i + 1] ?? ''))
    }
    if (found) hits.set(p.id, name.join(' ').length)
  }
  if (!hits.size) {
    // "fernhill" for fernhill-site: a distinctive first word that only one project starts with.
    const firsts = new Map<string, string[]>()
    for (const p of projects) {
      const name = words(p.name)
      if (name.length < 2 || name[0]!.length < 5 || PLAIN.has(name[0]!)) continue
      firsts.set(name[0]!, [...(firsts.get(name[0]!) ?? []), p.id])
    }
    for (const [w, ids] of firsts) if (ids.length === 1 && said.includes(w)) hits.set(ids[0]!, w.length)
  }
  if (hits.size === 1) return [...hits.keys()][0]!
  // "helm-ios" and "helm" both named: the longer, more exact name wins only when it is the one longest.
  const ranked = [...hits].sort((a, b) => b[1] - a[1])
  if (ranked.length > 1 && ranked[0]![1] > ranked[1]![1]) {
    const long = projects.find((p) => p.id === ranked[0]![0])
    const short = ranked.slice(1).map(([id]) => projects.find((p) => p.id === id))
    if (long && short.every((p) => p && words(long.name).join(' ').includes(words(p.name).join(' ')))) return long.id
  }
  return null
}

/** The most projects the note lists (newest first). */
export const NOTE_PROJECTS = 25

/** The hidden note a phone chat with no project gets once, with the user's first message. */
export function noProjectNote(projects: readonly ProjectRef[]): string | null {
  if (!projects.length) return null
  const list = projects
    .slice(0, NOTE_PROJECTS)
    .map((p) => `${p.name} (${p.path})`)
    .join('; ')
  return `(Tinihero: he wrote this on his phone without picking a project. His projects on this Mac, newest first: ${list}. If his message is about one of them, work in that folder. If it is truly unclear which one, ask him once, in one short line. If it needs no project, just answer.)`
}
