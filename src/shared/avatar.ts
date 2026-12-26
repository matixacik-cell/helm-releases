/**
 * A profile avatar: a small character, one of 12 soft shapes in one of 12 flat colors,
 * picked in Settings > Profile; `body` is the head it is drawn with (the round one when unset). Until someone picks, both come from their person id, so two
 * friends start out different. Pure: main (presence) and the window use the same answer.
 */

export const AVATAR_SHAPES = ['circle', 'cloud', 'tilted', 'star4', 'clover', 'heart', 'flower', 'pill', 'triangle', 'pentagon', 'star6', 'hexagon'] as const
export type AvatarShape = (typeof AVATAR_SHAPES)[number]

export const AVATAR_SHAPE_LABEL: Record<AvatarShape, string> = {
  circle: 'Mochi',
  cloud: 'Cloud',
  tilted: 'Tilted square',
  star4: '4-point star',
  clover: 'Clover',
  heart: 'Heart',
  flower: 'Flower',
  pill: 'Pill',
  triangle: 'Triangle',
  pentagon: 'Pentagon',
  star6: '6-point star',
  hexagon: 'Hexagon'
}

/** Flat body colors. The eyes stay near-black on every one of them. */
export const AVATAR_PALETTE = {
  white: '#ffffff',
  brown: '#a0734a',
  red: '#e8413f',
  orange: '#e96f2c',
  amber: '#efa237',
  yellow: '#f5c51b',
  sky: '#5eaceb',
  blue: '#3b82f6',
  lavender: '#b28fef',
  purple: '#8b5cf6',
  pink: '#e8489e',
  grey: '#7a7a7a'
} as const
export type AvatarColorId = keyof typeof AVATAR_PALETTE
/** Dark slate eyes on every body color. */
export const AVATAR_EYE = '#232a36'
export const AVATAR_COLOR_IDS = Object.keys(AVATAR_PALETTE) as AvatarColorId[]

export interface AvatarLook {
  color: AvatarColorId
  shape: AvatarShape
  /** What it wears, "+"-joined (`glasses+bowtie`); only a dot's look has one so far. */
  extra?: string
  /** The pixel character it is (`owl`, `heroes/ironhero`: @shared/dot-characters). Always set by `avatarLook`. */
  character?: string
  /** Its head's shape (@shared/blob-shapes); none = the round one. */
  body?: string
}

/** What a character can wear: defined with a dot's look (dots.ts stays self-contained: it is copied as plain Node). */
export { AVATAR_WEAR, AVATAR_WEAR_LABEL, toAvatarWear, type AvatarWear } from './dots'

/** The first avatar version's picks (workspace-color hex, 5 shapes), read as the nearest new one. */
const LEGACY_COLOR: Record<string, AvatarColorId> = { '#5ba4f7': 'blue', '#e7a74e': 'amber', '#4fc483': 'sky', '#a98bf2': 'purple', '#ec7aa4': 'pink', '#47c6c6': 'sky', '#ec5b56': 'red', '#b5bab5': 'grey' }
const LEGACY_SHAPE: Record<string, AvatarShape> = { rounded: 'tilted', squircle: 'tilted', diamond: 'star4' }

export function toAvatarColor(v: unknown): AvatarColorId | null {
  if (typeof v !== 'string') return null
  if (Object.prototype.hasOwnProperty.call(AVATAR_PALETTE, v)) return v as AvatarColorId
  // Green and teal were taken out: a saved one is sky now.
  if (v === 'green' || v === 'teal') return 'sky'
  const hex = v.toLowerCase()
  return Object.prototype.hasOwnProperty.call(LEGACY_COLOR, hex) ? LEGACY_COLOR[hex]! : null
}

/** A head shape id (@shared/blob-shapes) a person picked, or null. */
export function toAvatarBody(v: unknown): BotShapeId | null {
  return typeof v === 'string' && (BOT_SHAPES as readonly string[]).includes(v) ? (v as BotShapeId) : null
}

export function toAvatarShape(v: unknown): AvatarShape | null {
  if (typeof v !== 'string') return null
  if ((AVATAR_SHAPES as readonly string[]).includes(v)) return v as AvatarShape
  return Object.prototype.hasOwnProperty.call(LEGACY_SHAPE, v) ? LEGACY_SHAPE[v]! : null
}

import { defaultCharacter, toCharacterId } from './dot-characters'
import { BLOB_COLOR_IDS } from './blob'
import { BOT_SHAPES, type BotShapeId } from './blob-shapes'

/** FNV-1a: small, stable, and spreads similar ids apart. */
function hash(text: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** The look someone starts with, from their id. */
export function defaultAvatar(id: string): AvatarLook {
  const h = hash(id)
  const shape = AVATAR_SHAPES[(h >>> 8) % AVATAR_SHAPES.length]!
  // Never the mochi (once the plain ball) by default: it is there to pick, not to start with.
  // The colour is one of the Heroes' own (@shared/blob), so the default draws as itself.
  return { color: BLOB_COLOR_IDS[h % BLOB_COLOR_IDS.length]!, shape: shape === 'circle' ? 'cloud' : shape, character: defaultCharacter(id) }
}

/** What to draw for someone: their choice, else the id default (an older Helm sends neither). */
export function avatarLook(p: { id: string; color?: unknown; shape?: unknown; character?: unknown; body?: unknown }): AvatarLook {
  const d = defaultAvatar(p.id)
  const body = toAvatarBody(p.body)
  return { color: toAvatarColor(p.color) ?? d.color, shape: toAvatarShape(p.shape) ?? d.shape, character: toCharacterId(p.character) ?? d.character!, ...(body ? { body } : {}) }
}
