/**
 * Plan mode's answer: a flat card like the changes card. Header = icon tile,
 * "Plan" and the plan's one-line goal; then the sections (Goal, Files, Steps,
 * Risks, How we'll check it) and the buttons: Approve (switch back to the chat's
 * access mode and build), Revise (focus the composer, plan mode stays on),
 * Save (docs/plans/<slug>.md in the chat's folder).
 */
import { useMemo } from 'react'
import { Check, Download, ListChecks, PenLine } from 'lucide-react'
import { parsePlan, planHeadline, planSteps, type PlanSectionKey } from '@shared/plan'
import { useController } from '../state/controller'
import type { Chat, TimelineItem } from '../types'
import { Markdown } from './Markdown'
import { cx } from './ui/cx'
import { StepRail, StepRow } from './ui/step-rail/StepRail'

type PlanItem = Extract<TimelineItem, { kind: 'plan' }>

const ORDER: PlanSectionKey[] = ['goal', 'files', 'steps', 'risks', 'check', 'other']

export function PlanCard({ chat, item, latest }: { chat: Chat; item: PlanItem; latest: boolean }) {
  const ctl = useController()
  const plan = useMemo(() => parsePlan(item.text), [item.text])
  const headline = planHeadline(plan)
  const sections = [...plan.sections].sort((a, b) => ORDER.indexOf(a.key) - ORDER.indexOf(b.key))
  const open = item.state === 'open' && latest

  return (
    <div className="overflow-hidden rounded-[8px] border border-line bg-raised" data-plan-card={item.id} data-plan-state={item.state}>
      <div className="flex items-center gap-[16px] border-b border-line px-[16px] py-[12px]">
        <span className="grid h-[40px] w-[40px] shrink-0 place-items-center rounded-[6px] bg-tile text-fg3">
          <ListChecks size={18} strokeWidth={1.5} />
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <strong className="text-[14px] leading-[20px] font-semibold text-fg">Plan</strong>
          <span className="truncate text-[13px] leading-[18px] text-fg3" title={headline}>
            {headline}
          </span>
        </div>
        {item.state === 'approved' && (
          <span className="flex shrink-0 items-center gap-[5px] text-[13px] text-success" data-plan-approved>
            <Check size={14} strokeWidth={2} />
            Approved
          </span>
        )}
        {item.state === 'revised' && <span className="shrink-0 text-[13px] text-fg3">Revising</span>}
      </div>

      <div className="divide-y divide-line">
        {sections.map((s, i) => (
          <section key={`${s.key}-${i}`} className="grid grid-cols-[112px_minmax(0,1fr)] gap-[12px] px-[16px] py-[10px]" data-plan-section={s.key}>
            <h4 className="pt-[2px] text-[12.5px] leading-[20px] font-medium text-fg3">{s.heading}</h4>
            <div className={cx('plan-body min-w-0 text-[13.5px]', s.key === 'risks' && '[&_li]:marker:text-amber')}>
              {s.key === 'steps' ? <PlanSteps body={s.body} /> : <Markdown text={s.body} />}
            </div>
          </section>
        ))}
      </div>

      <div className="flex items-center gap-[8px] border-t border-line px-[12px] py-[10px]">
        <button
          type="button"
          onClick={() => void ctl.savePlan(chat, item.id)}
          disabled={!!item.savedPath}
          title={item.savedPath ? `Saved to ${item.savedPath}` : 'Save to docs/plans in this folder'}
          className="flex h-[28px] min-w-0 items-center gap-[6px] rounded-[8px] px-[8px] text-[13px] text-fg2 hover:text-fg disabled:text-fg3"
        >
          {item.savedPath ? <Check size={14} strokeWidth={1.8} className="shrink-0" /> : <Download size={14} strokeWidth={1.6} className="shrink-0" />}
          <span className="truncate">{item.savedPath ? item.savedPath : 'Save'}</span>
        </button>
        {open && (
          <div className="ml-auto flex shrink-0 items-center gap-[8px]">
            <button
              type="button"
              onClick={() => ctl.revisePlan(chat, item.id)}
              disabled={chat.running}
              className="flex h-[28px] items-center gap-[6px] rounded-[8px] border border-line2 bg-app px-[10px] text-[13px] text-fg disabled:opacity-45"
            >
              <PenLine size={14} strokeWidth={1.6} />
              Revise
            </button>
            <button
              type="button"
              onClick={() => ctl.approvePlan(chat, item.id)}
              disabled={chat.running}
              className="flex h-[28px] items-center gap-[6px] rounded-[8px] bg-action px-[12px] text-[13px] font-medium text-action-ink hover:bg-action-hi active:bg-press disabled:opacity-45"
            >
              <Check size={14} strokeWidth={2} />
              Approve
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

/** The steps it is going to take: the same list the Task monitor ticks off, numbered so the user can name one in
* Revise. */
function PlanSteps({ body }: { body: string }) {
  const steps = useMemo(() => planSteps(body), [body])
  if (!steps) return <Markdown text={body} />
  return (
    <StepRail className="-mt-[4px] -mb-[6px]">
      {steps.map((text, i) => (
        <StepRow key={i} state="pending" number={i + 1} name={<Markdown text={text} />} wrap link={i < steps.length - 1 ? 'ahead' : undefined} />
      ))}
    </StepRail>
  )
}
