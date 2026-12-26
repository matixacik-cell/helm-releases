// @vitest-environment jsdom
/**
 * When the one loop runs. A hover means the pointer is on the window, so a Hero follows it even while
 * another app is in front; its idle life waits for the window. Nothing on screen, nothing moving: no frames.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PARTS } from '@shared/cape'
import { addCape, capeMotionDebug } from './cape-motion'

const NS = 'http://www.w3.org/2000/svg'
function face(): SVGSVGElement {
  const svg = document.createElementNS(NS, 'svg'), g = document.createElementNS(NS, 'g')
  g.setAttribute('data-figure', '')
  PARTS.forEach((_, i) => { const p = document.createElementNS(NS, 'path'); p.setAttribute('data-part', String(i)); g.appendChild(p) })
  svg.appendChild(g)
  document.body.appendChild(svg)
  return svg
}
/** The left end of an eye. */
const eyeX = (svg: SVGSVGElement) => Number(svg.querySelector('[data-part="2"]')!.getAttribute('d')!.match(/^M(-?[\d.]+)/)![1])

let frames: FrameRequestCallback[] = []
let clock = 0
beforeEach(() => {
  vi.useFakeTimers()
  frames = []
  clock = 1000
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.push(cb); return frames.length })
  vi.stubGlobal('cancelAnimationFrame', () => undefined)
  window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as never
  vi.spyOn(document, 'hasFocus').mockReturnValue(false)
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })
const run = (ms: number) => {
  let drawn = 0
  for (let t = 0; t < ms; t += 8) {
    clock += 8
    vi.advanceTimersByTime(8)
    const due = frames.splice(0)
    drawn += due.length
    for (const cb of due) cb(clock)
  }
  return drawn
}

describe('the loop behind every Hero', () => {
  it('follows the pointer while another app is in front, then rests', () => {
    const svg = face()
    const h = addCape({ svg, px: 55, shape: 'circle', state: 'idle', seed: 1, live: true })
    const pointer = { current: { x: -0.6, y: 0 } as { x: number; y: number } | null }
    h.setLook(true, pointer)
    run(700)
    const left = eyeX(svg)
    pointer.current = { x: 0.6, y: 0 }
    run(700)
    expect(eyeX(svg) - left).toBeGreaterThan(8)
    h.setLook(false)
    run(4000)
    expect(run(400)).toBe(0)
    h.remove()
  })

  it('draws nothing while every Hero is off screen, and goes on when one comes back', () => {
    let report!: IntersectionObserverCallback
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback) { report = callback }
      observe() {}
      unobserve() {}
    })
    vi.mocked(document.hasFocus).mockReturnValue(true)
    const svg = face()
    const h = addCape({ svg, px: 55, shape: 'circle', state: 'thinking', seed: 1, live: true })
    const show = (isIntersecting: boolean) => report([{ target: svg, isIntersecting } as unknown as IntersectionObserverEntry], {} as IntersectionObserver)
    show(false)
    run(80)
    expect(capeMotionDebug.running()).toBe(false)
    expect(run(400)).toBe(0)
    show(true)
    expect(capeMotionDebug.running()).toBe(true)
    h.remove()
  })

  it('a list face stands still until it works, and glides back to rest', () => {
    vi.mocked(document.hasFocus).mockReturnValue(true)
    const svg = face()
    const h = addCape({ svg, px: 33, shape: 'circle', state: 'idle', seed: 1, live: true, resting: true })
    run(400)
    const at = svg.innerHTML
    expect(run(8000)).toBe(0)
    h.setState('thinking')
    expect(run(400)).toBeGreaterThan(40)
    h.setState('idle')
    run(6000)
    expect(run(400)).toBe(0)
    expect(svg.querySelector('[data-part="1"]')!.getAttribute('d')!.length).toBeGreaterThan(20)
    expect(at).toContain('data-part')
    h.remove()
  })
})
