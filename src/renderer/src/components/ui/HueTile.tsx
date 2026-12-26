/**
 * A colored icon tile: the icon in one of 8 hues on a soft tile of the same hue (theme tokens
 * `--color-tile-<hue>` / `--color-tile-<hue>-bg`, light and dark in theme.css). Skills use it (one hue per
 * skill name, features/skills/icons.ts), and MCP servers without a logo. No purple.
 */
import type { CSSProperties } from 'react'
import type { Icon } from '../../lib/distinct-icons'
import { cx } from './cx'

export const HUES = ['blue', 'sky', 'periwinkle', 'denim', 'slate', 'amber', 'orange', 'rose'] as const
export type Hue = (typeof HUES)[number]

/** Full class names (Tailwind only sees whole words). */
export const HUE_CLASS: Record<Hue, { fg: string; bg: string }> = {
  blue: { fg: 'text-tile-blue', bg: 'bg-tile-blue-bg' },
  sky: { fg: 'text-tile-sky', bg: 'bg-tile-sky-bg' },
  periwinkle: { fg: 'text-tile-periwinkle', bg: 'bg-tile-periwinkle-bg' },
  denim: { fg: 'text-tile-denim', bg: 'bg-tile-denim-bg' },
  slate: { fg: 'text-tile-slate', bg: 'bg-tile-slate-bg' },
  amber: { fg: 'text-tile-amber', bg: 'bg-tile-amber-bg' },
  orange: { fg: 'text-tile-orange', bg: 'bg-tile-orange-bg' },
  rose: { fg: 'text-tile-rose', bg: 'bg-tile-rose-bg' }
}

/** A stable hue for any name (the same name always gets the same one). */
export function hueOf(name: string): Hue {
  let h = 0
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return HUES[h % HUES.length]!
}

export function HueTile({ icon: I, hue, size = 34, radius, dim, className }: { icon?: Icon; hue: Hue; size?: number; radius?: number; dim?: boolean; className?: string }) {
  const style: CSSProperties = { width: size, height: size, borderRadius: radius ?? Math.round(size * 0.27) }
  return (
    <span className={cx('grid shrink-0 place-items-center transition-opacity duration-150', HUE_CLASS[hue].bg, HUE_CLASS[hue].fg, dim && 'opacity-50', className)} style={style} data-hue={hue}>
      {I && <I size={Math.round(size * 0.48)} strokeWidth={1.7} />}
    </span>
  )
}
