/**
 * The brain read a skill: its own row "Skill(taste)". A small still blue
 * dot (it marks a skill, it is not a status light and never moves)
 * and "Used the taste skill" ("Reading the taste skill" while it reads). Never rolled up.
 */
import type { ToolStep } from '../types'
import { skillRowTitle } from '../lib/skill-names'
import { Shimmer } from './ui/Shimmer'
import { cx } from './ui/cx'

export function SkillDot() {
  return (
    <svg width={13} height={13} viewBox="0 0 13 13" className="shrink-0 text-action" aria-hidden data-skill-dot>
      <circle cx="6.5" cy="6.5" r="3.5" fill="currentColor" />
    </svg>
  )
}

export function SkillRow({ step, name, enter }: { step: ToolStep; name: string; enter?: boolean }) {
  const running = step.status === 'running'
  const title = skillRowTitle(name, running)
  return (
    <div className={cx(enter && 'step-enter', 'flex h-[26px] min-w-0 items-center gap-[7px] text-[13px] leading-[20px]')} title={step.detail} data-skill-row={name} data-step={step.status} data-step-id={step.id}>
      <SkillDot />
      <span className={cx('min-w-0 truncate', step.status === 'failed' ? 'text-err' : 'text-fg2')} data-step-title data-find-text>
        {running ? <Shimmer text={title} /> : title}
      </span>
    </div>
  )
}
