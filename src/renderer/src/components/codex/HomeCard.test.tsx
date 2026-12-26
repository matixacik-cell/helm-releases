// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BuddyPack } from '@shared/buddy'
import { loadBuddyPacks } from '../buddy/Buddy'
import { HomeCard } from './HomeCard'

const state = { chats: {}, settings: { appearance: { buddyPicture: '', reduceMotion: false } } }
vi.mock('../../state/controller', () => ({ useController: () => ({ state, dispatch: () => {} }) }))

const file = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle r="4"/></svg>'
const pack = (...poses: string[]): BuddyPack => ({ name: 'ZZ-TEST shapes', default: poses[0]!, box: [0, 0, 10, 10], colors: {}, poses: Object.fromEntries(poses.map((p) => [p, file])) })

let root: Root
let picture: Promise<string | null>
let next: BuddyPack | null
let hero: BuddyPack | null
const show = async () => { await act(async () => { await loadBuddyPacks(); root.render(<HomeCard />) }) }
const tile = () => document.querySelector('.home-card-tile')!
const pose = () => tile().querySelector('[data-buddy]')?.getAttribute('data-buddy')

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers({ now: new Date(2026, 11, 22, 9, 59, 30) })
  Object.assign(HTMLElement.prototype, { getAnimations: () => [] })
  vi.stubGlobal('helm', { settings: { buddyPack: async () => ({ own: next, hero }), buddyLoad: () => picture } })
  state.settings.appearance.buddyPicture = ''
  hero = null
  picture = new Promise(() => {})
  root = createRoot(document.body.appendChild(document.createElement('div')))
})
afterEach(() => {
  act(() => root.unmount())
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('shows the pose of the moment and changes it with the clock', async () => {
  next = pack('hello', 'coffee')
  await show()
  expect(pose()).toBe('coffee')
  act(() => { vi.advanceTimersByTime(60_000) })
  expect(pose()).toBe('hello')
})

it('falls back to the pose the pack has', async () => {
  next = pack('square')
  await show()
  expect(pose()).toBe('square')
})

it("shows the edition's mark with no buddy and no hero, and waits for a chosen picture", async () => {
  next = null
  await show()
  expect(tile().querySelector('[data-helm-logo]')).toBeTruthy()
  expect(document.querySelector('[data-home-card]')?.getAttribute('aria-label')).toBe('Tuesday, Dec 22, 2026')
  state.settings.appearance.buddyPicture = 'zz.png'
  act(() => root.render(<HomeCard key="again" />))
  expect(tile().childElementCount).toBe(0)
})

it('shows the hero to whoever has no buddy, and their own picture instead of it once they have one', async () => {
  vi.stubGlobal('Image', class { decode() { return Promise.resolve() } })
  next = null
  hero = pack('hello', 'coffee')
  await show()
  expect(pose()).toBe('coffee')
  expect(tile().querySelector('[data-helm-logo]')).toBeNull()
  expect(document.querySelectorAll('.home-card-stamp [data-helm-logo]')).toHaveLength(1)
  state.settings.appearance.buddyPicture = 'buddy.png'
  act(() => root.render(<HomeCard key="waits" />))
  expect(tile().childElementCount).toBe(0)
  picture = Promise.resolve('data:image/png;base64,AA==')
  await act(async () => root.render(<HomeCard key="own" />))
  expect(tile().querySelector('img[data-buddy-picture]')).toBeTruthy()
  expect(pose()).toBeUndefined()
  state.settings.appearance.buddyPicture = ''
  await act(async () => root.render(<HomeCard key="removed" />))
  expect(pose()).toBe('coffee')
})

it('shows the hero when their own picture cannot be read', async () => {
  next = null
  hero = pack('hello', 'coffee')
  picture = Promise.resolve(null)
  state.settings.appearance.buddyPicture = 'buddy.png'
  await show()
  expect(pose()).toBe('coffee')
})
