/**
 * Windows' own caption buttons (minimise, maximise, close: the window controls overlay) sit over the
 * top-right corner. The overlay is transparent, so whatever Helm draws there shows through: the
 * window's edge and the inset content card's rounded corner in the Codex layout, the top bar in
 * Classic, and Mica in the Liquid Glass colourway. Only the symbols take the theme's colour.
 */
import type { HelmSettings } from '@shared/settings'

export const TITLE_BAR_TRANSPARENT = '#00000000'

/** The caption buttons span the window's top edge through the header: 6 px inset + the 46 px top bar in the Codex layout, the 40 px top bar + its 3 px frame in Classic. */
export function titleBarHeight(layout: HelmSettings['appearance']['layout']): number {
  return layout === 'codex' ? 52 : 43
}

/** #rrggbb or #rrggbbaa only (what Electron's overlay takes), else null. */
export function titleBarColor(value: unknown): string | null {
  const s = String(value ?? '')
  return /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(s) ? s : null
}
