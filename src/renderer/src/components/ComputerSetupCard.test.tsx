// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { ComputerSetupState } from '@shared/computer'
import { listenForSetup } from '../features/computer/setup'
import { ComputerSetupCard } from './ComputerSetupCard'

it('renders one dismissible switch across panes, even after repeated offers or changing steps', async () => {
  let publish!: (state: ComputerSetupState) => void
  const computer = {
    onSetup(listener: typeof publish) { publish = listener },
    setup: vi.fn(async () => {}),
    setupCancel: vi.fn(async () => publish({ phase: 'cancelled' }))
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('helm', { computer })
  const container = document.createElement('div')
  const root = createRoot(container)
  const cards = () => container.querySelectorAll('[data-computer-setup]')
  try {
    listenForSetup()
    await act(async () => root.render(<><ComputerSetupCard chatId="a" /><ComputerSetupCard chatId="b" /></>))
    expect(cards()).toHaveLength(0)
    for (const chatId of ['a', 'a', 'b']) {
      act(() => publish({ chatId, step: 'screen', phase: 'offered' }))
      expect(cards()).toHaveLength(1)
      expect(container.textContent).toContain('Turn on Tinihero Computer in Screen Recording.')
      expect(container.textContent).not.toContain('Accessibility')
    }
    expect(computer.setup).not.toHaveBeenCalled()
    act(() => container.querySelector('button')!.click())
    expect(computer.setup).toHaveBeenCalledOnce()
    act(() => publish({ chatId: 'b', step: 'screen', phase: 'waiting' }))
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="Dismiss setup"]')!.click())
    expect(cards()).toHaveLength(0)
    act(() => publish({ chatId: 'b', step: 'accessibility', phase: 'offered' }))
    expect(container.textContent).toContain('Turn on Tinihero Computer in Accessibility.')
    expect(container.textContent).not.toContain('new name')
    act(() => publish({ chatId: 'b', step: 'accessibility', phase: 'offered', renamed: true }))
    expect(container.textContent).toContain("Tinihero's helper has a new name, so your Mac needs your OK once more.")
    act(() => publish({ phase: 'done' }))
    expect(cards()).toHaveLength(0)
  } finally {
    act(() => root.unmount())
    vi.unstubAllGlobals()
  }
})
