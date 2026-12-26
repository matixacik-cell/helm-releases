/**
 * The automation icons (names in @shared/automations AUTOMATION_ICONS) as lucide
 * components, plus the small tile they sit in. Siblings never share an icon:
 * lists go through `distinctIcons`.
 */
import type { LucideIcon } from 'lucide-react'
import {
  BellRing,
  Bug,
  CalendarClock,
  ChartLine,
  ClipboardList,
  Contact,
  Database,
  FileText,
  GitCommitHorizontal,
  HardDrive,
  Image,
  Link,
  Mail,
  Package,
  Rocket,
  ScanSearch,
  SearchCheck,
  ShieldCheck
} from 'lucide-react'
import type { AutomationIcon } from '@shared/automations'
import { cx } from '../../components/ui/cx'

export const ICON_COMPONENTS: Record<AutomationIcon, LucideIcon> = {
  'scan-search': ScanSearch,
  'git-commit-horizontal': GitCommitHorizontal,
  contact: Contact,
  package: Package,
  'search-check': SearchCheck,
  'shield-check': ShieldCheck,
  'hard-drive': HardDrive,
  rocket: Rocket,
  'calendar-clock': CalendarClock,
  mail: Mail,
  'file-text': FileText,
  'bell-ring': BellRing,
  'chart-line': ChartLine,
  image: Image,
  bug: Bug,
  database: Database,
  link: Link,
  'clipboard-list': ClipboardList
}

/** An automation's icon in its tile (rows, cards, the editor header). */
/** `quiet` = a borderless tinted tile (chat cards, like the Plan card). */
export function IconTile(props: { icon: AutomationIcon; size?: 'sm' | 'md' | 'lg'; quiet?: boolean; className?: string }) {
  const Icon = ICON_COMPONENTS[props.icon] ?? CalendarClock
  const size = props.size ?? 'md'
  return (
    <span
      className={cx(
        'grid shrink-0 place-items-center transition-colors duration-150',
        props.quiet ? 'bg-tile text-fg3' : 'border border-line2 bg-app text-fg2',
        size === 'sm' ? 'h-[30px] w-[30px] rounded-[8px]' : size === 'md' ? 'h-[34px] w-[34px] rounded-[9px]' : 'h-[40px] w-[40px] rounded-[10px]',
        props.className
      )}
      data-icon={props.icon}
      aria-hidden
    >
      <Icon size={size === 'sm' ? 16 : size === 'md' ? 18 : 20} strokeWidth={1.75} />
    </span>
  )
}
