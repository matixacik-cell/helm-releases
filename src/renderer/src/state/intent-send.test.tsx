// @vitest-environment jsdom
/**
 * The composer's intent chip through the real controller (FakeEngine backend):
 * the brain gets ONE hidden line in front (both brains, the same line), the user's
 * bubble keeps only the user's text + the chip, and edit-and-resend keeps the intent.
 */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BrainId } from '@shared/engine'
import { localFakeBackend, type ChatBackend } from '../lib/backend'
import { INTENT_LINE } from '../lib/intent'
import { ControllerProvider, useController, type Controller } from './controller'
import { INITIAL_STATE } from './store'
import { resetComposerExtras } from './composer-extras'
import type { Chat } from '../types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const chat = (brain: BrainId): Chat => ({ id: 'c1', projectId: null, dir: '/work', title: 'New', brain, access: 'full', timeline: [], running: false, needsYou: false, createdAt: 0, updatedAt: 0 })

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
})

async function mount(initial: Chat) {
  const sends: string[] = []
  const base = localFakeBackend({ stepMs: 0 })
  const backend: ChatBackend = { ...base, send: (req) => (sends.push(req.message.text), base.send(req)) }
  let ctl!: Controller
  function Grab() {
    ctl = useController()
    return null
  }
  await act(async () => {
    root.render(
      <ControllerProvider backend={backend} host={{}} initialState={{ ...INITIAL_STATE, chats: { [initial.id]: initial }, selectedChatId: initial.id }}>
        <Grab />
      </ControllerProvider>
    )
  })
  return { sends, get: () => ctl, chat: () => ctl.state.chats[initial.id]! }
}
const settle = () => act(async () => new Promise((r) => setTimeout(r, 40)))

describe('intent chip: the hidden line', () => {
  for (const brain of ['claude', 'deepseek'] as const) {
    it(`${brain}: the brain gets the line + his text; the bubble keeps his text and the chip`, async () => {
      const m = await mount(chat(brain))
      await act(async () => m.get().send('A site for my bakery', undefined, { intent: 'sites' }))
      await settle()
      expect(m.sends.at(-1)).toBe(`${INTENT_LINE.sites}\n\nA site for my bakery`)
      const user = m.chat().timeline.find((i) => i.kind === 'user')!
      expect(user).toMatchObject({ kind: 'user', text: 'A site for my bakery', intent: 'sites' })
    })
  }

  it('no chip, no line', async () => {
    const m = await mount(chat('claude'))
    await act(async () => m.get().send('Just a question'))
    await settle()
    expect(m.sends.at(-1)).toBe('Just a question')
    expect(m.chat().timeline.find((i) => i.kind === 'user')).not.toHaveProperty('intent')
  })

  it('edit and resend keeps the chip and the line', async () => {
    const m = await mount(chat('claude'))
    await act(async () => m.get().send('I want an automation that runs every day at 9:00 to: check my sites', undefined, { intent: 'automation' }))
    await settle()
    const first = m.chat().timeline.find((i) => i.kind === 'user')!
    await act(async () => m.get().editMessage(m.chat(), first.id, 'I want an automation that runs every hour to: check my sites'))
    await settle()
    expect(m.sends.at(-1)).toBe(`${INTENT_LINE.automation}\n\nI want an automation that runs every hour to: check my sites`)
    const users = m.chat().timeline.filter((i) => i.kind === 'user')
    expect(users.at(-1)).toMatchObject({ intent: 'automation' })
  })
})

