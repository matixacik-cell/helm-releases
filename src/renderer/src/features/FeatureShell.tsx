/**
 * The frame every full main-area page uses (Knowledge / Extensions
 * pages): a drag strip, a big title with a muted second line, optional
 * actions on the right, an optional filters row, then the content. Plus the
 * dashed empty state with one primary button. Feature pages may use these or
 * draw their own; the look is the same either way.
 */
import type { ComponentType, ReactNode } from 'react'
import type { LucideProps } from 'lucide-react'
import { cx } from '../components/ui/cx'
import { PageBar, PageEmpty, PageTitle, useWorkspacePages } from './PageFrame'

export function FeatureShell(props: {
  title: ReactNode
  subtitle?: ReactNode
  /** Buttons on the right of the title. */
  actions?: ReactNode
  /** Search box, segmented filter... under the title. */
  filters?: ReactNode
  children: ReactNode
  /** Wider column for grids. */
  wide?: boolean
}) {
  if (useWorkspacePages()) {
    return (
      <div className="flex h-full min-w-0 flex-1 flex-col">
        <PageBar>{props.actions}</PageBar>
        <div data-nav-scroll="main" className="scroll-quiet min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
          <div data-area-column className="settings-page mx-auto w-full">
            <PageTitle title={props.title} text={props.subtitle} />
            {props.filters && <div className="ws-page-tools">{props.filters}</div>}
            {props.children}
          </div>
        </div>
      </div>
    )
  }
  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <header className="drag h-[40px] shrink-0" />
      <div data-nav-scroll="main" className="scroll-quiet min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
        <div data-area-column className={cx('settings-page mx-auto w-full px-[40px] pt-[22px] pb-[72px]', props.wide ? 'max-w-[1080px]' : 'max-w-[900px]')}>
          <div className="flex items-start justify-between gap-[20px]">
            <div className="min-w-0">
              <h1 className="font-display text-[26px] leading-[34px] font-medium tracking-[-0.018em] text-fg">{props.title}</h1>
              {props.subtitle && <p className="mt-[4px] max-w-[640px] text-[13.5px] leading-[20px] text-fg3">{props.subtitle}</p>}
            </div>
            {props.actions && <div className="no-drag flex shrink-0 items-center gap-[8px] pt-[2px]">{props.actions}</div>}
          </div>
          {props.filters && <div className="mt-[22px] flex flex-wrap items-center gap-[10px]">{props.filters}</div>}
          <div className="mt-[22px]">{props.children}</div>
        </div>
      </div>
    </div>
  )
}

/** The empty state: a dashed rounded box, an icon tile, two lines, one primary button. */
export function FeatureEmpty(props: { icon: ComponentType<LucideProps>; title: string; text: ReactNode; action?: ReactNode }) {
  const workspace = useWorkspacePages()
  if (workspace) return <PageEmpty {...props} />
  const Icon = props.icon
  return (
    <div className="flex flex-col items-center rounded-[14px] border border-dashed border-line3 px-[24px] py-[56px] text-center" data-feature-empty>
      <span data-feature-empty-icon className="grid h-[44px] w-[44px] place-items-center rounded-[11px] border border-line2 bg-raised text-fg2">
        <Icon size={20} strokeWidth={1.5} />
      </span>
      <h2 className="mt-[16px] text-[15px] leading-[22px] font-medium text-fg">{props.title}</h2>
      <p className="mt-[4px] max-w-[420px] text-[13px] leading-[20px] text-fg3">{props.text}</p>
      {props.action && <div className="mt-[18px]">{props.action}</div>}
    </div>
  )
}
