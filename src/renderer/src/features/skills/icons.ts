/**
 * One icon and one hue per skill NAME, the same on Browse and Yours (a built-in shown on Browse uses its built-in
 * name, so pdf is the same file icon in both places). Known skills get a hand-picked lucide icon;
 * anything else is picked from its words (`distinctIcons`). Never repeated among siblings: when two
 * cards in one list would share an icon, the later one falls back to the word picker.
 */
import {
  ArrowRightLeft,
  Blocks,
  BookOpenCheck,
  Bot,
  Boxes,
  Bug,
  Building2,
  CircleHelp,
  Component,
  Compass,
  Construction,
  Dumbbell,
  FilePen,
  FileSearch,
  FileSpreadsheet,
  FileText,
  FileType,
  FlaskConical,
  Film,
  Footprints,
  Frame,
  GitCommitHorizontal,
  GitPullRequest,
  GraduationCap,
  Hammer,
  History,
  Image as ImageIcon,
  LayoutTemplate,
  ListChecks,
  ListFilter,
  Megaphone,
  MessageCircleQuestion,
  MessageSquare,
  MonitorPlay,
  Network,
  Paintbrush,
  Palette,
  PenLine,
  PenTool,
  Plug,
  Presentation,
  School,
  ScrollText,
  Shapes,
  ShieldCheck,
  Signpost,
  Stamp,
  SwatchBook,
  Tag,
  Telescope,
  TestTubeDiagonal,
  Ticket,
  PencilRuler,
  WandSparkles,
  AppWindow,
  LayoutDashboard
} from 'lucide-react'
import { distinctIcons, type Icon } from '../../lib/distinct-icons'
import { hueOf, type Hue } from '../../components/ui/HueTile'
import type { BrandMark } from '../../components/ui/brandMarkPaths'

export const SKILL_ICONS: Readonly<Record<string, Icon>> = {
  // Helm's built-ins
  taste: Palette,
  design: PenTool,
  'ui-ux': LayoutDashboard,
  writing: PenLine,
  'grill-me': MessageCircleQuestion,
  'diagnosing-bugs': Bug,
  pdf: FileText,
  word: FileType,
  excel: FileSpreadsheet,
  powerpoint: Presentation,
  // anthropics/skills
  'algorithmic-art': Shapes,
  'brand-guidelines': Stamp,
  'canvas-design': Frame,
  'claude-api': Bot,
  'doc-coauthoring': FilePen,
  'internal-comms': Megaphone,
  'mcp-builder': Plug,
  'skill-creator': PencilRuler,
  'slack-gif-creator': Film,
  'theme-factory': SwatchBook,
  'web-artifacts-builder': AppWindow,
  'webapp-testing': FlaskConical,
  'academy-guide': School,
  'discernment-nudge': Compass,
  // nextlevelbuilder/ui-ux-pro-max-skill
  'ui-ux-pro-max': LayoutTemplate,
  'design-system': Component,
  'ui-styling': Paintbrush,
  'banner-design': ImageIcon,
  brand: Tag,
  slides: MonitorPlay,
  // mattpocock/skills
  tdd: TestTubeDiagonal,
  'code-review': FileSearch,
  pr: GitPullRequest,
  handoff: ArrowRightLeft,
  teach: GraduationCap,
  triage: ListFilter,
  'to-spec': ScrollText,
  'to-tickets': Ticket,
  prototype: Boxes,
  research: Telescope,
  'domain-modeling': Network,
  'git-guardrails-claude-code': ShieldCheck,
  implement: Hammer,
  'implement-spec': Construction,
  'codebase-design': Blocks,
  'improve-codebase-architecture': Building2,
  'ask-matt': MessageSquare,
  wayfinder: Signpost,
  wizard: WandSparkles,
  retro: History,
  'grill-with-docs': BookOpenCheck,
  'wait-what': CircleHelp,
  'to-questionnaire': ListChecks,
  'setup-pre-commit': GitCommitHorizontal,
  'migrate-to-shoehorn': Footprints,
  'scaffold-exercises': Dumbbell
}

/** Icons for one list of siblings: hand-picked by name first, then from the words. */
export function skillIcons(items: readonly { key: string; name: string; text: string }[]): Map<string, Icon> {
  const out = new Map<string, Icon>()
  const used = new Set<Icon>()
  for (const it of items) {
    const icon = SKILL_ICONS[it.name]
    if (icon && !used.has(icon)) {
      out.set(it.key, icon)
      used.add(icon)
    }
  }
  const rest = items.filter((it) => !out.has(it.key))
  const picked = distinctIcons(
    rest.map((it) => it.text),
    [...used]
  )
  rest.forEach((it, i) => out.set(it.key, picked[i]!))
  return out
}

/**
 * Each known skill's hue, picked so cards next to each other in Helm's lists differ (built-ins in Yours'
 * 4-column grid, Browse's shelves in 3 columns). Anything else gets a stable hue from its name.
 */
export const SKILL_HUES: Readonly<Record<string, Hue>> = {
  taste: 'slate',
  design: 'sky',
  writing: 'periwinkle',
  'grill-me': 'amber',
  'diagnosing-bugs': 'denim',
  pdf: 'rose',
  word: 'blue',
  excel: 'periwinkle',
  powerpoint: 'orange',
  'academy-guide': 'blue',
  'algorithmic-art': 'orange',
  'brand-guidelines': 'rose',
  'canvas-design': 'sky',
  'claude-api': 'amber',
  'discernment-nudge': 'periwinkle',
  'doc-coauthoring': 'slate',
  'internal-comms': 'denim',
  'mcp-builder': 'blue',
  'skill-creator': 'amber',
  'slack-gif-creator': 'slate',
  'theme-factory': 'orange',
  'web-artifacts-builder': 'periwinkle',
  'webapp-testing': 'denim',
  'ui-ux-pro-max': 'rose',
  'design-system': 'orange',
  'ui-styling': 'denim',
  'banner-design': 'amber',
  brand: 'slate',
  slides: 'periwinkle',
  tdd: 'rose',
  'code-review': 'sky',
  pr: 'denim',
  handoff: 'amber',
  teach: 'blue',
  triage: 'orange',
  'to-spec': 'slate',
  'to-tickets': 'periwinkle',
  prototype: 'blue',
  research: 'sky',
  'domain-modeling': 'amber',
  'git-guardrails-claude-code': 'rose',
  implement: 'orange',
  'implement-spec': 'slate',
  'codebase-design': 'periwinkle',
  'improve-codebase-architecture': 'blue',
  'ask-matt': 'denim',
  wayfinder: 'sky',
  wizard: 'amber',
  retro: 'rose',
  'grill-with-docs': 'periwinkle',
  'wait-what': 'orange',
  'to-questionnaire': 'slate',
  'setup-pre-commit': 'blue',
  'migrate-to-shoehorn': 'denim',
  'scaffold-exercises': 'sky'
}

export const skillHue = (name: string): Hue => SKILL_HUES[name] ?? hueOf(name)

/**
 * Who a skill's tile shows: a company with a crisp mark of its own (LOGO_TILES), else a company's avatar, a
 * person's skill shows GitHub's logo, Helm's own skills the Helm mark, and only skills with no publisher
 * (the user's own, commands) keep the colored icon. Logo tiles are the one exception to "siblings never share an
 * icon".
 */
export const LOGO_TILES: Readonly<Record<string, BrandMark>> = { anthropics: 'anthropic' }

export type Tile = { kind: 'mark'; mark: BrandMark } | { kind: 'avatar'; owner: string } | { kind: 'helm' } | { kind: 'hue' }

export function tileFor(o: { publisher?: string; publisherKind?: 'company' | 'person'; helmOwn?: boolean }): Tile {
  if (o.helmOwn) return { kind: 'helm' }
  const owner = o.publisher?.toLowerCase()
  if (!owner) return { kind: 'hue' }
  const mark = LOGO_TILES[owner]
  if (mark) return { kind: 'mark', mark }
  return o.publisherKind === 'company' ? { kind: 'avatar', owner } : { kind: 'mark', mark: 'github' }
}

export interface SkillLook {
  icon: Icon
  hue: Hue
  tile: Tile
}

export interface LookItem {
  key: string
  name: string
  text: string
  publisher?: string
  publisherKind?: 'company' | 'person'
  helmOwn?: boolean
}

/** Tile + (for colored tiles) icon and hue, for one list of siblings. Logo tiles do not use up icons. */
export function skillLooks(items: readonly LookItem[]): Map<string, SkillLook> {
  const tiles = new Map(items.map((it) => [it.key, tileFor(it)]))
  const icons = skillIcons(items.filter((it) => tiles.get(it.key)!.kind === 'hue'))
  return new Map(items.map((it) => [it.key, { icon: icons.get(it.key) ?? SKILL_ICONS[it.name] ?? Shapes, hue: skillHue(it.name), tile: tiles.get(it.key)! }]))
}
