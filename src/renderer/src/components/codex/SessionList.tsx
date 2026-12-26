import { useState, type ReactNode, type RefObject } from 'react'
import { RiAppleFill, RiCloudy2Line, RiMacbookLine } from '@remixicon/react'
import { Tooltip } from '../ui/Tooltip'

/** What the cloud tab shows until cloud sessions exist (the sidebar's and the folder picker's). */
export function CloudSoon({ className }: { className?: string }) {
  return (
    <div role="status" className={className}>
      <div className="font-medium text-fg">Cloud sessions</div>
      <div className="text-fg3">Coming soon.</div>
    </div>
  )
}

/** These tabs only change the sidebar. Keep the local list mounted so it remembers its scroll position. */
export function SessionList({ workspace, scrollRef, children }: {
  workspace: boolean
  scrollRef: RefObject<HTMLDivElement | null>
  children: ReactNode
}) {
  const [cloud, setCloud] = useState(false)
  const tile = (on: boolean, label: string, onClick: () => void, icon: ReactNode) => (
    <Tooltip label={label} side="bottom">
      <button type="button" role="tab" aria-selected={on} aria-label={label} onClick={onClick} className="workspace-where-tile no-drag">{icon}</button>
    </Tooltip>
  )
  return (
    <>
      {workspace && (
        <div role="tablist" aria-label="Where the work runs" className="workspace-where" data-where-strip>
          {tile(!cloud, 'This Mac', () => setCloud(false), <span className="relative grid place-items-center"><RiMacbookLine size={18} className="opacity-[0.32]" /><RiAppleFill size={4.5} className="absolute left-[6.75px] top-[5.5px]" /></span>)}
          {tile(cloud, 'Cloud sessions', () => setCloud(true), <RiCloudy2Line size={16} />)}
        </div>
      )}
      {workspace && cloud && <CloudSoon className="px-[16px] pt-[24px] text-[13px] leading-[20px]" />}
      <div hidden={workspace && cloud} ref={scrollRef} className="scroll-quiet min-h-0 flex-1 overflow-y-auto pb-[10px]" data-sidebar-scroll>
        {children}
      </div>
    </>
  )
}
