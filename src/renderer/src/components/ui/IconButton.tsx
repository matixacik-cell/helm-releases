/** Square icon button with real hover/press/active states and a tooltip. */
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { Tooltip } from './Tooltip'
import { cx } from './cx'

interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string
  tooltipSide?: 'top' | 'bottom' | 'right'
  /** The tooltip is there without a hover (something to say right now). */
  tooltipPinned?: boolean
  /** Toggle buttons: shows a pressed look when on. */
  active?: boolean
  navigation?: boolean
  size?: 'sm' | 'md'
  children: ReactNode
}

export const IconButton = forwardRef<HTMLButtonElement, Props>(function IconButton(
  { label, tooltipSide = 'bottom', tooltipPinned, active, navigation, size = 'md', className, children, ...rest },
  ref
) {
  return (
    <Tooltip label={label} side={tooltipSide} pinned={tooltipPinned}>
      <button
        ref={ref}
        type="button"
        aria-label={label}
        aria-pressed={active}
        className={cx(
          'no-drag inline-flex shrink-0 items-center justify-center rounded-[6px] text-fg2',
          'hover:text-fg',
          navigation && 'sidebar-hover-row',
          'disabled:pointer-events-none disabled:opacity-35',
          size === 'md' ? 'h-[28px] w-[28px]' : 'h-[24px] w-[24px]',
          active && 'bg-ink/[0.08] text-fg',
          className
        )}
        {...rest}
      >
        {children}
      </button>
    </Tooltip>
  )
})
