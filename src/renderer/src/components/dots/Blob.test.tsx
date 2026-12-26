// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Blob, type BlobProps } from './Blob'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root, host: HTMLElement
const draw = (p: Partial<BlobProps>) => act(() => root.render(<Blob color="orange" shape="circle" size={120} seed="nova" {...p} />))
const go = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })
const figure = () => host.querySelector('[data-figure]')!.getAttribute('transform')!
const picture = () => figure() + [...host.querySelectorAll('[data-part]')].map((p) => p.getAttribute('d')).join()
/** How many different pictures it draws in this time. */
const pictures = (ms: number) => {
  const seen = new Set<string>()
  for (let t = 0; t < ms; t += 50) { go(50); seen.add(picture()) }
  return seen.size
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('a resting Hero stays still, moves while it works, and rests again', () => {
  draw({ resting: true })
  go(3000)
  expect(pictures(8000)).toBe(1)
  draw({ resting: true, state: 'typing' })
  expect(pictures(2000)).toBeGreaterThan(10)
  draw({ resting: true })
  go(4000)
  expect(pictures(8000)).toBe(1)
})

it('one that is not resting has its own life', () => {
  draw({})
  go(3000)
  expect(pictures(8000)).toBeGreaterThan(10)
})

it('a new outline or ground goes on with the drop instead of starting it again', () => {
  draw({ drop: 4 })
  go(250)
  const falling = figure()
  draw({ drop: 4, selected: true, ground: true })
  expect(figure()).toBe(falling)
  draw({ drop: 4, selected: true, ground: true, color: 'white' })
  expect(figure()).toBe(falling)
  // The new outline's paths are drawn too, not left empty.
  expect([...host.querySelectorAll('[data-part]')].every((p) => p.getAttribute('d'))).toBe(true)
  go(6000)
  const landed = figure()
  draw({ drop: 4, ground: true })
  expect(figure()).toBe(landed)
})

it('walks to a new place from where it stands', () => {
  const here = { x: 0, y: 0, size: 1 }, there = { x: 1, y: 0, size: 1 }
  draw({ at: here })
  go(500)
  const before = figure()
  draw({ at: there })
  expect(figure()).toBe(before)
  expect(pictures(600)).toBeGreaterThan(5)
})
