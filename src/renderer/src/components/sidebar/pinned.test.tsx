// @vitest-environment jsdom
/**
 * Pinned chats get their own Pinned section, folding like a project; hidden
 * while nothing is pinned.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ControllerProvider, useController } from '../../state/controller'
import { INITIAL_STATE, newChat, reducer, type AppState } from '../../state/store'
import { localFakeBackend } from '../../lib/backend'
import { PinnedSection } from './sections'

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

let pin: (id: string, pinned: boolean) => void = () => {}
function Probe() {
  const { dispatch } = useController()
  pin = (id, pinned) => dispatch({ type: 'chat/pin', id, pinned })
  return <PinnedSection renderChats={(chats) => chats.map((c) => <div key={c.id} data-chat-row={c.id}>{c.title}</div>)} />
}

async function mount(state: AppState) {
  await act(async () => {
    root.render(
      <ControllerProvider backend={localFakeBackend({ stepMs: 0 })} host={{}} initialState={state}>
        <Probe />
      </ControllerProvider>
    )
  })
}
const wait = (ms: number) => act(async () => new Promise((r) => setTimeout(r, ms)))

describe('Pinned section', () => {
  it('shows pinned chats, folds and unfolds like a project, and leaves when nothing is pinned', async () => {
    let s = INITIAL_STATE
    const a = newChat(null, s.draft, 'Pinned one')
    const b = newChat(null, s.draft, 'Loose one')
    s = reducer(reducer(s, { type: 'chat/create', chat: a }), { type: 'chat/create', chat: b })
    await mount(s)
    expect(document.querySelector('[data-pinned-section]')).toBeNull()

    await act(async () => pin(a.id, true))
    expect(document.querySelector('[data-pinned-section]')).not.toBeNull()
    expect([...document.querySelectorAll('[data-pinned-section] [data-chat-row]')].map((r) => r.getAttribute('data-chat-row'))).toEqual([a.id])

    const toggle = document.querySelector<HTMLButtonElement>('[data-pinned-toggle]')!
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    await act(async () => toggle.click())
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    await wait(220)
    expect(document.querySelector('[data-pinned-section] [data-chat-row]')).toBeNull()
    await act(async () => toggle.click())
    expect(document.querySelector('[data-pinned-section] [data-chat-row]')).not.toBeNull()

    await act(async () => pin(a.id, false))
    await wait(220)
    expect(document.querySelector('[data-pinned-section]')).toBeNull()
  })
})
