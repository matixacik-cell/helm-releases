/**
 * A skill's name as the Skills page shows it, for the chat's "Used the taste skill" rows,
 * the live line and the island. Read from the skills catalog once it has loaded (the
 * controller hands it over); before that, or for a skill it does not list, the folder name.
 */
import { skillFileOf, skillFolderOf } from '@shared/step-titles'
import type { CommandCatalog } from '@shared/ipc'

let byPath = new Map<string, string>()
let byFolder = new Map<string, string>()

const norm = (p: string) => p.replace(/\\/g, '/').toLowerCase()

/** The Skills page's title for a skill (a plugin skill without its "plugin:" part). */
function titleOf(k: { name: string; source?: string }): string {
  return k.source && k.name.includes(':') ? k.name.slice(k.name.indexOf(':') + 1) : k.name
}

export function setSkillCatalog(catalog: CommandCatalog | null): void {
  byPath = new Map()
  byFolder = new Map()
  const seen = new Map<string, number>()
  for (const k of catalog?.skills ?? []) {
    byPath.set(norm(k.path), titleOf(k))
    const folder = skillFolderOf(k.path)
    if (folder) {
      seen.set(folder, (seen.get(folder) ?? 0) + 1)
      byFolder.set(folder, titleOf(k))
    }
  }
  // A folder name two skills share says nothing: those go by their exact path only.
  for (const [folder, n] of seen) if (n > 1) byFolder.delete(folder)
}

export function skillDisplayName(path: string): string {
  const folder = skillFolderOf(path) ?? path
  return byPath.get(norm(path)) ?? byFolder.get(folder) ?? folder
}

/** The skill a step reads (its display name), or undefined. */
export function skillOfStep(step: { kind: string; detail?: string }): string | undefined {
  const file = skillFileOf(step)
  return file ? skillDisplayName(file) : undefined
}

/** "Reading the taste skill" while it runs, then "Used the taste skill". */
export function skillRowTitle(name: string, running: boolean): string {
  return running ? `Reading the ${name} skill` : `Used the ${name} skill`
}

/** "Used the taste skill" / "Used the taste and pdf skills" (names once each, in order). */
export function usedSkillsLabel(names: readonly string[]): string {
  const list = [...new Set(names)]
  if (list.length === 1) return `Used the ${list[0]} skill`
  return `Used the ${list.slice(0, -1).join(', ')} and ${list.at(-1)} skills`
}
