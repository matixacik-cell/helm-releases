/**
 * "Ask for approval": the brain wants to edit a file or run a command and waits
 * for the user. Waiting = a raised card with what it wants to do + Allow / Deny.
 * Answered = it closes (AnswerFold) to a quiet one-line record ("You allowed Edit index.html").
 */
import { useEffect, useRef, useState } from 'react'
import { Check, X } from 'lucide-react'
import { BRAINS, type BrainId } from '@shared/engine'
import { KIND } from './ToolGroup'
import { AnswerFold } from './ui/AnswerFold'
import type { TimelineItem } from '../types'

/** No sign of his answer after this long: the buttons work again. */
const AGAIN_MS = 3000

type Approval = Extract<TimelineItem, { kind: 'approval' }>

export function ApprovalCard(props: { item: Approval; brain: BrainId; onAnswer: (allow: boolean) => void; className?: string }) {
  const { item, brain } = props
  // Sent once: a quick second click or key does nothing. An answer that never arrived can be given again.
  const [sent, setSent] = useState<boolean | null>(null)
  const sentAt = useRef(-Infinity)
  const onAnswer = (allow: boolean) => {
    if (item.state !== 'waiting' || performance.now() - sentAt.current < AGAIN_MS) return
    sentAt.current = performance.now()
    setSent(allow)
    props.onAnswer(allow)
  }
  const cardRef = useRef<HTMLDivElement | null>(null)
  const brainName = BRAINS.find((b) => b.id === brain)?.label ?? 'The AI'

  // Focus the card itself (no ring) so Enter / Escape answer it from the keyboard. Never while the user is typing a
  // message: the user's Enter would become Allow. That message answers the card instead (Deny + the user's words, see
  // steerOrAnswer in main).
  useEffect(() => {
    if (item.state !== 'waiting') return
    const a = document.activeElement
    const typing = a instanceof HTMLTextAreaElement || a instanceof HTMLInputElement ? a.value.trim() !== '' : a instanceof HTMLElement && a.isContentEditable && (a.textContent ?? '').trim() !== ''
    if (!typing) cardRef.current?.focus({ preventScroll: true })
  }, [item.state])

  const waiting = item.state === 'waiting'
  const allowed = item.state === 'allowed'

  const { icon: Icon, noun } = KIND[item.toolKind]
  const showDetail = item.detail && item.detail !== item.title
  return (
    <AnswerFold
      open={waiting}
      className={props.className}
      card={
        <div
          ref={cardRef}
          tabIndex={-1}
          role="group"
          aria-label={`${item.heading ?? `${brainName} asks`}: ${item.title}`}
          data-approval={waiting ? 'waiting' : undefined}
          onKeyDown={(e) => {
            if (e.target !== e.currentTarget) return
            if (e.key === 'Escape') {
              e.preventDefault()
              onAnswer(false)
            } else if (e.key === 'Enter') {
              e.preventDefault()
              onAnswer(true)
            }
          }}
          className="overflow-hidden rounded-[12px] bg-raised outline-none"
        >
          <div className="px-[16px] pt-[16px]">
            <div className="flex items-center gap-[8px] text-[13px] leading-[16px] text-fg3">
              <Icon size={16} strokeWidth={1.5} />
              {item.heading ?? `${brainName} wants to ${noun}`}
            </div>
            <div className="mt-[5px] text-[14px] leading-[20px] font-medium text-fg [overflow-wrap:anywhere]">{item.title}</div>
            {showDetail && item.toolKind === 'computer' && <div className="mt-[4px] text-[13px] leading-[19px] text-fg2 [overflow-wrap:anywhere]">{item.detail}</div>}
            {showDetail && item.toolKind !== 'computer' && (
              <div className="selectable mt-[10px] max-h-[96px] overflow-auto rounded-[8px] bg-ink/[0.06] px-[10px] py-[8px] font-mono text-[12px] leading-[17px] whitespace-pre-wrap text-fg2 [overflow-wrap:anywhere]">
                {item.detail}
              </div>
            )}
          </div>
          <div className="flex items-center justify-between gap-[8px] px-[16px] py-[12px]">
            <span className="text-[12px] text-fg3">
              <span className="font-medium text-fg2">Enter</span> to allow · <span className="font-medium text-fg2">Esc</span> to deny
            </span>
            <div className="flex shrink-0 items-center gap-[8px]">
              <button
                type="button"
                onClick={() => onAnswer(false)}
                data-answer-picked={(!waiting && !allowed && sent !== null) || undefined}
                className="h-[28px] rounded-[8px] border border-ink/[0.16] px-[13px] text-[13px] font-medium text-fg"
              >
                Deny
              </button>
              <button
                type="button"
                onClick={() => onAnswer(true)}
                data-answer-picked={(allowed && sent !== null) || undefined}
                className="h-[28px] rounded-[8px] bg-action px-[14px] text-[13px] font-semibold text-action-ink hover:bg-action-hi active:bg-press"
              >
                {item.allowLabel ?? 'Allow'}
              </button>
            </div>
          </div>
        </div>
      }
      answer={
        <div className="flex items-center gap-[8px] text-[13px] text-fg3" data-approval={item.state}>
          {allowed ? <Check size={16} className="shrink-0" /> : <X size={16} className="shrink-0 text-red" />}
          <span className="shrink-0">{allowed ? 'You allowed' : 'Not allowed'}</span>
          <span className="truncate text-fg2">{item.title}</span>
        </div>
      }
    />
  )
}
