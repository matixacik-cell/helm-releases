// @vitest-environment jsdom
/** On Needs you one row is one reaction. Every row carries the Dots list's fill, and a click anywhere on it opens the chat. */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { localFakeBackend } from '../lib/backend'
import { ControllerProvider, useController } from '../state/controller'
import { INITIAL_STATE, newChat, type AppState } from '../state/store'
import { NeedsYouView } from './NeedsYouView'

let ctl: ReturnType<typeof useController>
function Grab() {
  ctl = useController()
  return null
}

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  const chat = (id: string, more: object) => ({ ...newChat(null, INITIAL_STATE.draft, id), id, ...more })
  const chats = Object.fromEntries([
    chat('one', { needsYou: true }),
    chat('two', { needsYou: true }),
    chat('old', { handledAt: Date.now() }),
    chat('asks', { timeline: [{ kind: 'approval', id: 'a1', toolKind: 'bash', title: 'Run the tests', state: 'waiting' }] })
  ].map((c) => [c.id, c]))
  const state = { ...INITIAL_STATE, chats, selectedChatId: null } as unknown as AppState
  await act(async () => root.render(
    <ControllerProvider backend={localFakeBackend()} host={{}} initialState={state}><Grab /><NeedsYouView /></ControllerProvider>
  ))
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

const get = (selector: string) => {
  const el = host.querySelector<HTMLElement>(selector)
  expect(el, selector).toBeTruthy()
  return el!
}
const click = (el: HTMLElement) => act(async () => el.click())
const button = (row: HTMLElement, text: string) => [...row.querySelectorAll('button')].find((b) => b.textContent!.includes(text))!

it('gives the finished, waiting and history rows the one shared fill', async () => {
  const row = get('[data-inbox-done="one"]')
  expect(row.matches('.attention-row.sidebar-hover-row')).toBe(true)
  expect(get('[data-inbox-approval="asks"] > button').matches('.attention-row.sidebar-hover-row')).toBe(true)
  // Mark done reacts too (the shared hover every button has, in a row that holds buttons); Open is the row's own click and has no patch.
  expect(row.matches('.sidebar-hover-hold')).toBe(true)
  expect(button(row, 'Open').className).toContain('[--sidebar-hover-color:transparent]')
  expect(button(row, 'Mark done').className).not.toMatch(/hover:bg-|--sidebar-hover-color/)
  await click(button(host, 'History'))
  expect(get('[data-attention-history] button').matches('.attention-row.sidebar-hover-row')).toBe(true)
})

it.each(['the row itself', 'its title', 'Open'])('opens the chat from %s', async (from) => {
  const row = get('[data-inbox-done="one"]')
  await click(from === 'Open' ? button(row, 'Open') : from === 'its title' ? row.querySelector('button')! : row)
  expect(ctl.state.selectedChatId).toBe('one')
})

it('marks done without opening', async () => {
  await click(button(get('[data-inbox-done="one"]'), 'Mark done'))
  expect(ctl.state.chats.one!.needsYou).toBe(false)
  expect(ctl.state.selectedChatId).toBeNull()
  expect(host.querySelector('[data-inbox-done="one"]')).toBeNull()
  expect(get('[data-inbox-done="two"]')).toBeTruthy()
})
