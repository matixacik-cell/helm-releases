/**
 * Avatars for a folder that is part of a shared project (sidebar workspace row:
 * small, at most 3 + "+N"). Nothing for a folder nobody shares.
 */
import { useTogether } from '../../features/together/api'
import { sharedFor } from '../../features/together/sync'
import { AvatarsRow } from './Avatars'

export function SharedAvatars({ dir, size = 15, max = 3, className }: { dir: string; size?: number; max?: number; className?: string }) {
  const { projects } = useTogether()
  const shared = sharedFor(projects, dir)
  if (!shared || shared.people.length === 0) return null
  return <AvatarsRow people={shared.people} size={size} max={max} tabbable={false} className={className} />
}
