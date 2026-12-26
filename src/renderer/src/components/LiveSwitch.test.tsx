// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { VoiceOwner, VoiceStatus } from '@shared/live-voice'
import { localFakeBackend } from '../lib/backend'
import { setPlatform } from '../lib/platform'
import { ControllerProvider, useController, type Controller } from '../state/controller'
import { INITIAL_STATE } from '../state/store'
import { SectionsHome } from './codex/SectionsHome'
import { Composer } from './Composer'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const idle: VoiceStatus = { state: 'idle', minutes: 0 }
const container = document.createElement('div')
let root: ReturnType<typeof createRoot>
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  setPlatform('darwin')
})

async function mount(projectId: string | null, initial: VoiceStatus | null = idle) {
  let status = initial
  const toggle = vi.fn(async (owner: VoiceOwner) => {
    status = { ...idle, chatId: owner.chatId, access: owner.access }
  })
  vi.stubGlobal('helm', { liveVoice: {
    status: async () => status, onStatus: () => () => {}, toggle,
    context: vi.fn(), onLevel: () => () => {}
  } })
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() })
  const state = {
    ...INITIAL_STATE, activeProjectId: projectId, selectedChatId: null,
    projects: [{ id: 'site', name: 'Site', path: '/work/site', color: '#000' }],
    draft: { ...INITIAL_STATE.draft, brain: 'claude' as const, access: 'ask' as const },
    settings: { ...INITIAL_STATE.settings, models: { ...INITIAL_STATE.settings.models, claude: { model: 'opus', effort: 'high' as const } } }
  }
  let ctl!: Controller
  function Screen() {
    ctl = useController()
    const chat = ctl.selectedChat
    return chat ? <Composer chatId={chat.id} brain={chat.brain} access={chat.access} running={false} placeholder="Message" /> : <SectionsHome />
  }
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => root.render(<ControllerProvider backend={localFakeBackend({ stepMs: 0 })} host={{}} initialState={state}><Screen /></ControllerProvider>))
  const button = () => container.querySelector<HTMLButtonElement>('[role=switch][aria-label=Live]')!
  expect(button().closest('[data-home-composer]')).toBeTruthy()
  expect(button().getAttribute('aria-checked')).toBe('false')
  return { toggle, get: () => ctl, click: () => act(async () => button().click()), button }
}

it.each([null, 'site'])('opens one local Live chat before speech, project %s', async projectId => {
  const { get, toggle, click, button } = await mount(projectId)
  const id = get().reserveDraft()
  await click()
  expect(Object.keys(get().state.chats)).toEqual([id])
  const chat = get().selectedChat!
  expect(chat).toMatchObject({ id, projectId, brain: 'claude', access: 'ask', model: 'opus', effort: 'high', timeline: [] })
  expect(chat.goal).toBeUndefined()
  expect(chat.remote).toBeUndefined()
  expect(toggle).toHaveBeenCalledOnce()
  expect(toggle).toHaveBeenCalledWith(expect.objectContaining({ chatId: id, access: 'ask', brain: 'claude', model: 'opus' }), expect.any(Number))
  expect(button().getAttribute('aria-checked')).toBe('true')
  expect(container.querySelector('[data-live-bar]')).toBeTruthy()
})

it.each(['win32', 'darwin'])('explains unavailable Live on %s without creating a chat', async platform => {
  setPlatform(platform)
  const { get, toggle, click } = await mount(null, null)
  await click()
  expect(get().toast).toMatch(/Mac only|Computer use/)
  expect(get().selectedChat).toBeNull()
  expect(toggle).not.toHaveBeenCalled()
})

it('keeps the microphone permission card on home', async () => {
  await mount(null, { ...idle, denied: true })
  expect(container.textContent).toContain('Open Privacy')
})
