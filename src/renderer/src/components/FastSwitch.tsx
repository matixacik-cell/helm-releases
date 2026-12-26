/**
 * ChatGPT's Fast switch, next to the model button. Shown only when the chat's ChatGPT model
 * offers a Fast speed (Codex model/list `serviceTiers`). On = every turn of this chat asks Codex
 * for that speed; the tooltip says what it costs in OpenAI's own terms.
 */
import { Zap } from 'lucide-react'
import { fastTooltip, type FastTier } from '@shared/subscriptions'
import { Tooltip } from './ui/Tooltip'
import { cx } from './ui/cx'

export function FastSwitch({ tier, on, onToggle }: { tier: FastTier; on: boolean; onToggle: () => void }) {
  return (
    <Tooltip label={fastTooltip(tier, on)} side="top">
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label="Fast"
        data-fast-switch={on ? 'on' : 'off'}
        onClick={onToggle}
        className={cx(
          'sidebar-hover-row flex h-[28px] shrink-0 items-center gap-[5px] rounded-[6px] px-[7px] text-[13.5px]',
          on ? 'bg-ink/[0.07] text-fg' : 'text-fg3 hover:text-fg2'
        )}
      >
        <Zap size={14} strokeWidth={1.6} className={cx('shrink-0', on && 'fill-current')} />
        <span className="@max-[430px]:hidden">Fast</span>
      </button>
    </Tooltip>
  )
}
