// @vitest-environment jsdom
/** The floating dock draws the user's bot (or photo), never the old grey letter disc. */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import { dockAvatar } from '@shared/dock-float'
import { normalizeSettings } from '@shared/settings'
import { DockAvatar } from './DockAvatar'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
const draw = (profile: Record<string, unknown>) => {
  const el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
  const look = dockAvatar(normalizeSettings({ profile: { name: 'Morgan', accent: 'gray', ...profile } }).profile, 'me-1')
  act(() => root!.render(<DockAvatar look={look} size={24} />))
  return el
}
afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
})

describe('floating dock avatar', () => {
  it('an old saved profile (no shape) draws the user\'s pink bot, no letter', () => {
    const el = draw({ photo: '', avatarColor: 'pink' })
    const bot = el.querySelector('[data-blob]')!
    expect(bot.getAttribute('data-blob')).toBe('pink')
    expect(bot.getAttribute('data-blob-shape')).toBe('circle')
    expect(el.textContent).not.toContain('M')
  })
  it('a saved shape draws that shape', () => {
    expect(draw({ photo: '', avatarColor: 'lavender', avatarBody: 'flower' }).querySelector('[data-blob]')!.getAttribute('data-blob-shape')).toBe('flower')
  })
  it('a photo wins over the bot', () => {
    const el = draw({ photo: 'data:image/png;base64,AAAA', avatarColor: 'pink' })
    expect(el.querySelector('img[data-avatar="photo"]')).not.toBeNull()
    expect(el.querySelector('[data-blob]')).toBeNull()
  })
})
