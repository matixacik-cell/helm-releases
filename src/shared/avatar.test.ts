import { describe, expect, it } from 'vitest'
import { AVATAR_COLOR_IDS, AVATAR_EYE, AVATAR_PALETTE, AVATAR_SHAPES, avatarLook, defaultAvatar, toAvatarColor, toAvatarShape, toAvatarWear } from './avatar'
import { toDotLook } from './dots'
import { BLOB_COLOR_IDS } from './blob'

describe('default avatars', () => {
  it('are stable for an id', () => {
    expect(defaultAvatar('parker-uuid')).toEqual(defaultAvatar('parker-uuid'))
    expect(defaultAvatar('parker-uuid')).toEqual(avatarLook({ id: 'parker-uuid' }))
  })
  it('spread across every bot colour and every shape but the mochi (to pick, never a default)', () => {
    const looks = Array.from({ length: 800 }, (_, i) => defaultAvatar(`person-${i}`))
    expect(new Set(looks.map((l) => l.color)).size).toBe(BLOB_COLOR_IDS.length)
    expect(looks.every((l) => (BLOB_COLOR_IDS as readonly string[]).includes(l.color))).toBe(true)
    expect(new Set(looks.map((l) => l.shape)).size).toBe(AVATAR_SHAPES.length - 1)
    expect(looks.some((l) => l.shape === 'circle')).toBe(false)
  })
  it('a pick wins; an older Tinihero (nothing sent) and junk from the network get the id default', () => {
    expect(avatarLook({ id: 'a', color: 'lavender', shape: 'heart', character: 'ninja' })).toEqual({ color: 'lavender', shape: 'heart', character: 'ninja' })
    expect(avatarLook({ id: 'a', color: 'sky', body: 'flower' })).toMatchObject({ color: 'sky', body: 'flower' })
    expect(avatarLook({ id: 'a', body: 'clover' }).body).toBeUndefined()
    // Green and teal were taken out: a saved one draws as sky.
    expect(avatarLook({ id: 'a', color: 'teal' }).color).toBe('sky')
    expect(avatarLook({ id: 'a', color: 'green' }).color).toBe('sky')
    expect(avatarLook({ id: 'a' })).toEqual(defaultAvatar('a'))
    expect(avatarLook({ id: 'a', color: 'url(evil)', shape: 7 })).toEqual(defaultAvatar('a'))
    expect(toAvatarColor('constructor')).toBeNull()
    expect(toAvatarShape('constructor')).toBeNull()
  })
})

describe('ids', () => {
  it('there are 12 shapes and 12 colors, and every id round-trips', () => {
    expect(AVATAR_SHAPES).toHaveLength(12)
    expect(AVATAR_COLOR_IDS).toHaveLength(12)
    for (const s of AVATAR_SHAPES) expect(toAvatarShape(s)).toBe(s)
    for (const c of AVATAR_COLOR_IDS) expect(toAvatarColor(c)).toBe(c)
  })
  it('the earlier hex colors and 5-shape picks map to the nearest new ones', () => {
    expect(toAvatarColor('#47c6c6')).toBe('sky')
    expect(toAvatarColor('#a98bf2')).toBe('purple')
    expect(toAvatarShape('rounded')).toBe('tilted')
    expect(toAvatarShape('squircle')).toBe('tilted')
    expect(toAvatarShape('diamond')).toBe('star4')
    expect(toAvatarShape('hexagon')).toBe('hexagon')
    expect(toAvatarShape('circle')).toBe('circle')
  })
})

describe('what a character wears', () => {
  it('keeps known things only, no repeats, at most 3, in order', () => {
    expect(toAvatarWear('glasses+bowtie')).toBe('glasses+bowtie')
    expect(toAvatarWear('glasses+cape+glasses+crown+bow+beret')).toBe('glasses+crown+bow')
    expect(toAvatarWear('')).toBeUndefined()
    expect(toAvatarWear('cape')).toBeUndefined()
    expect(toAvatarWear(42)).toBeUndefined()
    expect(toAvatarWear('x'.repeat(81))).toBeUndefined()
  })
  it("a dot's look from outside: cleaned, missing parts kept from before", () => {
    const prev = { color: 'teal', shape: 'circle', extra: 'sprout' }
    expect(toDotLook({ color: 'amber', shape: 'triangle', extra: 'glasses+cape' }, prev)).toEqual({ color: 'amber', shape: 'triangle', extra: 'glasses' })
    // No field: it keeps what it wore. Empty: it takes it off.
    expect(toDotLook({ color: 'red' }, prev)).toEqual({ color: 'red', shape: 'circle', extra: 'sprout' })
    expect(toDotLook({ color: 'red', extra: '' }, prev)).toEqual({ color: 'red', shape: 'circle' })
    expect(toDotLook(null)).toEqual({ color: 'sky', shape: 'cloud' })
  })
})

describe('eyes stay readable', () => {
  const lum = (hex: string) => {
    const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!
  }
  it('dark slate eyes on every body color pass 3:1 (graphics)', () => {
    for (const [name, color] of Object.entries(AVATAR_PALETTE)) expect((lum(color) + 0.05) / (lum(AVATAR_EYE) + 0.05), name).toBeGreaterThanOrEqual(3)
  })
})
