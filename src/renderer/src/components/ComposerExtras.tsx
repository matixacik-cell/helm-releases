/**
 * Composer add-ons for plan mode and browser annotations, kept out of
 * Composer.tsx so other composer work merges cleanly:
 * - PlanPill: the "Plan" pill in the toolbar while plan mode is on (click x to turn off).
 * - AnnotationChips: "Header button · 'Book now'" chips for elements marked in the browser.
 * - parsePlanCommand: "/plan add a header" -> plan mode + "add a header".
 */
import { useEffect } from 'react'
import { ListChecks, MousePointerClick, X } from 'lucide-react'
import type { Annotation } from '@shared/annotate'
import { removeAnnotation } from '../state/composer-extras'
import { Tooltip } from './ui/Tooltip'
import { shortcut } from '../lib/keys'
import { Accent } from './ui/Accent'

/** "/plan" (alone or followed by the task) turns plan mode on for this message. */
export function parsePlanCommand(text: string): { plan: boolean; text: string } {
  const m = /^\s*\/plan(?:\s+|$)([\s\S]*)$/i.exec(text)
  return m ? { plan: true, text: (m[1] ?? '').trim() } : { plan: false, text }
}

export function PlanPill({ onOff }: { onOff: () => void }) {
  return (
    <Tooltip label={shortcut('Plan mode: it plans first and builds only after you Approve (⇧Tab)')} side="top">
      <span
        className="pop-in ml-[2px] flex h-[26px] shrink-0 items-center gap-[5px] rounded-[7px] border border-bubble-line bg-bubble pr-[3px] pl-[7px] text-[13px] text-link"
        data-plan-pill
      >
        <ListChecks size={14} strokeWidth={1.6} />
        <Accent where="plan">Plan</Accent>
        <button
          type="button"
          aria-label="Turn plan mode off"
          onClick={onOff}
          className="grid h-[20px] w-[20px] place-items-center rounded-[5px] text-link/80 hover:text-link"
        >
          <X size={12} strokeWidth={1.8} />
        </button>
      </span>
    </Tooltip>
  )
}

export function AnnotationChips({ chatKey, annotations }: { chatKey: string; annotations: readonly Annotation[] }) {
  if (annotations.length === 0) return null
  return (
    <>
      {annotations.map((a) => (
        <span
          key={a.id}
          className="pop-in inline-flex max-w-[300px] items-center gap-[6px] rounded-[6px] border border-line2 bg-raised py-[3px] pr-[3px] pl-[8px] text-[12.5px] text-fg"
          title={a.comment ? `${a.label}\n“${a.comment}”` : a.label}
          data-annotation-chip
        >
          <MousePointerClick size={13} strokeWidth={1.5} className="shrink-0 text-fg2" />
          <span className="truncate">{a.label}</span>
          <button
            type="button"
            aria-label={`Remove ${a.label}`}
            onClick={() => removeAnnotation(chatKey, a.id)}
            className="rounded-[5px] p-[2px] text-fg3 hover:text-fg"
          >
            <X size={12} />
          </button>
        </span>
      ))}
    </>
  )
}

/** Focus the composer's text box when something asks (Plan card "Revise"). */
export function useFocusRequests(focus: () => void, enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return
    const on = () => focus()
    window.addEventListener('helm:composer-focus', on)
    return () => window.removeEventListener('helm:composer-focus', on)
  }, [focus, enabled])
}
