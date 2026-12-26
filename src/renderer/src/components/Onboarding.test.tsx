// @vitest-environment jsdom
/** The welcome: what the scan shows and may never do, the set-up chat with nothing connected, and what new chats and the Hero then start on. */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { applyBrainSetup } from '@shared/models'
import type { BrainSetup } from '@shared/providers'
import { DEFAULT_SETTINGS, normalizeSettings, type HelmSettings } from '@shared/settings'
import { Onboarding } from './Onboarding'
import { ControllerProvider, useController, type Controller, type HostBridge } from '../state/controller'
import { INITIAL_STATE } from '../state/store'
import { localFakeBackend } from '../lib/backend'
import { startChoices, startPicks } from './onboarding/model'
import { FRESH, changeWelcome, forgetWelcome, setWelcome, useWelcome, welcomeDraft } from './onboarding/draft'
import { SCAN_LIMIT_MS, resetScan } from './onboarding/sources'
import { SetupActions } from './onboarding/SetupChat'
import { keptKeyOut, openSetupChat } from './onboarding/setup-chat'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const setup = (over: Partial<BrainSetup> = {}): BrainSetup => ({
  claude: { path: '/ZZ-TEST/claude', loggedIn: true, auth: 'login' }, keys: [], gate: false, custom: null, pi: true, gitBash: true, ...over
})
const pasted = (provider: 'zai' | 'openai', ...ids: string[]) => ({ provider, tail: '7878', models: ids.map((id) => ({ id, label: id, hint: '' })) })

let root: Root
beforeEach(() => {
  localStorage.clear()
  forgetWelcome()
  resetScan()
  root = createRoot(document.body.appendChild(document.createElement('div')))
})
afterEach(() => {
  act(() => root.unmount())
  vi.useRealTimers()
  document.body.innerHTML = ''
  applyBrainSetup(setup({ gate: true }))
})

const NO_CLAUDE: BrainSetup['claude'] = { path: null, loggedIn: false, auth: 'login' }
const server = { baseUrl: 'http://localhost:9/v1', model: 'zz-test', label: 'ZZ Test' }
const chatgpt = { installed: true, connected: true, models: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', hint: '' }] }
const kimi = { installed: true, connected: true, models: [{ id: 'kimi-code/k3.1-pro', label: 'K3.1 Pro', hint: '' }] }

const press = (selector: string) => act(async () => { document.querySelector<HTMLButtonElement>(selector)!.click(); await new Promise((r) => setTimeout(r, 20)) })
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)) })
const show = (host: HostBridge, what = <Onboarding onDone={() => undefined} />, persist = false) => act(async () => root.render(
  <ControllerProvider backend={localFakeBackend({ stepMs: 0 })} host={host} initialState={INITIAL_STATE} persist={persist}>{what}</ControllerProvider>
))
const row = (id: string) => document.querySelector<HTMLElement>(`[data-source="${id}"]`)!
const NOTHING: Partial<BrainSetup> = { claude: { path: null, loggedIn: false, auth: 'login' } }

/** From step 2 to the end on this setup, without a Hero. Returns the settings that were saved. */
async function finish(brains: BrainSetup): Promise<HelmSettings> {
  let saved: HelmSettings = DEFAULT_SETTINGS
  const host = {
    brainSetup: async () => brains,
    finishOnboarding: async (name: string) => ({ ...DEFAULT_SETTINGS, profile: { ...DEFAULT_SETTINGS.profile, name, onboarded: true } }),
    saveSettings: vi.fn(async (s: HelmSettings) => (saved = s))
  }
  setWelcome({ ...FRESH, you: 'Morgan', step: 'connect' })
  await show(host, undefined, true)
  await settle()
  await press('[data-welcome-next]')
  expect(document.querySelector('[data-onboarding="hero"]')).not.toBeNull()
  expect(host.saveSettings).not.toHaveBeenCalled()
  await press('[data-welcome-skip]')
  // Settings are written a moment after the last change.
  await act(async () => { await new Promise((r) => setTimeout(r, 700)) })
  expect(host.saveSettings).toHaveBeenCalled()
  expect(saved.profile).toMatchObject({ name: 'Morgan', onboarded: true })
  expect(welcomeDraft()).toBeNull()
  return saved
}

it('every row answers for itself, none waits longer than 8 seconds, and a late answer still connects', async () => {
  vi.useFakeTimers()
  let brains = setup(NOTHING)
  let changed: (b: BrainSetup) => void = () => undefined
  const tell = (over: Partial<BrainSetup>) => { brains = { ...brains, ...over }; changed(brains) }
  const answers: Record<string, () => void> = {}
  setWelcome({ ...FRESH, step: 'connect' })
  await show({
    brainSetup: async () => brains,
    onBrainsChanged: (l) => { changed = l; return () => undefined },
    scanAi: (what) => new Promise((done) => { answers[what] = done })
  })
  expect(Object.keys(answers).sort()).toEqual(['chatgpt', 'claude', 'copilot', 'gemini', 'kimi', 'local'])
  expect(row('chatgpt').textContent).toContain('Checking')
  await act(async () => { tell({ subscriptions: { chatgpt } }); answers.chatgpt!(); answers.gemini!(); await vi.advanceTimersByTimeAsync(50) })
  expect(row('chatgpt').textContent).toContain('Connected')
  expect(row('gemini').textContent).toContain('Log in')
  expect(row('claude').textContent).toContain('Checking')
  expect(document.querySelector('[data-welcome-next]')!.textContent).toBe('Continue')
  await act(async () => { await vi.advanceTimersByTimeAsync(SCAN_LIMIT_MS) })
  expect(SCAN_LIMIT_MS).toBe(8000)
  expect(document.body.textContent).not.toContain('Checking')
  expect(row('claude').textContent).toContain('Log in')
  await act(async () => { tell({ claude: { path: '/x', loggedIn: true, auth: 'login' } }) })
  expect(row('claude').textContent).toContain('Connected')
})

it('the x only stops using it: no sign-out, no key of the maker', async () => {
  const host = { brainSetup: async () => setup({ subscriptions: { chatgpt } }), useAi: vi.fn(async () => undefined), disconnectSubscription: vi.fn(), removeApiKey: vi.fn() }
  setWelcome({ ...FRESH, step: 'connect' })
  await show(host as HostBridge)
  await settle()
  for (const id of ['chatgpt', 'claude']) await act(async () => row(id).querySelector<HTMLButtonElement>('[aria-label^="Stop using"]')!.click())
  expect(host.useAi.mock.calls).toEqual([['chatgpt', false], ['claude', false]])
  expect(host.disconnectSubscription).not.toHaveBeenCalled()
  expect(host.removeApiKey).not.toHaveBeenCalled()
})

it('a found key is only offered: one click uses it, and nothing else ever does', async () => {
  const connectFoundApiKey = vi.fn(async () => ({ ok: false as const, detail: 'DeepSeek did not take that key.' }))
  setWelcome({ ...FRESH, step: 'connect' })
  await show({ brainSetup: async () => setup(NOTHING), foundApiKeys: async () => [{ provider: 'deepseek', source: 'DEEPSEEK_API_KEY' }], connectFoundApiKey })
  await settle()
  expect(row('key:deepseek').textContent).toBe('DeepSeekKey foundUse it')
  // Nothing is connected by it, so the page still says "later".
  expect(document.querySelector('[data-welcome-next]')!.textContent).toBe('Set up later')
  expect(connectFoundApiKey).not.toHaveBeenCalled()
  await press('[data-source-use]')
  expect(connectFoundApiKey.mock.calls).toEqual([['deepseek']])
  expect(row('key:deepseek').querySelector('[role="alert"]')!.textContent).toBe('DeepSeek did not take that key.')
})

/** The set-up chat without the app around it. */
let ctl: Controller
function Chat() {
  ctl = useController()
  const chat = ctl.state.chats[useWelcome()?.chat?.id ?? '']
  return chat ? <SetupActions chat={chat} /> : null
}
const said = () => Object.values(ctl.state.chats)[0]!.timeline.map((i) => (i.kind === 'text' || i.kind === 'user' ? i.text : i.kind))
const answers = () => [...document.querySelectorAll('[data-setup-answer]')].map((b) => b.textContent)

it('the set-up chat with nothing connected says so, never plays an AI, and the first login takes over', async () => {
  let changed: (b: BrainSetup) => void = () => undefined
  let brains = setup(NOTHING)
  await show({ brainSetup: async () => brains, onBrainsChanged: (l) => { changed = l; return () => undefined } }, <Chat />)
  await settle()
  await act(async () => changeWelcome({ you: 'Morgan', step: 'chat', chat: openSetupChat(ctl, { ...FRESH, you: 'Morgan' }, []) }))
  expect(said()).toEqual(['Hi Morgan. No AI is connected yet, so these are ready-made questions.\n\nWhich one do you use?'])
  expect(answers()).toEqual(['ChatGPT', 'Claude', 'Google AI', 'Kimi', 'Something else', 'A free one'])
  await press('[data-setup-answer="chatgpt"]')
  expect(said().slice(1)).toEqual(['ChatGPT', 'Log in once. Your plan covers it.'])
  expect(row('chatgpt').textContent).toContain('Log in')
  const chat = () => Object.values(ctl.state.chats)[0]!
  expect([chat().running, chat().pendingNote]).toEqual([false, undefined])

  // A key typed into the message box is neither sent nor kept: its field opens instead.
  const key = `sk-or-v1-${'a1b2c3d4'.repeat(8)}`
  await act(async () => { expect(keptKeyOut(ctl, chat().id, `here you go ${key}`)).toBe(true) })
  expect(JSON.stringify([ctl.state.chats, welcomeDraft()])).not.toContain(key)
  expect(document.querySelector('[data-key-field]')).not.toBeNull()
  expect(keptKeyOut(ctl, 'another-chat', key)).toBe(false)
  expect(keptKeyOut(ctl, chat().id, 'I pay for ChatGPT and want a website for my bakery at https://my-bakery.example.com')).toBe(false)

  brains = setup({ ...NOTHING, subscriptions: { chatgpt } })
  await act(async () => changed(brains))
  await settle()
  expect(said().at(-1)).toBe('ChatGPT is connected. It answers from here.\n\nWhat else do you use, and what do you want to make?')
  expect(chat()).toMatchObject({ brain: 'cli', model: 'chatgpt/gpt-6.2-sol' })
  // What it knows about the setup is in this chat only.
  expect(chat().pendingNote).toContain('[Set-up chat]')
  expect(chat().pendingNote).not.toContain(key)
  expect(answers()).toEqual(['That is all'])
  await press('[data-setup-answer="done"]')
  expect(welcomeDraft()!.step).toBe('hero')
})

it('a new install with a key from one of them starts there; its key is billed by his choice', async () => {
  const saved = await finish(setup({ keys: ['zai'], apiKeys: [pasted('zai', 'glm-5.4', 'glm-5.3')] }))
  expect(saved.general.defaultBrain).toBe('deepseek')
  expect(saved.models.deepseek).toEqual({ model: 'zai/glm-5.4', keyModel: 'zai/glm-5.4', effort: 'low' })
  expect(saved.models.claude).toEqual(DEFAULT_SETTINGS.models.claude)
})

it.each([
  ['a lead maker before everything else', { keys: ['zai', 'custom'], apiKeys: [pasted('zai', 'glm-5.4')], custom: server, subscriptions: { chatgpt } }, 'deepseek', 'zai/glm-5.4'],
  ['a Kimi login', { claude: NO_CLAUDE, subscriptions: { kimi, chatgpt } }, 'cli', 'kimi/kimi-code/k3.1-pro'],
  ['his own server before ChatGPT and Claude', { keys: ['custom'], custom: server, subscriptions: { chatgpt } }, 'deepseek', 'helm-custom/zz-test'],
  ['ChatGPT before a signed-in Claude', { subscriptions: { chatgpt } }, 'cli', 'chatgpt/gpt-6.2-sol'],
  ['a signed-in Claude before a key of another maker', { keys: ['openai'], apiKeys: [pasted('openai', 'gpt-6.2-sol')] }, 'claude', 'opus'],
  ['any other key when that is all there is', { claude: NO_CLAUDE, keys: ['openai'], apiKeys: [pasted('openai', 'gpt-6.2-sol')] }, 'deepseek', 'openai/gpt-6.2-sol']
] as [string, Partial<BrainSetup>, 'claude' | 'deepseek' | 'cli', string][])('a new install starts on what is connected: %s', async (_name, over, brain, model) => {
  const saved = await finish(setup(over))
  expect(saved.general).toMatchObject({ defaultBrain: brain, startModel: 'auto' })
  expect(saved.models[brain].model).toBe(model)
})

it('a signed-in Claude alone still starts on Claude, on its usual model', async () => {
  const saved = await finish(setup())
  expect(saved.general).toMatchObject({ defaultBrain: 'claude', startModel: 'auto' })
  expect(saved.models).toEqual(DEFAULT_SETTINGS.models)
})

it('an existing install keeps its model and its default when keys of these makers arrive', () => {
  const settings = { general: { defaultBrain: 'claude' }, models: { claude: { model: 'sonnet', effort: 'max' }, deepseek: { model: 'openai/gpt-6.2-sol', keyModel: 'openai/gpt-6.2-sol', effort: 'medium' } } }
  const before = normalizeSettings(settings)
  applyBrainSetup(setup({ keys: ['zai', 'openai'], apiKeys: [pasted('zai', 'glm-5.4'), pasted('openai', 'gpt-6.2-sol')] }))
  expect(normalizeSettings(settings)).toEqual(before)
  expect(before.general.defaultBrain).toBe('claude')
  expect(before.models.claude).toEqual(settings.models.claude)
  expect(before.models.deepseek).toEqual(settings.models.deepseek)
  // A settings file from before this field existed.
  expect(normalizeSettings({}).general.defaultBrain).toBe('claude')
})

it('a maker’s monthly plan starts the chats and never the Hero, which takes the next model that may', () => {
  const picks = (subscriptions: BrainSetup['subscriptions']) => {
    const brains = setup({ claude: NO_CLAUDE, subscriptions })
    applyBrainSetup(brains)
    return startPicks(startChoices(brains))
  }
  const plan = picks({ kimi })
  expect([plan.chat?.id, plan.hero]).toEqual(['kimi/kimi-code/k3.1-pro', undefined])
  const both = picks({ kimi, chatgpt })
  expect([both.chat?.id, both.hero?.id]).toEqual(['kimi/kimi-code/k3.1-pro', 'chatgpt/gpt-6.2-sol'])
  expect(startPicks([])).toEqual({ chat: undefined, hero: undefined })
})

it('a reload goes on where the person was, and nonsense in storage starts over', () => {
  const again = () => { forgetWelcome(); return welcomeDraft() }
  setWelcome({ ...FRESH, step: 'chat', hero: 'Pip', chat: { id: 'c1', known: ['claude'], rows: ['key:deepseek'], answers: ['done'] } })
  expect(again()).toMatchObject({ step: 'chat', hero: 'Pip', chat: { id: 'c1', known: ['claude'], rows: ['key:deepseek'], answers: ['done'] } })
  localStorage.setItem('tinihero.setup', '{"step":"zz","color":7,"body":null,"chat":{"id":4}}')
  expect(again()).toEqual(FRESH)
  localStorage.setItem('tinihero.setup', 'zz')
  expect(again()).toBeNull()
})
