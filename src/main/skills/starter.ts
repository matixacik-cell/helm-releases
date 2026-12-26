/**
 * Helm's built-in skills on disk (READ ONLY, shipped in the app): which exist, what a chat is
 * told about them, and the one exception to "Ask for approval": reading inside that folder.
 * No Electron imports, so it is unit-tested on temp folders.
 */
import { existsSync, realpathSync } from 'node:fs'
import { isAbsolute, join, resolve, sep } from 'node:path'
import type { SkillInfo } from '@shared/ipc'
import type { StarterSkillsAccess } from '@shared/engine'
import { STARTER_SKILLS, starterEnabled, starterSkillsNote } from '@shared/starter-skills'
import { marketSettingName, marketSkillsNote, type InstalledSkill } from '@shared/skill-market'
import { BUILT_IN_UPSTREAMS, PUBLISHER_KINDS } from '@shared/skill-sources'
import { IS_WIN } from '../platform'

/** Every built-in whose SKILL.md is really there, on or off (the Skills page shows both). */
export function starterSkillInfos(dir: string): SkillInfo[] {
  return STARTER_SKILLS.flatMap((s) => {
    const path = join(dir, s.folder, 'SKILL.md')
    // Copied from upstream (skills/SOURCES.md): its publisher is that repo's owner.
    const upstream = Object.entries(BUILT_IN_UPSTREAMS).find(([, n]) => n === s.name)?.[0]
    return existsSync(path) ? [{ name: s.name, description: s.description, details: s.details, path, helm: true as const, ...(upstream ? { publisher: upstream.split('/')[0]!, publisherKind: PUBLISHER_KINDS[upstream.split('/')[0]!.toLowerCase()] ?? 'person' } : {}) }] : []
  })
}

/** Installed market skills a chat may use: their folder (reading never asks) and every one there. */
export interface MarketAccess {
  dir: string
  skills: readonly Pick<InstalledSkill, 'name' | 'description' | 'path' | 'mode' | 'programs'>[]
}

/**
 * What a chat gets: the note and the folders it may read. Undefined when every built-in is off and
 * no market skill is installed. Market skills set to "Use in every chat" (and switched on) join the
 * note; "Only when I pick it" ones only reach the AI as a / chip, but reading them never asks either.
 */
export function starterSkillsAccess(dir: string, disabled: readonly string[], nodeFallback?: StarterSkillsAccess['nodeFallback'], market?: MarketAccess): StarterSkillsAccess | undefined {
  const on = STARTER_SKILLS.filter((s) => starterEnabled(s.name, disabled) && existsSync(join(dir, s.folder, 'SKILL.md')))
  const everyChat = (market?.skills ?? []).filter((s) => s.mode === 'every-chat' && !disabled.includes(marketSettingName(s.name)))
  if (on.length === 0 && !market?.skills.length) return undefined
  const builtIn = starterSkillsNote(on.map((s) => ({ name: s.name, when: s.when, needsPrograms: s.needsPrograms, path: join(dir, s.folder, 'SKILL.md') })))
  // The missing-programs line is said once: by the built-ins' note when one of them needs programs.
  const added = marketSkillsNote(everyChat, !on.some((s) => s.needsPrograms))
  const note = [builtIn, added].filter(Boolean).join('\n\n')
  const runsNode = on.some((s) => s.runsNode) || everyChat.some((s) => s.programs.includes('Node'))
  // Only the skills that run Node get it on the AI's PATH; the others never need one.
  return {
    dir,
    note,
    ...(market?.skills.length ? { extraDirs: [market.dir] } : {}),
    ...(nodeFallback && runsNode ? { nodeFallback } : {}),
    ...(on.some((s) => s.needsPrograms) ? { noPythonCache: true } : {})
  }
}

function realOrSelf(p: string): string {
  try {
    return realpathSync(p)
  } catch {
    return p
  }
}

/** Is `target` that folder, or inside it? After `..` and symlinks are resolved. */
export function isInsideFolder(target: string, dir: string, windows: boolean = IS_WIN): boolean {
  const norm = (p: string) => (windows ? p.toLowerCase() : p)
  const root = norm(realOrSelf(resolve(dir)))
  const file = norm(realOrSelf(resolve(target)))
  return file === root || file.startsWith(root.endsWith(sep) ? root : root + sep)
}

/**
 * Claude asks "may I?" for a file outside the project on Ask for approval. Reading the built-in
 * skills never needs a card, in any mode: Read, Grep and Glob of an absolute path inside the
 * folder only. Everything else goes the normal way.
 */
export function isStarterSkillsRead(tool: string | undefined, input: Record<string, unknown> | undefined, dir: string): boolean {
  const key = tool === 'Read' ? 'file_path' : tool === 'Grep' || tool === 'Glob' ? 'path' : undefined
  const path = key ? input?.[key] : undefined
  if (typeof path !== 'string' || !path || !isAbsolute(path)) return false
  const pattern = input?.pattern
  // A Glob pattern is relative to `path`: it must not climb out of it.
  if (tool === 'Glob' && (typeof pattern !== 'string' || isAbsolute(pattern) || pattern.split(/[\\/]/).includes('..'))) return false
  return isInsideFolder(path, dir)
}
