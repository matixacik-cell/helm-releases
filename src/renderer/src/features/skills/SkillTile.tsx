/**
 * An extension's tile, the same everywhere (Skills and Connectors rows, the sheets, the / menu): a company's
 * crisp mark or its logo, GitHub's logo for a person, Helm's mark for Helm's own, else the colored icon.
 */
import { HueTile } from '../../components/ui/HueTile'
import { HelmLogo } from '../../components/ui/HelmLogo'
import { BRAND_PATHS, type BrandMark } from '../../components/ui/brandMarkPaths'
import { cx } from '../../components/ui/cx'
import { useAvatar } from './market-api'
import type { SkillLook } from './icons'

const box = (size: number, radius?: number) => ({ width: size, height: size, borderRadius: radius ?? Math.round(size * 0.26) })

/** A neutral tile that reads in light and dark (the mark in the text color). */
function Neutral({ size, radius, dim, children, data }: { size: number; radius?: number; dim?: boolean; children: React.ReactNode; data: string }) {
  return (
    <span className={cx('grid shrink-0 place-items-center border border-line2 bg-raised text-fg transition-opacity duration-150', dim && 'opacity-50')} style={box(size, radius)} data-logo-tile={data}>
      {children}
    </span>
  )
}

export function MarkTile({ mark, size = 34, radius, dim }: { mark: BrandMark; size?: number; radius?: number; dim?: boolean }) {
  const px = Math.round(size * 0.48)
  return (
    <Neutral size={size} radius={radius} dim={dim} data={mark}>
      <svg width={px} height={px} viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd" aria-hidden>
        {BRAND_PATHS[mark].map((d) => (
          <path key={d.slice(0, 16)} d={d} />
        ))}
      </svg>
    </Neutral>
  )
}

/** A company's own logo (its GitHub avatar, fetched by main). Until it arrives: its first letter. */
export function AvatarTile({ owner, size = 34, radius, dim }: { owner: string; size?: number; radius?: number; dim?: boolean }) {
  const url = useAvatar(owner)
  if (!url)
    return (
      <Neutral size={size} radius={radius} dim={dim} data={`avatar:${owner}`}>
        <span className="font-medium text-fg2" style={{ fontSize: Math.round(size * 0.4) }}>
          {owner.slice(0, 1).toUpperCase()}
        </span>
      </Neutral>
    )
  return <img src={url} alt="" draggable={false} className={cx('shrink-0 border border-line2 object-cover transition-opacity duration-150', dim && 'opacity-50')} style={box(size, radius)} data-logo-tile={`avatar:${owner}`} />
}

export function SkillTile({ look, size = 34, radius, dim }: { look: SkillLook; size?: number; radius?: number; dim?: boolean }) {
  const t = look.tile
  if (t.kind === 'mark') return <MarkTile mark={t.mark} size={size} radius={radius} dim={dim} />
  if (t.kind === 'avatar') return <AvatarTile owner={t.owner} size={size} radius={radius} dim={dim} />
  if (t.kind === 'helm')
    return (
      <Neutral size={size} radius={radius} dim={dim} data="helm">
        <HelmLogo size={Math.round(size * 0.52)} />
      </Neutral>
    )
  return <HueTile icon={look.icon} hue={look.hue} size={size} radius={radius} dim={dim} />
}
