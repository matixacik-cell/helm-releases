// @vitest-environment jsdom
/** A dot's chat (StreamStyle 'sentences'): whole sentences, no per-word fade; Code chats keep the word fade. */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it } from 'vitest'
import { Markdown, StreamStyle } from './Markdown'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const host = document.createElement('div')
document.body.append(host)
const root = createRoot(host)
afterEach(() => act(() => root.render(<></>)))

it('streaming in a dot chat: up to the last finished sentence, no word fades', () => {
  act(() => root.render(<StreamStyle.Provider value="sentences"><Markdown text="Sure. I checked the page on a phone. The map loa" /></StreamStyle.Provider>))
  expect(host.textContent).toBe('Sure. I checked the page on a phone.')
  expect(host.querySelectorAll('.word-reveal')).toHaveLength(0)
})

it('a Code chat keeps its word-by-word fade', () => {
  act(() => root.render(<Markdown text="Sure. I checked the page on a phone. The map loa" />))
  expect(host.textContent).toContain('The map')
  expect(host.querySelectorAll('.word-reveal').length).toBeGreaterThan(0)
})
