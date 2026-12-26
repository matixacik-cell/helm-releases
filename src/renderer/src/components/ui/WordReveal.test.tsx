// @vitest-environment jsdom
/** Words "just fade like a wave", they never go up, and a long answer never falls behind. */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Markdown } from '../Markdown'
import { WordReveal } from './WordReveal'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement
let root: Root
let now = 1000
beforeEach(() => {
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})
const show = (node: React.ReactNode) => act(async () => root.render(node))
/** Each new word's turn in the wave, in reading order. */
const turns = () => [...host.querySelectorAll<HTMLElement>('.word-reveal')].map((w) => [w.textContent, Number.parseFloat(w.style.getPropertyValue('--wave'))] as const)

it('words that arrive together start one after another, also across bold ones', async () => {
  await show(<Markdown text="The **opening hours** fit now " />)
  const at = turns()
  expect(at.map(([w]) => w)).toEqual(['The', 'opening', 'hours', 'fit', 'now'])
  expect(at[0]![1]).toBe(0)
  for (let i = 1; i < at.length; i++) expect(at[i]![1]).toBeGreaterThan(at[i - 1]![1])
})

it('the last word of any burst starts within 120 ms, however fast the stream is', async () => {
  let text = ''
  for (let piece = 0; piece < 40; piece++) {
    text += 'one two three four five six seven eight '
    now += 16
    const before = new Set(host.querySelectorAll('.word-reveal'))
    await show(<Markdown text={text} />)
    const fresh = [...host.querySelectorAll<HTMLElement>('.word-reveal')].filter((w) => !before.has(w)).map((w) => Number.parseFloat(w.style.getPropertyValue('--wave')))
    expect(fresh).toHaveLength(8)
    expect(Math.max(...fresh)).toBeLessThanOrEqual(120)
    expect([...fresh].sort((a, b) => a - b)).toEqual(fresh)
  }
})

it('a corrected word cross-fades at once; only the new one after it takes a turn', async () => {
  await show(<p><WordReveal text="Hello from" corrections /></p>)
  now += 1000
  await show(<p><WordReveal text="Hello form today" corrections /></p>)
  expect(host.querySelector('.word-previous')!.textContent).toBe('from')
  expect(host.querySelector<HTMLElement>('.word-correction .word-reveal')!.style.getPropertyValue('--wave')).toBe('')
  expect(turns().at(-1)).toEqual(['today', 0])
})

it('a dictated word that only gets its full stop stays as it is', async () => {
  await show(<p><WordReveal text="on the street" corrections /></p>)
  const street = [...host.querySelectorAll('.word-reveal')].at(-1)!
  await show(<p><WordReveal text="on the street." corrections /></p>)
  expect(street.isConnected).toBe(true)
  expect(street.textContent).toBe('street.')
  expect(host.querySelector('.word-previous')).toBeNull()
})
