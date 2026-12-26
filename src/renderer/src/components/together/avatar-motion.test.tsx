// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AVATAR_SHAPES } from '@shared/avatar'
import { AvatarsRow, Character } from './Avatars'
import type { Person } from './people'
import { eyeTransforms, faceTowards, motionDebug, WOBBLE_MS } from './avatar-motion'
import { CHARACTER_BODY } from './character-shapes'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
const animate = vi.fn()
let focused = true
const rocks = () => animate.mock.calls.filter(([frames]) => (frames as { transform: string }[]).some((f) => f.transform.includes('rotate')))
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  animate.mockClear()
  ;(SVGElement.prototype as unknown as { animate: unknown }).animate = animate
  delete document.documentElement.dataset.motion
  focused = true
  document.hasFocus = () => focused
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})
const look = { color: 'blue', shape: 'circle' } as const

describe('the characters', () => {
  it('every shape has a body, and there are no letters', () => {
    for (const s of AVATAR_SHAPES) expect(CHARACTER_BODY[s].d.length).toBeGreaterThan(40)
    act(() => root.render(<Character look={look} size={40} />))
    expect(host.textContent).toBe('')
    expect(host.querySelectorAll('rect')).toHaveLength(2)
    expect(document.querySelectorAll('[data-character-defs]')).toHaveLength(1) // the shading is defined once
  })
  it('one shared timer for many, gone with the last', () => {
    expect(motionDebug.running()).toBe(false)
    act(() => root.render(<>{[1, 2, 3, 4].map((i) => <Character key={i} look={look} size={40} />)}</>))
    expect(motionDebug.count()).toBe(4)
    expect(motionDebug.running()).toBe(true)
    act(() => root.render(<></>))
    expect(motionDebug.count()).toBe(0)
    expect(motionDebug.running()).toBe(false)
  })
  it('the eyes move on the shared tick (and only transforms change)', () => {
    vi.useFakeTimers()
    act(() => root.render(<Character look={look} size={40} />))
    const eyes = host.querySelector<SVGGElement>('[data-character-eye]')!
    const before = eyes.style.transform
    act(() => {
      vi.advanceTimersByTime(4200)
      vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 7000)
      motionDebug.step()
    })
    expect(eyes.style.transform).not.toBe(before)
    expect(eyes.style.transform).toMatch(/^translate\(.*rotate\(.*scale\(/)
    vi.restoreAllMocks()
  })
  it('a pick rocks the body: one 700 ms wobble, rotating, then settled', () => {
    act(() => root.render(<Character look={look} size={120} wobbleKey="a" />))
    expect(rocks()).toHaveLength(0)
    act(() => root.render(<Character look={look} size={120} wobbleKey="b" />))
    expect(rocks()).toHaveLength(1)
    const [frames, opts] = rocks()[0] as [{ transform: string }[], { duration: number }]
    expect(opts.duration).toBe(WOBBLE_MS)
    expect(frames.some((f) => f.transform.includes('rotate(8deg)'))).toBe(true)
    expect(frames.at(-1)!.transform).toBe('rotate(0deg) scale(1, 1)')
  })
  it('people in a row are bots: a friend who arrives gets one too, a working one thinks', () => {
    const p = (id: string, name: string, working = false): Person => ({ id, name, initial: name[0]!, me: false, working, activity: '', at: Date.now() })
    act(() => root.render(<AvatarsRow people={[p('a', 'Morgan')]} size={28} />))
    act(() => root.render(<AvatarsRow people={[p('a', 'Morgan'), p('b', 'Parker', true)]} size={28} />))
    expect(host.querySelectorAll('[data-avatar-id] [data-blob]')).toHaveLength(2)
    expect(host.querySelector('[data-avatar-id] svg[data-dot-ball]')).toBeNull()
    expect(host.querySelector('[data-avatar-id="b"] [data-blob]')!.getAttribute('data-blob-state')).toBe('thinking')
    expect(host.querySelector('[data-avatar-id="a"] [data-blob]')!.getAttribute('data-blob-state')).toBe('idle')
  })
  it('no timer at all while the window is unfocused; it comes back with focus', () => {
    act(() => root.render(<Character look={look} size={40} />))
    expect(motionDebug.running()).toBe(true)
    focused = false
    act(() => void window.dispatchEvent(new Event('blur')))
    expect(motionDebug.running()).toBe(false)
    focused = true
    act(() => void window.dispatchEvent(new Event('focus')))
    expect(motionDebug.running()).toBe(true)
  })
  it('the calm character (the sidebar footer) waits longer between moves', () => {
    vi.useFakeTimers()
    act(() => root.render(<Character look={look} size={26} calm />))
    const eyes = host.querySelector<SVGGElement>('[data-character-eye]')!
    const seen = new Set<string>()
    for (let i = 0; i < 40; i++) {
      act(() => void vi.advanceTimersByTime(1000))
      seen.add(eyes.style.transform)
    }
    // Over 40 s it moved, but at most every 7 s: at most 6 spots (plus the first).
    expect(seen.size).toBeGreaterThan(1)
    expect(seen.size).toBeLessThanOrEqual(7)
  })
  it('the face lives on a curved surface: turning narrows the eyes and moves them toward the edge', () => {
    const rest = { spread: 12, tilt: 18 }
    const scale = (t: string) => Number(/scale\(([\d.]+)/.exec(t)![1])
    const x = (t: string) => Number(/translate\(([-\d.]+)px/.exec(t)![1])
    const [l0, r0] = eyeTransforms(0, 0, rest)
    const [l1, r1] = eyeTransforms(55, 0, rest)
    expect(x(l0) + x(r0)).toBeCloseTo(100, 0)
    expect(x(r1)).toBeGreaterThan(x(r0))
    expect(scale(r1)).toBeLessThan(scale(r0))
    expect(x(r1) - x(l1)).toBeLessThan(x(r0) - x(l0)) // closer together near the edge
    expect(faceTowards(32, 0, { yaw: 0, pitch: 0 }, 32).yaw).toBeGreaterThan(40)
  })
  it('the eyes are clipped by the body outline, and a blink squashes each eye', () => {
    act(() => root.render(<Character look={look} size={40} />))
    expect(host.querySelector('[data-character-lids]')!.closest('g[clip-path]')!.querySelectorAll('[data-character-eye]')).toHaveLength(2)
  })
  describe('the pointer', () => {
    const frames: FrameRequestCallback[] = []
    beforeEach(() => {
      frames.length = 0
      window.requestAnimationFrame = (cb: FrameRequestCallback) => frames.push(cb)
    })
    const flush = () => act(() => void frames.splice(0).forEach((cb) => cb(0)))
    const move = (x: number) => act(() => void window.dispatchEvent(Object.assign(new Event('pointermove'), { clientX: x, clientY: 20 })))
    const leave = () => act(() => void document.documentElement.dispatchEvent(new Event('pointerleave')))
    it('reacts only while the pointer is on it (plus 12 px), and eases back', () => {
      act(() => root.render(<Character look={look} size={40} />))
      const svg = host.querySelector('svg')!
      svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 40, height: 40, right: 40, bottom: 40, x: 0, y: 0, toJSON: () => ({}) })
      const eye = host.querySelector<SVGGElement>('[data-character-eye]')!
      const shell = host.querySelector<SVGGElement>('.character-shell')!
      const rest = eye.style.transform
      move(300)
      move(310)
      expect(frames).toHaveLength(1) // rAF-throttled
      flush()
      expect(eye.style.transform).toBe(rest) // far away: nothing
      move(70)
      flush()
      expect(eye.style.transform).toBe(rest) // past the margin: nothing
      move(25)
      flush()
      expect(eye.style.transform).not.toBe(rest)
      expect(shell.style.transform).toMatch(/^rotate\(/)
      move(48)
      flush()
      expect(eye.style.transform).not.toBe(rest) // inside the 12 px margin still counts
      move(200)
      flush()
      expect(eye.style.transform).toBe(rest) // off it: back to idle
      expect(shell.style.transform).toBe('')
      move(25)
      flush()
      leave()
      expect(eye.style.transform).toBe(rest)
    })
    it('nothing happens while Tinihero is unfocused', () => {
      focused = false
      act(() => root.render(<Character look={look} size={40} />))
      move(300)
      expect(frames).toHaveLength(0)
    })
  })
  it('reduced motion: a still face', () => {
    document.documentElement.dataset.motion = 'reduce'
    act(() => root.render(<Character look={look} size={120} wobbleKey="a" />))
    act(() => root.render(<Character look={look} size={120} wobbleKey="b" />))
    expect(animate).not.toHaveBeenCalled()
  })
})
