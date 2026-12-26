// @vitest-environment jsdom
/**
 * Hovering in the model menu must only highlight; the model (and the provider
 * tab) change only on a click or the keyboard.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ModelPicker } from './ModelPicker'
import { ControllerProvider } from '../state/controller'
import { INITIAL_STATE } from '../state/store'
import { localFakeBackend } from '../lib/backend'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ''
})

/** A real mouse moving over an element: the pointer and mouse events a browser sends. */
function hover(el: Element) {
  for (const type of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'pointermove', 'mousemove']) {
    const e = new MouseEvent(type, { bubbles: type !== 'pointerenter' && type !== 'mouseenter', cancelable: true })
    Object.defineProperty(e, 'pointerType', { value: 'mouse' })
    el.dispatchEvent(e)
  }
}
const wait = (ms: number) => act(async () => new Promise((r) => setTimeout(r, ms)))

async function mount(onPick: (brain: string, model: string) => void) {
  await act(async () => {
    root.render(
      <ControllerProvider backend={localFakeBackend({ stepMs: 0 })} host={{}} initialState={INITIAL_STATE}>
        <ModelPicker brain="claude" choice={{ model: 'opus', effort: 'high' }} brains={['claude', 'deepseek', 'cli']} onPick={onPick} onSettings={() => {}} />
      </ControllerProvider>
    )
  })
}

const tabs = () => [...document.querySelectorAll<HTMLButtonElement>('[data-provider-tabs] [role="tab"]')]
const selectedTab = () => tabs().find((t) => t.getAttribute('aria-selected') === 'true')?.dataset.provider
const rows = () => [...document.querySelectorAll<HTMLElement>('[data-model-list] [data-menu-item]')]
const checked = () => rows().map((r) => r.getAttribute('aria-checked'))

describe('model picker', () => {
  it('hovering a model or a provider tab changes nothing; a click does', async () => {
    const onPick = vi.fn()
    await mount(onPick)
    const startTab = selectedTab()
    const startChecked = checked()
    expect(rows().length).toBeGreaterThan(1)

    // Hover every model row and every other provider tab, longer than the old 140 ms hover switch.
    for (const row of rows()) hover(row)
    for (const tab of tabs()) if (tab.dataset.provider !== startTab) hover(tab)
    await wait(400)
    expect(onPick).not.toHaveBeenCalled()
    expect(selectedTab()).toBe(startTab)
    expect(checked()).toEqual(startChecked)

    // A click on another tab switches it; a click on a model picks it.
    const other = tabs().find((t) => t.dataset.provider !== startTab)
    if (other) {
      await act(async () => other.click())
      expect(selectedTab()).toBe(other.dataset.provider)
      await act(async () => tabs().find((t) => t.dataset.provider === startTab)!.click())
    }
    const target = rows().find((r) => r.getAttribute('aria-checked') !== 'true' && r.getAttribute('aria-disabled') !== 'true')!
    await act(async () => target.click())
    expect(onPick).toHaveBeenCalledTimes(1)
  })
})
