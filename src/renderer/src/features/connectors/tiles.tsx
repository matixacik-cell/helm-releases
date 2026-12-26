/**
 * A connector's tile: its real logo where Helm has
 * one (a brand mark in the brand's own color, or the company's logo fetched by main), the GitHub
 * mark for a person's server, else a fitting icon in its own hue on a soft `--color-tile-*` tile.
 */
import { useEffect, useState, type CSSProperties } from 'react'
import { Plug } from 'lucide-react'
import type { MarketEntry } from '@shared/mcp-market'
import { cx } from '../../components/ui/cx'
import type { Icon } from '../../lib/distinct-icons'
import { connectorsApi } from './api'
import { CONNECTOR_MARKS, MARK_COLORS } from './marks'

export const TILE_HUES = ['blue', 'sky', 'periwinkle', 'denim', 'slate', 'amber', 'orange', 'rose'] as const
export type TileHue = (typeof TILE_HUES)[number]

/** Literal class names (Tailwind finds them here): the hue, and the soft tile under it. */
const HUE_CLASS: Record<TileHue, string> = {
  blue: 'bg-tile-blue/[0.14] text-tile-blue',
  sky: 'bg-tile-sky/[0.14] text-tile-sky',
  periwinkle: 'bg-tile-periwinkle/[0.14] text-tile-periwinkle',
  denim: 'bg-tile-denim/[0.14] text-tile-denim',
  slate: 'bg-tile-slate/[0.14] text-tile-slate',
  amber: 'bg-tile-amber/[0.14] text-tile-amber',
  orange: 'bg-tile-orange/[0.14] text-tile-orange',
  rose: 'bg-tile-rose/[0.14] text-tile-rose'
}

/** The same name always gets the same hue. */
export function hueFor(key: string): TileHue {
  let h = 0
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return TILE_HUES[h % TILE_HUES.length]!
}

export const hasMark = (brand: string | null | undefined): brand is keyof typeof CONNECTOR_MARKS => !!brand && brand in CONNECTOR_MARKS

/** Registry logos, asked of main once per entry. */
const logos = new Map<string, string | null>()
const asking = new Map<string, Promise<string | null>>()

export function useEntryLogo(entry: Pick<MarketEntry, 'id' | 'icon'> | null | undefined): string | null {
  const id = entry?.icon ? entry.id : null
  const [logo, setLogo] = useState<string | null>(() => (id ? (logos.get(id) ?? null) : null))
  useEffect(() => {
    if (!id) return setLogo(null)
    if (logos.has(id)) return setLogo(logos.get(id) ?? null)
    let alive = true
    let job = asking.get(id)
    if (!job) {
      job = (connectorsApi()?.icon(id) ?? Promise.resolve(null)).catch(() => null).then((v) => {
        logos.set(id, v)
        asking.delete(id)
        return v
      })
      asking.set(id, job)
    }
    void job.then((v) => alive && setLogo(v))
    return () => {
      alive = false
    }
  }, [id])
  return logo
}

export function Tile(props: { size: number; brand?: string | null; logo?: string | null; /** A GitHub picture: it fills the tile, like an app icon. */ fill?: boolean; icon?: Icon; hueKey: string; dim?: boolean; radius?: number; className?: string }) {
  const box = props.size >= 52 ? 'rounded-[14px]' : props.size >= 40 ? 'rounded-[11px]' : 'rounded-[9px]'
  const inner = Math.round(props.size * 0.5)
  const base = cx('grid shrink-0 place-items-center transition-opacity duration-150', box, props.dim && 'opacity-50', props.className)
  const dims: CSSProperties = { width: props.size, height: props.size, ...(props.radius ? { borderRadius: props.radius } : {}) }
  if (hasMark(props.brand)) {
    const color = MARK_COLORS[props.brand]
    return (
      <span className={cx(base, 'border border-line2 bg-app', !color && 'text-fg')} style={color ? { ...dims, color } : dims} data-tile="brand" data-logo-tile="brand">
        <svg width={inner} height={inner} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
          <path d={CONNECTOR_MARKS[props.brand]} />
        </svg>
      </span>
    )
  }
  if (props.logo) {
    return (
      <span className={cx(base, 'overflow-hidden border border-line2 bg-app')} style={dims} data-tile="logo" data-logo-tile="logo">
        {props.fill ? (
          <img src={props.logo} alt="" draggable={false} className="h-full w-full object-cover" />
        ) : (
          <img src={props.logo} alt="" draggable={false} className="object-contain" style={{ width: Math.round(props.size * 0.62), height: Math.round(props.size * 0.62) }} />
        )}
      </span>
    )
  }
  const I = props.icon ?? Plug
  return (
    <span className={cx(base, HUE_CLASS[hueFor(props.hueKey)])} style={dims} data-tile="hue" data-logo-tile="hue">
      <I size={inner} strokeWidth={1.7} />
    </span>
  )
}
