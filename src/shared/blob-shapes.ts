/**
 * The 13 head shapes a Hero can have. The ids are what looks were saved with, so they never change;
 * the labels say what each one is drawn as (cape.ts `HEADS`).
 */
export const BOT_SHAPES = ['circle', 'cloud', 'tilted', 'star4', 'flower', 'heart', 'scallop', 'egg', 'pill', 'triangle', 'pentagon', 'splat', 'hexagon'] as const
export type BotShapeId = (typeof BOT_SHAPES)[number]

export const BOT_SHAPE_LABEL: Record<BotShapeId, string> = {
  circle: 'Round', cloud: 'Wide', tilted: 'Block', star4: 'Diamond', flower: 'Arch', heart: 'Shield', scallop: 'Coin',
  egg: 'Drop', pill: 'Tall', triangle: 'Peak', pentagon: 'House', splat: 'Slant', hexagon: 'Hexagon'
}

/** A shape id from a look; anything else (older looks, other Helms) is the round one. */
export function botShapeId(id: string | undefined): BotShapeId {
  return id && (BOT_SHAPES as readonly string[]).includes(id) ? (id as BotShapeId) : 'circle'
}
