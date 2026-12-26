/**
 * A page's tabs as compact chips under its Discovery header (in place of the filter list in the sidebar). Arrow keys
 * move along.
 */
import { useRef, type ComponentType } from 'react'
import type { LucideProps } from 'lucide-react'
import { cx } from './cx'

export function GlassTabs<T extends string>({ label, items, value, onChange }: {
  label: string
  items: readonly { id: T; label: string; count?: number; icon?: ComponentType<LucideProps> }[]
  value: T
  onChange: (id: T) => void
}) {
  const refs = useRef<Partial<Record<T, HTMLButtonElement | null>>>({})
  const move = (from: T, dir: 1 | -1) => {
    const i = items.findIndex((t) => t.id === from)
    const next = items[(i + dir + items.length) % items.length]!
    onChange(next.id)
    refs.current[next.id]?.focus()
  }
  return (
    <div role="tablist" aria-label={label} className="no-drag inline-flex flex-wrap items-center gap-[2px] rounded-[12px] bg-ink/[0.04] p-[3px]" data-glass-tabs>
      {items.map((t) => {
        const on = t.id === value
        const Icon = t.icon
        return (
          <button
            key={t.id}
            ref={(el) => {
              refs.current[t.id] = el
            }}
            type="button"
            role="tab"
            aria-selected={on}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(t.id)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight') (e.preventDefault(), move(t.id, 1))
              if (e.key === 'ArrowLeft') (e.preventDefault(), move(t.id, -1))
            }}
            className={cx(
              'flex h-[28px] items-center gap-[6px] rounded-[9px] px-[11px] text-[13px] font-medium outline-none focus-visible:ring-1 focus-visible:ring-focus',
              on ? 'bg-(--item-selected) text-fg' : 'text-fg3 hover:text-fg'
            )}
            data-tab={t.id}
          >
            {Icon && <Icon size={14} strokeWidth={1.6} className="shrink-0" />}
            {t.label}
            {t.count !== undefined && <span className={cx('tabular-nums', on ? 'text-fg3' : 'text-fg4')}>{t.count}</span>}
          </button>
        )
      })}
    </div>
  )
}
