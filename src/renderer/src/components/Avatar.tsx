/**
 * The user's avatar: their uploaded photo, else the character they picked
 * (Settings > Profile), the same one friends see.
 */
import type { AvatarColor } from '@shared/settings'
import { useController } from '../state/controller'
import { avatarLook } from '@shared/avatar'
import { useTogether } from '../features/together/api'
import { Blob } from './dots/Blob'
import { cx } from './ui/cx'

/** Tile + letter colors per accent (the same in light and dark). */
export const AVATAR_SWATCH: Record<Exclude<AvatarColor, 'gray'>, { bg: string; fg: string; label: string }> = {
  cobalt: { bg: '#3d537a', fg: '#eef1f7', label: 'Cobalt' },
  blue: { bg: '#3f6fb0', fg: '#eef3fb', label: 'Blue' },
  violet: { bg: '#6c58b0', fg: '#f2effb', label: 'Violet' },
  rose: { bg: '#b0506a', fg: '#fbeff2', label: 'Rose' },
  amber: { bg: '#b07a2e', fg: '#fbf4ea', label: 'Amber' },
  ice: { bg: '#2f4f85', fg: '#ecf0f7', label: 'Ice' }
}

/** "Morgan" -> "M", "Jane Doe" -> "JD" (two letters only from two words), else a neutral "H". */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return 'H'
  const first = [...words[0]!][0] ?? ''
  const second = words.length > 1 ? ([...words[words.length - 1]!][0] ?? '') : ''
  return (first + second).toUpperCase() || 'H'
}

export function Avatar({ size, radius, className, fontSize }: { size: number; radius: number; className?: string; fontSize?: number }) {
  const { state } = useController()
  const p = state.settings.profile
  const { meId } = useTogether()
  // The user's bot, unless the user uploaded a photo.
  if (!p.photo) return <Blob color={avatarLook({ id: meId || 'me', color: p.avatarColor, shape: p.avatarShape }).color} shape={p.avatarBody} size={size} seed={meId || 'me'} className={className} />
  return <AvatarTile name={p.name} accent={p.accent} photo={p.photo} size={size} radius={radius} {...(className ? { className } : {})} {...(fontSize ? { fontSize } : {})} />
}

function AvatarTile(props: { name: string; accent: AvatarColor; photo: string; size: number; radius: number; className?: string; fontSize?: number }) {
  const { size, radius } = props
  const box = { width: size, height: size, borderRadius: radius }
  if (props.photo) {
    return <img src={props.photo} alt="" draggable={false} className={cx('shrink-0 border border-ink/[0.08] object-cover', props.className)} style={box} data-avatar="photo" />
  }
  const swatch = props.accent === 'gray' ? null : AVATAR_SWATCH[props.accent]
  return (
    <span
      aria-hidden
      data-avatar={props.accent}
      className={cx(
        'grid shrink-0 place-items-center border border-ink/[0.08] font-semibold select-none',
        !swatch && 'bg-avatar text-avatar-ink',
        props.className
      )}
      style={{ ...box, fontSize: props.fontSize ?? Math.round(size * 0.48), ...(swatch ? { background: swatch.bg, color: swatch.fg } : {}) }}
    >
      {initials(props.name).slice(0, size >= 40 ? 2 : 1)}
    </span>
  )
}
