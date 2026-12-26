// @vitest-environment jsdom
/** A dot's streaming answer: its final sentence shows SENTENCE_SETTLE_MS after the text stops, not at the turn's end. */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { SENTENCE_SETTLE_MS } from '../lib/markdown-blocks'
import { youLabel } from '../features/dots/GroupChat'
import { Markdown, StreamStyle } from './Markdown'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
afterEach(() => vi.useRealTimers())

it('the last sentence lands once the text stands still', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const show = (text: string) => act(async () => root.render(<StreamStyle.Provider value="sentences"><Markdown text={text} /></StreamStyle.Provider>))
  await show('Line one is here. Line two is the last one.')
  expect(host.textContent).toBe('Line one is here.')
  await act(async () => void vi.advanceTimersByTime(SENTENCE_SETTLE_MS - 50))
  expect(host.textContent, 'not before it settles').toBe('Line one is here.')
  await act(async () => void vi.advanceTimersByTime(60))
  expect(host.textContent).toBe('Line one is here. Line two is the last one.')
  act(() => root.unmount())
  host.remove()
})

it('the members panel names the user "Alex (you)", or "You" with no name yet', () => {
  expect(youLabel('Alex')).toBe('Alex (you)')
  expect(youLabel(' ')).toBe('You')
  expect(youLabel(undefined)).toBe('You')
})
