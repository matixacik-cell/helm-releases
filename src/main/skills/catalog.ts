/**
 * Skills from Claude Code plugins (READ ONLY: Helm never writes in ~/.claude).
 * Claude Code keeps installed plugins in `~/.claude/plugins/installed_plugins.json`
 * (`plugins: { "name@marketplace": [{ installPath, version }] }`) and which
 * ones are switched on in `~/.claude/settings.json` (`enabledPlugins`). Every
 * enabled plugin's `<installPath>/skills/<folder>/SKILL.md` is a skill named
 * `<plugin>:<skill>`, the same name Claude Code uses.
 *
 * Test knobs: HELM_CLAUDE_DIR (instead of ~/.claude). When HELM_SKILLS_DIR is
 * set but HELM_CLAUDE_DIR is not (every e2e run), no plugins are read, so tests
 * never see the user's real setup.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { CommandCatalog, SkillInfo } from '@shared/ipc'
import { commandCatalog, commandName, listSkills } from '../helm-home'
import { starterSkillInfos } from './starter'

type Env = Record<string, string | undefined>

/** Where Claude Code keeps its settings and plugins; null = do not read plugins. */
export function claudeDir(env: Env = process.env): string | null {
  if (env.HELM_CLAUDE_DIR?.trim()) return env.HELM_CLAUDE_DIR.trim()
  if (env.HELM_SKILLS_DIR?.trim()) return null
  return join(homedir(), '.claude')
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}
const obj = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

export interface PluginInfo {
  /** "claude-seo" */
  name: string
  /** "agricidaniel-claude-seo" */
  marketplace: string
  installPath: string
  version: string
  description: string
}

/** Enabled plugins (installed AND switched on in Claude Code), sorted by name. */
export function enabledPlugins(dir: string): PluginInfo[] {
  const installed = obj(obj(readJson(join(dir, 'plugins', 'installed_plugins.json'))).plugins)
  const enabled = obj(obj(readJson(join(dir, 'settings.json'))).enabledPlugins)
  const out: PluginInfo[] = []
  for (const [id, entries] of Object.entries(installed)) {
    if (enabled[id] !== true || !Array.isArray(entries)) continue
    const at = id.lastIndexOf('@')
    const name = at > 0 ? id.slice(0, at) : id
    const marketplace = at > 0 ? id.slice(at + 1) : ''
    // The newest install of this plugin (Claude Code appends; user scope first if several).
    const entry = obj(entries.find((e) => obj(e).scope === 'user') ?? entries[entries.length - 1])
    const installPath = typeof entry.installPath === 'string' ? entry.installPath : ''
    if (!installPath || !existsSync(installPath)) continue
    const manifest = obj(readJson(join(installPath, '.claude-plugin', 'plugin.json')))
    out.push({
      name,
      marketplace,
      installPath,
      version: typeof entry.version === 'string' ? entry.version : typeof manifest.version === 'string' ? manifest.version : '',
      description: typeof manifest.description === 'string' ? manifest.description.replace(/\s+/g, ' ').trim().slice(0, 300) : ''
    })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

/** Every enabled plugin's skills as `<plugin>:<skill>`, with where they came from. */
export function pluginSkills(env: Env = process.env): SkillInfo[] {
  const dir = claudeDir(env)
  if (!dir) return []
  const out: SkillInfo[] = []
  for (const p of enabledPlugins(dir)) {
    for (const s of listSkills(join(p.installPath, 'skills'))) {
      out.push({ ...s, name: `${commandName(p.name)}:${s.name}`, source: p.name, ...(p.marketplace ? { marketplace: p.marketplace } : {}) })
    }
  }
  return out
}

/* ---------------------------------------------------------------- new command */

export const NEW_COMMAND_TEMPLATE = (name: string) => `---
description: What /${name} does, in a few words (shown in the / menu)
---
Write the message Tinihero should type for you when you pick /${name}.
For example: Check every page of this site for spelling mistakes and fix them.
`

/** Make `<dir>/<name>.md` from the template (never overwrites: name-2, name-3...). Returns its path. */
export function createCommand(dir: string, rawName: string): string {
  const base = commandName(rawName).replace(/[:.]/g, '-') || 'new-command'
  mkdirSync(dir, { recursive: true })
  for (let i = 1; i < 100; i++) {
    const name = i === 1 ? base : `${base}-${i}`
    const path = join(dir, `${name}.md`)
    if (existsSync(path)) continue
    writeFileSync(path, NEW_COMMAND_TEMPLATE(name), { flag: 'wx' })
    return path
  }
  throw new Error('Too many commands with that name.')
}

/**
 * The / menu and the Skills page: Helm's built-in skills, the user's skills, every enabled plugin's
 * skills, and the user's commands. Who hides whom depends on the switches, so the screen works that out
 * (`withoutShadowed`): a flip shows at once.
 */
export function fullCatalog(env: Env = process.env, starterDir?: string, market: readonly SkillInfo[] = []): CommandCatalog {
  const base = commandCatalog(env)
  const own = new Set(base.skills.map((s) => s.name))
  const starters = starterDir ? starterSkillInfos(starterDir) : []
  // Market skills got a free name at install; one the user made later with the same name wins the / menu.
  const added = market.filter((s) => !own.has(s.name) && !starters.some((k) => k.name === s.name)).map((s) => ({ ...s, market: true as const }))
  return { ...base, skills: [...starters, ...base.skills, ...added, ...pluginSkills(env).filter((s) => !own.has(s.name))] }
}
