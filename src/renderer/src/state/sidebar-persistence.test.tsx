// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { localFakeBackend } from '../lib/backend'
import { ControllerProvider, useController, type Controller } from './controller'
import { INITIAL_STATE, loadState } from './store'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let controller: Controller

function CaptureController() {
  controller = useController()
  return null
}

beforeEach(async () => {
  vi.useFakeTimers()
  localStorage.clear()
  root = createRoot(document.createElement('div'))
  await act(async () => {
    root.render(
      <ControllerProvider backend={localFakeBackend()} host={{}} initialState={INITIAL_STATE} persist>
        <CaptureController />
      </ControllerProvider>
    )
  })
  // Let the first save settle so the next change has to schedule its own.
  await act(async () => vi.advanceTimersByTimeAsync(1500))
})

afterEach(() => {
  act(() => root.unmount())
  vi.useRealTimers()
  localStorage.clear()
})

it('saves a sidebar-only project change after the app goes quiet', async () => {
  const group = { id: 'clients', name: 'Clients', color: '#a98bf2' }
  act(() => controller.dispatch({ type: 'group/add', group }))
  await act(async () => vi.advanceTimersByTimeAsync(1500))
  expect(loadState().groups).toEqual([group])
})

it('saves the Pinned section fold when the window closes before the debounce', () => {
  act(() => controller.dispatch({ type: 'pinned/toggle' }))
  window.dispatchEvent(new Event('pagehide'))
  expect(loadState().pinnedCollapsed).toBe(true)
})
