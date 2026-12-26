import { Circle, FileText, Globe2, MousePointer2, Pencil, Search, Sparkles, Terminal, Wrench } from 'lucide-react'

const icons = {
  read: FileText,
  search: Search,
  edit: Pencil,
  terminal: Terminal,
  web: Globe2,
  image: Sparkles,
  tool: Wrench,
  computer: MousePointer2,
  running: Circle
}

export type ActivityIconKind = keyof typeof icons

/** A single highlight crosses the label's whole shape, with the icon and letters held in place. */
export function ActivityShimmer({ text, icon, size = 14, active = true }: {
  text?: string
  icon?: ActivityIconKind | undefined
  size?: number
  active?: boolean
}) {
  const Icon = icon ? icons[icon] : undefined
  return (
    <span className="activity-shimmer">
      <span className="activity-label-content">
        {Icon && <Icon aria-hidden size={size} strokeWidth={1.6} className="shrink-0" data-activity-icon={icon} />}
        {text && <span className="min-w-0 truncate" data-activity-text>{text}</span>}
      </span>
      {active && (
        <span className="activity-label-content activity-sweep" aria-hidden="true" key={text}>
          {Icon && <Icon size={size} strokeWidth={1.6} className="shrink-0" />}
          {text && <span className="min-w-0 truncate" data-activity-copy={text} />}
        </span>
      )}
    </span>
  )
}
