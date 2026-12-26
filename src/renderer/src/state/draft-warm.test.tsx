// @vitest-environment jsdom
/** The New Chat screen starts a brain ahead of the first message, under a reserved id the new chat then takes. */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SendRequest, StartChatRequest } from '@shared/ipc'
import { localFakeBackend, type ChatBackend } from '../lib/backend'
import { ControllerProvider, useController, type Controller } from './controller'
import { INITIAL_STATE } from './store'
import { resetComposerExtras } from './composer-extras'
import { clearDraftCopy, setDraftCopy } from '../features/copies/api'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  resetComposerExtras()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  clearDraftCopy()
})

const project = { id: 'p1', name: 'site', path: '/work/site', color: '#000' }

async function mount(extra: Partial<typeof INITIAL_STATE> = {}, withWarm = true, pilot: Partial<ChatBackend> = {}) {
  const warms: StartChatRequest[] = []
  const starts: StartChatRequest[] = []
  const base = localFakeBackend({ stepMs: 1 })
  const backend: ChatBackend = {
    ...base, ...pilot,
    start: (req) => (starts.push(req), base.start(req)),
    ...(withWarm ? { warm: async (req: StartChatRequest) => void warms.push(req) } : {})
  }
  let ctl!: Controller
  function Grab() {
    ctl = useController()
    return null
  }
  await act(async () => {
    root.render(
      <ControllerProvider backend={backend} host={{}} initialState={{ ...INITIAL_STATE, projects: [project], activeProjectId: 'p1', selectedChatId: null, ...extra }}>
        <Grab />
      </ControllerProvider>
    )
  })
  return { warms, starts, get: () => ctl }
}
const type = () =>
  act(async () => {
    const box = container.querySelector('textarea') ?? container.appendChild(document.createElement('textarea'))
    box.value += 'h'
    box.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'h' }))
  })
const focusBox = () =>
  act(async () => {
    const box = document.createElement('textarea')
    container.appendChild(box)
    box.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
  })

describe('New Chat screen', () => {
  it('sitting on it starts nothing', async () => {
    const { warms } = await mount()
    await act(async () => new Promise((r) => setTimeout(r, 30)))
    expect(warms).toEqual([])
  })
  it('typing asks for a brain in the workspace', async () => {
    const { warms } = await mount()
    await type()
    expect(warms).toHaveLength(1)
    expect(warms[0]).toMatchObject({ brain: INITIAL_STATE.draft.brain, projectDir: '/work/site', access: INITIAL_STATE.draft.access })
    expect(warms[0]!.chatId).toBeTruthy()
    expect(warms[0]!.resumeSessionId).toBeUndefined()
  })
  it('focusing the message box asks too; other focus does not', async () => {
    const { warms } = await mount()
    await act(async () => void window.dispatchEvent(new FocusEvent('focusin')))
    expect(warms).toHaveLength(0)
    await focusBox()
    expect(warms).toHaveLength(1)
  })
  it('the first message creates the chat under the reserved id, with the same choices', async () => {
    const { warms, starts, get } = await mount()
    await type()
    await act(async () => get().send('hello'))
    expect(starts).toHaveLength(1)
    const [warm] = warms
    const [start] = starts
    expect(start!.chatId).toBe(warm!.chatId)
    expect(get().state.chats[warm!.chatId!]).toBeTruthy()
    for (const key of ['brain', 'projectDir', 'access', 'model', 'effort'] as const) expect(start![key]).toEqual(warm![key])
  })
  it('a model on the user\'s own key says so, as the message will, or the early start is refused', async () => {
    const model = 'helm-custom/bleeding_edge'
    const { warms, starts, get } = await mount({
      draft: { ...INITIAL_STATE.draft, brain: 'deepseek' },
      settings: { ...INITIAL_STATE.settings, models: { ...INITIAL_STATE.settings.models, deepseek: { model, keyModel: model, effort: 'medium' } } }
    })
    await type()
    await act(async () => get().send('hello'))
    expect(warms[0]).toMatchObject({ model, keyModel: model })
    expect(starts[0]).toMatchObject({ chatId: warms[0]!.chatId, model, keyModel: model, effort: warms[0]!.effort })
  })
  it('the reserved id is used once', async () => {
    const { warms, starts, get } = await mount()
    await type()
    await act(async () => get().send('one'))
    await act(async () => get().dispatch({ type: 'task/new' } as never))
    await act(async () => new Promise((r) => setTimeout(r, 40)))
    await act(async () => get().send('two'))
    const [first, second] = starts
    expect(first!.chatId).toBe(warms[0]!.chatId)
    expect(second!.chatId).not.toBe(first!.chatId)
  })
  it('a message with nothing typed first gets a normal new id', async () => {
    const { starts, get } = await mount()
    await act(async () => get().send('hello'))
    expect(starts).toHaveLength(1)
    expect(starts[0]!.chatId).toBeTruthy()
  })
  it('no workspace selected: nothing to start in', async () => {
    const { warms } = await mount({ activeProjectId: null })
    await type()
    expect(warms).toEqual([])
  })
  it('own copy chosen: not started in the project', async () => {
    setDraftCopy('p1', true)
    const { warms } = await mount()
    await type()
    expect(warms).toEqual([])
  })
  it('not on the New Chat screen', async () => {
    const { warms } = await mount({ settingsPage: 'general' as never })
    await type()
    expect(warms).toEqual([])
  })
  it('asks at most every 15 seconds while typing', async () => {
    const { warms } = await mount()
    await type()
    await type()
    await type()
    expect(warms).toHaveLength(1)
  })
  it('works without the real app (no warm in the backend)', async () => {
    const { starts, get } = await mount({}, false)
    await type()
    await act(async () => get().send('hello'))
    expect(starts).toHaveLength(1)
  })
})

it.each(['open Safari', 'yes do it', 'use these values', 'here’s the text', 'make it shorter'])(
  'sends %s only to the selected Claude model with Live enabled', async text => {
    const sent: SendRequest[] = []
    const typed = vi.fn(async () => ({ kind: 'done' }))
    const warmPilot = vi.fn()
    // These are the old backend hooks. Keep spies here to catch accidental calls.
    const backend = { typed, warmPilot, send: async (req: SendRequest) => { sent.push(req) } }
    const { get, starts } = await mount({
      draft: { ...INITIAL_STATE.draft, brain: 'claude' },
      settings: { ...INITIAL_STATE.settings,
        computer: { ...INITIAL_STATE.settings.computer, enabled: true, live: true },
        models: { ...INITIAL_STATE.settings.models, claude: { model: 'opus', effort: 'high' } }
      }
    }, true, backend)
    const box = document.createElement('textarea')
    box.dataset.composer = ''
    box.value = text
    container.appendChild(box)
    box.dispatchEvent(new Event('input', { bubbles: true }))
    await act(async () => get().send(text))
    expect(typed).not.toHaveBeenCalled()
    expect(warmPilot).not.toHaveBeenCalled()
    expect(starts).toMatchObject([{ brain: 'claude', model: 'opus', effort: 'high' }])
    expect(sent).toHaveLength(1)
    expect(sent[0]!.message.text).toBe(text)
  }
)

it.each([
  ['an email in a writing request', 'My email is alex@fern.example, write the contract.'],
  ['a phone number', 'My phone number is +1 202 555 0146.'],
  ['a pasted timestamp', 'Worker failed\ntimestamp=1700000000004\nHelp me interpret this log.'],
  ['an order number', 'Check this invoice for order 9000000000001.'],
  ['a saved email', 'Open my contacts and find alex@fern.example']
])('passes %s to the selected chat unchanged with Live enabled', async (_, text) => {
  const sent: string[] = []
  const { get } = await mount({
    settings: { ...INITIAL_STATE.settings, computer: { ...INITIAL_STATE.settings.computer, enabled: true, live: true } }
  }, true, { send: async (req) => { sent.push(req.message.text) } })
  await act(async () => get().send(text))
  expect(sent).toEqual([text])
  const chat = get().state.chats[get().state.selectedChatId!]
  expect(chat?.timeline.find(item => item.kind === 'user')?.text).toBe(text)
})
