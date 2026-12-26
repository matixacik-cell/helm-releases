/**
 * The frame of a page in Helm's workspace look, with or without a task list. A bar with the
 * page's buttons at the right, then one column with a title, a grey line and the content. Everything
 * is measured against the panel, never the window (workspace-pages.css). Other looks draw their own.
 */
import type { ComponentType, ReactNode } from 'react'
import type { LucideProps } from 'lucide-react'
import { cx } from '../components/ui/cx'
import { workspaceLook } from '../lib/workspace-look'
import { useController } from '../state/controller'

export function useWorkspacePages(): boolean {
  return workspaceLook(useController().state.settings.appearance)
}

/** The top bar: it moves the window, its buttons do not. */
export function PageBar({ children, caption = true }: { children?: ReactNode; /** Room for the Windows window buttons. */ caption?: boolean }) {
  return (
    <header className={cx('ws-page-bar drag', caption && 'caption-pad')} data-page-bar>
      <div className="no-drag ws-page-actions">{children}</div>
    </header>
  )
}

export function PageTitle({ title, text }: { title: ReactNode; text: ReactNode }) {
  return (
    <div className="ws-page-title">
      <h1>{title}</h1>
      <p>{text}</p>
    </div>
  )
}

type Choice<T extends string> = { id: T; label: string }

/** Plain words in a row; the open one is bright. Arrow keys move along. */
export function PageTabs<T extends string>({ label, items, value, onChange }: { label: string; items: readonly Choice<T>[]; value: T; onChange: (id: T) => void }) {
  return (
    <div role="tablist" aria-label={label} className="ws-page-tabs">
      {items.map((t, i) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          aria-selected={t.id === value}
          tabIndex={t.id === value ? 0 : -1}
          onClick={() => onChange(t.id)}
          onKeyDown={(e) => {
            const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
            if (!step) return
            e.preventDefault()
            const next = (i + step + items.length) % items.length
            onChange(items[next]!.id)
            ;(e.currentTarget.parentElement?.children[next] as HTMLElement | undefined)?.focus()
          }}
          data-tab={t.id}
        >
          {t.label}
        </button>
      ))}
    </div>
  )
}

/** The filter pill: two or three choices side by side. */
export function PageFilter<T extends string>({ label, items, value, onChange }: { label: string; items: readonly Choice<T>[]; value: T; onChange: (id: T) => void }) {
  return (
    <div role="group" aria-label={label} className="ws-page-filter">
      {items.map((t) => (
        <button key={t.id} type="button" aria-pressed={t.id === value} onClick={() => onChange(t.id)} data-filter={t.id}>
          {t.label}
        </button>
      ))}
    </div>
  )
}

/** Nothing here yet: an icon on two tilted tiles, one line, one grey line, in the middle of the panel. */
export function PageEmpty({ icon: Icon, title, text, action, ...rest }: { icon: ComponentType<LucideProps>; title: string; text: ReactNode; action?: ReactNode } & Record<`data-${string}`, unknown>) {
  return (
    <div className="ws-page-empty" data-feature-empty {...rest}>
      <span className="ws-page-stack" aria-hidden>
        <i />
        <i />
        <b><Icon size={24} strokeWidth={1.5} /></b>
      </span>
      <h2>{title}</h2>
      <p>{text}</p>
      {action && <div className="ws-page-empty-action">{action}</div>}
    </div>
  )
}
