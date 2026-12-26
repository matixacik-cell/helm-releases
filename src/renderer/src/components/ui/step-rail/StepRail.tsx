/**
 * The steps of a job, one look everywhere: the Task monitor's plan and steps, and the Plan card.
 * A ring per step on one line, a check drawn when it ends, a dot, "Working" and a clock while it runs.
 *
 * The mark and the row are adapted from T3 Code (workflows/WorkflowRunFeed.tsx: StepMark, TimelineRow, Rail),
 * MIT, Copyright (c) 2026 T3 Tools Inc. The full notice is LICENSE.txt beside this file.
 */
import { useState, type LiHTMLAttributes, type ReactNode } from 'react'
import { cx } from '../cx'

/** `started` = begun, but nothing works on it now (the chat stopped). */
export type StepState = 'pending' | 'running' | 'started' | 'done' | 'failed' | 'stopped'
/** The line under a ring: not reached yet, behind the running step, or the job is over. */
export type LinkFill = 'ahead' | 'behind' | 'over'

const SPOKEN: Record<StepState, string> = { pending: 'Not started', running: 'Running', started: 'Started', done: 'Done', failed: 'Failed', stopped: 'Stopped' }
const WORD: Partial<Record<StepState, string>> = { running: 'Working', failed: 'Failed', stopped: 'Stopped' }

/** A row you can click paints ONE highlight, the shared hover on the row itself, from just before the ring to the time. */
const PICK = '-ml-[4px] w-[calc(100%+4px)] rounded-[8px] pl-[4px] focus-visible:bg-ink/[0.088] focus-visible:outline-offset-[-2px]'

/** Steps that arrive together (a new plan) come in one after another, this far apart. */
const STAGGER_MS = 50
const STAGGER_MAX = 8

/** The line from step `i` to the next one; undefined for the last step. */
export function linkFill(states: readonly StepState[], i: number, live: boolean): LinkFill | undefined {
  const next = states[i + 1]
  if (next === undefined) return undefined
  return next === 'pending' ? 'ahead' : live ? 'behind' : 'over'
}

/** For each step: how long it waits before it comes in, or undefined when it was there already. */
export function arrivals(ids: readonly string[], isNew: (id: string) => boolean): (number | undefined)[] {
  let n = 0
  return ids.map((id) => (isNew(id) ? Math.min(n++, STAGGER_MAX) * STAGGER_MS : undefined))
}

function StepMark({ state, number, enterDelay }: { state: StepState; number?: number | undefined; enterDelay?: number | undefined }) {
  // The ring around the dot plays when a step starts on screen, not on one that was already running.
  const [wasRunning] = useState(state === 'running' && enterDelay === undefined)
  return (
    <span className="step-mark" data-state={state} role="img" aria-label={number === undefined ? SPOKEN[state] : `Step ${number}`}>
      {state === 'running' && !wasRunning && <span className="step-mark-ping" style={enterDelay ? { animationDelay: `${enterDelay}ms` } : undefined} />}
      <svg viewBox="0 0 20 20" aria-hidden>
        <circle className="step-mark-ring" cx="10" cy="10" r="8.2" />
        <circle className="step-mark-dot" cx="10" cy="10" r="3.4" />
        <path className={cx('step-mark-sign', state === 'done' && 'is-on')} d="M6.3 10.3l2.5 2.4 4.9-5" />
        <path className={cx('step-mark-sign', state === 'failed' && 'is-on')} d="M7.3 7.3l5.4 5.4" />
        <path className={cx('step-mark-sign', state === 'failed' && 'is-on')} d="M12.7 7.3l-5.4 5.4" />
        <path className={cx('step-mark-sign', state === 'stopped' && 'is-on')} d="M6.6 10h6.8" />
        {number !== undefined && (
          <text className="step-mark-number" x="10" y="13.7">
            {number}
          </text>
        )}
      </svg>
    </span>
  )
}

function StepLink({ fill, enterDelay }: { fill: LinkFill; enterDelay?: number | undefined }) {
  const [delay] = useState(enterDelay)
  return (
    <span aria-hidden className={cx('step-link', delay !== undefined && 'is-new')} style={delay ? { animationDelay: `${delay}ms` } : undefined} data-fill={fill}>
      <span className="step-link-fill" />
    </span>
  )
}

export function StepRail({ children, className, ...rest }: { children: ReactNode; className?: string } & Record<`data-${string}`, string>) {
  return (
    <ol className={cx('step-rail flex flex-col', className)} {...rest}>
      {children}
    </ol>
  )
}

export function StepRow({ state, name, number, time, wrap, link, enterDelay, nextEnterDelay, tip, onPick, open, children, ...rest }: {
  state: StepState
  /** Text (the running one gets the light), or ready-made content such as Markdown. */
  name: ReactNode
  /** Shown inside the ring instead of a sign: a plan nobody has started. */
  number?: number
  time?: string | undefined
  /** Show the whole name on more lines instead of cutting it. Its clock is narrower, so fewer names break while they run. */
  wrap?: boolean
  link?: LinkFill | undefined
  /** From `arrivals`: set when this step (or the next one) just came. Read once, when it appears. */
  enterDelay?: number | undefined
  nextEnterDelay?: number | undefined
  tip?: string | undefined
  onPick?: (() => void) | undefined
  open?: boolean
  /** Under the name when it is open. */
  children?: ReactNode
} & Omit<LiHTMLAttributes<HTMLLIElement>, 'children'> & Record<`data-${string}`, string | undefined>) {
  const [delay] = useState(enterDelay)
  const word = WORD[state]
  const line = (
    <>
      <StepMark state={state} number={number} enterDelay={delay} />
      <span className="relative min-w-0 flex-1 text-[14px] leading-[20px]">
        <span className={cx('step-name', wrap ? 'break-words' : 'truncate')} data-state={state}>
          {name}
          {state === 'running' && typeof name === 'string' && (
            <span className={cx('activity-sweep', !wrap && 'truncate')} aria-hidden>
              <span data-activity-copy={name} />
            </span>
          )}
        </span>
        {children}
      </span>
      {word && <span className={cx('relative shrink-0 text-[12px] leading-[20px]', state === 'running' ? 'text-link' : state === 'failed' ? 'text-err' : 'text-fg3')}>{word}</span>}
      {(time !== undefined || word) && <span className={cx('relative shrink-0 text-right text-[12px] leading-[20px] text-fg3 tabular-nums', wrap ? 'min-w-[24px]' : 'min-w-[48px]')}>{time}</span>}
    </>
  )
  const row = cx('relative flex min-w-0 items-start gap-[10px] py-[6px] pr-[6px] text-left', onPick ? PICK : 'w-full', delay !== undefined && 'step-enter')
  const style = delay ? { animationDelay: `${delay}ms` } : undefined
  return (
    <li className="relative" {...rest}>
      {link && <StepLink fill={link} enterDelay={nextEnterDelay} />}
      {onPick ? (
        <button type="button" onClick={onPick} aria-expanded={open} title={open ? undefined : tip} className={row} style={style}>
          {line}
        </button>
      ) : (
        <div className={row} style={style} title={tip}>
          {line}
        </div>
      )}
    </li>
  )
}
