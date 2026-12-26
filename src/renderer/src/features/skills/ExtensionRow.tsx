/**
 * The Extensions page's list pieces, shared by the Skills and Connectors tabs:
 * a row with a big logo tile, the name + a blue verified check, one cut line of description (the whole
 * text on hover), and the actions on the right (+, a check, an Update pill, a switch, a ... menu).
 * Also the section title, the category chips and the Popular | Newest switch.
 */
import { useRef, useState, type HTMLAttributes, type KeyboardEvent, type ReactNode } from 'react'
import { BadgeCheck, Check, MoreHorizontal, Plus } from 'lucide-react'
import { Switch } from '../../components/settings/ui'
import { Menu } from '../../components/ui/Menu'
import { Tooltip } from '../../components/ui/Tooltip'
import { cx } from '../../components/ui/cx'
import { LookIcon } from '../../components/ui/LookIcon'
import { RiAddLine } from '@remixicon/react'

export const ROW_TILE = 56

export function ExtensionRow({
  tile,
  name,
  verified,
  description,
  right,
  selected,
  dim,
  onOpen,
  rowProps
}: {
  tile: ReactNode
  name: ReactNode
  /** From a trusted source (Anthropic, the Helm-picked list, Featured connectors). */
  verified?: boolean
  description: string
  right?: ReactNode
  selected?: boolean
  dim?: boolean
  onOpen: () => void
  /** data-* hooks for tests. */
  rowProps?: HTMLAttributes<HTMLDivElement> & Record<`data-${string}`, string | boolean | undefined>
}) {
  const key = (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget) return
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onOpen()
    }
  }
  return (
    <div
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      onClick={onOpen}
      onKeyDown={key}
      {...rowProps}
      className={cx(
        'sidebar-hover-row sidebar-hover-hold extension-row group flex min-w-0 cursor-pointer items-center gap-[16px] rounded-[14px] px-[14px] py-[11px] outline-none focus-visible:bg-ink/[0.05]',
        selected && 'bg-ink/[0.06]'
      )}
    >
      <span className={cx('shrink-0 transition-opacity duration-150', dim && 'opacity-60')}>{tile}</span>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-[6px]">
          <span data-area-row-title className={cx('truncate text-[15px] leading-[22px] font-medium', dim ? 'text-fg3' : 'text-fg')}>{name}</span>
          {verified && <Verified />}
        </span>
        <Tooltip label={description || 'No description'} side="bottom" delay={350}>
          <span className="mt-[2px] block truncate text-[13.5px] leading-[20px] text-fg3" data-row-description>
            {description || 'No description'}
          </span>
        </Tooltip>
      </span>
      {right && (
        <span className="flex shrink-0 cursor-default items-center gap-[10px] [&_[role=switch]]:cursor-pointer" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
          {right}
        </span>
      )}
    </div>
  )
}

/** The blue check badge after a trusted name. */
export function Verified() {
  return (
    <span className="grid shrink-0 place-items-center text-action" title="From a source Tinihero trusts" data-verified>
      <BadgeCheck size={17} strokeWidth={2} className="fill-current [&>path:last-child]:stroke-app" />
    </span>
  )
}

/** "+": add (opens the install card). */
export function AddAction({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      data-row-add
      className="grid h-[32px] w-[32px] cursor-pointer place-items-center rounded-[9px] border border-line2 bg-raised text-fg2 hover:text-fg"
    >
      <LookIcon workspace={<RiAddLine size={16} />} other={<Plus size={16} strokeWidth={1.8} />} />
    </button>
  )
}

/** Installed (nothing to do here). */
export function InstalledCheck({ title }: { title: string }) {
  return (
    <span className="grid h-[30px] w-[30px] place-items-center text-action" title={title} aria-label={title} data-row-installed>
      <Check size={18} strokeWidth={2} />
    </span>
  )
}

/** A newer version is waiting. */
export function UpdatePill({ onClick, busy }: { onClick: () => void; busy?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      data-row-update
      className="h-[30px] cursor-pointer rounded-[8px] border border-line2 bg-ink/[0.08] px-[12px] text-[13px] font-medium text-fg disabled:cursor-default disabled:opacity-60"
    >
      {busy ? 'Updating…' : 'Update'}
    </button>
  )
}

export function RowSwitch({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return <Switch label={label} checked={checked} onChange={onChange} />
}

/** The row's ... menu. Children are MenuItems; `close` is passed to them. */
export function MoreAction({ label, children }: { label: string; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false)
  const btn = useRef<HTMLButtonElement | null>(null)
  return (
    <>
      <button
        ref={btn}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        data-row-more
        className={cx('grid h-[32px] w-[32px] cursor-pointer place-items-center rounded-[9px] border border-transparent text-fg2 hover:text-fg', open && 'border-line2 text-fg')}
      >
        <MoreHorizontal size={17} strokeWidth={1.8} />
      </button>
      <Menu open={open} onClose={() => setOpen(false)} anchor={btn} align="end" width={250} label={label}>
        {children(() => setOpen(false))}
      </Menu>
    </>
  )
}

export function SectionTitle({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="mt-[30px] mb-[12px] flex min-h-[28px] items-center justify-between gap-[12px] px-[14px] first:mt-[6px]" data-section-title>
      <h2 className="text-[16px] leading-[24px] font-medium text-fg">{children}</h2>
      {right}
    </div>
  )
}

/** All, Featured, then the curated categories. */
export function ChipBar<T extends string>({ items, value, onChange, label, attr = 'data-chip' }: { items: readonly { id: T; label: string; count?: number }[]; value: T; onChange: (v: T) => void; label: string; attr?: `data-${string}` }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap items-center gap-[4px]" data-chip-bar>
      {items.map((i) => {
        const on = i.id === value
        return (
          <button
            key={i.id}
            type="button"
            role="radio"
            aria-checked={on}
            {...{ [attr]: i.id }}
            onClick={() => onChange(i.id)}
            className={cx('flex h-[32px] items-center gap-[6px] rounded-[9px] px-[13px] text-[13.5px]', on ? 'bg-ink/[0.09] text-fg' : 'cursor-pointer text-fg3 hover:text-fg')}
          >
            {i.label}
            {i.count !== undefined && <span className={cx('tabular-nums', on ? 'text-fg3' : 'text-fg4')}>{i.count}</span>}
          </button>
        )
      })}
    </div>
  )
}

/** Popular | Newest. */
export function SortSwitch<T extends string>({ items, value, onChange }: { items: readonly { id: T; label: string }[]; value: T; onChange: (v: T) => void }) {
  return (
    <div role="radiogroup" aria-label="Sort" className="flex shrink-0 rounded-[10px] bg-ink/[0.05] p-[3px]">
      {items.map((i) => {
        const on = i.id === value
        return (
          <button
            key={i.id}
            type="button"
            role="radio"
            aria-checked={on}
            data-sort={i.id}
            onClick={() => onChange(i.id)}
            className={cx('h-[28px] rounded-[8px] px-[13px] text-[13.5px]', on ? 'bg-seg-on text-fg' : 'cursor-pointer text-fg3 hover:text-fg')}
          >
            {i.label}
          </button>
        )
      })}
    </div>
  )
}

export function EmptyRows({ children }: { children: ReactNode }) {
  return <div className="mx-[14px] rounded-[14px] border border-dashed border-line3 px-[24px] py-[36px] text-center text-[13px] text-fg3">{children}</div>
}
