// @vitest-environment jsdom
/** the message box is the only place that picks a model; Effort in General counts for every one. */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BrainId } from '@shared/engine'
import { applyBrainSetup, nearestEffort, sharedEffort } from '@shared/models'
import type { BrainSetup } from '@shared/providers'
import { DEFAULT_SETTINGS, normalizeSettings, type HelmSettings } from '@shared/settings'
import { SettingsView } from '../components/settings/SettingsView'
import { searchPages, searchSettings } from '../components/settings/SettingsNav'
import { localFakeBackend } from '../lib/backend'
import type { Chat } from '../types'
import { ControllerProvider, useController, type Controller } from './controller'
import { INITIAL_STATE, choiceOf, lastPick, newChat, reducer, type AppState } from './store'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const none: BrainSetup = { claude: { path: null, loggedIn: false, auth: 'login' }, keys: [], gate: false, custom: null, pi: true, gitBash: true }
const claude: BrainSetup['claude'] = { path: '/ZZ-TEST/claude', loggedIn: true, auth: 'login' }
const everything: BrainSetup = {
  ...none, claude, keys: ['zai', 'custom'], keyTails: { zai: 'TEST' },
  apiKeys: [{ provider: 'zai', tail: 'TEST', models: [{ id: 'glm-5.4', label: 'GLM 5.4', hint: '' }] }],
  custom: { baseUrl: 'http://localhost:9/v1', model: 'zz-test', label: 'ZZ Test' },
  subscriptions: { chatgpt: { installed: true, connected: true, models: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', hint: '' }] } }
}
const GLM = 'zai/glm-5.4'
const OWN = 'helm-custom/zz-test'

const start = (over: Partial<HelmSettings['general']> = {}, more: Partial<AppState> = {}): AppState => ({
  ...INITIAL_STATE, ...more,
  settings: { ...DEFAULT_SETTINGS, profile: { ...DEFAULT_SETTINGS.profile, onboarded: true }, general: { ...DEFAULT_SETTINGS.general, boxPick: true, startModel: 'picked', ...over } }
})
const pick = (s: AppState, brain: BrainId, model: string, billKey = false, id: string | null = null) => reducer(s, { type: 'chat/set-model', id, brain, model, billKey })
const effortAll = (s: AppState, effort: string) => reducer(s, { type: 'settings/effort', effort })
const nextChat = (s: AppState): Chat => newChat(null, s.draft, 'x', 1, s.settings.models[s.draft.brain])
/** The next launch: settings.json as main reads it back, the start as main.tsx builds it. */
const relaunch = (s: AppState): AppState => {
  const settings = lastPick(normalizeSettings(JSON.parse(JSON.stringify(s.settings))), s.draft)
  return { ...s, settings, draft: { brain: settings.general.defaultBrain, access: settings.general.defaultAccess } }
}
const shown = (s: AppState) => { const c = nextChat(s); return [c.brain, c.model, c.keyModel] }

beforeEach(() => applyBrainSetup(everything))
afterEach(() => applyBrainSetup({ ...none, claude, gate: true }))

describe('the last pick in the message box', () => {
  it.each([
    ['claude', 'sonnet', undefined], ['cli', 'chatgpt/gpt-6.2-sol', undefined], ['deepseek', GLM, GLM], ['deepseek', OWN, undefined]
  ] as [BrainId, string, string | undefined][])('%s %s starts the next chat and the next launch, with its key', (brain, model, key) => {
    const s = pick(start(), brain, model, !!key)
    expect(shown(s)).toEqual([brain, model, key])
    expect(shown(relaunch(s))).toEqual([brain, model, key])
  })

  it('comes back when its program was away for a moment, also after a launch in between', () => {
    let s = pick(start(), 'claude', 'sonnet')
    const away = { ...everything, claude: none.claude }
    applyBrainSetup(away)
    s = relaunch(reducer(s, { type: 'brains/checked', setup: away, fresh: [] }))
    s = reducer(s, { type: 'brains/checked', setup: away, fresh: [] })
    expect(s.draft.brain).toBe('cli')
    applyBrainSetup(everything)
    s = reducer(s, { type: 'brains/checked', setup: everything, fresh: [] })
    expect(shown(s)).toEqual(['claude', 'sonnet', undefined])
  })

  it('inside a chat: the model is remembered for its AI, never which AI new chats start on, and a key never', () => {
    const chat = nextChat(start())
    const s = start({}, { chats: { [chat.id]: chat } })
    expect(shown(pick(s, 'claude', 'sonnet', false, chat.id))).toEqual(['claude', 'sonnet', undefined])
    expect(shown(pick(s, 'cli', 'chatgpt/gpt-6.2-sol', false, chat.id))).toEqual(['claude', 'opus', undefined])
    expect(pick(s, 'deepseek', GLM, true, chat.id).settings).toEqual(s.settings)
  })

  it('no settings page can change it, or a chat, whatever it saves', () => {
    const s = pick(start(), 'deepseek', GLM, true)
    const next = reducer(s, { type: 'settings/set', settings: { ...DEFAULT_SETTINGS, general: { ...DEFAULT_SETTINGS.general, dockBadge: false, defaultAccess: 'ask' } } })
    expect(shown(next)).toEqual(['deepseek', GLM, GLM])
    expect(next.settings.general).toMatchObject({ dockBadge: false, defaultBrain: 'deepseek', startModel: 'picked', boxPick: true })
    expect(next.draft).toEqual({ brain: 'deepseek', access: 'ask' })
  })
})

describe('a profile from before this', () => {
  const old = (over: Partial<HelmSettings['general']> = {}) => {
    const { boxPick: _b, ...general } = start(over).settings.general
    return { ...start().settings, general, models: { ...DEFAULT_SETTINGS.models, cli: { model: 'chatgpt/gpt-6.2-sol', effort: 'high' } } }
  }
  it('opens on what its message box showed last, once', () => {
    const first = lastPick(old({ defaultBrain: 'claude' }), { brain: 'cli', access: 'full' })
    expect(first.general).toMatchObject({ defaultBrain: 'cli', startModel: 'picked', boxPick: true })
    expect(first.models).toEqual(old().models)
    expect(lastPick(first, { brain: 'claude', access: 'full' })).toBe(first)
  })
  it('the same AI as before changes nothing else', () => {
    for (const startModel of ['auto', 'picked'] as const)
      expect(lastPick(old({ startModel }), { brain: 'claude', access: 'full' })).toEqual({ ...old({ startModel }), general: { ...old({ startModel }).general, boxPick: true } })
  })
  it('without a saved draft, or with nothing ever connected, the stored start stays', () => {
    expect(lastPick(old({ defaultBrain: 'deepseek' }), INITIAL_STATE.draft).general.defaultBrain).toBe('deepseek')
    expect(lastPick(old({ startModel: 'none' }), { brain: 'cli', access: 'full' }).general).toMatchObject({ defaultBrain: 'claude', startModel: 'none' })
  })
})

describe('Effort in General', () => {
  it('sets every model; one without the level takes its nearest, one without levels ignores it', () => {
    const levels = (level: string) => [['claude', 'opus'], ['claude', 'claude-opus-4-6'], ['claude', 'claude-haiku-4-5-20251001'], ['cli', 'chatgpt/gpt-6.2-sol'], ['deepseek', GLM], ['deepseek', OWN]]
      .map(([b, m]) => nearestEffort(b as BrainId, level, m))
    expect(levels('low')).toEqual(['low', 'low', '', 'low', 'low', 'think-low'])
    expect(levels('medium')).toEqual(['medium', 'medium', '', 'medium', 'low', 'think-medium'])
    expect(levels('xhigh')).toEqual(['xhigh', 'high', '', 'xhigh', 'high', 'think-high'])
    expect(levels('max')).toEqual(['max', 'max', '', 'max', 'max', 'think-high'])
  })

  it('reaches models picked later, through one with fewer levels, and after a launch', () => {
    let s = effortAll(start(), 'max')
    s = pick(s, 'deepseek', OWN)
    expect(nextChat(s).effort).toBe('think-high')
    s = relaunch(pick(s, 'deepseek', GLM, true))
    expect(nextChat(s).effort).toBe('max')
    s = pick(pick(s, 'claude', 'claude-haiku-4-5-20251001'), 'claude', 'opus')
    expect(nextChat(s).effort).toBe('max')
    expect(s.settings.general.effort).toBe('max')
  })

  it('an OpenRouter model keeps it over a launch, before the list is there', () => {
    const s = start()
    const model = 'openrouter/zz/thinker'
    const saved = { ...s.settings, models: { ...s.settings.models, deepseek: { model, keyModel: model, effort: 'max' } } }
    expect(normalizeSettings(saved).models.deepseek).toEqual({ model, keyModel: model, effort: 'max' })
  })

  it('chats that exist keep theirs, also one from before chats had their own model', () => {
    const chat = nextChat(start())
    const { model: _m, effort: _e, ...bare } = nextChat(start())
    const before = start({}, { chats: { [chat.id]: chat, old: { ...bare, id: 'old' } as Chat } })
    const s = effortAll(before, 'low')
    expect(s.chats[chat.id]).toBe(chat)
    expect(choiceOf(s, s.chats.old!)).toEqual(choiceOf(before, before.chats.old!))
    expect(nextChat(s).effort).toBe('low')
  })

  it('the message box still sets one model; General then says Mixed, and one plain level again after a pick there', () => {
    const says = (s: AppState) => sharedEffort(s.settings.models, s.settings.general.effort).label
    let s = effortAll(start(), 'high')
    expect(says(s)).toBe('High')
    s = reducer(s, { type: 'chat/set-effort', id: null, effort: 'max' })
    expect([nextChat(s).effort, says(s)]).toEqual(['max', 'Mixed'])
    expect(says(effortAll(s, 'low'))).toBe('Low')
  })

  it('with one AI connected it says that one\'s level, never picked in General too', () => {
    applyBrainSetup({ ...none, claude })
    expect(sharedEffort(DEFAULT_SETTINGS.models, undefined)).toMatchObject({ id: 'high', label: 'High' })
  })
})

describe('the settings pages', () => {
  let root: Root
  let ctl: Controller
  const Probe = () => { ctl = useController(); return null }
  const open = async (settingsPage: 'general' | 'subscriptions') => {
    root = createRoot(document.body.appendChild(document.createElement('div')))
    await act(async () => {
      root.render(<ControllerProvider backend={localFakeBackend({ stepMs: 0 })} host={{ brainSetup: async () => everything, onBrainsChanged: () => () => undefined }}
        initialState={{ ...start(), settingsPage }}><Probe /><SettingsView /></ControllerProvider>)
      await new Promise((r) => setTimeout(r, 20))
    })
  }
  afterEach(() => { act(() => root.unmount()); document.body.innerHTML = '' })

  it('General has Effort and Access, no Brain and no Model', async () => {
    await open('general')
    const rows = [...document.querySelectorAll('[data-setting]')].map((r) => r.getAttribute('data-setting'))
    expect(rows.slice(0, 2)).toEqual(['default-effort', 'default-access'])
    expect(rows.filter((r) => /brain|model/.test(r!))).toEqual([])
    act(() => document.querySelector<HTMLButtonElement>('[data-select="Default effort"]')!.click())
    const low = [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')]
    expect(low.map((m) => m.textContent)).toEqual(['Low', 'Medium', 'High', 'Extra high', 'Max'])
    act(() => low[0]!.click())
    expect(document.querySelector('[data-select="Default effort"]')!.textContent).toBe('Low')
    expect(Object.values(ctl.state.settings.models).map((m) => m.effort)).toEqual(['low', 'low', 'low'])
  })

  it('Subscriptions picks no model, provider or effort for new chats, and shows no empty fold', async () => {
    await open('subscriptions')
    expect(document.body.textContent).not.toMatch(/new chats|Default model|Default effort/i)
    const folds = [...document.querySelectorAll('details')]
    expect(folds.length).toBeGreaterThan(0)
    expect(folds.filter((d) => !d.querySelector('[data-setting]'))).toEqual([])
    expect(document.querySelector('[data-setting="key-custom"]')).toBeTruthy()
  })

  it('the settings search finds none of them', async () => {
    await open('general')
    expect(searchSettings('default model')).toEqual([])
    expect(searchSettings('brain')).toEqual([])
    expect(searchPages('brain')).toEqual([])
    expect(searchSettings('effort').map((s) => s.id)).toEqual(['default-effort'])
  })
})
