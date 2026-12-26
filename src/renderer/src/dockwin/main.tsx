/**
 * The floating dock's page (dock.html, window made by src/main/dock-window.ts): the same pill as the
 * in-window dock (components/codex/Dock.tsx), drawn from the app window's DockView.
 * A click goes back to the app window, which does it (and opens any menu beside it).
 */
import { StrictMode, useEffect, useLayoutEffect, useRef, useState, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { Gauge, House, MoreHorizontal, Plus, Settings, type LucideProps } from 'lucide-react'
import type { DockFloatApi, DockItemIcon, DockView } from '@shared/dock-float'
import { NAV_INFO } from '../features/nav'
import { cx } from '../components/ui/cx'
import { changeAtOnce } from '../lib/appearance'
import { DockAvatar } from './DockAvatar'
import '../styles.css'

declare global {
  interface Window {
    helmDockFloat: DockFloatApi
  }
}

const FIXED: Partial<Record<DockItemIcon, ComponentType<LucideProps>>> = { new: Plus, home: House, more: MoreHorizontal, usage: Gauge, settings: Settings }
const iconOf = (icon: DockItemIcon): ComponentType<LucideProps> =>
  FIXED[icon] ?? (NAV_INFO as Record<string, { icon: ComponentType<LucideProps> }>)[icon]?.icon ?? MoreHorizontal

function Root() {
  const api = window.helmDockFloat
  const [view, setView] = useState<DockView | null>(null)
  const pill = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const off = api.onView(setView)
    void api.current().then((v) => setView((cur) => cur ?? v))
    return off
  }, [api])
  // The app's look: theme, layout, colourway and identity drive the same tokens as the app.
  useLayoutEffect(() => {
    if (!view) return
    const now = document.documentElement.dataset
    // Every other change of the view (a selection, a badge) keeps its fades.
    if (now.theme !== view.theme || now.colorway !== (view.colorway || undefined)) return changeAtOnce(wear)
    wear(document.documentElement)
    function wear(root: HTMLElement): void {
      if (!view) return
      root.dataset.theme = view.theme
      if (view.reduceMotion) root.dataset.motion = 'reduce'
      else delete root.dataset.motion
      root.dataset.layout = view.layout
      root.dataset.shell = 'sections'
      if (view.colorway) root.dataset.colorway = view.colorway
      else delete root.dataset.colorway
      if (view.identity) root.dataset.identity = view.identity
      else delete root.dataset.identity
      for (const [k, v] of Object.entries(view.vars ?? {})) root.style.setProperty(k, v)
    }
  }, [view])
  // The window is sized to the pill (main centres it on the app window's left edge).
  useLayoutEffect(() => {
    const el = pill.current
    if (!el) return
    const report = () => api.size(Math.ceil(el.getBoundingClientRect().height))
    report()
    const ro = new ResizeObserver(report)
    ro.observe(el)
    return () => ro.disconnect()
  }, [api, view?.items.length])
  if (!view) return null
  const act = (id: string, el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    api.act({ id, screenY: Math.round(window.screenY + r.top + r.height / 2) })
  }
  return (
    <div className="flex h-full w-full items-start justify-center" data-floating-dock>
      <div ref={pill} className="helm-dock flex flex-col items-center gap-[3px] rounded-[22px] px-[5px] py-[6px]">
        {view.items.map((it, i) => {
          const Icon = iconOf(it.icon)
          return (
            <div key={it.id} className="contents">
              {it.id === 'usage' && <div aria-hidden className="my-[3px] h-px w-[20px] bg-line2" />}
              <button
                type="button"
                aria-label={it.label}
                title={it.label}
                aria-current={it.selected ? 'page' : undefined}
                disabled={it.disabled}
                onClick={(e) => act(it.id, e.currentTarget)}
                className={cx(
                  'sidebar-hover-row grid size-[34px] shrink-0 place-items-center rounded-full disabled:opacity-40',
                  it.primary ? 'dock-primary' : it.selected ? 'text-fg' : it.open ? 'is-open text-fg' : 'text-fg3 enabled:hover:text-fg'
                )}
                data-dock-item={it.id}
                data-index={i}
              >
                <Icon size={17} strokeWidth={it.primary ? 1.9 : 1.5} />
                {it.id === 'home' && view.unread && <span aria-label="Unread answers" className="absolute top-[4px] right-[4px] size-[7px] rounded-full bg-unread" />}
              </button>
            </div>
          )
        })}
        <button
          type="button"
          aria-label={`Profile (${view.avatar.name})`}
          title="Profile"
          onClick={(e) => act('profile', e.currentTarget)}
          className="sidebar-hover-row mt-[2px] grid size-[30px] place-items-center rounded-full"
          data-dock-item="profile"
        >
          <DockAvatar look={view.avatar} size={24} />
        </button>
      </div>
    </div>
  )
}

createRoot(document.getElementById('dock')!).render(
  <StrictMode>
    <Root />
  </StrictMode>
)
