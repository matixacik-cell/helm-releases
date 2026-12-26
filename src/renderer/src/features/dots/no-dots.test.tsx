// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { NoDots } from './NoDots'
import { HOP, SWING, WORDS_H, crewLayout } from './OnShift'
import { addMarketBot, closeNewDot, dotsState, setRealDots } from './store'

const AI = { brain: 'claude', model: 'opus', effort: 'high' }
vi.mock('../../state/controller', () => ({ useController: () => ({ state: { chats: {} }, showToast: () => undefined }) }))
vi.mock('./DotModelPicker', () => ({ DotModelMenu: () => null, chatAi: () => AI }))
vi.mock('./store', async (real) => ({ ...(await real<typeof import('./store')>()), addMarketBot: vi.fn(async () => 'x') }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver

function open() {
  const host = document.createElement('div')
  const root = createRoot(host)
  act(() => root.render(<NoDots />))
  // Main answers after the page is up: he has no Hero.
  act(() => setRealDots([]))
  return { host, click: (what: string) => act(() => host.querySelector<HTMLButtonElement>(what)!.click()), close: () => act(() => root.unmount()) }
}

it('opens the New Hero sheet only on a click, on every visit', () => {
  for (const way of ['[data-hero-own]', '[data-hero="own"]']) {
    const page = open()
    expect(page.host.querySelectorAll('[data-hero]')).toHaveLength(8)
    expect(dotsState().creating).toBe(false)

    page.click(way)
    expect(dotsState().creating).toBe(true)

    act(() => closeNewDot())
    expect(dotsState().creating).toBe(false)
    page.close()
  }
})

it('takes on the Hero you click, once, on the AI for new chats', async () => {
  const page = open()
  page.click('[data-hero="researcher"]')
  page.click('[data-hero="lead-finder"]')
  await act(() => vi.waitFor(() => expect(addMarketBot).toHaveBeenCalled(), { timeout: 2000 }))
  expect(vi.mocked(addMarketBot).mock.calls.map(([bot, ai]) => [bot.id, ai])).toEqual([['researcher', AI]])
  expect(dotsState().creating).toBe(false)
  page.close()
})

it('fits both rows and the words on the page, from the smallest window to a very wide one', () => {
  for (const [w, h] of [[430, 490], [690, 650], [1106, 850], [2226, 1030], [2226, 1390], [500, 1300]] as const) {
    const { s, gap, size, ring } = crewLayout(w, h)
    expect(size, `${w} x ${h}`).toBeGreaterThan(70)
    // The upper row has room to hop, and the outer capes swing inside the page's sides.
    expect((2 + HOP) * size + WORDS_H * s, `${w} x ${h}`).toBeLessThanOrEqual(h)
    expect(1.5 * gap + (0.5 + SWING) * size, `${w} x ${h}`).toBeLessThanOrEqual(w / 2)
    // Where a Hero stands above the words, it stays in the space over them.
    if (1.5 * gap - size / 2 < 235 * s) expect(ring).toBeLessThan(30 * s)
  }
})
