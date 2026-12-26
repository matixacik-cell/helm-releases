import type { BuddyPack } from '@shared/buddy'

/** The places with a buddy, and the pose each asks a pack for. The only list: a new place is one line here. */
const POSES = {
  // The home card picks its own for the moment (lib/home-card.ts).
  home: 'hello',
  'needs-you.now': 'inbox',
  'needs-you.history': 'reading',
  'needs-you.search': 'reading'
} as const

export type BuddyPlace = keyof typeof POSES

export const poseFor = (pack: BuddyPack, place: BuddyPlace, pose: string = POSES[place]): string => (pack.poses[pose] ? pose : pack.default)
