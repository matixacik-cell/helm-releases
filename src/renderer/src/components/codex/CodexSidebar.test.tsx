// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { localFakeBackend } from '../../lib/backend'
import { ControllerProvider } from '../../state/controller'
import { INITIAL_STATE, newChat, reducer } from '../../state/store'
import { CodexSidebar } from './CodexSidebar'
import { Dock } from './Dock'

it('hovering between chats never positions a shared highlight in the sidebar', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  try {
    let state = INITIAL_STATE
    for (const title of ['First', 'Second', 'Open']) {
      state = reducer(state, { type: 'chat/create', chat: newChat(null, state.draft, title) })
    }
    await act(async () => root.render(
      <ControllerProvider backend={localFakeBackend()} host={{}} initialState={state}>
        <CodexSidebar bodyRef={() => {}} actionsRef={() => {}} />
      </ControllerProvider>
    ))
    const rows = [...host.querySelectorAll('[data-chat-row]:not(.is-selected)')]
    expect(rows).toHaveLength(2)
    expect(rows.every((row) => row.classList.contains('sidebar-hover-row'))).toBe(true)
    // Row-local controls are free to change. A moving overlay would insert or restyle
    // an element outside the rows when the pointer crosses from one to the next.
    const changes: MutationRecord[] = []
    const observer = new MutationObserver((records) => changes.push(...records))
    observer.observe(host, { subtree: true, childList: true, attributes: true })
    for (const row of rows) {
      await act(async () => {
        for (const type of ['pointerover', 'pointermove', 'mousemove']) {
          row.dispatchEvent(new MouseEvent(type, { bubbles: true }))
        }
        await new Promise(requestAnimationFrame)
      })
    }
    observer.disconnect()
    expect(changes.filter(({ target }) => !(target as Element).closest('[data-chat-row]'))).toHaveLength(0)
    expect(host.querySelector('[data-chat-row].is-selected.sidebar-hover-row')).not.toBeNull()
    expect(host.querySelector('.is-selected [aria-current="page"]')?.getAttribute('aria-label')).toBe('Open')
  } finally {
    act(() => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})

it('keeps the workspace rail focused on primary destinations', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  try {
    await act(async () => root.render(
      <ControllerProvider backend={localFakeBackend()} host={{}} initialState={INITIAL_STATE}>
        <Dock />
      </ControllerProvider>
    ))
    const items = [...host.querySelectorAll('[data-dock-item]')]
    const ids = items.map((item) => item.getAttribute('data-dock-item'))
    // The rail: home and Extensions first, then the user's pinned areas, All areas, and the account at the foot.
    // Settings has no button of its own on the rail: it opens from the account menu.
    expect(ids.slice(0, 2)).toEqual(['home', 'skills'])
    expect(ids.slice(-2)).toEqual(['more', 'profile'])
    expect(ids).not.toContain('settings')
    expect(ids).not.toContain('automations')
    expect(host.querySelector('[data-rail-item="inbox"]')).not.toBeNull()
    expect(host.querySelector('[data-rail-capsule]')).not.toBeNull()
    expect(host.querySelector('[data-dock-item="home"]')?.getAttribute('aria-current')).toBe('page')
    for (const item of items.filter((item) => item.matches('.workspace-rail-item'))) {
      expect(item.className).not.toContain('hover:bg-')
    }
  } finally {
    act(() => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})

it('Search open over a page or a chat is the one lit row, and the old one comes back', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  try {
    const state = reducer(INITIAL_STATE, { type: 'chat/create', chat: newChat(null, INITIAL_STATE.draft, 'Open') })
    await act(async () => root.render(
      <ControllerProvider backend={localFakeBackend()} host={{}} initialState={state}>
        <CodexSidebar bodyRef={() => {}} actionsRef={() => {}} />
      </ControllerProvider>
    ))
    const lit = () => [...host.querySelectorAll('.is-active, .is-selected')].map((row) => row.textContent?.replace(/⌘.|Ctrl\+./, ''))
    const click = (find: string) => act(async () => [...host.querySelectorAll<HTMLElement>('.sidebar-action')].find((row) => row.textContent?.includes(find))!.click())
    expect(lit()).toEqual(['Open'])
    await click('Search')
    expect(lit()).toEqual(['Close search'])
    expect(host.querySelector('[aria-current="page"]')).toBeNull()
    await click('Close search')
    expect(lit()).toEqual(['Open'])
    await click('Automations')
    expect(lit()).toEqual(['Automations'])
    await click('Search')
    expect(lit()).toEqual(['Close search'])
    await click('Close search')
    expect(lit()).toEqual(['Automations'])
  } finally {
    act(() => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})
