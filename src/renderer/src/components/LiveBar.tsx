import { useEffect, useRef } from 'react'
import { Mic, MicOff, PhoneOff, Square } from 'lucide-react'
import type { VoiceControls, VoiceStatus } from '@shared/live-voice'
import { Tooltip } from './ui/Tooltip'
import { cx } from './ui/cx'
import { LiveBall } from './live/LiveBall'

export const liveLabel = (s: VoiceStatus) => s.state === 'muted' ? 'Muted'
  : s.capturing ? 'Listening' : 'Connecting'

function MicLevel({ api, silent }: { api: VoiceControls; silent: boolean }) {
  const display = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const element = display.current
    if (silent || !element) return
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    let unsubscribe: (() => void) | undefined
    function reset() {
      unsubscribe?.()
      unsubscribe = undefined
      element?.style.removeProperty('--mic')
    }
    function listen() {
      reset()
      if (motion.matches) return
      unsubscribe = api.onLevel(([input]) => {
        const rise = Math.round(Math.min(1, Math.max(0, input * 3)) * 10)
        element?.style.setProperty('--mic', rise + 'px')
      })
    }
    listen()
    motion.addEventListener('change', listen)
    return () => {
      motion.removeEventListener('change', listen)
      reset()
    }
  }, [api, silent])

  return (
    <span aria-hidden ref={display} className="flex h-[12px] items-center gap-[2px]">
      {[0.5, 1, 0.7].map(gain => (
        <span key={gain} className="w-[2px] rounded-full bg-current"
          style={{ height: `calc(2px + var(--mic, 0px) * ${gain})` }} />
      ))}
    </span>
  )
}

const control = 'inline-flex h-[30px] items-center justify-center gap-[6px] rounded-full px-[11px] text-[13px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg active:opacity-70'
export function LiveBar({ status, api, reduce, island = false }: {
  status: VoiceStatus; api: VoiceControls; reduce: boolean; island?: boolean
}) {
  const muted = status.state === 'muted'
  const label = muted ? 'Unmute microphone' : 'Mute microphone'
  return (
    <div data-live-bar={status.state} className={cx('flex min-h-[48px] min-w-0 items-center gap-[10px] text-fg',
      island ? 'px-[5px]' : 'px-[12px] pt-[6px]')}>
      {!island && <LiveBall api={api} state={status.state} reduce={reduce} size={32} />}
      <span role="status" className="min-w-0 flex-1 truncate text-[13px] font-medium">{liveLabel(status)}</span>
      <div className="flex shrink-0 items-center gap-[4px] rounded-full bg-ink/[0.05] p-[3px]">
        <Tooltip label={label} side={island ? 'bottom' : 'top'}>
          <button type="button" aria-label={label} aria-pressed={muted} data-live-mute onClick={() => void api.mute(!muted)}
            className={cx(control, muted ? 'own-hover bg-fg text-app hover:opacity-80' : 'text-fg2 hover:text-fg')}>
            {muted ? <MicOff size={15} /> : <Mic size={15} />}
            <MicLevel api={api} silent={reduce || muted || !status.capturing} />
          </button>
        </Tooltip>
        {status.canStop && <Tooltip label="Stop current work" side={island ? 'bottom' : 'top'}>
          <button type="button" aria-label="Stop current work" data-live-stop onClick={() => void api.stop()}
            className={cx(control, 'text-fg2 hover:text-fg')}>
            <Square size={13} fill="currentColor" />
          </button>
        </Tooltip>}
        <Tooltip label="End Live" side={island ? 'bottom' : 'top'}>
          <button type="button" aria-label="End Live" data-live-end onClick={() => void api.end()} className={cx(control, 'own-hover bg-fg text-app hover:opacity-80')}>
            <PhoneOff size={14} />End
          </button>
        </Tooltip>
      </div>
    </div>
  )
}
