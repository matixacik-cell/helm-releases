/**
 * The floating dock's profile picture: the user's photo, else the user's bot in the user's colour and shape, the same
 * one Settings > Profile and the in-window dock draw (components/Avatar.tsx). Before this it was a
 * grey letter disc.
 */
import type { DockAvatar as Look } from '@shared/dock-float'
import { Blob } from '../components/dots/Blob'

export function DockAvatar({ look, size }: { look: Look; size: number }) {
  if (look.photo) {
    return <img src={look.photo} alt="" draggable={false} className="shrink-0 rounded-full border border-ink/[0.08] object-cover" style={{ width: size, height: size }} data-avatar="photo" />
  }
  return <Blob color={look.color} shape={look.body} size={size} seed={look.seed} />
}
