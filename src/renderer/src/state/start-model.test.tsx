// @vitest-environment jsdom
/** new people start on a model they really connected; everyone else's start stays as it is. */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BrainId } from '@shared/engine'
import { applyBrainSetup } from '@shared/models'
import type { BrainSetup } from '@shared/providers'
import { DEFAULT_SETTINGS, normalizeSettings, type HelmSettings } from '@shared/settings'
import type { StartModel } from '@shared/start-model'
import { SectionsHome } from '../components/codex/SectionsHome'
import { localFakeBackend } from '../lib/backend'
import type { Chat } from '../types'
import { ControllerProvider, useController, type Controller } from './controller'
import { INITIAL_STATE, type AppState } from './store'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const none: BrainSetup = { claude: { path: null, loggedIn: false, auth: 'login' }, keys: [], gate: false, custom: null, pi: true, gitBash: true }
const claude: BrainSetup['claude'] = { path: '/ZZ-TEST/claude', loggedIn: true, auth: 'login' }
const key = (provider: 'zai' | 'openai', id: string): Partial<BrainSetup> => ({ keys: [provider], keyTails: { [provider]: 'TEST' }, apiKeys: [{ provider, tail: 'TEST', models: [{ id, label: id, hint: '' }] }] })
const glm = key('zai', 'glm-5.4')
const openai = key('openai', 'gpt-6.2-sol')
const server: Partial<BrainSetup> = { keys: ['custom'], custom: { baseUrl: 'http://localhost:9/v1', model: 'zz-test', label: 'ZZ Test' } }
const kimi: Partial<BrainSetup> = { subscriptions: { kimi: { installed: true, connected: true, models: [{ id: 'kimi-code/k3.1-pro', label: 'K3.1 Pro', hint: '' }] } } }

let root: Root
let ctl: Controller
let tell: (setup: BrainSetup) => void
beforeEach(() => {
  localStorage.clear()
  root = createRoot(document.body.appendChild(document.createElement('div')))
})
afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ''
  applyBrainSetup({ ...none, claude, gate: true })
})

const Probe = () => { ctl = useController(); return null }
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)) })
const settingsWith = (startModel?: StartModel, over: Partial<HelmSettings['general']> = {}, models: Partial<HelmSettings['models']> = {}): HelmSettings => ({
  ...DEFAULT_SETTINGS, profile: { ...DEFAULT_SETTINGS.profile, onboarded: true },
  general: { ...DEFAULT_SETTINGS.general, ...over, ...(startModel ? { startModel } : {}) }, models: { ...DEFAULT_SETTINGS.models, ...models }
})

/** Opens the start page on this computer; Claude's health is what a computer without it says. */
async function open(brains: BrainSetup, settings: HelmSettings, state: Partial<AppState> = {}) {
  const backend = localFakeBackend({ stepMs: 0 })
  const health = async (brain: BrainId) => ({ ok: brain !== 'claude', detail: 'ZZ', checkedAt: 1 })
  await act(async () => {
    root.render(
      <ControllerProvider backend={{ ...backend, health }} host={{ brainSetup: async () => brains, onBrainsChanged: (l) => { tell = l; return () => {} } }}
        initialState={{ ...INITIAL_STATE, ...state, settings, draft: { brain: settings.general.defaultBrain, access: 'full' } }}>
        <Probe /><SectionsHome />
      </ControllerProvider>
    )
  })
  await settle()
}
const connect = async (setup: BrainSetup) => { act(() => tell(setup)); await settle() }
const start = () => {
  const { settings, draft } = ctl.state
  const brain = settings.general.defaultBrain
  return { brain, model: settings.models[brain].model, how: settings.general.startModel, draft: draft.brain }
}
const button = () => document.querySelector<HTMLButtonElement>('[data-composer-model]')!
const menuMakers = () => [...document.querySelectorAll<HTMLElement>('[data-picker-provider]')].map((g) => g.dataset.pickerProvider)
const pick = (brain: BrainId, model: string) => act(() => ctl.dispatch({ type: 'chat/set-model', id: null, brain, model, billKey: brain === 'deepseek' }))

describe('nothing connected', () => {
  it('names no model and shows no Offline; the button opens the menu, where every maker can be connected', async () => {
    await open(none, settingsWith('none'))
    expect(button().textContent).toBe('Connect a model')
    expect(document.body.textContent).not.toMatch(/Claude|Opus|Offline|Working with/)
    act(() => button().click())
    expect(menuMakers()).toEqual(['DeepSeek', 'Kimi', 'MiniMax', 'GLM', 'Qwen', 'Anthropic', 'ChatGPT', 'Gemini', 'Grok', 'Mistral', 'Groq'])
    expect(ctl.state.settingsPage).toBeNull()
    act(() => button().click())
    await settle()
    expect(button().getAttribute('aria-expanded')).toBe('false')
  })

  it('the other looks have no such menu: there the button opens Settings', async () => {
    const settings = settingsWith('none')
    await open(none, { ...settings, appearance: { ...settings.appearance, look: 'standard' } })
    act(() => button().click())
    expect(ctl.state.settingsPage).toBe('subscriptions')
    await settle()
  })

  it('the model name on the start page leads there too', async () => {
    await open(none, settingsWith('none'))
    const home = document.querySelector<HTMLButtonElement>('[data-home-model]')!
    expect(home.textContent).toBe('Connect a model')
    act(() => home.click())
    expect(menuMakers()).toContain('Kimi')
    await settle()
  })

  it('an own key that was removed leaves no model behind', async () => {
    await open(none, settingsWith('picked', { defaultBrain: 'deepseek' }, { deepseek: { model: 'zai/glm-5.4', keyModel: 'zai/glm-5.4', effort: 'low' } }))
    expect(button().textContent).toBe('Connect a model')
  })
})

describe('the first thing connected later', () => {
  it.each([
    ['a key', glm, 'deepseek', 'zai/glm-5.4'],
    ['a Kimi login', kimi, 'cli', 'kimi/kimi-code/k3.1-pro'],
    ['an own server', server, 'deepseek', 'helm-custom/zz-test'],
    ['Claude', { claude }, 'claude', 'opus']
  ] as [string, Partial<BrainSetup>, BrainId, string][])('%s becomes the start and the open draft', async (_name, over, brain, model) => {
    await open(none, settingsWith('none'))
    await connect({ ...none, ...over })
    expect(start()).toEqual({ brain, model, how: 'auto', draft: brain })
    expect(button().textContent).not.toContain('Connect a model')
    expect(normalizeSettings(ctl.state.settings).general.startModel).toBe('auto')
  })

  it('a key is kept as his own, so chats may use it', async () => {
    await open(none, settingsWith('none'))
    await connect({ ...none, ...glm })
    expect(ctl.state.settings.models.deepseek.keyModel).toBe('zai/glm-5.4')
  })

  it('connected while the app was closed counts too', async () => {
    await open({ ...none, ...glm }, settingsWith('none'))
    expect(start()).toMatchObject({ model: 'zai/glm-5.4', draft: 'deepseek' })
  })

  it('a second connection moves nothing', async () => {
    await open(none, settingsWith('none'))
    await connect({ ...none, ...openai })
    await connect({ ...none, ...openai, ...kimi })
    expect(start()).toMatchObject({ model: 'openai/gpt-6.2-sol', draft: 'deepseek' })
  })

  it('the model he clicked in the menu wins over the one Tinihero would take', async () => {
    await open(none, settingsWith('none'))
    pick('claude', 'sonnet')
    await connect({ ...none, ...glm, claude })
    expect(start()).toEqual({ brain: 'claude', model: 'sonnet', how: 'picked', draft: 'claude' })
  })
})

describe('a start that worked', () => {
  const onGlm = () => settingsWith('auto', { defaultBrain: 'deepseek' }, { deepseek: { model: 'zai/glm-5.4', keyModel: 'zai/glm-5.4', effort: 'low' } })

  it('is replaced when its key is gone and something new comes', async () => {
    await open({ ...none, ...glm }, onGlm())
    await connect(none)
    expect(button().textContent).toBe('Connect a model')
    await connect({ ...none, ...kimi })
    expect(start()).toMatchObject({ brain: 'cli', model: 'kimi/kimi-code/k3.1-pro', draft: 'cli' })
  })

  it('Claude away for a moment stays, says Offline, and what was connected already does not take over', async () => {
    await open({ ...none, claude }, settingsWith('auto'))
    await connect(none)
    expect(button().textContent).toContain('Offline')
    await connect({ ...none, claude, ...glm })
    await connect({ ...none, ...glm })
    expect(start()).toEqual({ brain: 'claude', model: 'opus', how: 'auto', draft: 'claude' })
    expect(button().textContent).toContain('Offline')
  })

  it('a model he picked in the message box is never changed', async () => {
    await open({ ...none, claude }, settingsWith('auto'))
    pick('claude', 'sonnet')
    expect(start().how).toBe('picked')
    await connect(none)
    await connect({ ...none, ...glm })
    expect(start()).toMatchObject({ brain: 'claude', model: 'sonnet', draft: 'claude' })
  })

  it('another setting is not a pick', async () => {
    await open({ ...none, claude }, settingsWith('auto'))
    act(() => ctl.dispatch({ type: 'settings/set', settings: { ...ctl.state.settings, general: { ...ctl.state.settings.general, dockBadge: false } } }))
    expect(start().how).toBe('auto')
  })
})

describe('a profile from before this', () => {
  const used = { id: 'c1', title: 'T', projectId: null, brain: 'claude', access: 'full', timeline: [], running: false, createdAt: 1, updatedAt: 1, sessionId: 's1' } as unknown as Chat
  const same = async (first: BrainSetup, settings: HelmSettings, state: Partial<AppState> = {}) => {
    await open(first, settings, state)
    await connect(none)
    await connect({ ...none, ...glm })
    expect(ctl.state.settings).toEqual({ ...settings, general: { ...settings.general, startModel: 'picked' } })
  }
  it('with a working Claude stays', () => same({ ...none, claude }, settingsWith()))
  it('with a picked model stays, also while it is away', () => same(none, settingsWith(undefined, {}, { claude: { model: 'sonnet', effort: 'max' } })))
  it('that used Claude stays, also when Claude is away at the first start', () => same(none, settingsWith(), { chats: { c1: used } }))
  it('that runs on ChatGPT without having set it stays', () => same({ ...none, subscriptions: { chatgpt: { installed: true, connected: true } } }, settingsWith()))
  it('with nothing connected and nothing picked is like a new one', async () => {
    await open(none, settingsWith())
    expect(button().textContent).toBe('Connect a model')
    await connect({ ...none, ...kimi })
    expect(start()).toMatchObject({ brain: 'cli', draft: 'cli' })
  })
})
