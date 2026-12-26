/**
 * Goal mode's screen parts: the tinted band tucked behind the top of the message box
 * (in Helm's colors), its inline editor, the composer's chip, the
 * quiet "continuing" divider and the Goal reached card.
 * The rules live in @shared/goal.
 */
import { useEffect, useLayoutEffect, useReducer, useRef, useState, type ReactNode } from 'react'
import { Check, Pause, Pencil, Play, Target, Trash2, X } from 'lucide-react'
import { goalAtLimit, goalClockLabel, goalElapsed, GOAL_KEEP_GOING_TURNS, goalPauseNote, type Goal } from '@shared/goal'
import { useController } from '../../state/controller'
import { formatDuration } from '../../lib/time'
import type { Chat, TimelineItem } from '../../types'
import { Tooltip } from '../../components/ui/Tooltip'
import { cx } from '../../components/ui/cx'

/** The composer's toolbar while the next message will be a goal. */
export function GoalPill({ onOff }: { onOff: () => void }) {
  return (
    <span className="pop-in ml-[2px] flex h-[26px] shrink-0 items-center gap-[5px] rounded-[7px] border border-bubble-line bg-bubble pr-[3px] pl-[7px] text-[13px] text-link" data-goal-pill>
      <Target size={14} strokeWidth={1.6} className="shrink-0" />
      <span>Goal</span>
      <button
        type="button"
        aria-label="Turn goal off"
        onClick={onOff}
        className="grid h-[20px] w-[20px] place-items-center rounded-[5px] text-link/80 hover:text-link"
      >
        <X size={12} strokeWidth={1.8} />
      </button>
    </span>
  )
}

/* ------------------------------------------------------------------ the bar */

/**
 * The elapsed time. A leaf on purpose: each tick re-renders only this span, never
 * the bar, the composer or the message list. It flips on the whole second.
 */
function GoalClock({ goal }: { goal: Goal }) {
  const [, tick] = useReducer((n: number) => n + 1, 0)
  const since = goal.activeSince
  const banked = goal.activeMs ?? 0
  useEffect(() => {
    if (since === undefined) return
    let timer: ReturnType<typeof setTimeout>
    const untilNext = () => 1000 - ((banked + Math.max(0, Date.now() - since)) % 1000)
    const step = () => {
      tick()
      timer = setTimeout(step, untilNext())
    }
    timer = setTimeout(step, untilNext())
    return () => clearTimeout(timer)
  }, [since, banked])
  return (
    <span className="tabular-nums" data-goal-clock data-goal-ticking={since !== undefined}>
      {goalClockLabel(goalElapsed(goal, Date.now()))}
    </span>
  )
}

/** A plain icon on the band: it only shows it is a button when the pointer is on it. */
function BarIcon({ label, hint, data, onClick, children }: { label: string; hint: string; data: string; onClick: () => void; children: ReactNode }) {
  return (
    <Tooltip label={hint} side="top">
      <button
        type="button"
        aria-label={label}
        data-goal-action={data}
        onClick={onClick}
        className="grid h-[26px] w-[26px] shrink-0 place-items-center rounded-[7px] text-fg2 hover:text-fg"
      >
        {children}
      </button>
    </Tooltip>
  )
}

/** The band above the message box: the goal, how long it has been active, and its controls. */
export function GoalBar({ chat, goal }: { chat: Chat; goal: Goal }) {
  const { dispatch, stop, stopGoal, state } = useController()
  // Split view: Esc belongs to the focused pane's chat only.
  const focused = state.selectedChatId === chat.id
  const [editing, setEditing] = useState(false)
  const id = chat.id
  const running = goal.status === 'running'
  const paused = goal.status === 'paused'
  const atLimit = paused && goalAtLimit(goal)

  // Esc stops the current turn only: the goal waits, paused. Never while a menu, dialog or text selection has it.
  useEffect(() => {
    if (!chat.running || !running || !focused) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return
      const t = e.target as HTMLElement | null
      const free = !t || t === document.body || t.matches('textarea[aria-label="Message"]')
      const selected = !(window.getSelection()?.isCollapsed ?? true)
      if (!free || selected || document.querySelector('[role="dialog"]')) return
      stop()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [chat.running, running, focused, stop])

  const why = goal.last?.why
  const note = running ? (goal.pauseAfterTurn ? 'Pausing after this turn' : null) : goalPauseNote(goal)

  return (
    <div className="relative -mb-[12px] rounded-t-[12px] border border-b-0 border-bubble-line bg-bubble pb-[12px]" data-goal-bar data-goal-status={goal.status} {...(goal.reason ? { 'data-goal-reason': goal.reason } : {})}>
      {editing ? (
        <GoalEditor goal={goal} live={chat.running} onCancel={() => setEditing(false)} onSave={(text) => (dispatch({ type: 'goal/edit', id, text }), setEditing(false))} />
      ) : (
        <>
          <div className="flex h-[38px] min-w-0 items-center gap-[8px] pr-[6px] pl-[12px]">
            <Target size={15} strokeWidth={1.6} className="shrink-0 text-link" />
            <span className="shrink-0 text-[13px] font-medium whitespace-nowrap text-fg">
              <span data-goal-state>{paused ? 'Paused goal' : 'Goal'}</span>
              <span className="text-fg3"> · </span>
              <GoalClock goal={goal} />
            </span>
            <span className="min-w-0 flex-1 truncate text-[13px] text-fg2" title={why ? `${goal.text}\n\nLast turn: ${why}` : goal.text} data-goal-text>
              {goal.text}
            </span>
            <BarIcon data="edit" label="Edit goal" hint={running ? 'Change the goal. Applies from the next turn' : 'Change the goal'} onClick={() => setEditing(true)}>
              <Pencil size={14} strokeWidth={1.6} />
            </BarIcon>
            <BarIcon data="delete" label="Delete goal" hint={running && chat.running ? 'End the goal and stop now. The chat stays (Esc stops only this turn)' : 'End the goal. The chat stays'} onClick={() => stopGoal(id)}>
              <Trash2 size={14} strokeWidth={1.6} />
            </BarIcon>
            {running &&
              (goal.pauseAfterTurn ? (
                <BarIcon data="keep-going" label="Keep going" hint="Do not pause after this turn" onClick={() => dispatch({ type: 'goal/keep-going', id })}>
                  <Play size={14} strokeWidth={1.6} />
                </BarIcon>
              ) : (
                <BarIcon data="pause" label="Pause goal" hint={chat.running ? 'Pause after this turn (Esc stops it now)' : 'Pause the goal'} onClick={() => dispatch({ type: 'goal/pause', id })}>
                  <Pause size={14} strokeWidth={1.6} />
                </BarIcon>
              ))}
            {paused && !atLimit && (
              <BarIcon data="resume" label="Resume goal" hint="Keep going toward the goal" onClick={() => dispatch({ type: 'goal/resume', id })}>
                <Play size={14} strokeWidth={1.6} />
              </BarIcon>
            )}
            {atLimit && (
              <button
                type="button"
                data-goal-action="keep-going"
                onClick={() => dispatch({ type: 'goal/resume', id, add: GOAL_KEEP_GOING_TURNS })}
                className="flex h-[26px] shrink-0 items-center gap-[5px] rounded-[7px] bg-action px-[9px] text-[12.5px] font-medium whitespace-nowrap text-action-ink hover:bg-action-hi active:bg-press"
              >
                <Play size={12} strokeWidth={1.8} />
                Keep going
              </button>
            )}
          </div>
          {note && (
            <p className="-mt-[6px] truncate pr-[12px] pb-[8px] pl-[35px] text-[12.5px] leading-[18px] text-fg3" data-goal-why title={why}>
              {note}
            </p>
          )}
        </>
      )}
    </div>
  )
}

function GoalEditor({ goal, live, onCancel, onSave }: { goal: Goal; live: boolean; onCancel: () => void; onSave: (text: string) => void }) {
  const [text, setText] = useState(goal.text)
  const ta = useRef<HTMLTextAreaElement | null>(null)
  useLayoutEffect(() => {
    const el = ta.current
    if (!el) return
    el.style.height = 'auto'
    // +2: the border (scrollHeight leaves it out), or a one-liner shows a scrollbar.
    el.style.height = `${Math.min(el.scrollHeight + 2, 22 * 5 + 12)}px`
  }, [text])
  useEffect(() => {
    const el = ta.current
    el?.focus()
    el?.setSelectionRange(el.value.length, el.value.length)
  }, [])
  const save = () => text.trim() && onSave(text)
  return (
    <div className="px-[10px] pt-[8px] pb-[8px]" data-goal-editor>
      <textarea
        ref={ta}
        rows={1}
        value={text}
        aria-label="Goal"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            onCancel()
          } else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            save()
          }
        }}
        className="block w-full resize-none rounded-[8px] border border-line3 bg-field px-[10px] py-[5px] text-[13px] leading-[22px] text-fg outline-none focus:border-focus"
      />
      <div className="mt-[8px] flex items-center gap-[8px]">
        {live && <span className="truncate text-[12.5px] text-fg3">Applies from the next turn</span>}
        <div className="ml-auto flex shrink-0 items-center gap-[8px]">
          <button type="button" onClick={onCancel} className="h-[26px] rounded-[7px] px-[9px] text-[12.5px] text-fg2 hover:text-fg">
            Cancel
          </button>
          <button
            type="button"
            data-goal-action="save"
            disabled={!text.trim()}
            onClick={save}
            className="h-[26px] rounded-[7px] bg-action px-[11px] text-[12.5px] font-medium text-action-ink hover:bg-action-hi active:bg-press disabled:opacity-45"
          >
            Save
          </button>
        </div>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ in the chat */

/** A quiet "keep going" turn: a line across the chat instead of the user's bubble. */
export function GoalDivider({ turn, className }: { turn: number; className?: string }) {
  return (
    <div className={cx('flex items-center gap-[10px] px-[8px] text-[13px] text-fg3', className)} data-goal-divider={turn}>
      <span className="h-px flex-1 bg-line" />
      <span className="flex shrink-0 items-center gap-[6px]">
        <Target size={13} strokeWidth={1.6} className="text-fg4" />
        Goal: continuing
      </span>
      <span className="h-px flex-1 bg-line" />
    </div>
  )
}

/** The brain said the goal is met. */
export function GoalReachedCard({ item }: { item: Extract<TimelineItem, { kind: 'goal-reached' }> }) {
  return (
    <div className="overflow-hidden rounded-[8px] border border-line bg-raised" data-goal-reached>
      <div className="flex items-center gap-[16px] px-[16px] py-[12px]">
        <span className="grid h-[40px] w-[40px] shrink-0 place-items-center rounded-[6px] bg-tile text-success">
          <Check size={19} strokeWidth={2} />
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <strong className="text-[14px] leading-[20px] font-semibold text-fg">Goal reached</strong>
          <span className="truncate text-[13px] leading-[18px] text-fg3" title={item.goal}>
            {item.goal}
          </span>
        </div>
        <span className="shrink-0 text-[12.5px] whitespace-nowrap text-fg3 tabular-nums">
          {item.turns} {item.turns === 1 ? 'turn' : 'turns'}, {formatDuration(item.ms)}
        </span>
      </div>
      {item.summary && <p className="selectable border-t border-line px-[16px] py-[10px] text-[13.5px] leading-[22px] text-fg" data-goal-summary>{item.summary}</p>}
    </div>
  )
}

/** The small "Goal" tag on the bubble that started one. */
export function GoalBubbleTag() {
  return (
    <span className="mr-[8px] inline-flex translate-y-[-1px] items-center gap-[4px] rounded-[5px] border border-bubble-line px-[6px] text-[12px] leading-[18px] text-link" data-goal-tag>
      <Target size={12} strokeWidth={1.7} />
      Goal
    </span>
  )
}
