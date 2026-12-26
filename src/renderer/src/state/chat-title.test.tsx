// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatTitleRequest } from '@shared/ipc'
import { localFakeBackend } from '../lib/backend'
import { ControllerProvider, useController, type Controller } from './controller'
import { INITIAL_STATE } from './store'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let ctl: Controller
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  root = createRoot(document.createElement('div'))
})
afterEach(() => {
  act(() => root.unmount())
})

async function mount(generateChatTitle: (req: ChatTitleRequest) => Promise<string>) {
  const backend = localFakeBackend({ stepMs: 1, script: [{ do: 'text', text: 'Here is a plan.' }, { do: 'message-done' }] })
  function Grab() {
    ctl = useController()
    return null
  }
  await act(async () => {
    root.render(
      <ControllerProvider backend={backend} host={{ generateChatTitle }} initialState={INITIAL_STATE}>
        <Grab />
      </ControllerProvider>
    )
  })
}

const send = (text: string) => act(async () => {
  await ctl.send(text)
  await new Promise((resolve) => setTimeout(resolve, 30))
})
const title = () => ctl.selectedChat?.title

describe('chat titles', () => {
  it('skips greetings, keeps follow-ups under the first title, and only renames once for a new topic', async () => {
    const generate = vi.fn<(req: ChatTitleRequest) => Promise<string>>()
      .mockResolvedValueOnce('Vienna Weekend Plan')
      .mockResolvedValueOnce('KEEP')
      .mockResolvedValueOnce('Fix Checkout Crash')
    await mount(generate)
    await send('Hi there! 👋')
    await send('yo')
    expect(title()).toBe('New chat')
    expect(generate).not.toHaveBeenCalled()

    await send('Could you plan a weekend trip to Vienna?')
    expect(title()).toBe('Vienna Weekend Plan')
    const first = generate.mock.calls[0]?.[0]
    expect(first?.brain).toBe('claude')
    expect(first?.prompt).toContain('Here is a plan.')
    expect(first?.prompt).not.toContain('Hi there!')

    await send('Can we travel by train?')
    expect(title()).toBe('Vienna Weekend Plan')
    expect(generate.mock.calls[1]?.[0].prompt).toContain('Current title: "Vienna Weekend Plan"')
    await send('Different topic: fix the checkout crash.')
    expect(title()).toBe('Fix Checkout Crash')
    await send('Now let’s redesign the home page.')
    expect(title()).toBe('Fix Checkout Crash')
    expect(generate).toHaveBeenCalledTimes(3)
  })

  it('falls back to the first meaningful words when the model call fails', async () => {
    await mount(vi.fn().mockRejectedValue(new Error('Offline')))
    await send('hey')
    await send('   Fix the  mobile menu, please.  ')
    expect(title()).toBe('Fix the mobile menu, please.')
  })

  it('stops asking after a title change on the second turn', async () => {
    const generate = vi.fn<(req: ChatTitleRequest) => Promise<string>>()
      .mockResolvedValueOnce('Vienna Weekend Plan')
      .mockResolvedValueOnce('Fix Checkout Crash')
    await mount(generate)
    await send('Plan a weekend in Vienna.')
    await send('Different topic: fix the checkout crash.')
    await send('Now let’s redesign the home page.')
    expect(title()).toBe('Fix Checkout Crash')
    expect(generate).toHaveBeenCalledTimes(2)
  })

  it('keeps sending and gives a manual rename priority over an in-flight result', async () => {
    let finish!: (title: string) => void
    const generate = vi.fn(() => new Promise<string>((resolve) => { finish = resolve }))
    await mount(generate)
    await send('Help me design a holiday card.')
    expect(generate).toHaveBeenCalledOnce()
    expect(ctl.selectedChat?.running).toBe(false)
    expect(title()).toBe('New chat')
    await send('Make it red.')
    expect(generate).toHaveBeenCalledOnce()
    await act(async () => {
      ctl.dispatch({ type: 'chat/rename', id: ctl.selectedChat!.id, title: 'Family card' })
      finish('Holiday Card Design')
    })
    expect(title()).toBe('Family card')
    await send('What about adding snow?')
    expect(title()).toBe('Family card')
    expect(generate).toHaveBeenCalledOnce()
  })
})
