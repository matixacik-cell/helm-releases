// @vitest-environment jsdom
/** The workspace look shows the user's character (or the user's photo) wherever it shows the user, never the user's
* first letter. */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { HelmSettings } from '@shared/settings'
import { localFakeBackend } from '../../lib/backend'
import { ControllerProvider } from '../../state/controller'
import { INITIAL_STATE } from '../../state/store'
import { workspaceLook } from '../../lib/workspace-look'
import { SidebarFooter } from '../sidebar/SidebarFooter'
import { ProfilePage } from './ProfilePage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
;(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }
window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as never

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function mount(profile: Partial<HelmSettings['profile']>) {
  const base = INITIAL_STATE.settings
  const settings: HelmSettings = { ...base, appearance: { ...base.appearance, layout: 'codex', look: 'codex' }, profile: { ...base.profile, name: 'ZZ-TEST', avatarPrompted: true, ...profile } }
  expect(workspaceLook(settings.appearance)).toBe(true)
  await act(async () =>
    root.render(
      <ControllerProvider backend={localFakeBackend({ stepMs: 0 })} host={{}} initialState={{ ...INITIAL_STATE, settings }}>
        <ProfilePage />
        <SidebarFooter variant="rail" workspace />
      </ControllerProvider>
    )
  )
}
const places = () => [host.querySelector('.workspace-profile [data-avatar-edit]')!, host.querySelector('[data-sidebar-footer]')!]
const drawn = () => places().map((el) => {
  const bot = el.querySelector('[data-blob]')
  // The picture's hover word ("Edit") is not a letter standing in for the user.
  const text = [...el.childNodes].filter((n) => !(n as Element).matches?.('[data-picture-label]')).map((n) => n.textContent).join('')
  return `${text}|${bot?.getAttribute('data-blob')} ${bot?.getAttribute('data-blob-shape')}`
})
const click = (sel: string) => act(async () => document.querySelector<HTMLElement>(sel)!.click())

describe('the user\'s picture in the workspace look', () => {
  it('is the character the user picked, and the new one right after Save', async () => {
    await mount({ avatarColor: 'sky', avatarBody: 'egg' })
    expect(drawn()).toEqual(['|sky egg', '|sky egg'])

    await click('[data-avatar-edit]')
    await click('[data-avatar-picker] [data-shape-option="heart"]')
    await click('[data-avatar-picker] [data-color-option="pink"]')
    expect(drawn()).toEqual(['|sky egg', '|sky egg'])
    await click('[data-avatar-save]')
    expect(document.querySelector('[data-avatar-picker]')).toBeNull()
    expect(drawn()).toEqual(['|pink heart', '|pink heart'])
  })

  it('is 96 px on the profile page and stays small in the rail', async () => {
    await mount({ avatarColor: 'pink', avatarBody: 'scallop' })
    const [page, rail] = places().map((el) => el.querySelector('[data-blob]')!)
    expect([page!.getAttribute('width'), page!.getAttribute('height')]).toEqual(['96', '96'])
    expect(Number(rail!.getAttribute('width'))).toBeLessThan(40)
  })

  it('is the user\'s photo when the user uploaded one', async () => {
    const photo = 'data:image/png;base64,iVBORw0KGgo='
    await mount({ avatarColor: 'sky', avatarBody: 'egg', photo })
    for (const el of places()) {
      expect(el.querySelector('img')?.getAttribute('src')).toBe(photo)
      expect(el.querySelector('[data-blob]')).toBeNull()
    }
    const { width, height, borderRadius } = places()[0]!.querySelector('img')!.style
    expect([width, height, borderRadius]).toEqual(['96px', '96px', '44px'])
  })

  it.each([
    ['a character', {}, 'svg[data-blob]'],
    ['a photo', { photo: 'data:image/png;base64,iVBORw0KGgo=' }, 'img[data-avatar="photo"]']
  ] as const)('greys and says Edit under the pointer, with no square behind it: %s', async (_name, profile, picture) => {
    await mount({ avatarColor: 'pink', avatarBody: 'egg', ...profile })
    const button = places()[0]!
    expect(button.className).toBe('own-hover workspace-profile-picture')
    expect(button.getAttribute('aria-label')).toBe('Change your character')
    // The look itself (grey, no box) is checked in src/main/profile-picture-hover.test.ts.
    // The picture and its word are the button's own children: the grey goes on the picture itself, never on a box.
    expect([...button.children].map((el) => el.matches(picture) || el.textContent)).toEqual([true, 'Edit'])
    expect(host.querySelectorAll('[data-picture-label]')).toHaveLength(1)
  })
})
