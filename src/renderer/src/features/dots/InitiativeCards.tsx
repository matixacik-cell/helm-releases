import { useState } from 'react'
import { Bell, CalendarClock, Plug, Sparkles } from 'lucide-react'
import { initiativeView } from '@shared/dot-initiative'
import type { DotInitiativeAction } from '@shared/dots'
import { Button } from '../../components/settings/ui'
import { useController } from '../../state/controller'
import type { Dot } from './data'
import { dotsAreRemote } from './remote'
import { dotsApi, openDotsView } from './store'
import { openDotScreen } from './TakeControl'

const icons = { routine: CalendarClock, moved: CalendarClock, app: Plug, attention: Bell, offer: Sparkles, report: CalendarClock }

export function InitiativeCards({ dot }: { dot: Dot }) {
  const { showToast } = useController()
  const [pending, setPending] = useState<string | null>(null)
  const decide = async (id: string, action: DotInitiativeAction) => {
    const api = dotsApi()
    if (!api || pending) return
    setPending(id)
    try {
      const result = await api.apply({ dotId: dot.id, initiative: id, action })
      if (action === 'reconnect') {
        if (dotsAreRemote()) openDotScreen({ dot: dot.id, control: false })
        showToast(result.note)
      }
    } catch (e) {
      showToast(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : 'This action could not be completed.')
    } finally {
      setPending(null)
    }
  }
  return (
    <div className="flex flex-col gap-[10px] pt-[8px]" aria-live="polite">
      {dot.initiative?.map((card) => {
        const view = initiativeView(card, !!dot.primary, card.kind === 'moved' && dot.triggers.some((t) => t.id === card.watch))
        if (!view) return null
        const Icon = icons[card.kind]
        return (
          <section key={card.id} aria-label={view.title} className="flex max-w-[500px] items-start gap-[12px] rounded-[12px] border border-line2 bg-raised px-[15px] py-[13px]" data-dot-initiative={card.kind}>
            <div className="grid size-[30px] shrink-0 place-items-center rounded-[7px] bg-ink/[0.06] text-fg2">
              <Icon size={16} aria-hidden />
            </div>
            <div className="min-w-0 flex-1">
              <h3 className="text-[14px] font-semibold text-fg">{view.title}</h3>
              <p className="mt-[4px] break-words text-[13px] leading-[19px] text-fg2">{view.text}</p>
              {view.detail && <p className="mt-[4px] text-[12px] text-fg3">{view.detail}</p>}
              <div className="mt-[10px] flex flex-wrap gap-[6px]">
                {view.action && <Button disabled={pending !== null} onClick={() => void decide(view.id, view.action!)}>{view.label}</Button>}
                {view.dot && <Button onClick={() => openDotsView({ kind: 'chat', id: view.dot!, panel: null })}>{view.label}</Button>}
                <Button tone="ghost" disabled={pending !== null} onClick={() => void decide(view.id, 'dismiss')}>Dismiss</Button>
              </div>
            </div>
          </section>
        )
      })}
    </div>
  )
}
