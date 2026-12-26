/**
 * The Skills page's data: every skill and command as one card, grouped by
 * where it comes from (Helm skills, Your skills, one group per plugin, Your
 * commands, Built in), filtered by the segmented control and the search box.
 * Pure (no React), unit-tested in groups.test.ts.
 */
import type { CommandCatalog } from '@shared/ipc'
import type { HelmSettings } from '@shared/settings'
import { STARTER_SKILLS, skillSettingName, withoutShadowed } from '@shared/starter-skills'
import { BUILTINS } from '../../lib/slash'

export type SkillFilter = 'all' | 'mine' | 'plugins' | 'commands'

export interface SkillCard {
  /** Unique across kinds: "skill:grilling", "command:fix-typos", "builtin:compact". */
  key: string
  kind: 'skill' | 'command' | 'builtin'
  /** What follows "/" in the message box ("claude-seo:seo-audit"). */
  name: string
  /** Shown on the card (a plugin's skill without its "plugin:" prefix). */
  title: string
  description: string
  /** The whole description (side sheet). */
  details: string
  path?: string
  /** Plugin name for plugin skills. */
  source?: string
  /** Off = hidden from the / menu (settings.commands). Built-ins are always on. */
  enabled: boolean
  /** One of Helm's own skills: off also leaves the AI's list. */
  helm?: boolean
  /** Installed from the skill market (~/Helm/Skills). */
  market?: boolean
  /** The GitHub owner it comes from (its logo / tile). */
  publisher?: string
  publisherKind?: 'company' | 'person'
  /** One of Helm's own built-ins written for Helm (no upstream): the Helm mark. */
  helmOwn?: boolean
  /** A Helm skill the AI only starts when the person asks. */
  onlyWhenAsked?: boolean
  /** Its name in `settings.commands` (a Helm skill has its own namespace). */
  settingName: string
}

export interface SkillGroup {
  id: string
  label: string
  /** "plugin" groups show a puzzle tile; used for icon + filter. */
  kind: 'helm' | 'mine' | 'market' | 'plugin' | 'commands' | 'builtin'
  cards: SkillCard[]
}

export function skillCards(catalog: CommandCatalog | null, s: HelmSettings['commands']): SkillCard[] {
  const off = new Set(s.disabledSkills)
  const offCmd = new Set(s.disabledCommands)
  const visible = catalog && withoutShadowed(catalog, s.disabledSkills)
  const skills: SkillCard[] = (visible?.skills ?? []).map((k) => ({
    key: `${k.helm ? 'helm' : k.market ? 'market' : 'skill'}:${k.name}`,
    kind: 'skill',
    name: k.name,
    title: k.source && k.name.includes(':') ? k.name.slice(k.name.indexOf(':') + 1) : k.name,
    description: k.description,
    details: k.details ?? k.description,
    path: k.path,
    ...(k.source ? { source: k.source } : {}),
    ...(k.helm ? { helm: true } : {}),
    ...(k.market ? { market: true } : {}),
    ...(k.publisher ? { publisher: k.publisher } : {}),
    ...(k.publisherKind ? { publisherKind: k.publisherKind } : {}),
    ...(k.helm && !k.publisher ? { helmOwn: true } : {}),
    ...(k.helm && STARTER_SKILLS.find((x) => x.name === k.name)?.onlyWhenAsked ? { onlyWhenAsked: true } : {}),
    settingName: skillSettingName(k),
    enabled: !off.has(skillSettingName(k))
  }))
  const commands: SkillCard[] = (visible?.commands ?? []).map((c) => ({
    key: `command:${c.name}`,
    kind: 'command',
    name: c.name,
    title: c.name,
    description: c.description,
    details: c.description,
    path: c.path,
    settingName: c.name,
    enabled: !offCmd.has(c.name)
  }))
  const builtins: SkillCard[] = BUILTINS.map((b) => ({
    key: `builtin:${b.name}`,
    kind: 'builtin',
    name: b.name,
    title: b.name,
    description: b.description,
    details: b.description,
    settingName: b.name,
    enabled: true
  }))
  return [...skills, ...commands, ...builtins]
}

const matches = (c: SkillCard, words: string[]) => {
  const hay = `${c.name} ${c.description} ${c.source ?? ''}`.toLowerCase()
  return words.every((w) => hay.includes(w))
}

export function groupCards(cards: readonly SkillCard[], filter: SkillFilter, query: string): SkillGroup[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const hit = cards.filter((c) => matches(c, words))
  const groups: SkillGroup[] = []
  if (filter === 'all') groups.push({ id: 'helm', label: 'Tinihero skills', kind: 'helm', cards: hit.filter((c) => c.helm) })
  if (filter === 'all' || filter === 'mine') {
    groups.push({ id: 'mine', label: 'Your skills', kind: 'mine', cards: hit.filter((c) => c.kind === 'skill' && !c.source && !c.helm && !c.market) })
    groups.push({ id: 'market', label: 'From the skill market', kind: 'market', cards: hit.filter((c) => c.market) })
  }
  if (filter === 'all' || filter === 'plugins') {
    const plugins = [...new Set(hit.filter((c) => c.kind === 'skill' && c.source).map((c) => c.source!))].sort((a, b) => a.localeCompare(b))
    for (const p of plugins) groups.push({ id: `plugin:${p}`, label: p, kind: 'plugin', cards: hit.filter((c) => c.source === p) })
  }
  if (filter === 'all' || filter === 'commands') {
    groups.push({ id: 'commands', label: 'Your commands', kind: 'commands', cards: hit.filter((c) => c.kind === 'command') })
    groups.push({ id: 'builtin', label: 'Built in', kind: 'builtin', cards: hit.filter((c) => c.kind === 'builtin') })
  }
  // While searching, empty groups disappear; otherwise "Your skills" / "Your commands" stay to explain where things go.
  return groups.filter((g) => g.cards.length > 0 || (!words.length && (g.kind === 'mine' || g.kind === 'commands')))
}

/** Skills > Browse: search over name, description, maker and repo. */
export function matchesMarket(s: { name: string; description: string; by: string; repo: string }, query: string): boolean {
  const hay = `${s.name} ${s.description} ${s.by} ${s.repo}`.toLowerCase()
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w))
}

export function filterCounts(cards: readonly SkillCard[]): Record<SkillFilter, number> {
  return {
    all: cards.filter((c) => c.kind !== 'builtin').length,
    mine: cards.filter((c) => c.kind === 'skill' && !c.source && !c.helm).length,
    plugins: cards.filter((c) => c.kind === 'skill' && !!c.source).length,
    commands: cards.filter((c) => c.kind === 'command').length
  }
}

/** Flip one skill / command on or off in the / menu. */
export function setEnabled(s: HelmSettings, card: SkillCard, on: boolean): HelmSettings {
  if (card.kind === 'builtin') return s
  const key = card.kind === 'skill' ? 'disabledSkills' : 'disabledCommands'
  const list = s.commands[key].filter((n) => n !== card.settingName)
  return { ...s, commands: { ...s.commands, [key]: on ? list : [...list, card.settingName] } }
}

/** A plugin's tile tint: the same hue every time for the same plugin name. */
const TINTS = ['#5ba4f7', '#a98bf2', '#e7a74e', '#4f74b3', '#ec7a8c', '#5a7bb3', '#d98a5b', '#5fb5c9'] as const
export function pluginTint(name: string): string {
  let h = 0
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return TINTS[h % TINTS.length]!
}
