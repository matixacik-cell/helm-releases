// @vitest-environment jsdom
import { createRef } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { SessionList } from './SessionList'

const setMode = vi.hoisted(() => vi.fn())
vi.mock('./mode', () => ({ useDesktopMode: () => ({ mode: 'code', setMode }) }))

it('selects Cloud sessions without navigating to Dots and restores the local task list', () => {
  const host = document.createElement('div')
  const root = createRoot(host)
  const list = createRef<HTMLDivElement>()
  try {
    flushSync(() => root.render(<SessionList workspace scrollRef={list}>Recent tasks</SessionList>))
    const local = host.querySelector<HTMLButtonElement>('[aria-label="This Mac"]')!
    const cloud = host.querySelector<HTMLButtonElement>('[aria-label="Cloud sessions"]')!
    expect(local.getAttribute('aria-selected')).toBe('true')
    flushSync(() => cloud.click())
    expect(cloud.getAttribute('aria-selected')).toBe('true')
    expect(list.current?.hidden).toBe(true)
    const notice = host.querySelector('[role="status"]')
    expect(notice?.firstChild?.textContent).toBe('Cloud sessions')
    expect(notice?.lastChild?.textContent).toBe('Coming soon.')
    flushSync(() => local.click())
    expect(host.querySelector('[role="status"]')).toBeNull()
    expect(list.current?.hidden).toBe(false)
    expect(local.getAttribute('aria-selected')).toBe('true')
    expect(setMode).not.toHaveBeenCalled()
  } finally {
    root.unmount()
  }
})
