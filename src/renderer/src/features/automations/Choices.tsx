/**
 * The two ways to make an automation, side by side: talk it through with Helm (the
 * fill-in sentence in a new task; Helm proposes it, the user checks and creates) is the
 * first, recommended choice; filling in the form themselves is the second.
 */
import { ArrowRight, ListPlus } from 'lucide-react'
import { HelmLogo } from '../../components/ui/HelmLogo'
import { cx } from '../../components/ui/cx'

export function CreateChoices(props: { onTalk: () => void; onForm: () => void; className?: string }) {
  return (
    <div className={cx('grid grid-cols-1 gap-[12px] min-[640px]:grid-cols-2', props.className)} data-create-choices>
      <button
        type="button"
        onClick={props.onTalk}
        data-choice="talk"
        className="group flex items-start gap-[13px] rounded-[14px] border border-action/40 bg-action/[0.07] px-[16px] py-[15px] text-left"
      >
        <span className="grid h-[38px] w-[38px] shrink-0 place-items-center rounded-[10px] bg-action text-action-ink">
          <HelmLogo size={19} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-[8px] text-[14px] leading-[20px] font-medium text-fg">
            Talk it through with Tinihero
            <span className="rounded-[5px] border border-action/40 px-[5px] text-[11px] leading-[16px] font-normal text-link">Easiest</span>
          </span>
          <span className="mt-[4px] block text-[12.5px] leading-[18px] text-fg3">Say what you want in a sentence. Tinihero asks if anything is unclear and sets it up for you to check.</span>
        </span>
        <ArrowRight size={15} strokeWidth={1.7} className="mt-[3px] shrink-0 text-fg3 group-hover:text-fg" />
      </button>
      <button
        type="button"
        onClick={props.onForm}
        data-choice="form"
        data-new-automation
        className="group flex items-start gap-[13px] rounded-[14px] border border-line2 bg-raised px-[16px] py-[15px] text-left"
      >
        <span className="grid h-[38px] w-[38px] shrink-0 place-items-center rounded-[10px] border border-line2 bg-app text-fg2">
          <ListPlus size={18} strokeWidth={1.5} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[14px] leading-[20px] font-medium text-fg">Fill in the form yourself</span>
          <span className="mt-[4px] block text-[12.5px] leading-[18px] text-fg3">Name, what to do, when, where and which model. Every setting in one sheet.</span>
        </span>
        <ArrowRight size={15} strokeWidth={1.7} className="mt-[3px] shrink-0 text-fg3 group-hover:text-fg" />
      </button>
    </div>
  )
}
