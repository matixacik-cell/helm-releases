import { describe, expect, it } from 'vitest'
import { dockAvatar, floatingDockBounds } from './dock-float'
import { avatarLook } from './avatar'
import { normalizeSettings } from './settings'

const area = { x: 0, y: 25, width: 1728, height: 1092 }
const size = { width: 50, height: 428 }

describe('floating dock placement', () => {
  it('sits just outside the window, centred on its height', () => {
    expect(floatingDockBounds({ x: 300, y: 100, width: 1200, height: 800 }, area, size)).toEqual({ x: 244, y: 286, width: 50, height: 428 })
  })
  it('no room on the left: null (the dock goes back inside the window)', () => {
    expect(floatingDockBounds({ x: 30, y: 100, width: 1200, height: 800 }, area, size)).toBeNull()
    expect(floatingDockBounds({ x: 0, y: 25, width: 1728, height: 1092 }, area, size)).toBeNull()
  })
  it('stays on screen vertically when the window is taller than the display', () => {
    const r = floatingDockBounds({ x: 300, y: -200, width: 1200, height: 600 }, area, size)!
    expect(r.y).toBe(area.y)
  })
})

describe('floating dock avatar', () => {
  // A profile saved before characters had shapes (no avatarBody) and before green/teal went.
  const oldSave = (extra: Record<string, unknown>) => normalizeSettings({ profile: { name: 'Morgan', accent: 'gray', photo: '', ...extra } }).profile

  it('an old save with a colour draws that bot, never a letter', () => {
    const a = dockAvatar(oldSave({ avatarColor: 'pink' }), 'me-1')
    expect(a).toEqual({ color: 'pink', seed: 'me-1', name: 'Morgan' })
    expect(a).not.toHaveProperty('initial')
  })
  it('a retired colour from an old save draws as sky, like Settings', () => {
    expect(dockAvatar(oldSave({ avatarColor: 'green' }), 'me-1').color).toBe('sky')
  })
  it('a save with no character at all still gets the user\'s default bot, the same one Settings shows', () => {
    const a = dockAvatar(oldSave({}), 'me-1')
    expect(a.color).toBe(avatarLook({ id: 'me-1' }).color)
    expect(a.body).toBeUndefined()
  })
  it('carries the saved shape and the photo', () => {
    expect(dockAvatar(oldSave({ avatarColor: 'lavender', avatarBody: 'flower' }), 'me-1').body).toBe('flower')
    expect(dockAvatar(oldSave({ photo: 'data:image/png;base64,AAAA' }), 'me-1').photo).toBe('data:image/png;base64,AAAA')
  })
  it('before the user\'s Together id is known it uses the same "me" seed as Settings', () => {
    expect(dockAvatar(oldSave({ avatarColor: 'pink' }), '').seed).toBe('me')
  })
})
