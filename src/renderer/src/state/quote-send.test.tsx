// @vitest-environment jsdom
/**
 * Select-and-ask through the real controller (FakeEngine backend): the brain
 * gets the "> quoted" blocks before the user's message, the user's bubble keeps the user's text
 * with the quotes beside it, and queue + edit-and-resend keep them.
 */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { localFakeBackend, type ChatBackend } from '../lib/backend'
import { MAX_QUOTE } from '../lib/quote'
import { ControllerProvider, useController, type Controller } from './controller'
import { INITIAL_STATE } from './store'
import type { Chat } from '../types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const chat = (): Chat => ({ id: 'c1', projectId: null, dir: '/work', title: 'New', brain: 'claude', access: 'full', timeline: [], running: false, needsYou: false, createdAt: 0, updatedAt: 0 })

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

async function mount(running = false) {
  const sends: string[] = []
  const base = localFakeBackend({ stepMs: 0 })
  const backend: ChatBackend = { ...base, send: (req) => (sends.push(req.message.text), base.send(req)) }
  let ctl!: Controller
  function Grab() {
    ctl = useController()
    return null
  }
  const c = { ...chat(), running }
  await act(async () => {
    root.render(
      <ControllerProvider backend={backend} host={{}} initialState={{ ...INITIAL_STATE, chats: { [c.id]: c }, selectedChatId: c.id }}>
        <Grab />
      </ControllerProvider>
    )
  })
  return { sends, get: () => ctl, chat: () => ctl.state.chats[c.id]! }
}
const settle = () => act(async () => new Promise((r) => setTimeout(r, 40)))
const users = (c: Chat) => c.timeline.filter((i) => i.kind === 'user')

describe('select-and-ask: sending quotes', () => {
  it('the brain gets the quotes first, the bubble keeps the user\'s text + quotes', async () => {
    const m = await mount()
    await act(async () => m.get().send('what does this mean?', undefined, { quotes: ['Press ⌘J on your keyboard.', 'Type q when done.'] }))
    await settle()
    expect(m.sends.at(-1)).toBe('> Press ⌘J on your keyboard.\n\n> Type q when done.\n\nwhat does this mean?')
    expect(users(m.chat())[0]).toMatchObject({ text: 'what does this mean?', quotes: ['Press ⌘J on your keyboard.', 'Type q when done.'] })
  })

  it('a very long quote goes out trimmed with a note, and the bubble stores the trimmed one', async () => {
    const m = await mount()
    const long = 'word '.repeat(2000).trim()
    await act(async () => m.get().send('summarise', undefined, { quotes: [long] }))
    await settle()
    const sent = m.sends.at(-1)!
    expect(sent).toMatch(/\n> \[\.\.\. [\d,]+ more characters trimmed\]\n\nsummarise$/)
    const stored = (users(m.chat())[0] as { quotes?: string[] }).quotes![0]!
    expect(stored.length).toBeLessThan(MAX_QUOTE + 60)
  })

  it('no quotes, no block', async () => {
    const m = await mount()
    await act(async () => m.get().send('hi'))
    await settle()
    expect(m.sends.at(-1)).toBe('hi')
    expect(users(m.chat())[0]).not.toHaveProperty('quotes')
  })

  it('edit and resend keeps the quotes', async () => {
    const m = await mount()
    await act(async () => m.get().send('why?', undefined, { quotes: ['the bit'] }))
    await settle()
    const first = users(m.chat())[0]!
    await act(async () => m.get().editMessage(m.chat(), first.id, 'why exactly?'))
    await settle()
    expect(m.sends.at(-1)).toBe('> the bit\n\nwhy exactly?')
    expect(users(m.chat()).at(-1)).toMatchObject({ text: 'why exactly?', quotes: ['the bit'] })
  })

  it('a queued message keeps its quotes', async () => {
    const m = await mount(true)
    await act(async () => m.get().queueMessage('later', undefined, { quotes: ['queued bit'] }))
    expect(m.chat().queue?.[0]).toMatchObject({ text: 'later', quotes: ['queued bit'] })
  })
})
