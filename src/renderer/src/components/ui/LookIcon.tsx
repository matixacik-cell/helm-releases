/**
 * One icon in two looks: the workspace look draws the open Remix set (the design's icons), every
 * other look keeps Helm's lucide one. For the few icons outside a component that already knows the look.
 */
import type { ReactNode } from 'react'
import { RiAppleFill } from '@remixicon/react'
import { useController } from '../../state/controller'
import { workspaceLook } from '../../lib/workspace-look'
import { isMac } from '../../lib/platform'

export function LookIcon({ workspace, other }: { workspace: ReactNode; other: ReactNode }) {
  return <>{workspaceLook(useController().state.settings.appearance) ? workspace : other}</>
}

/** The workspace look's microphone: a capsule over a wide cup, drawn for Helm in the design's line style. */
export function MicGlyph({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden>
      <rect x={8.5} y={3.5} width={7} height={12} rx={3.5} />
      <path d="M4.5 14a7.5 6.5 0 0 0 15 0" />
    </svg>
  )
}

/**
 * The workspace look's panel buttons: a window outline with the panel's place as a soft band inside
 * (bottom = the terminal, right = the side panel, left = the sidebar; none = that panel is closed).
 */
export function PanelGlyph({ side, size = 16 }: { side: 'bottom' | 'right' | 'left' | 'none'; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <rect x={3} y={4.25} width={18} height={14} rx={2} stroke="currentColor" strokeWidth={2} />
      {side === 'bottom' && <rect x={6.5} y={12.75} width={11} height={3} fill="currentColor" opacity={0.45} />}
      {side === 'right' && <rect x={14.5} y={6.25} width={4} height={10} fill="currentColor" opacity={0.45} />}
      {side === 'left' && <rect x={5.5} y={6.25} width={4} height={10} fill="currentColor" opacity={0.45} />}
    </svg>
  )
}

/** The workspace look's Goal: two open rings and an arrow into the middle, drawn for Helm in the same line style. */
export function GoalGlyph({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M11.5 4a8.5 8.5 0 1 0 8.5 8.5" />
      <path d="M11.5 8.5a4 4 0 1 0 4 4" />
      <path d="M11.5 12.5l5-5m0 0V5.2L19 3v2.5h2.5L19 7.5z" />
    </svg>
  )
}

/** The folder picker's two places, drawn for Helm as hairlines on a faint fill: an open laptop and a cloud. */
export function LaptopGlyph({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="var(--color-tile)" stroke="currentColor" strokeWidth={0.6} aria-hidden>
      <rect x={3.3} y={2.8} width={17.4} height={12.6} rx={0.9} strokeOpacity={0.6} />
      <path d="M1.8 15.3h20.4v.5a.9.9 0 0 1-.9.9H2.7a.9.9 0 0 1-.9-.9z" strokeOpacity={0.75} />
      <path d="M10.5 3.4h3" strokeWidth={0.8} />
      {isMac() && <g stroke="none"><RiAppleFill x={8.75} y={5.4} size={6.5} /></g>}
    </svg>
  )
}

export function CloudGlyph({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="var(--color-tile)" stroke="currentColor" strokeWidth={0.6} strokeLinejoin="round" aria-hidden>
      <path d="M5.4 16.7a3.3 3.3 0 0 1 0-6.6h1.3a4.95 4.95 0 1 1 9.8 0h2a3.3 3.3 0 0 1 0 6.6z" strokeOpacity={0.95} />
    </svg>
  )
}
