/**
 * The Extensions row, for the Connectors tab: a 56 px logo tile, the name with a blue verified
 * check for Helm's picks, one line of description (the whole of it in a tooltip), and the actions on
 * the right. The same geometry as fm/helm-skill-market's `features/skills/ExtensionRow.tsx` (rows and
 * headings inset 14 px inside the shell's column, so both tabs share one left edge). SWAP: once that file
 * is on main, use it here instead.
 */
import type { ReactNode } from 'react'
import type { MarketEntry } from '@shared/mcp-market'
import { Tooltip } from '../../components/ui/Tooltip'
import { cx } from '../../components/ui/cx'
import type { Icon } from '../../lib/distinct-icons'
import { Tile, useEntryLogo } from './tiles'

export const ROW_TILE = 56

/** The small blue check after a trusted name (Helm's Featured picks). */
export function Verified() {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" className="shrink-0 text-action" role="img" aria-label="Picked by Tinihero" data-verified>
      <title>Picked by Tinihero</title>
      <path fill="currentColor" d="M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z" />
      <path d="m9 12 2 2 4-4" fill="none" stroke="var(--color-action-ink)" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/** A market entry's tile: brand mark, company logo, the GitHub mark for a person, else a coloured icon. */
export function EntryTile({ entry, icon, size = ROW_TILE, radius }: { entry: MarketEntry; icon?: Icon; size?: number; radius?: number }) {
  const logo = useEntryLogo(entry)
  const brand = entry.brand ?? (!logo && entry.publisherKind === 'person' ? 'github' : null)
  return <Tile size={size} radius={radius} brand={brand} logo={logo} fill={/^https:\/\/avatars\.githubusercontent\.com\//.test(entry.icon ?? '')} icon={icon} hueKey={entry.name} />
}

export function ExtRow(props: {
  tile: ReactNode
  title: string
  verified?: boolean
  /** One line under the name; the full text shows in a tooltip. */
  description: string
  /** A second, quieter part of the line (status, tool count). */
  meta?: ReactNode
  right?: ReactNode
  onOpen?: () => void
  selected?: boolean
  dim?: boolean
  data?: Record<string, string | undefined>
}) {
  return (
    <div
      role={props.onOpen ? 'button' : undefined}
      tabIndex={props.onOpen ? 0 : undefined}
      onClick={props.onOpen}
      onKeyDown={(e) => {
        if (props.onOpen && (e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) {
          e.preventDefault()
          props.onOpen()
        }
      }}
      className={cx(
        'extension-row group flex min-w-0 items-center gap-[16px] rounded-[14px] px-[14px] py-[11px] outline-none',
        props.onOpen && 'sidebar-hover-row sidebar-hover-hold cursor-pointer focus-visible:bg-ink/[0.05]',
        props.selected && 'bg-ink/[0.05]'
      )}
      {...Object.fromEntries(Object.entries(props.data ?? {}).filter(([, v]) => v !== undefined))}
    >
      <span className={cx('shrink-0 transition-opacity duration-150', props.dim && 'opacity-55')}>{props.tile}</span>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-[7px]">
          <span data-area-row-title className="truncate text-[15px] leading-[22px] font-medium text-fg">{props.title}</span>
          {props.verified && <Verified />}
        </div>
        <div className="mt-[2px] flex min-w-0 items-baseline gap-[8px]">
          <Tooltip label={props.description} delay={350}>
            <span className="min-w-0 truncate text-[13.5px] leading-[20px] text-fg3" data-row-description>
              {props.description}
            </span>
          </Tooltip>
          {props.meta}
        </div>
      </div>
      {props.right && (
        <div className="flex shrink-0 items-center gap-[10px]" onClick={(e) => e.stopPropagation()}>
          {props.right}
        </div>
      )}
    </div>
  )
}

/** A section heading in the list ("Featured", "All connectors"): the Skills tab's SectionTitle, to the pixel. */
export function ListTitle({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="mt-[30px] mb-[12px] flex min-h-[28px] items-center justify-between gap-[12px] px-[14px] first:mt-[6px]" data-section-title>
      <h2 className="text-[16px] leading-[24px] font-medium text-fg">{children}</h2>
      {right && <div className="flex items-center gap-[8px]">{right}</div>}
    </div>
  )
}

/** Rows stacked like the Skills tab's lists. */
export function RowList({ children }: { children: ReactNode }) {
  return <div className="flex flex-col gap-[2px]" data-area-extension-grid>{children}</div>
}
