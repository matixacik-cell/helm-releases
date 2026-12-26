/**
 * The integration pages' "Discovery" header in the sections layout: "Discovery", the area's chip and name in Helm's
 * blue, one line of what it is for, and on the right a small cluster of real marks (the tools and covers it holds,
 * never drawn art). Flat tiles: no glow, no gradient.
 */
import { useState, type ReactNode } from 'react'
import { BrandIcon } from './BrandIcon'
import type { BrandMark } from './brandMarkPaths'
import { Underlined } from './Underlined'
import { CONNECTOR_MARKS, MARK_COLORS } from '../../features/connectors/marks'
import { coverOf } from '../../features/sites/thumbs'

export function DiscoveryHero({ icon, area, subtitle, underlined, phrases, art }: {
  icon: ReactNode
  area: string
  subtitle: string
  /** The part of the subtitle the workspace look underlines by hand. */
  underlined?: string
  /** Things to list after the subtitle; all of them where there is room, else the line ends in dots. */
  phrases?: readonly string[]
  art: ReactNode
}) {
  const [before, after] = underlined ? subtitle.split(underlined) : [subtitle]
  return (
    <div className="relative mb-[22px] flex min-h-[112px] items-center justify-between gap-[24px] px-[8px] pt-[10px]" data-discovery-hero>
      <div className="min-w-0">
        <h1 data-discovery-title className="flex flex-wrap items-center gap-x-[10px] font-display text-[26px] leading-[34px] font-semibold tracking-[-0.015em] text-fg">
          Discovery
          <span className="inline-flex items-center gap-[8px] text-accent-b">
            <span aria-hidden className="grid size-[30px] place-items-center rounded-[9px] bg-ink/[0.07] text-accent-b">{icon}</span>
            {area}
          </span>
        </h1>
        {phrases ? (
          <Phrases lead={subtitle} phrases={phrases} />
        ) : (
          <p data-discovery-subtitle className="mt-[6px] text-[17px] leading-[24px] text-fg2">{underlined ? <>{before}<Underlined>{underlined}</Underlined>{after}</> : subtitle}</p>
        )}
      </div>
      <div aria-hidden className="relative hidden h-[96px] w-[220px] shrink-0 min-[1100px]:block" data-discovery-art>
        {art}
      </div>
    </div>
  )
}

/** "With this, that, these": the stroke is under one of them and moves to the one the pointer reaches. */
function Phrases({ lead, phrases }: { lead: string; phrases: readonly string[] }) {
  const [on, setOn] = useState(0)
  return (
    <p data-discovery-subtitle data-discovery-phrases className="mt-[6px] text-[17px] leading-[24px] text-fg2">
      {`${lead} `}
      {phrases.map((phrase, i) => (
        <span key={phrase}>
          {i > 0 && ', '}
          <span data-phrase onMouseEnter={() => setOn(i)}>{i === on ? <Underlined>{phrase}</Underlined> : phrase}</span>
        </span>
      ))}
    </p>
  )
}

/** A floating tile of the cluster, at a spot and a slight tilt. */
export function Tile({ x, y, r = 0, size = 44, children }: { x: number; y: number; r?: number; size?: number; children: ReactNode }) {
  return (
    <span
      className="discovery-tile absolute grid place-items-center rounded-[12px]"
      style={{ left: x, top: y, width: size, height: size, transform: `rotate(${r}deg)` }}
    >
      {children}
    </span>
  )
}

/** Skills: the AIs they work with. */
export function SkillsArt() {
  const marks: [BrandMark, number, number, number][] = [['claude', 10, 34, -6], ['openai', 70, 6, 4], ['gemini', 128, 40, -3], ['github', 176, 8, 6]]
  return (
    <>
      {marks.map(([m, x, y, r]) => (
        <Tile key={m} x={x} y={y} r={r}>
          <span className="row-brand grid place-items-center" data-mark={m}><BrandIcon mark={m} size={22} mono /></span>
        </Tile>
      ))}
    </>
  )
}

/** Connectors: some of the tools Helm connects to, in their colours. */
export function ConnectorsArt() {
  const marks: [keyof typeof CONNECTOR_MARKS, number, number, number][] = [['figma', 8, 30, -5], ['notion', 66, 4, 3], ['stripe', 124, 36, -4], ['supabase', 176, 6, 6]]
  return (
    <>
      {marks.map(([m, x, y, r]) => (
        <Tile key={m} x={x} y={y} r={r}>
          <svg width={22} height={22} viewBox="0 0 24 24" fill={MARK_COLORS[m] ?? 'currentColor'} className="text-fg">
            <path d={CONNECTOR_MARKS[m]} />
          </svg>
        </Tile>
      ))}
    </>
  )
}

/** Sites: two of the starter sites' covers. */
export function SitesArt() {
  const covers = [coverOf('harbor'), coverOf('fieldnote')].filter((c): c is string => !!c)
  return (
    <>
      {covers.map((src, i) => (
        <span key={src} className="discovery-tile absolute overflow-hidden rounded-[10px]" data-cover style={{ left: 30 + i * 74, top: 8 + i * 22, width: 116, height: 72, transform: `rotate(${i ? 4 : -4}deg)` }}>
          <img src={src} alt="" draggable={false} className="h-full w-full object-cover" />
        </span>
      ))}
    </>
  )
}
