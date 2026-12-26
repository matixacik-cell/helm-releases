import type { ReactNode, Ref } from 'react'
import { ChevronDown } from 'lucide-react'
import { Tooltip } from '../ui/Tooltip'
import { cx } from '../ui/cx'

export const RAIL_ICON = { size: 19, strokeWidth: 1.5 } as const

type ButtonAttributes = Record<`data-${string}` | `aria-${string}`, unknown>

type RailButtonProps = ButtonAttributes & {
  ref?: Ref<HTMLButtonElement>
  label: string
  selected?: boolean
  appearance?: 'rail' | 'action' | 'avatar'
  onClick: () => void
  children: ReactNode
}

export function RailButton({ ref, label, selected, appearance = 'rail', onClick, children, ...rest }: RailButtonProps) {
  const idle = appearance === 'action'
    ? 'bg-pill/50 text-fg2 group-hover:text-fg'
    : 'text-fg4 group-hover:text-fg2'
  return (
    <Tooltip label={label} side="right">
      <button
        ref={ref}
        type="button"
        aria-label={label}
        aria-current={selected ? 'page' : undefined}
        onClick={onClick}
        {...rest}
        className="sidebar-hover-group no-drag group grid bg-transparent h-[44px] w-[44px] shrink-0 place-items-center"
      >
        <span className={cx(
          'sidebar-hover-row grid place-items-center rounded-full',
          appearance === 'rail' ? 'size-[36px]' : 'size-[44px]',
          selected ? 'bg-(--dock-selected) text-fg' : idle
        )}>
          {children}
        </span>
      </button>
    </Tooltip>
  )
}

export function SidebarTitleButton({ ref, title, open, onClick, ...rest }: ButtonAttributes & {
  ref?: Ref<HTMLButtonElement>
  title: string
  open: boolean
  onClick: () => void
}) {
  return (
    <button
      ref={ref}
      type="button"
      aria-haspopup="menu"
      aria-expanded={open}
      onClick={onClick}
      {...rest}
      className={cx(
        'sidebar-hover-row no-drag flex h-[34px] min-w-0 items-center gap-[6px] rounded-[8px] px-[2px] text-fg'
      )}
    >
      <span className="truncate font-display text-[21px] leading-[26px] font-bold tracking-[-0.01em]">{title}</span>
      <ChevronDown size={16} strokeWidth={1.7} className="mt-[2px] shrink-0 text-fg4" />
    </button>
  )
}
