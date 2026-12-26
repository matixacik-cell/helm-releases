/**
 * The sidebar's "Dots" section: each dot with its character and what it is
 * doing in words (Needs you / the working glyph) dot under New chat and the bot list. The title opens the dot the
 * user opened last, the screen button the Dots computer, + the New dot sheet (drawn from here, so it opens over any
 * page).
 */
import { Monitor, Plus } from 'lucide-react'
import { RunningGlyph } from '../../components/RunningGlyph'
import { IconButton } from '../../components/ui/IconButton'
import { cx } from '../../components/ui/cx'
import { useController } from '../../state/controller'
import type { Dot } from './data'
import { DotAvatar } from './parts'
import { NewDotSheet } from './NewDotSheet'
import { openDotsRoute } from './route'
import { openNewDot, useDots, type DotsView } from './store'
import { DOT_NAME } from '@shared/edition'

export function SidebarDots() {
  const s = useDots()
  const ctl = useController()
  const open = (view: DotsView) => openDotsRoute(ctl, view)
  const onPage = ctl.ui.page === 'dots' && !ctl.ui.inbox
  const current = onPage && (s.view.kind === 'chat' || s.view.kind === 'schedule') ? s.view.id : null
  return (
    <section className="group/section mt-[6px]" data-sidebar-dots>
      <div className="flex h-[28px] items-center justify-between pr-[4px] pl-[8px]">
        <button type="button" onClick={() => open({ kind: 'home' })} className={cx('rounded-[4px] text-[13px] hover:text-fg2', onPage ? 'text-fg2' : 'text-fg4')}>
          {DOT_NAME.Dots}
        </button>
        <span className="ml-auto" />
        <IconButton label={`${DOT_NAME.Dots} computer`} size="sm" className="opacity-0 group-hover/section:opacity-100 focus-visible:opacity-100" onClick={() => open({ kind: 'computer' })} data-sidebar-dots-computer>
          <Monitor size={15} strokeWidth={1.5} />
        </IconButton>
        <IconButton label={`New ${DOT_NAME.dot}`} size="sm" className="opacity-0 group-hover/section:opacity-100 focus-visible:opacity-100" onClick={openNewDot}>
          <Plus size={15} strokeWidth={1.5} />
        </IconButton>
      </div>
      <div className="flex flex-col">
        {s.dots.map((d) => (
          <DotRow key={d.id} dot={d} selected={current === d.id} onOpen={() => open({ kind: 'chat', id: d.id, panel: 'activity' })} />
        ))}
      </div>
      {s.creating && <NewDotSheet />}
    </section>
  )
}

function DotRow({ dot, selected, onOpen }: { dot: Dot; selected: boolean; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-current={selected ? 'page' : undefined}
      title={`${dot.name}: ${dot.doing}`}
      data-sidebar-dot={dot.id}
      className={cx(
        'sidebar-hover-row group flex h-[var(--row-h)] w-full shrink-0 items-center gap-[8px] rounded-[6px] pr-[10px] pl-[7px] text-left text-[13.5px]',
        selected ? 'bg-(--dock-selected) text-fg' : 'text-fg3 hover:text-fg2'
      )}
    >
      <DotAvatar dot={dot} size={18} />
      <span className={cx('min-w-0 flex-1 truncate', dot.status === 'waiting' && !selected && 'font-semibold text-fg')}>{dot.name}</span>
      {dot.status === 'waiting' ? (
        <span className="shrink-0 text-[11.5px] font-medium text-amber">Needs you</span>
      ) : dot.status === 'working' ? (
        <RunningGlyph className="shrink-0" />
      ) : null}
    </button>
  )
}
