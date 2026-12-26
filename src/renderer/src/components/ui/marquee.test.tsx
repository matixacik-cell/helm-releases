// @vitest-environment jsdom
/**
 * A long row title on hover: it loops smoothly at a calm constant speed
 * for as long as the pointer is on the row. Before, the animation ran once ("scrolls fast, then stops").
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MARQUEE_DELAY_MS, MARQUEE_GAP, MARQUEE_SPEED, MarqueeText, createRowHover, marqueeRun } from './MarqueeText'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('marqueeRun', () => {
  it('a title that fits never moves', () => {
    expect(marqueeRun(120, 160)).toBeNull()
    expect(marqueeRun(163, 160)).toBeNull()
  })
  it('a long one loops one lap (title + gap) at the same calm speed whatever its length', () => {
    for (const w of [200, 400, 900]) {
      const r = marqueeRun(w, 160)!
      expect(r.dist).toBe(w + MARQUEE_GAP)
      expect(r.dist / (r.ms / 1000)).toBeCloseTo(MARQUEE_SPEED, 0)
    }
    expect(MARQUEE_SPEED).toBeGreaterThanOrEqual(30)
    expect(MARQUEE_SPEED).toBeLessThanOrEqual(40)
  })
})

describe('MarqueeText', () => {
  let host: HTMLDivElement
  let root: Root
  const widths = { scroll: 0, client: 0 }
  const rows = [createRowHover(), createRowHover()] as const
  beforeEach(() => {
    vi.useFakeTimers()
    Object.assign(widths, { scroll: 420, client: 180 })
    Object.defineProperty(HTMLElement.prototype, 'scrollWidth', { configurable: true, get() { return (this as HTMLElement).classList.contains('marquee-text') ? widths.scroll : 0 } })
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return (this as HTMLElement).classList.contains('marquee-clip') ? widths.client : 0 } })
    for (const r of rows) r.over = false
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    render()
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.useRealTimers()
  })
  const render = (reduce = false, title = 'A very long chat title that does not fit in the sidebar') =>
    act(() => root.render(rows.map((hover, i) => <MarqueeText key={i} text={title} hover={hover} reduce={reduce} />)))
  const enter = (i: 0 | 1) => act(() => rows[i].enter())
  const leave = (i: 0 | 1) => act(() => rows[i].leave())
  const after = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })
  const name = (i: 0 | 1) => host.querySelectorAll<HTMLElement>('.marquee-clip')[i]!
  const track = (i: 0 | 1) => name(i).querySelector<HTMLElement>('.marquee-track')!
  const moving = (i: 0 | 1) => track(i).style.animation.includes('marquee-loop')

  it('rests past the pause: loops forever (linear, infinite), with a copy behind for a seamless wrap', () => {
    enter(0)
    after(MARQUEE_DELAY_MS)
    expect(track(0).style.animation).toContain('infinite')
    expect(track(0).style.animation).toContain('linear')
    expect(name(0).classList.contains('is-marquee')).toBe(true)
    expect(name(0).querySelectorAll('.marquee-text')).toHaveLength(2)
    expect(name(0).querySelector('.marquee-copy')!.getAttribute('aria-hidden')).toBe('true')
  })
  it('a quick pass over the rows, or leaving before the pause is over, never changes a name', async () => {
    const still = host.innerHTML
    let changes = 0
    const seen = new MutationObserver((list) => { changes += list.length })
    seen.observe(host, { subtree: true, childList: true, attributes: true, characterData: true })
    for (const i of [0, 1, 0, 1] as const) {
      enter(i)
      after(40)
      leave(i)
    }
    enter(0)
    after(MARQUEE_DELAY_MS - 1)
    expect(host.innerHTML).toBe(still)
    leave(0)
    after(5000)
    await Promise.resolve()
    seen.disconnect()
    expect(changes).toBe(0)
    expect(host.innerHTML).toBe(still)
  })
  it('a title that fits, or Reduce Motion: nothing moves', () => {
    widths.scroll = 120
    enter(0)
    after(5000)
    expect(moving(0)).toBe(false)
    leave(0)
    widths.scroll = 420
    render(true)
    enter(0)
    after(5000)
    expect(moving(0)).toBe(false)
    expect(name(0).classList.contains('is-marquee')).toBe(false)
  })
  it('Reduce Motion switched on while a name moves stops it', () => {
    enter(0)
    after(MARQUEE_DELAY_MS)
    render(true)
    expect(track(0).getAttribute('style') ?? '').toBe('')
    expect(name(0).querySelectorAll('.marquee-text')).toHaveLength(1)
  })
  it('the pointer leaves a moving name: the plain cut name returns immediately', () => {
    enter(0)
    after(MARQUEE_DELAY_MS)
    leave(0)
    expect(name(0).classList.contains('is-marquee')).toBe(false)
    expect(name(0).querySelectorAll('.marquee-text')).toHaveLength(1)
    expect(track(0).getAttribute('style') ?? '').toBe('')
  })
  it('coming straight back starts a fresh pause', () => {
    enter(0)
    after(MARQUEE_DELAY_MS + 1000)
    leave(0)
    after(50)
    enter(0)
    after(MARQUEE_DELAY_MS - 1)
    expect(name(0).classList.contains('is-marquee')).toBe(false)
    after(1)
    expect(moving(0)).toBe(true)
  })
  it('two rows in quick succession: only the one it rests on moves', () => {
    enter(0)
    after(300)
    leave(0)
    enter(1)
    after(MARQUEE_DELAY_MS)
    expect([moving(0), moving(1)]).toEqual([false, true])
  })
  it('a focused name that moves stops when the hovered one starts: never two at once', () => {
    enter(0)
    after(MARQUEE_DELAY_MS)
    enter(1)
    expect(moving(0)).toBe(true)
    after(MARQUEE_DELAY_MS)
    expect([moving(0), moving(1)]).toEqual([false, true])
    expect(name(0).classList.contains('is-marquee')).toBe(false)
  })
  it('a chat renamed under the pointer shows the new name cut, then moves after the pause', () => {
    enter(0)
    after(MARQUEE_DELAY_MS)
    render(false, 'Another very long chat title that does not fit either')
    expect(moving(0)).toBe(false)
    expect(name(0).textContent).toBe('Another very long chat title that does not fit either')
    after(MARQUEE_DELAY_MS)
    expect(moving(0)).toBe(true)
  })
})
