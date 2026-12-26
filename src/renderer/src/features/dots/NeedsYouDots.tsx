/**
 * Needs you, dots part (design preview): what a dot waits on the user for (only sending, posting
 * or spending), answered right here with the same card as in the dot's chat.
 */
import { ArrowUpRight } from 'lucide-react'
import { useController } from '../../state/controller'
import { DotAskCard, DotAvatar } from './parts'
import { useDots, waitingAsks } from './store'
import { openDotsRoute } from './route'
import { DOT_NAME } from '@shared/edition'

export function useDotAskCount(): number {
  const s = useDots()
  return s.preview ? waitingAsks(s).length : 0
}

export function DotAsksSection() {
  const s = useDots()
  const ctl = useController()
  if (!s.preview) return null
  // Answered ones stay as a quiet "You sent ..." line (fake data: nothing is cleared).
  const asks = s.asks
  if (waitingAsks(s).length === 0 && asks.length === 0) return null
  return (
    <section className="mt-[24px]" aria-label={`Your ${DOT_NAME.dots} ask`} data-inbox-dots>
      <h2 className="mb-[8px] px-[8px] text-[13px] text-fg4">Your {DOT_NAME.dots} ask</h2>
      <div className="flex flex-col gap-[12px]">
        {asks.map((a) => {
          const dot = s.dots.find((d) => d.id === a.dotId)
          if (!dot) return null
          return (
            <div key={a.id} data-inbox-dot-ask={a.id}>
              <button
                type="button"
                onClick={() => openDotsRoute(ctl, { kind: 'chat', id: dot.id, panel: 'activity' })}
                className="attention-row sidebar-hover-row -mt-[4px] mb-[2px] flex w-full items-center gap-[6px] rounded-[8px] px-[8px] py-[4px] text-left text-[12.5px] text-fg3 hover:text-fg"
              >
                <DotAvatar dot={dot} size={16} live={false} />
                <span className="truncate font-medium text-fg2">{dot.name}</span>
                <span className="min-w-0 truncate">· {dot.role}</span>
                <ArrowUpRight size={13} strokeWidth={1.6} className="shrink-0" />
              </button>
              <DotAskCard ask={a} dot={dot} />
            </div>
          )
        })}
      </div>
    </section>
  )
}
