// @vitest-environment jsdom
/**
 * Switching AI mid-chat through the real controller (FakeEngine backend): Claude -> Google AI ->
 * ChatGPT -> Claude in one chat. Each AI is only ever handed its own conversation code, the one
 * that missed turns gets a recap in front of the user's message, and the user's bubbles keep only the user's words.
 */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { StartChatRequest } from '@shared/ipc'
import { RECAP_START } from '@shared/handoff'
import { localFakeBackend, type ChatBackend } from '../lib/backend'
import { ControllerProvider, useController, type Controller } from './controller'
import { INITIAL_STATE } from './store'
import { resetComposerExtras } from './composer-extras'
import type { Chat } from '../types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const chat = (over: Partial<Chat> = {}): Chat => ({ id: 'c1', projectId: null, dir: '/work', title: 'hi', brain: 'claude', model: 'sonnet', access: 'full', timeline: [], running: false, needsYou: false, createdAt: 0, updatedAt: 0, ...over })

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
  const starts: StartChatRequest[] = []
  const base = localFakeBackend({ stepMs: 0 })
  const backend: ChatBackend = { ...base, start: (req) => (starts.push(req), base.start(req)), send: (req) => (sends.push(req.message.text), base.send(req)) }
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
  return { sends, starts, get: () => ctl, chat: () => ctl.state.chats[initial.id]! }
}
const settle = () => act(async () => new Promise((r) => setTimeout(r, 60)))

describe('switching AI in one chat', () => {
  it('Claude -> Google AI -> ChatGPT -> Claude: own codes only, a recap for what each missed', async () => {
    const m = await mount(chat())
    const say = async (text: string) => {
      await act(async () => m.get().send(text))
      await settle()
    }
    const pick = (brain: 'claude' | 'cli', model: string) => act(async () => m.get().dispatch({ type: 'chat/set-model', id: 'c1', brain, model }))

    await say('hi, my colour is teal')
    expect(m.sends.at(-1)).toBe('hi, my colour is teal')
    const claudeCode = m.chat().sessionId!
    expect(m.chat().sessionOwner).toBe('claude')

    await pick('cli', 'gemini/gemini-4-carbon')
    await say('what is my colour?')
    expect(m.starts.at(-1)).toMatchObject({ brain: 'cli', model: 'gemini/gemini-4-carbon' })
    expect(m.starts.at(-1)).not.toHaveProperty('resumeSessionId')
    expect(m.sends.at(-1)!.startsWith(RECAP_START)).toBe(true)
    expect(m.sends.at(-1)).toContain('- User: hi, my colour is teal')
    expect(m.sends.at(-1)!.endsWith('\n\nwhat is my colour?')).toBe(true)
    const geminiCode = m.chat().sessionId!
    expect(m.chat().sessionOwner).toBe('cli:gemini')

    // The bug: the same brain ('cli'), another program. ChatGPT must NOT get Google AI's code.
    await pick('cli', 'chatgpt/gpt-6.2-sol')
    await say('make me a picture')
    expect(m.starts.at(-1)).toMatchObject({ brain: 'cli', model: 'chatgpt/gpt-6.2-sol' })
    expect(m.starts.at(-1)).not.toHaveProperty('resumeSessionId')
    const toChatGpt = m.sends.at(-1)!
    expect(toChatGpt).toContain('answered by Claude and Google AI')
    expect(toChatGpt).toContain('- User: hi, my colour is teal')
    expect(toChatGpt).toContain('- User: what is my colour?')
    expect(toChatGpt.endsWith('\n\nmake me a picture')).toBe(true)
    expect(m.chat().parked).toEqual({ claude: claudeCode, 'cli:gemini': geminiCode })

    // Back to Claude: its own conversation again, and only what was said since.
    await pick('claude', 'sonnet')
    await say('thanks')
    expect(m.starts.at(-1)).toMatchObject({ brain: 'claude', resumeSessionId: claudeCode })
    const toClaude = m.sends.at(-1)!
    expect(toClaude).toContain('- User: what is my colour?')
    expect(toClaude).toContain('- User: make me a picture')
    expect(toClaude).not.toContain('hi, my colour is teal')
    expect(toClaude.endsWith('\n\nthanks')).toBe(true)

    // Same AI again: no recap.
    await say('one more')
    expect(m.sends.at(-1)).toBe('one more')

    // The user's bubbles: only the user's words, each tagged with the AI it went to.
    const users = m.chat().timeline.filter((i) => i.kind === 'user')
    expect(users.map((u) => u.kind === 'user' && [u.text, u.by])).toEqual([
      ['hi, my colour is teal', 'claude'],
      ['what is my colour?', 'cli:gemini'],
      ['make me a picture', 'cli:chatgpt'],
      ['thanks', 'claude'],
      ['one more', 'claude']
    ])
    // No red line anywhere.
    expect(m.chat().timeline.some((i) => i.kind === 'error')).toBe(false)
  })

  it("an old save holding another AI's code (no owner): a switch inside 'cli' never hands it on", async () => {
    const m = await mount(chat({ brain: 'cli', model: 'gemini/gemini-4-carbon', sessionId: 'acp-old', timeline: [{ kind: 'user', id: 'u1', text: 'hello' }, { kind: 'text', id: 't1', text: 'hi', done: true }] }))
    await act(async () => m.get().dispatch({ type: 'chat/set-model', id: 'c1', brain: 'cli', model: 'chatgpt/gpt-6.2-sol' }))
    await act(async () => m.get().send('go on'))
    await settle()
    expect(m.starts.at(-1)).not.toHaveProperty('resumeSessionId')
    expect(m.chat().parked).toEqual({ 'cli:gemini': 'acp-old' })
    // Its untagged turns went to Google AI: ChatGPT hears about them.
    expect(m.sends.at(-1)).toContain('answered by Google AI')
    expect(m.sends.at(-1)).toContain('- User: hello')
    expect(m.sends.at(-1)!.endsWith('\n\ngo on')).toBe(true)
  })
})
