// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { AttentionPage } from './AttentionPage'
import { BuddyPictureRow } from './BuddyPicture'

vi.mock('../state/controller', () => ({
  useController: () => ({ state: { chats: {}, settings: { appearance: { buddyPicture: '' } } } })
}))
vi.mock('./Avatar', () => ({ Avatar: ({ size, radius }: { size: number; radius: number }) => <i data-size={size} data-radius={radius} /> }))

afterEach(() => {
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

it('keeps the same 76px avatar and wrapper on Now and History without a buddy', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  try {
    await act(async () => root.render(<AttentionPage empty waiting={0}>{null}</AttentionPage>))
    const avatar = () => document.querySelector('.attention-empty > span[aria-hidden="true"] > i[data-size="76"][data-radius="20"]')
    expect(avatar()).toBeTruthy()
    act(() => document.querySelectorAll<HTMLButtonElement>('[role=tab]')[1]!.click())
    expect(document.body.textContent).toContain('Nothing handled yet')
    expect(avatar()).toBeTruthy()
    expect(document.querySelector('[data-buddy-picture]')).toBeNull()
  } finally { act(() => root.unmount()) }
})

it('discards a picture the browser cannot decode and shows one line', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('Image', class { decode() { return Promise.reject(new Error('Invalid image')) } })
  const buddyFinish = vi.fn()
  vi.stubGlobal('helm', { settings: { buddyChoose: async () => ({ id: 'selection', url: 'data:image/png;base64,' }), buddyFinish } })
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  try {
    await act(async () => root.render(<BuddyPictureRow />))
    await act(async () => document.querySelector('button')!.click())
    expect(buddyFinish).toHaveBeenCalledWith('selection', false)
    expect(document.querySelector('[role=alert]')?.textContent).toBe('Can’t read that picture. Try one up to 10 MB.')
    expect(document.querySelector('img')).toBeNull()
  } finally { act(() => root.unmount()) }
})
