/**
 * An edit or write in the chat, the moment the brain makes it: a one-line row
 * ("Updated Header.tsx +3 -1") and its line-numbered red and blue lines. The newest card
 * of a running turn is open, older ones fold to their row and a click reopens them.
 * A file that looks secret has a row and counts only: its contents never reach here.
 */
import { useMemo } from 'react'
import { ChevronDown, CircleCheck, CircleMinus, CircleX } from 'lucide-react'
import { codeRowTitle } from '@shared/step-code'
import { firstDiffLines } from '../lib/long-text'
import { useRowState } from '../lib/row-memory'
import type { ToolStep } from '../types'
import { Counts } from './ChangesCard'
import { Collapse } from './ui/Collapse'
import { DiffLines } from './ui/DiffLines'
import { Shimmer } from './ui/Shimmer'
import { ShowAllLines } from './ui/ShowAllLines'
import { RunningCircle } from './ui/RunningCircle'
import { activityIcon } from './ui/ChatActivity'
import { ActivityShimmer } from './ui/ActivityShimmer'
import { cx } from './ui/cx'

/** Lines shown before "Show all". */
export const CODE_CARD_LINES = 12

export function CodeCard({ step, open: openByDefault, enter, activityRow, activityPaused }: { step: ToolStep; open: boolean; enter?: boolean; activityRow?: boolean; activityPaused?: boolean | undefined }) {
  const code = step.code!
  const [pinned, setPinned] = useRowState<boolean | null>(`code:${step.id}:open`, null)
  const [all, setAll] = useRowState(`code:${step.id}:all`, false)
  const hunks = code.hunks
  const total = useMemo(() => hunks?.reduce((n, h) => n + h.lines.length, 0) ?? 0, [hunks])
  const open = !!hunks && (pinned ?? openByDefault)
  const capped = total > CODE_CARD_LINES && !all
  const running = step.status === 'running'
  const active = running && !activityPaused
  const title = codeRowTitle(step.kind, code, running)
  const icon = activityRow && (running || step.status === 'ok') ? activityIcon(step) : undefined
  const rowClass = cx('flex min-w-0 items-center', activityRow ? 'activity-step' : 'h-[26px] gap-[7px] text-[13px] leading-[20px]')
  const row = (
    <>
      {icon ? null : running ? (
        <RunningCircle />
      ) : step.status === 'ok' ? (
        <CircleCheck size={13} strokeWidth={1.6} className="shrink-0 text-success" aria-label="Done" />
      ) : step.status === 'failed' ? (
        <CircleX size={13} strokeWidth={1.6} className="shrink-0 text-red" aria-label="Failed" />
      ) : (
        <CircleMinus size={13} strokeWidth={1.6} className="shrink-0 text-fg4" aria-label="Stopped" />
      )}
      <span className={cx('min-w-0 shrink truncate', !activityRow && 'text-fg2')} data-step-title data-find-text>
        {activityRow ? <ActivityShimmer text={title} icon={icon} active={active} /> : running ? <Shimmer text={title} /> : title}
      </span>
      <span data-find-skip>
        <Counts adds={code.adds} dels={code.dels} hideZero className="shrink-0 text-[12px]" />
      </span>
      {code.secret && (
        <span className="shrink-0 text-[12px] text-fg4" data-code-secret>
          Contents hidden
        </span>
      )}
    </>
  )
  return (
    <div className={cx(enter && 'step-enter', 'min-w-0')} data-code-card={code.file} data-open={open} data-step={step.status} data-step-id={step.id}>
      {hunks ? (
        <button
          type="button"
          onClick={() => setPinned(!open)}
          aria-expanded={open}
          className={cx(rowClass, 'group/step -ml-[4px] w-[calc(100%+4px)] rounded-[5px] pl-[4px] text-left')}
        >
          {row}
          <ChevronDown size={12} strokeWidth={1.75} aria-hidden className={cx('ml-auto mr-[4px] shrink-0 text-fg4 opacity-0 transition-[opacity,transform] duration-150 group-hover/step:opacity-100', open && 'rotate-180 opacity-100')} />
        </button>
      ) : (
        <div className={rowClass}>{row}</div>
      )}
      {hunks && (
        <Collapse open={open}>
          <div className="mt-[2px] mb-[6px] overflow-hidden rounded-[8px] border border-line bg-app" data-find-skip data-code-lines>
            <div className="selectable overflow-x-auto py-[4px] font-mono text-[12px] leading-[20px]">
              <DiffLines hunks={capped ? firstDiffLines(hunks, CODE_CARD_LINES) : hunks} numbers="one" />
            </div>
            {capped && <ShowAllLines lines={total} onClick={() => setAll(true)} />}
            {all && code.fullLines !== undefined && (
              <div className="border-t border-line px-[12px] py-[5px] text-[12px] text-fg4" data-code-kept>
                The first {total.toLocaleString()} of {code.fullLines.toLocaleString()} lines are kept here. Review shows the whole change.
              </div>
            )}
          </div>
        </Collapse>
      )}
    </div>
  )
}
