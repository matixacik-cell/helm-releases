// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { DotStatus } from './data'
import { SidebarDotAvatar } from './parts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it('holds the sidebar face for 1.2 seconds and ignores a brief interruption in work', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const host = document.createElement('div')
  const root = createRoot(host)
  const pointer = { current: null }
  const render = (status: DotStatus, wentWell = false) => act(() => {
    root.render(<SidebarDotAvatar dot={{ id: 'dot', status, look: { color: 'white', shape: 'circle', character: 'owl' } }} size={55} looking={false} wentWell={wentWell} pointer={pointer} />)
  })
  const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })
  const state = () => host.querySelector('[data-blob]')?.getAttribute('data-blob-state')
  try {
    render('idle')
    render('working')
    advance(1199)
    expect(state()).toBe('idle')
    advance(1)
    expect(state()).toBe('thinking')

    advance(50)
    render('waiting')
    advance(1149)
    expect(state()).toBe('thinking')
    render('working')
    advance(1)
    expect(state()).toBe('thinking')

    render('idle')
    advance(100)
    render('working')
    advance(100)
    expect(state()).toBe('thinking')

    render('idle')
    advance(200)
    expect(state()).toBe('idle')
    advance(1200)
    expect(state()).toBe('idle')

    // Work that ended by itself: a cheer. Waiting for him, stopped or failed: none.
    render('idle', true)
    expect(state()).toBe('done')
    render('waiting', true)
    expect(state()).toBe('idle')
  } finally {
    act(() => root.unmount())
    vi.useRealTimers()
  }
})
