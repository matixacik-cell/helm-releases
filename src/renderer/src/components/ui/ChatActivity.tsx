/** One activity slot for the live step and its summary. */
import { useEffect, useLayoutEffect, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import type { ToolStep } from '../../types'
import { skillOfStep } from '../../lib/skill-names'
import { webCommandTitle } from '@shared/step-titles'
import type { ToolKind } from '@shared/engine'
import { cx } from './cx'
import { ActivityShimmer, type ActivityIconKind } from './ActivityShimmer'
import { holdWorkingLine, type HeldWorkingLine, type WorkingLineTiming } from '../../lib/working-line'

const kindIcons = {
  read: 'read',
  search: 'search',
  edit: 'edit',
  write: 'edit',
  bash: 'terminal',
  computer: 'computer',
  other: 'tool'
} as const satisfies Record<ToolKind, string>

const BROWSER_POINTER = /(?:^|[_-])(?:click|type|press|hover|drag|select|fill)(?:$|[_-])/
const IMAGE_FILE = /\.(?:png|jpe?g|gif|webp|heic|avif|svg)$/i

export function activityIcon(step: Pick<ToolStep, 'kind' | 'tool' | 'title' | 'detail'>): ActivityIconKind {
  if (skillOfStep(step)) return 'tool'
  const tool = step.tool?.toLowerCase() ?? ''
  if (step.kind === 'computer') return 'computer'
  // The built-in browser: pages are the globe, clicks and typing the pointer.
  const browser = /helm-browser|(?:^|_)browser(?:_|$)/.test(tool) ? tool : step.kind === 'bash' && /^\s*helm-browser\b/.test(step.detail ?? '') ? (step.detail ?? '').split(/\s+/)[1] ?? '' : undefined
  if (browser !== undefined) return BROWSER_POINTER.test(browser) || /^(?:click|type|press|hover|drag|select|fill)/.test(browser) ? 'computer' : 'web'
  if (/^(?:web_?search|web_?fetch|fetch|browse)$/.test(tool) || /^helm-web$/.test(tool)) return 'web'
  if (/^(?:making|generating|looking at|made|generated) an? image\b/i.test(step.title) || /(?:^|[_-])(?:image_?gen(?:eration)?|generate[_-]image|view[_-]image)(?:$|[_-])/.test(tool)) return 'image'
  if (step.kind === 'read' && (IMAGE_FILE.test(step.detail ?? '') || IMAGE_FILE.test(step.title))) return 'image'
  if (step.kind === 'bash' && step.detail && /\bhelm-web\b/i.test(step.detail) && webCommandTitle(step.detail)) return 'web'
  if (tool === 'toolsearch' || tool === 'tool_search') return 'search'
  return kindIcons[step.kind]
}

/** What the line says now. A new `key` is a new action: the line swaps. */
export interface ActivityLineState {
  key: string
  text: string
  /** No icon: "Thinking", "Writing Gallery.tsx". */
  icon?: ActivityIconKind | undefined
  /** The work is happening now: the icon and text share a shimmer. */
  active: boolean
  /** "Ran 5 steps ›" / "Worked for 1m 1s ›": a quiet button. */
  fold?: { open: boolean; onToggle: () => void; data?: Record<string, string> } | undefined
}

const FADE_MS = 120

const caption = (line: ActivityLineState) => `${line.icon ?? ''}:${line.text}`
const sameActivity = (a: ActivityLineState, b: ActivityLineState) =>
  a.key === b.key && a.active === b.active

export function useHeldActivityLine(line: ActivityLineState | null, timing?: WorkingLineTiming, scope?: string): ActivityLineState | null {
  const [state, setState] = useState<{ held: HeldWorkingLine<ActivityLineState>; scope: string | undefined } | null>(null)
  const [tick, setTick] = useState(0)
  const held = state?.scope === scope ? state?.held ?? null : null
  const target = timing && line ? holdWorkingLine(held, line, Date.now(), caption, sameActivity, timing) : undefined
  const next = target?.held ?? null
  const wakeAt = target?.wakeAt
  useLayoutEffect(() => {
    if ((state?.held ?? null) !== next || (next && state?.scope !== scope)) setState(next ? { held: next, scope } : null)
    if (wakeAt === undefined) return
    const timer = setTimeout(() => setTick((n) => n + 1), Math.max(0, wakeAt - Date.now()))
    return () => clearTimeout(timer)
  }, [state, next, scope, wakeAt, tick])
  return next?.line ?? line
}

/** Only one line occupies the slot, including during rapid tool and summary updates. */
export function ActivityLine({ line, enter, hold, steady, className }: {
  line: ActivityLineState
  enter?: boolean
  hold?: boolean
  steady?: boolean
  className?: string
}) {
  const live = useHeldActivityLine(line, hold ? {} : undefined) ?? line
  const [layers, setLayers] = useState<{ current: ActivityLineState; outgoing?: ActivityLineState; entering: boolean }>(
    () => ({ current: live, entering: !!enter })
  )
  const key = caption(live)
  if (!steady && caption(layers.current) !== key) setLayers({ current: live, outgoing: layers.current, entering: true })
  useEffect(() => {
    if (!layers.entering) return
    const timer = setTimeout(() => setLayers({ current: layers.current, entering: false }), FADE_MS)
    return () => clearTimeout(timer)
  }, [layers])

  const outgoing = layers.outgoing
  const body = (
    <>
      {outgoing && (
        <span key={caption(outgoing)} className="activity-outgoing" aria-hidden="true">
          <span className="block min-w-0 truncate">
            <ActivityShimmer text={outgoing.text} icon={outgoing.icon} size={15} active={false} />
          </span>
          {outgoing.fold && <ChevronRight size={14} strokeWidth={1.75} className={cx('shrink-0', outgoing.fold.open && 'rotate-90')} />}
        </span>
      )}
      <span className={cx('activity-layer', live.fold && 'sidebar-hover-row')} key={steady ? undefined : key} data-phase={layers.entering ? 'in' : undefined}>
        <span className="block min-w-0 truncate">
          <ActivityShimmer text={live.text} icon={live.icon} size={15} active={live.active} />
        </span>
        {live.fold && <span aria-hidden className="activity-chevron shrink-0"><ChevronRight size={14} strokeWidth={1.75} className={cx(live.fold.open && 'rotate-90')} /></span>}
      </span>
    </>
  )
  const fold = live.fold
  const data = { 'data-activity-line': live.key, 'data-live-step': live.active ? '' : undefined, 'data-doing': live.text }
  if (fold)
    return (
      <button type="button" className={cx('sidebar-hover-group activity-line activity-fold', className)} onClick={fold.onToggle} aria-expanded={fold.open} {...data} {...fold.data}>
        {body}
      </button>
    )
  return (
    <div role="status" className={cx('activity-line', className)} {...data}>
      {body}
    </div>
  )
}

export function stepLine(step: ToolStep, title: string, active: boolean): ActivityLineState {
  return { key: `step:${step.id}`, text: title, icon: activityIcon(step), active }
}

export function labelLine(label: string): ActivityLineState {
  return { key: `label:${label}`, text: label, active: true }
}
