/** A buddy pack: a folder (`buddy/` in Helm's user data, or Helm's own `build/hero/`) with pack.json and one SVG drawing per pose. */
export const BUDDY_ROLES = ['surface', 'inner', 'shadow', 'line', 'light', 'glow'] as const
export type BuddyRole = (typeof BUDDY_ROLES)[number]

export interface BuddyPack {
  name: string
  /** The pose shown where the pack has none of its own for a place. */
  default: string
  /** Colour in the files (lower case #rrggbb) -> the theme colour that takes its place. */
  colors: Record<string, BuddyRole>
  /** The figure itself inside the drawings, in their units: x, y, width, height. */
  box: [number, number, number, number]
  /** Pose name -> the file's text. Untrusted: only `drawPose` may turn it into a picture. */
  poses: Record<string, string>
}

/** The person's own pack, and the hero that ships with Helm. Their own pack or picture always wins. */
export interface BuddyPacks {
  own: BuddyPack | null
  hero: BuddyPack | null
}
