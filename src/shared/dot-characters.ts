/**
 * A look's `character` id (`owl`, `<pack>/<id>`): from the retired pixel characters.
 * Since 2026-12-06 every dot and person is drawn as the bot in its colour (@shared/blob);
 * the id is still read, cleaned and kept so older Helms and phones keep their data, but nothing
 * draws it.
 */
import type { AvatarColorId } from './avatar'

export interface DotCharacter {
  id: string
  name: string
  /** The palette colour it mostly wears: a dot's chat tint and a friend's fallback follow it. */
  color: AvatarColorId
}

export const BUILT_IN_CHARACTERS: readonly DotCharacter[] = [
  { id: 'owl', name: 'Hoot', color: 'purple' },
  { id: 'ninja', name: 'Kage', color: 'red' },
  { id: 'astronaut', name: 'Nova', color: 'white' },
  { id: 'dragon', name: 'Ember', color: 'red' },
  { id: 'wizard', name: 'Merl', color: 'blue' },
  { id: 'helmbot', name: 'Helmbot', color: 'sky' }
]


const PART = /^[a-z0-9][a-z0-9-]{0,39}$/

/** "owl" or "heroes/ironhero"; anything else is not a character id. */
export function toCharacterId(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const parts = v.split('/')
  if (parts.length > 2 || !parts.every((p) => PART.test(p))) return null
  return v
}

export const isBuiltInCharacter = (id: string): boolean => BUILT_IN_CHARACTERS.some((c) => c.id === id)

/** A pack character's pack ("heroes/ironhero" -> "heroes"), or null for a built-in one. */
export const packOf = (id: string): string | null => (id.includes('/') ? id.split('/')[0]! : null)

/** FNV-1a, the same spread as the avatar defaults. */
function hash(text: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** The built-in character someone starts with (or a friend's Helm draws when it lacks their pack). */
export function defaultCharacter(seed: string): string {
  return BUILT_IN_CHARACTERS[hash(seed) % BUILT_IN_CHARACTERS.length]!.id
}
