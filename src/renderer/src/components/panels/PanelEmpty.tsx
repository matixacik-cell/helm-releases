/** Calm, intentional empty state for a side panel. */
import type { LucideIcon } from 'lucide-react'

export function PanelEmpty({ icon: Icon, heading, body }: { icon: LucideIcon; heading: string; body: string }) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center px-[32px] pb-[46px]">
      <div className="flex max-w-[300px] flex-col items-center text-center">
        <div className="flex h-[44px] w-[44px] items-center justify-center rounded-[10px] border border-line bg-raised text-fg3">
          <Icon size={20} strokeWidth={1.5} />
        </div>
        <h2 className="mt-[14px] text-[14px] font-semibold text-fg">{heading}</h2>
        <p className="mt-[6px] text-[13px] leading-[1.55] text-fg3">{body}</p>
      </div>
    </div>
  )
}
