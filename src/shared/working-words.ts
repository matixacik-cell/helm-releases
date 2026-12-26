/**
 * The funny word on Helm's live line ("Mindboggling… Reading Header.tsx · 32s").
 * The word is a pure function of a per-turn seed and how long the turn has run, so the
 * chat and the Dynamic Island show the same word without sending each other anything.
 */

/** Helm's own list: playful, nothing rude. Ships, sea creatures and general nonsense. */
export const WORKING_WORDS: readonly string[] = [
  'Mindboggling',
  'Googleblobbling',
  'Anchoring',
  'Barnacling',
  'Bedazzling',
  'Bewhiskering',
  'Blorping',
  'Bobbing',
  'Buttonmashing',
  'Captaining',
  'Cartwheeling',
  'Crabwalking',
  'Daydreaming',
  'Dillydallying',
  'Dolphining',
  'Squiggling',
  'Fandangling',
  'Fiddlesticking',
  'Fishtailing',
  'Flapjacking',
  'Foghorning',
  'Galumphing',
  'Gizmoing',
  'Hobnobbing',
  'Hopscotching',
  'Hornswoggling',
  'Hullabalooing',
  'Humdinging',
  'Jellyfishing',
  'Jibbing',
  'Kayaking',
  'Keelhopping',
  'Knitting',
  'Lighthousing',
  'Lobstering',
  'Mainsailing',
  'Nincompooping',
  'Octopusing',
  'Paddling',
  'Periscoping',
  'Pirouetting',
  'Porpoising',
  'Pretzeling',
  'Quilting',
  'Kazooing',
  'Sandcastling',
  'Scallywagging',
  'Seashelling',
  'Jamboreeing',
  'Sleuthing',
  'Snickerdoodling',
  'Snorkeling',
  'Sprocketing',
  'Stargazing',
  'Swashbuckling',
  'Tacking',
  'Thingamajigging',
  'Tiddlywinking',
  'Trampolining',
  'Treasurehunting',
  'Tugboating',
  'Unicycling',
  'Unscrambling',
  'Doohickeying',
  'Whirligigging',
  'Yarnspinning',
  'Yodeling',
  'Zamboniing'
]

/** How long a word stays. */
export const WORD_MIN_MS = 6000
export const WORD_MAX_MS = 12000

/** A small stable number from text + a slot (FNV-1a with a final mix). */
function hash(seed: string, slot: number): number {
  let h = 2166136261
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  h ^= slot
  h = Math.imul(h, 16777619)
  h ^= h >>> 13
  h = Math.imul(h, 0x5bd1e995)
  h ^= h >>> 15
  return h >>> 0
}

/** Which word slot a moment falls in, and when that slot ends. */
function slotAt(seed: string, elapsedMs: number): { slot: number; endsAt: number } {
  const elapsed = Math.max(0, elapsedMs)
  let slot = 0
  let endsAt = WORD_MIN_MS + (hash(seed, 0) % (WORD_MAX_MS - WORD_MIN_MS + 1))
  while (endsAt <= elapsed) {
    slot++
    endsAt += WORD_MIN_MS + (hash(seed, slot) % (WORD_MAX_MS - WORD_MIN_MS + 1))
  }
  return { slot, endsAt }
}

/** The word to show `elapsedMs` into the turn with this seed; never the same as the word before it. */
export function workingWord(seed: string, elapsedMs: number): string {
  const { slot } = slotAt(seed, elapsedMs)
  const n = WORKING_WORDS.length
  // Each slot moves 1 to n-1 places on from the word really shown before it, so it can never stay.
  let shown = hash(seed, 1) % n
  for (let s = 1; s <= slot; s++) shown = (shown + 1 + (hash(seed, s * 2 + 1) % (n - 1))) % n
  return WORKING_WORDS[shown] as string
}

/** Milliseconds until the word changes. */
export function untilNextWord(seed: string, elapsedMs: number): number {
  return Math.max(1, slotAt(seed, elapsedMs).endsAt - Math.max(0, elapsedMs))
}
