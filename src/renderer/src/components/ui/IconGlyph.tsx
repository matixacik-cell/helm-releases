/**
 * A workspace's own icon (tinted folder, line icon, emoji, or the project's own
 * picture) as a small glyph. Its own module so the Dynamic Island page can draw it
 * without the app's controller (components/WorkspaceIcon.tsx re-exports it).
 */
import type { ComponentType } from 'react'
import {
  Bot,
  BookOpen,
  Briefcase,
  Brush,
  Camera,
  CodeXml,
  Database,
  Folder,
  Gamepad2,
  Globe,
  Heart,
  House,
  Layers,
  Music,
  Palette,
  Puzzle,
  Rocket,
  Smartphone,
  Star,
  Terminal,
  type LucideProps
} from 'lucide-react'
import { RiFolder2Line } from '@remixicon/react'
import { ICON_NAMES, projectIconColor, type ProjectIcon } from '@shared/project-icon'
import { cx } from './cx'
import { hue } from '../../lib/hue'

export const LUCIDE: Record<(typeof ICON_NAMES)[number], ComponentType<LucideProps>> = {
  folder: Folder,
  globe: Globe,
  'code-xml': CodeXml,
  smartphone: Smartphone,
  'gamepad-2': Gamepad2,
  rocket: Rocket,
  briefcase: Briefcase,
  house: House,
  heart: Heart,
  star: Star,
  music: Music,
  camera: Camera,
  brush: Brush,
  palette: Palette,
  bot: Bot,
  database: Database,
  terminal: Terminal,
  layers: Layers,
  'book-open': BookOpen,
  puzzle: Puzzle
}

export function IconGlyph({ icon, fallbackColor, size = 15 }: { icon: ProjectIcon | undefined; fallbackColor: string; size?: number }) {
  const box = 'flex shrink-0 items-center justify-center'
  if (icon?.kind === 'image') {
    return (
      <span className={box} style={{ width: size + 1, height: size + 1 }}>
        <img src={icon.src} alt="" draggable={false} className="h-full w-full rounded-[3px] object-contain" />
      </span>
    )
  }
  if (icon?.kind === 'emoji') {
    return (
      <span className={cx(box, 'leading-none')} style={{ width: size + 1, height: size + 1, fontSize: size - 1 }} aria-hidden>
        {icon.emoji}
      </span>
    )
  }
  const Glyph = icon?.kind === 'lucide' ? (LUCIDE[icon.name as keyof typeof LUCIDE] ?? Folder) : Folder
  const color = `var(--color-project-glyph, ${projectIconColor(icon ? icon.color : fallbackColor)})`
  // The plain folder has two drawings in ONE box (so no layout moves): the workspace look shows the design's folder
  // with a line across its top part, every other look the outline.
  if (Glyph === Folder) {
    return (
      <svg width={size} height={size} style={hue(color)} className="shrink-0" aria-hidden>
        <Folder size="100%" strokeWidth={1.6} className="look-other" />
        <RiFolder2Line size="100%" className="look-workspace" />
      </svg>
    )
  }
  return <Glyph size={size} strokeWidth={1.6} style={hue(color)} className="shrink-0" />
}

