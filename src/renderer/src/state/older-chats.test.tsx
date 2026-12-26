// @vitest-environment jsdom
/**
 * A chat saved by the version that had Roblox mode (shared/fixtures/roblox-mode/state.json, written by that
 * version's own code) opens as an ordinary one: nothing lost, nothing rewritten, no error.
 */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it } from 'vitest'
import saved from '@shared/fixtures/roblox-mode/state.json'
import { ChatView } from '../components/ChatView'
import { localFakeBackend } from '../lib/backend'
import { availableIntent, withIntent } from '../lib/intent'
import { ControllerProvider, useController, type Controller } from './controller'
import { loadState, serializeState } from './store'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
for (const k of ['ResizeObserver', 'IntersectionObserver'] as const)
  (globalThis as Record<string, unknown>)[k] ??= class { observe() {} unobserve() {} disconnect() {} takeRecords() { return [] } }
window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as never
Element.prototype.scrollTo ??= function () {}
Element.prototype.animate ??= (() => ({ finished: Promise.resolve(), cancel() {} })) as never

afterEach(() => localStorage.clear())
const tick = (ms = 30) => act(async () => new Promise((r) => setTimeout(r, ms)))

it('loads and is saved again exactly as it was', () => {
  localStorage.setItem('helm.state.v1', JSON.stringify(saved))
  const state = loadState()
  expect(state.projects).toEqual(saved.projects)
  const again = JSON.parse(serializeState(state))
  expect(again.chats.c1.timeline).toEqual(saved.chats.c1.timeline)
  expect(again.chats.c1.queue).toEqual(saved.chats.c1.queue)
})

it('draws every message and picture with no chip, and its waiting message goes out as a plain one', async () => {
  localStorage.setItem('helm.state.v1', JSON.stringify(saved))
  const initial = { ...loadState(), selectedChatId: 'c1' }
  const base = localFakeBackend({ stepMs: 0 })
  const sent: { text: string; keys: string[] }[] = []
  let ctl!: Controller
  function View() {
    ctl = useController()
    return <ChatView chat={ctl.state.chats.c1!} />
  }
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () => root.render(
    <ControllerProvider backend={{ ...base, send: (req) => (sent.push({ text: req.message.text, keys: Object.keys(req) }), base.send(req)) }} host={{}} initialState={initial}>
      <View />
    </ControllerProvider>
  ))
  await tick()
  expect(host.textContent).toContain('Make the boss slower')
  expect(host.textContent).toContain('The boss is slower now.')
  expect(host.querySelector('[data-intent-chip]')).toBeNull()
  // The steps are a fold away in a finished turn.
  await act(async () => host.querySelector<HTMLElement>('[data-worked-toggle], [data-steps-toggle]')?.click())
  await tick()
  expect(host.textContent).toContain('Edited Boss')
  expect(host.textContent).toContain('Read the console')
  const picture = host.querySelector<HTMLElement>('button[data-picture-key]')!
  expect(picture.dataset.pictureKey).toBe(`saved:${saved.chats.c1.timeline[2]!.id}`)
  await act(async () => picture.click())
  expect(document.querySelector('[data-picture-viewer]')).not.toBeNull()

  await act(async () => ctl.send('Now test it', undefined, { chatId: 'c1', intent: 'roblox' as never }))
  await tick(60)
  // The new one, then the one that was still waiting.
  expect(sent).toHaveLength(2)
  for (const { text, keys } of sent) {
    expect(text.endsWith('Now test it')).toBe(true)
    expect(text).not.toMatch(/roblox/i)
    expect(keys).not.toContain('roblox')
  }
  act(() => root.unmount())
  host.remove()
})

it('an intent this version does not know is a plain message', () => {
  expect(availableIntent('roblox')).toBeNull()
  expect(withIntent('Make the boss slower', 'roblox' as never)).toBe('Make the boss slower')
})
