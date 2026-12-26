/**
 * What a Hero is made of that gets saved or shared: its colour, its shape and its name's own beat.
 * How it looks and moves is in cape.ts. The iPhone gets these values through
 * mobile/ios/scripts/gen-characters.mjs.
 */
export { BOT_SHAPES, BOT_SHAPE_LABEL, botShapeId, type BotShapeId } from './blob-shapes'

export type BlobState = 'idle' | 'thinking' | 'typing' | 'done'
/** Where it looks, -1..1 each way (x right, y down). */
export interface Gaze { x: number; y: number }

/** The 12 colours, in the picker's order (two rows of six): even steps of lightness, strength and hue
 *  in OKLCH. No green or teal: a saved one draws as sky (`blobColorId`). */
export const BLOB_COLORS = {
  white: '#ffffff',
  brown: '#936c3d',
  red: '#e64343',
  orange: '#fa8a00',
  amber: '#e7963d',
  yellow: '#f2cf3b',
  sky: '#5eaceb',
  blue: '#105fd9',
  lavender: '#b28fef',
  purple: '#9a42ae',
  pink: '#ff2692',
  grey: '#929292'
} as const
export type BlobColorId = keyof typeof BLOB_COLORS
export const BLOB_COLOR_IDS = Object.keys(BLOB_COLORS) as BlobColorId[]
export const BLOB_COLOR_LABEL: Record<BlobColorId, string> = {
  white: 'White', brown: 'Brown', red: 'Red', orange: 'Orange', amber: 'Amber', yellow: 'Yellow',
  sky: 'Sky', blue: 'Blue', lavender: 'Lavender', purple: 'Purple', pink: 'Pink', grey: 'Grey'
}
/** Text on a white Hero's bubbles. */
export const BLOB_EYE = '#141414'
/** The You badge: a disc with the logo, bottom right (in a 100 x 100 box). */
export const BLOB_BADGE = '#fa8a00'
export const BADGE = { cx: 91, cy: 88.5, r: 12.3, ring: 3 } as const

/** Colours that were taken out: a look saved with one draws as its stand-in. */
const RETIRED_COLORS: Record<string, BlobColorId> = { green: 'sky', teal: 'sky' }

/** A look's colour id; a retired one is its stand-in, anything else unknown draws white. */
export function blobColorId(id: string | undefined): BlobColorId {
  if (id && Object.prototype.hasOwnProperty.call(BLOB_COLORS, id)) return id as BlobColorId
  return (id && RETIRED_COLORS[id]) || 'white'
}
export const blobColor = (id: string | undefined): string => BLOB_COLORS[blobColorId(id)]

/** The status line's words: seconds into the work, word. */
export const BOT_WORDS: ReadonlyArray<readonly [number, string]> = [
  [0, 'Working on it'],
  [1.33, 'Mulling it over'],
  [2.33, 'Planning the next steps']
]
export const TYPING_WORD = 'Typing...'
export function botWord(seconds: number, typing: boolean): string {
  if (typing) return TYPING_WORD
  let w = BOT_WORDS[0]![1]
  for (const [at, word] of BOT_WORDS) if (seconds >= at) w = word
  return w
}

/** FNV-1a of a name: each dot gets its own idle beat. */
export function blobSeed(text: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}
