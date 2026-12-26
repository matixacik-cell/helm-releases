/**
 * Right-side panel (Browser or Changes). Slides in, resizable by dragging
 * its left edge. Both are honest placeholders until their build steps land.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { FileDiff, FileText, Globe, X } from 'lucide-react'
import { useController, type PanelId } from '../state/controller'
import { IconButton } from './ui/IconButton'
import { cx } from './ui/cx'
import { workspaceLook } from '../lib/workspace-look'
import { BrowserPanel } from './panels/BrowserPanel'
import { ChangesPanel } from './panels/ChangesPanel'
import { ArtifactPanel } from './panels/ArtifactPanel'

export const PANEL_MIN = 320
/** The chat column never gets narrower than this when the panel grows. */
export const CHAT_MIN = 400

const PANELS: Record<PanelId, { title: string; icon: typeof Globe }> = {
  browser: { title: 'Browser', icon: Globe },
  changes: { title: 'Changes', icon: FileDiff },
  artifact: { title: 'Preview', icon: FileText }
}

/** The workspace look shares the page: the panel at least 280, the chat beside it 320. */
export function clampPanelWidth(width: number, available: number, workspace = false): number {
  return Math.round(Math.max(workspace ? 280 : PANEL_MIN, Math.min(width, available - (workspace ? 320 : CHAT_MIN))))
}

export function SidePanel({ available, browser }: { available: number; browser?: ReactNode }) {
  const { ui, setUi, state } = useController()
  const workspace = workspaceLook(state.settings.appearance)
  const [shown, setShown] = useState<PanelId | null>(ui.panel)
  const [dragging, setDragging] = useState(false)
  const start = useRef({ x: 0, w: 0 })

  // Keep the last panel's content while it slides closed.
  useEffect(() => {
    if (ui.panel) setShown(ui.panel)
  }, [ui.panel])

  const width = clampPanelWidth(ui.panelWidth, available, workspace)
  const displayed = ui.panel ?? shown
  const p = displayed ? PANELS[displayed] : null

  return (
    <div
      className={cx('relative h-full shrink-0 overflow-hidden', !dragging && 'desktop-panel-width')}
      style={{ width: ui.panel ? width : 0 }}
      onTransitionEnd={(event) => {
        if (!ui.panel && event.target === event.currentTarget && event.propertyName === 'width') setShown(null)
      }}
      inert={!ui.panel}
      aria-hidden={!ui.panel}
    >
      {p && (
        <aside key={displayed} className="absolute inset-y-0 left-0 flex flex-col border-l border-line2 bg-app" style={{ width }} aria-label={p.title}>
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize panel"
            className="group absolute inset-y-0 -left-[3px] z-10 w-[7px] cursor-col-resize"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId)
              start.current = { x: e.clientX, w: width }
              setDragging(true)
            }}
            onPointerMove={(e) => {
              if (!dragging) return
              setUi({ panelWidth: clampPanelWidth(start.current.w + (start.current.x - e.clientX), available, workspace) })
            }}
            onPointerUp={() => setDragging(false)}
          >
            <div className={cx('mx-auto h-full w-[2px] transition-colors duration-150', dragging ? 'bg-fg3' : 'group-hover:bg-line3')} />
          </div>
          <header className="drag caption-pad flex h-[40px] shrink-0 items-center justify-between border-b border-line pr-[8px] pl-[14px]">
            <span className="flex min-w-0 items-center gap-[8px] text-[13.5px] text-fg">
              <p.icon size={15} strokeWidth={1.5} className="shrink-0 text-fg2" />
              <span className="truncate">{displayed === 'artifact' ? ui.artifact?.name.split(/[/\\]/).pop() : p.title}</span>
            </span>
            <IconButton label={`Close ${p.title.toLowerCase()}`} size="sm" onClick={() => setUi({ panel: null })}>
              <X size={15} strokeWidth={1.5} />
            </IconButton>
          </header>
          {displayed === 'browser' ? (
            <BrowserPanel>{browser}</BrowserPanel>
          ) : displayed === 'artifact' ? (
            ui.artifact && <ArtifactPanel key={JSON.stringify(ui.artifact)} file={ui.artifact} />
          ) : (
            <ChangesPanel />
          )}
        </aside>
      )}
    </div>
  )
}
