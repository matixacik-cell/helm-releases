// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { INITIAL_STATE } from '../../state/store'
import { SectionsHome } from './SectionsHome'

vi.mock('../../state/controller', () => ({ useController: () => ({ state: INITIAL_STATE, activeProject: null }) }))
vi.mock('../Composer', () => ({ Composer: () => null, ComposerFooter: () => null, HOME_MODEL_MENU_EVENT: 'zz' }))
vi.mock('./HomeCard', () => ({ HomeCard: () => null }))

let root: Root
const title = () => document.querySelector('h1')!.textContent
const show = (hidden: boolean) => {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(hidden)
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers({ now: new Date(2026, 11, 22, 23, 30) })
  vi.spyOn(Math, 'random').mockReturnValue(0)
  root = createRoot(document.body.appendChild(document.createElement('div')))
  act(() => root.render(<SectionsHome />))
})
afterEach(() => {
  act(() => root.unmount())
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('keeps its greeting while open, and greets anew when the window comes back at another time of day', () => {
  expect(title()).toBe('Hello, night owl')
  vi.mocked(Math.random).mockReturnValue(0.9)
  act(() => root.render(<SectionsHome />))
  show(true)
  show(false)
  expect(title()).toBe('Hello, night owl')
  vi.setSystemTime(new Date(2026, 11, 23, 9))
  act(() => root.render(<SectionsHome />))
  expect(title()).toBe('Hello, night owl')
  show(true)
  show(false)
  expect(title()).toBe("Morning. What's first?")
})
