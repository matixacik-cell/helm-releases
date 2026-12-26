/**
 * The intent chip at the start of the composer (the blue "Sites" chip): the
 * page's own nav icon + its word, in the palette's link color. Removable with
 * its x, or Backspace / Delete while it has focus (Backspace at the very start
 * of the text is handled by the composer).
 */
import { forwardRef } from 'react'
import { MessagesSquare, ScrollText, X, type LucideIcon } from 'lucide-react'
import { NAV_INFO } from '../../features/nav'
import { INTENT_LABEL, type ComposerIntent } from '../../lib/intent'
import { cx } from '../ui/cx'

/** Sites and Automation wear their nav icons; Instructions its Settings icon. */
const ICON_OF: Record<ComposerIntent, LucideIcon | (typeof NAV_INFO)['sites']['icon']> = {
  sites: NAV_INFO.sites.icon,
  automation: NAV_INFO.automations.icon,
  instructions: ScrollText,
  knowledge: MessagesSquare
}

export const IntentChip = forwardRef<HTMLSpanElement, { intent: ComposerIntent; onRemove: () => void; className?: string; size?: 'box' | 'bubble' }>(
  function IntentChip({ intent, onRemove, className, size = 'box' }, ref) {
    const Icon = ICON_OF[intent]
    const label = INTENT_LABEL[intent]
    return (
      <span
        ref={ref}
        data-intent-chip={intent}
        className={cx(
          'group/intent inline-flex h-[22px] shrink-0 items-center gap-[5px] rounded-[6px] bg-link/[0.13] pr-[3px] pl-[6px] align-top text-[13px] leading-[22px] font-medium text-link select-none',
          className
        )}
      >
        <Icon size={13} strokeWidth={1.7} className="shrink-0" />
        {label}
        {size === 'box' ? (
          <button
            type="button"
            aria-label={`Remove ${label}`}
            title={`Remove ${label}`}
            onClick={onRemove}
            onKeyDown={(e) => {
              if (e.key === 'Backspace' || e.key === 'Delete') {
                e.preventDefault()
                onRemove()
              }
            }}
            className="grid h-[16px] w-[16px] place-items-center rounded-[4px] text-link/70 hover:text-link"
          >
            <X size={11} strokeWidth={2} />
          </button>
        ) : (
          <span className="w-[2px]" />
        )}
      </span>
    )
  }
)
