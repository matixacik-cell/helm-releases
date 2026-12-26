/**
 * A dot's schedules and events: what starts it by itself (times, new emails, GitHub, a site
 * going down), each with its own switch, and the runs they started. Same look as Automations.
 */
import { ArrowLeft, CheckCircle2, MessageSquare, Plus, XCircle } from 'lucide-react'
import { Button, Group, Row, Switch } from '../../components/settings/ui'
import { useAppNavigation } from '../../lib/app-navigation'
import { cx } from '../../components/ui/cx'
import { useController } from '../../state/controller'
import type { Dot, DotTrigger } from './data'
import { DotAvatar, DotStatusLine, TRIGGER_ICON } from './parts'
import { dotsApi, openDotsView, setTrigger, useDots } from './store'
import { DOT_NAME } from '@shared/edition'

export function DotSchedule({ id, desktop = false }: { id: string; desktop?: boolean }) {
  const s = useDots()
  const nav = useAppNavigation()
  const { showToast } = useController()
  const dot = s.dots.find((d) => d.id === id)
  if (!dot) return null
  // A real dot sets these up with the user in its chat (a card to confirm); the preview only says so.
  const soon = () => {
    if (!dot.real) return showToast(`Design preview: changing triggers comes with the real ${DOT_NAME.dots}.`)
    openDotsView({ kind: 'chat', id: dot.id, panel: desktop ? null : 'activity' })
    showToast(`Tell ${dot.name} what should start it. It shows a card for you to confirm.`)
  }
  const remove = (t: DotTrigger) => {
    if (t.kind === 'schedule') void window.helm?.automations?.remove(t.id)
    else void dotsApi()?.removeWatch(dot.id, t.id)
  }
  const restore = (t: DotTrigger) => {
    void dotsApi()?.apply({ dotId: dot.id, restoreWatch: t.id }).then((result) => showToast(result.note)).catch((e: unknown) =>
      showToast(e instanceof Error ? e.message : 'The timer could not be restored.'))
  }
  const timed = dot.triggers.filter((t) => t.kind === 'schedule')
  const events = dot.triggers.filter((t) => t.kind !== 'schedule')
  return (
    <div className="flex h-full min-w-0 flex-1 flex-col" data-dot-schedule={dot.id}>
      <header className="drag h-[40px] shrink-0" />
      <div data-nav-scroll="schedule" className="scroll-quiet min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
        <div className="mx-auto w-full max-w-[900px] px-[40px] pt-[10px] pb-[72px]">
          <nav className="no-drag -ml-[6px] flex items-center gap-[2px] text-[13px] text-fg3" aria-label="Back">
            <button type="button" onClick={() => { if (!nav.move(-1)) openDotsView({ kind: 'chat', id: dot.id, panel: null }) }} className="flex h-[28px] items-center gap-[5px] rounded-[7px] px-[6px] hover:text-fg">
              <ArrowLeft size={14} strokeWidth={1.6} />
              Back to chat
            </button>
          </nav>
          <div className="mt-[10px] flex items-start justify-between gap-[20px]">
            <div className="min-w-0">
              <h1 className="font-display text-[26px] leading-[34px] font-medium tracking-[-0.018em] text-fg">Schedules and events</h1>
              <p className="mt-[4px] max-w-[600px] text-[13.5px] leading-[20px] text-fg3">What starts {dot.name} by itself. Each run shows up in its chat, and it still asks you before sending anything.</p>
            </div>
            <div className="no-drag flex shrink-0 items-center gap-[8px] pt-[2px]">
              <Button onClick={soon}>
                <Plus size={14} strokeWidth={1.8} />
                Add event
              </Button>
              <Button tone="primary" onClick={soon}>
                <Plus size={14} strokeWidth={1.8} />
                Add schedule
              </Button>
            </div>
          </div>
          <div className="mt-[14px] flex items-center gap-[10px] rounded-[12px] border border-line2 bg-raised px-[14px] py-[10px]">
            <DotAvatar dot={dot} size={26} />
            <DotStatusLine dot={dot} className="text-[13px]" />
          </div>

          <div className="mt-[30px] flex flex-col gap-[30px] [&_.settings-group>div:first-child]:px-[4px] [&_.settings-group>p]:px-[4px]">
            <Group title="Always">
              <Row label="When you message it" hint={dot.real ? `Open ${dot.name}’s chat in Tinihero and tell it what to do.` : `Open ${dot.name}’s chat on this Mac or your iPhone and tell it what to do.`} icon={MessageSquare}>
                <span className="text-[12.5px] text-fg4">Always on</span>
              </Row>
            </Group>
            <Group title={`On a schedule · ${timed.length}`}>
              {timed.length === 0 ? (
                <div className="py-[16px] text-[13px] text-fg3">No schedule yet. Add one and {dot.name} runs its job by itself at that time.</div>
              ) : (
                timed.map((t) => <TriggerRow key={t.id} dot={dot} t={t} onEdit={dot.real ? () => remove(t) : soon} />)
              )}
            </Group>
            <Group title={`When something happens · ${events.length}`} footer="Events are checked on this Mac while it is awake. A run that was missed starts once when it wakes, never a burst.">
              {events.length === 0 ? <div className="py-[16px] text-[13px] text-fg3">No events yet. A {DOT_NAME.dot} can start on a new email, a GitHub issue or a site going down.</div> : events.map((t) => <TriggerRow key={t.id} dot={dot} t={t} onEdit={dot.real ? () => remove(t) : soon} onRestore={t.restoreTimer ? () => restore(t) : undefined} />)}
            </Group>
            <Group title="Recent runs">
              {dot.runs.length === 0 && <div className="py-[16px] text-[13px] text-fg3">No runs yet. Each one shows up here and in {dot.name}’s chat.</div>}
              {dot.runs.map((r) => (
                <div key={r.id} className="flex min-h-[56px] items-center gap-[12px] py-[10px]">
                  {r.ok ? <CheckCircle2 size={15} strokeWidth={1.5} className="shrink-0 text-fg3" /> : <XCircle size={15} strokeWidth={1.5} className="shrink-0 text-red" />}
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13.5px] text-fg">{r.result}</div>
                    <div className="truncate text-[12.5px] text-fg3">{r.trigger}</div>
                  </div>
                  <span className="shrink-0 text-[12.5px] text-fg3 tabular-nums">{r.at}</span>
                  <span className="w-[64px] shrink-0 text-right text-[12.5px] text-fg4 tabular-nums">{r.took}</span>
                  <button
                    type="button"
                    onClick={() => openDotsView({ kind: 'chat', id: dot.id, panel: desktop ? null : 'activity' })}
                    className="h-[26px] shrink-0 rounded-[7px] px-[8px] text-[12.5px] text-fg2 hover:text-fg"
                  >
                    Open
                  </button>
                </div>
              ))}
            </Group>
          </div>
        </div>
      </div>
    </div>
  )
}

function TriggerRow({ dot, t, onEdit, onRestore }: { dot: Dot; t: DotTrigger; onEdit: () => void; onRestore?: () => void }) {
  const I = TRIGGER_ICON[t.kind]
  return (
    <div className="flex min-h-[76px] items-center gap-[14px] py-[14px]" data-dot-trigger={t.kind}>
      <span className={cx('grid h-[34px] w-[34px] shrink-0 place-items-center self-start rounded-[9px] border border-line2 bg-app', t.on ? 'text-fg2' : 'text-fg4')}>
        <I size={16} strokeWidth={1.5} />
      </span>
      <div className="min-w-0 flex-1">
        <div className={cx('text-[14px] leading-[20px]', t.on ? 'text-fg' : 'text-fg3')}>{t.when}</div>
        <div className="mt-[2px] text-[13px] leading-[19px] text-fg3">{t.title}</div>
        <div className="mt-[4px] flex flex-wrap items-center gap-x-[8px] gap-y-[2px] text-[12px] text-fg4">
          {t.detail && <span>{t.detail}</span>}
          {t.detail && <span>·</span>}
          <span>{t.on ? (t.next === 'Watching' ? 'Watching now' : `Next ${t.next}`) : 'Paused'}</span>
          {t.last && (
            <>
              <span>·</span>
              <span>Last {t.last}</span>
            </>
          )}
        </div>
      </div>
      {onRestore && <Button tone="ghost" className="h-[28px] px-[10px]" onClick={onRestore}>Move back to timer</Button>}
      <Button tone="ghost" className="h-[28px] px-[10px]" onClick={onEdit} data-dot-trigger-remove={dot.real ? t.id : undefined}>
        {dot.real ? 'Remove' : 'Edit'}
      </Button>
      <Switch checked={t.on} label={t.when} onChange={(v) => setTrigger(dot.id, t.id, v)} />
    </div>
  )
}
