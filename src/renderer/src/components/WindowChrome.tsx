/**
 * The controls right of the macOS traffic lights (which sit at 16,16):
 * sidebar toggle, back, forward. Fixed in place so they stay put whether
 * the sidebar is open or closed. Windows has no traffic lights (its caption
 * buttons are at the top right), so there the cluster starts at the left edge.
 */
import { ArrowLeft, ArrowRight, ChevronLeft, ChevronRight, PanelLeft } from 'lucide-react'
import { RiArrowLeftLine, RiArrowRightLine } from '@remixicon/react'
import { PanelGlyph } from './ui/LookIcon'
import { useAppNavigation } from '../lib/app-navigation'
import { useController } from '../state/controller'
import { IconButton } from './ui/IconButton'
import { isWin } from '../lib/platform'
import { workspaceLook } from '../lib/workspace-look'

/** Where the cluster ends; the top bar pads past this when the sidebar is closed. */
export const chromeRightEdge = (): number => (isWin() ? 99 : 176)

/** The Codex layout's sidebar width (right of the 52-wide icon rail): back / forward sit at its right end. */
export { CODEX_SIDEBAR_W } from './codex/widths'
import { useCodexWidths } from './codex/widths'

export function WindowChrome({ sidebarAvailable = true }: { sidebarAvailable?: boolean }) {
  const { ui, setUi, state } = useController()
  const nav = useAppNavigation()
  const widths = useCodexWidths()
  if (workspaceLook(state.settings.appearance)) {
    // Helm's workspace: sidebar toggle, back and forward together right of the traffic lights.
    return (
      <div className="workspace-chrome fixed top-[10px] z-50 flex items-center gap-[3px]" style={{ left: isWin() ? 10 : 88 }} data-workspace-chrome>
        {sidebarAvailable && <IconButton navigation label={ui.sidebarOpen ? 'Hide sidebar' : 'Show sidebar'} onClick={() => setUi((u) => ({ sidebarOpen: !u.sidebarOpen }))}>
          <PanelGlyph side={ui.sidebarOpen ? 'left' : 'none'} />
        </IconButton>}
        <IconButton navigation label="Back" disabled={!nav.canBack} onClick={() => nav.move(-1)}>
          <RiArrowLeftLine size={16} />
        </IconButton>
        <IconButton navigation label="Forward" disabled={!nav.canForward} onClick={() => nav.move(1)}>
          <RiArrowRightLine size={16} />
        </IconButton>
      </div>
    )
  }
  if (state.settings.appearance.layout === 'codex') {
    // Codex: the sidebar toggle right of the traffic lights; back / forward at the sidebar's right end (left of it when closed).
    const arrows = (
      <>
        <IconButton navigation label="Back" disabled={!nav.canBack} onClick={() => nav.move(-1)}>
          <ChevronLeft size={19} strokeWidth={1.6} />
        </IconButton>
        <IconButton navigation label="Forward" disabled={!nav.canForward} onClick={() => nav.move(1)}>
          <ChevronRight size={19} strokeWidth={1.6} />
        </IconButton>
      </>
    )
    return (
      <>
        <div className="fixed top-[9px] z-50 flex items-center gap-[8px]" style={{ left: isWin() ? 12 : 90 }}>
          {sidebarAvailable && <IconButton navigation label={ui.sidebarOpen ? 'Hide sidebar' : 'Show sidebar'} onClick={() => setUi((u) => ({ sidebarOpen: !u.sidebarOpen }))}>
            <PanelLeft size={18} strokeWidth={1.5} />
          </IconButton>}
          {(!sidebarAvailable || !ui.sidebarOpen) && arrows}
        </div>
        {sidebarAvailable && ui.sidebarOpen && (
          <div className="fixed top-[9px] z-50 flex items-center gap-[8px]" style={{ left: widths.rail + widths.sidebar - 8 - 28 - 8 - 28 }}>
            {arrows}
          </div>
        )}
      </>
    )
  }
  return (
    <div className="fixed top-[11px] z-50 flex items-center gap-[2px]" style={{ left: isWin() ? 12 : 89 }}>
      <IconButton
        navigation
        label={ui.sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
        onClick={() => setUi((u) => ({ sidebarOpen: !u.sidebarOpen }))}
      >
        <PanelLeft size={17} strokeWidth={1.5} />
      </IconButton>
      <IconButton navigation label="Back" disabled={!nav.canBack} onClick={() => nav.move(-1)}>
        <ArrowLeft size={17} strokeWidth={1.5} />
      </IconButton>
      <IconButton navigation label="Forward" disabled={!nav.canForward} onClick={() => nav.move(1)}>
        <ArrowRight size={17} strokeWidth={1.5} />
      </IconButton>
    </div>
  )
}
