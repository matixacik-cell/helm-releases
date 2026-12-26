import type { BrainId } from '@shared/engine'
import { effortsFor } from '@shared/models'
import { cx } from './ui/cx'

/** The effort control: one flat segmented row inside the model menu. */
export function EffortRow({ brain, model, value, onPick }: { brain: BrainId; model: string; value: string; onPick: (effort: string) => void }) {
  return (
    <div role="group" aria-label="Effort" className="flex flex-wrap gap-[2px] px-[4px] pb-[4px]">
      {effortsFor(brain, model).map((e) => {
        const on = e.id === value
        return (
          <div
            key={e.id}
            role="menuitemradio"
            aria-checked={on}
            tabIndex={-1}
            data-effort={e.id}
            onClick={() => onPick(e.id)}
            onKeyDown={(ev) => {
              if (ev.key === 'Enter' || ev.key === ' ') {
                ev.preventDefault()
                onPick(e.id)
              }
            }}
            onMouseMove={(ev) => document.activeElement !== ev.currentTarget && ev.currentTarget.focus({ preventScroll: true })}
            className={cx(
              'flex h-[30px] flex-1 cursor-default items-center justify-center rounded-[6px] px-[4px] text-[12.5px] whitespace-nowrap outline-none transition-colors duration-100',
              on ? 'bg-ink/[0.1] text-fg' : 'text-fg3 focus:bg-ink/[0.06] focus:text-fg',
              ''
            )}
          >
            {e.label}
          </div>
        )
      })}
    </div>
  )
}
