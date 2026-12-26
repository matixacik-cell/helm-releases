// @vitest-environment jsdom
/**
 * The workspace look's model picker: hovering a model only moves the side card,
 * the card's effort scale sets that model's effort, a click on a row picks it.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dismissActivePopover } from '../lib/popover'
import { applyBrainSetup } from '@shared/models'
import { providerInfo, type BrainSetup } from '@shared/providers'
import { WorkspaceModelPicker } from './WorkspaceModelPicker'
import { ControllerProvider, type HostBridge } from '../state/controller'
import { INITIAL_STATE } from '../state/store'
import { localFakeBackend } from '../lib/backend'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ''
})

async function mount(handlers: { onPick?: () => void; onEffort?: () => void; onManage?: () => void; onSettings?: (target: string) => void }, model = 'opus', helm: HostBridge = {}) {
  await act(async () => {
    root.render(
      <ControllerProvider backend={localFakeBackend({ stepMs: 0 })} host={helm} initialState={INITIAL_STATE}>
        <WorkspaceModelPicker
          open
          brain="claude"
          choice={{ model, effort: 'high' }}
          brains={['claude', 'deepseek', 'cli']}
          onPick={handlers.onPick ?? (() => {})}
          onEffort={handlers.onEffort ?? (() => {})}
          onSettings={handlers.onSettings ?? (() => {})}
          onManage={handlers.onManage ?? (() => {})}
        />
      </ControllerProvider>
    )
  })
}

const rows = () => [...document.querySelectorAll<HTMLElement>('[data-picker-row]')]
const card = () => document.querySelector<HTMLElement>('[data-model-card]')

describe('workspace model picker', () => {
  it('shows Default and Custom, a header strip and Manage models', async () => {
    const onManage = vi.fn()
    await mount({ onManage })
    expect([...document.querySelectorAll('[data-picker-tab]')].map((t) => t.textContent)).toEqual(['Default', 'Custom'])
    expect(document.querySelector('[data-picker-head]')?.textContent).toBeTruthy()
    const manage = [...document.querySelectorAll<HTMLElement>('[data-menu-item]')].find((e) => e.textContent?.includes('Manage models'))
    act(() => manage?.click())
    expect(onManage).toHaveBeenCalledTimes(1)
  })

  it('offers Add API key above Manage models on both tabs, and the empty Custom tab points at it', async () => {
    const onSettings = vi.fn()
    await mount({ onSettings })
    for (const tab of ['default', 'custom']) {
      act(() => document.querySelector<HTMLElement>(`[data-picker-tab="${tab}"]`)?.click())
      const foot = [...document.querySelectorAll<HTMLElement>('.ws-picker-foot [data-menu-item]')]
      expect(foot.map((e) => e.textContent)).toEqual(['Add API key', 'Manage models'])
      act(() => foot[0]!.click())
      expect(onSettings).toHaveBeenLastCalledWith('paste-api-key')
    }
    const setup: BrainSetup = { claude: { path: '/ZZ-TEST/claude', loggedIn: true, auth: 'login' }, gate: false, custom: null, pi: true, gitBash: true, keys: [], apiKeys: [] }
    act(() => root.unmount())
    root = createRoot(host)
    await mount({}, 'opus', { brainSetup: async () => setup })
    act(() => document.querySelector<HTMLElement>('[data-picker-tab="custom"]')!.click())
    expect(document.querySelector('[data-picker-empty]')?.textContent).toContain('Click Add API key below')
  })

  it('lists the models under their provider, each one once', async () => {
    await mount({})
    const seen: string[] = []
    for (const tab of ['default', 'custom']) {
      act(() => document.querySelector<HTMLElement>(`[data-picker-tab="${tab}"]`)?.click())
      const groups = [...document.querySelectorAll<HTMLElement>('[data-picker-provider]')]
      const names = groups.map((g) => g.dataset.pickerProvider)
      expect(new Set(names).size).toBe(names.length)
      for (const g of groups) {
        expect(g.querySelector('[data-picker-provider-name]')?.textContent).toBe(g.dataset.pickerProvider)
        const inside = [...g.querySelectorAll<HTMLElement>('[data-picker-row]')].map((r) => r.dataset.pickerRow!)
        expect(inside.length).toBeGreaterThan(0)
        seen.push(...inside)
        if (inside.some((k) => k.startsWith('claude:'))) expect(g.dataset.pickerProvider).toBe('Anthropic')
      }
      // No row stands outside a provider.
      expect(rows().length).toBe(groups.reduce((n, g) => n + g.querySelectorAll('[data-picker-row]').length, 0))
    }
    expect(seen.length).toBeGreaterThan(0)
    expect(new Set(seen).size).toBe(seen.length)
  })

  it('leads with the five makers, then Claude; other keys stay under Custom', async () => {
    const makers = ['qwen', 'zai', 'minimax', 'moonshotai', 'deepseek', 'xai'] as const
    const setup: BrainSetup = {
      claude: { path: '/ZZ-TEST/claude', loggedIn: true, auth: 'login' }, gate: true, custom: null, pi: true, gitBash: true, keys: [...makers],
      apiKeys: makers.map((provider) => ({ provider, tail: 'TEST', models: [{ id: 'ZZ-TEST-' + provider, label: provider, hint: '' }] }))
    }
    await mount({}, 'opus', { brainSetup: async () => setup })
    const names = () => [...document.querySelectorAll<HTMLElement>('[data-picker-provider]')].map((g) => g.dataset.pickerProvider)
    expect(names()).toEqual(['DeepSeek', 'Kimi', 'MiniMax', 'GLM', 'Qwen', 'Anthropic', 'ChatGPT', 'Gemini', 'Grok', 'Mistral', 'Groq'])
    // What a key pays for says so.
    expect(rows().filter((r) => r.textContent?.includes('API key'))).toHaveLength(6)
    act(() => document.querySelector<HTMLElement>('[data-picker-tab="custom"]')!.click())
    expect(names()).toEqual(['Your own API'])
    applyBrainSetup({ ...setup, keys: [], apiKeys: [] })
  })

  it('puts your own server first on Custom, OpenRouter last, and the other keys between', async () => {
    const makers = ['openrouter', 'google', 'together', 'cerebras'] as const
    const setup: BrainSetup = {
      claude: { path: '/ZZ-TEST/claude', loggedIn: true, auth: 'login' }, gate: false, pi: true, gitBash: true, keys: [...makers, 'custom'],
      custom: { baseUrl: 'http://127.0.0.1:9/v1', model: 'zz-test', label: 'ZZ Test server' },
      openrouter: { models: [{ id: 'zz/test:free', name: 'ZZ Test', free: true, context: 65536 }] },
      apiKeys: makers.map((provider) => ({ provider, tail: 'TEST', models: [{ id: 'ZZ-TEST-' + provider, label: provider, hint: '' }] }))
    }
    await mount({}, 'opus', { brainSetup: async () => setup })
    act(() => document.querySelector<HTMLElement>('[data-picker-tab="custom"]')!.click())
    expect([...document.querySelectorAll<HTMLElement>('[data-picker-provider]')].map((g) => g.dataset.pickerProvider))
      .toEqual(['Your own API', 'Together AI', 'Cerebras', 'OpenRouter'])
    applyBrainSetup({ ...setup, custom: null, openrouter: null, keys: [], apiKeys: [] })
  })

  describe('search', () => {
    const setup: BrainSetup = {
      claude: { path: '/ZZ-TEST/claude', loggedIn: true, auth: 'login' }, gate: false, custom: null, pi: true, gitBash: true, keys: ['deepseek', 'openrouter'],
      openrouter: { models: [
        { id: 'openrouter/free', name: 'Free Models Router', free: true, context: 0 },
        ...Array.from({ length: 40 }, (_, i) => ({ id: `openai/gpt-zz-${i}`, name: `OpenAI: GPT ZZ ${i}`, free: false, context: 0 })),
        { id: 'z-ai/glm-9', name: 'Z.ai: GLM 9', free: false, context: 0 }, { id: 'anthropic/claude-zz', name: 'Anthropic: Claude ZZ', free: false, context: 0, tools: false }
      ] },
      apiKeys: [{ provider: 'deepseek', tail: 'TEST', models: [{ id: 'deepseek-zz', label: 'DeepSeek ZZ', hint: '' }] }]
    }
    const field = () => document.querySelector<HTMLInputElement>('[data-model-search]')!
    const ids = () => rows().map((r) => r.dataset.pickerRow)
    const type = (text: string) => act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), text)
      field().dispatchEvent(new Event('input', { bubbles: true }))
    })
    const press = (el: Element, key: string) => act(() => { el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })
    afterEach(() => applyBrainSetup({ ...setup, openrouter: null, keys: [], apiKeys: [] }))

    it('looks through both tabs and the whole OpenRouter catalogue; empty shows the short list again', async () => {
      await mount({}, 'opus', { brainSetup: async () => setup })
      act(() => document.querySelector<HTMLElement>('[data-picker-tab="custom"]')!.click())
      const short = ['deepseek:openrouter/z-ai/glm-9', 'deepseek:openrouter/openai/gpt-zz-0', 'deepseek:openrouter/openrouter/free']
      expect(ids()).toEqual(short)
      type('zz')
      expect(ids().slice(0, 2)).toEqual(['deepseek:deepseek/deepseek-zz', 'deepseek:openrouter/openai/gpt-zz-0'])
      expect(rows()).toHaveLength(30)
      expect(document.querySelector('[data-search-more]')?.textContent).toBe('Type more to narrow.')
      expect(document.querySelectorAll('[data-picker-tab][aria-selected="true"]')).toHaveLength(0)
      type('claude z z')
      expect(ids()).toEqual(['deepseek:openrouter/anthropic/claude-zz'])
      expect(rows()[0]!.textContent).toContain('API key')
      expect(document.querySelector('[data-search-more]')).toBeNull()
      type('opus 5.6')
      expect(ids()).toEqual(['claude:opus', 'deepseek:perplexity/anthropic/claude-opus-5-6'])
      type('zz-nothing')
      expect(document.querySelector('[data-picker-empty]')?.textContent).toBe('No model matches "zz-nothing".')
      type('')
      expect(ids()).toEqual(short)
      type('glm')
      act(() => document.querySelector<HTMLElement>('[data-picker-tab="default"]')!.click())
      expect(field().value).toBe('')
      expect(ids()).toContain('claude:opus')
    })

    it('All models opens the whole OpenRouter catalogue: newest first, searched, only free ones, and back', async () => {
      const onPick = vi.fn()
      await mount({ onPick }, 'opus', { brainSetup: async () => setup })
      act(() => document.querySelector<HTMLElement>('[data-picker-tab="custom"]')!.click())
      act(() => document.querySelector<HTMLElement>('[data-all-models] [data-menu-item]')!.click())
      expect(ids()).toHaveLength(43)
      expect(field().placeholder).toBe('Search 43 models')
      expect(document.querySelector('[data-picker-tabs]')).toBeNull()
      const claude = document.querySelector('[data-picker-row="deepseek:openrouter/anthropic/claude-zz"]')!
      expect(claude.textContent).toContain('Chat only')
      const free = document.querySelector<HTMLElement>('[data-free-only]')!
      act(() => free.click())
      expect([free.getAttribute('aria-pressed'), ids()]).toEqual(['true', ['deepseek:openrouter/openrouter/free']])
      act(() => free.click())
      type('zz 39')
      expect(ids()).toEqual(['deepseek:openrouter/openai/gpt-zz-39'])
      press(field(), 'Enter')
      expect(onPick).toHaveBeenLastCalledWith('deepseek', 'openrouter/openai/gpt-zz-39')
      act(() => document.querySelector<HTMLElement>('[data-catalogue] [data-menu-item]')!.click())
      expect(document.querySelector('[data-picker-tabs]')).not.toBeNull()
      expect(field().value).toBe('')
    })

    it('Enter picks the first result; from a row, arrow up and letters go back to the field', async () => {
      const onPick = vi.fn()
      await mount({ onPick }, 'opus', { brainSetup: async () => setup })
      press(field(), 'Enter')
      expect(onPick).not.toHaveBeenCalled()
      type('gpt-zz-3')
      press(field(), 'Enter')
      expect(onPick).toHaveBeenLastCalledWith('deepseek', 'openrouter/openai/gpt-zz-3')
      const row = (i: number) => rows()[i]!.querySelector<HTMLElement>('[data-menu-item]')!
      row(0).focus()
      press(row(0), 'ArrowUp')
      expect(document.activeElement).toBe(field())
      row(1).focus()
      press(row(1), 'ArrowUp')
      expect(document.activeElement).toBe(row(1))
      press(row(1), 'x')
      expect(document.activeElement).toBe(field())
    })

    it('keeps a model found by search in the list while the chat is on it', async () => {
      await act(async () => {
        root.render(
          <ControllerProvider backend={localFakeBackend({ stepMs: 0 })} host={{ brainSetup: async () => setup }} initialState={INITIAL_STATE}>
            <WorkspaceModelPicker open brain="deepseek" choice={{ model: 'openrouter/openai/gpt-zz-7', effort: 'low' }} brains={['claude', 'deepseek']}
              onPick={() => {}} onEffort={() => {}} onSettings={() => {}} onManage={() => {}} />
          </ControllerProvider>
        )
      })
      act(() => document.querySelector<HTMLElement>('[data-picker-tab="custom"]')!.click())
      expect(ids()).toEqual(['deepseek:openrouter/z-ai/glm-9', 'deepseek:openrouter/openai/gpt-zz-0', 'deepseek:openrouter/openrouter/free', 'deepseek:openrouter/openai/gpt-zz-7'])
      expect(document.querySelector('.is-current')?.textContent).toContain('OpenAI: GPT ZZ 7')
      expect(document.querySelector('[data-picker-head]')?.textContent).toBe('Using your API key')
    })
  })

  it('keeps the active older Claude visible and lets the user show, pick and fold the others', async () => {
    const onPick = vi.fn()
    await mount({ onPick }, 'claude-opus-5-5')
    const group = document.querySelector<HTMLElement>('[data-picker-provider="Anthropic"]')!
    const toggle = group.querySelector<HTMLElement>('[data-menu-item][aria-expanded]')!
    const ids = () => rows().map((r) => r.dataset.pickerRow).filter((id) => id?.startsWith('claude:'))
    expect(ids()).toEqual(['claude:fable', 'claude:opus', 'claude:sonnet', 'claude:haiku', 'claude:claude-opus-5-5'])
    expect(toggle.textContent).toBe('Show all 14')
    act(() => toggle.click())
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(new Set(ids()).size).toBe(14)
    expect(ids()).toHaveLength(14)
    act(() => group.querySelector<HTMLElement>('[data-picker-row="claude:claude-sonnet-5-5"] [data-menu-item]')!.click())
    expect(onPick).toHaveBeenCalledWith('claude', 'claude-sonnet-5-5')
    act(() => toggle.click())
    expect(ids()).toHaveLength(5)
    expect(ids()).toContain('claude:claude-opus-5-5')
  })

  it('hovering a row moves the side card and picks nothing; its effort scale sets that row', async () => {
    const onPick = vi.fn()
    const onEffort = vi.fn()
    await mount({ onPick, onEffort })
    // Some tab holds models in the fake setup; use whichever has rows.
    if (rows().length === 0) act(() => document.querySelector<HTMLElement>('[data-picker-tab="custom"]')?.click())
    expect(rows().length).toBeGreaterThan(0)
    const last = rows().at(-1)!
    act(() => { last.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    // The card waits a moment, so crossing the list does not flash one card per row.
    expect(card()).toBeNull()
    await act(async () => { await new Promise((r) => setTimeout(r, 160)) })
    expect(card()?.dataset.modelCard).toBe(last.dataset.pickerRow)
    expect(onPick).not.toHaveBeenCalled()
    const steps = [...(card()?.querySelectorAll<HTMLElement>('[data-effort]') ?? [])]
    if (steps.length) {
      act(() => steps[0]!.click())
      const [brain, model] = last.dataset.pickerRow!.split(/:(.*)/)
      expect(onEffort).toHaveBeenCalledWith(brain, model, steps[0]!.dataset.effort)
    }
    act(() => last.querySelector<HTMLElement>('[data-menu-item]')!.click())
    expect(onPick).toHaveBeenCalledTimes(1)
  })

  describe('makers that are not connected', () => {
    const none: BrainSetup = { claude: { path: '/ZZ-TEST/claude', loggedIn: false, auth: 'login' }, gate: false, custom: null, pi: true, gitBash: true, keys: [], apiKeys: [] }
    const KEY = 'ZZ-TEST-key'
    const withKey = (id = 'deepseek-flash'): BrainSetup => ({ ...none, keys: ['deepseek'], keyTails: { deepseek: 'TEST' }, apiKeys: [{ provider: 'deepseek', tail: 'TEST', models: [{ id, label: 'DeepSeek V4.1 Flash', hint: '' }] }] })
    /** Main's side: a good key answers and tells the window first, as the app does. */
    function bridge(over: HostBridge = {}, after = withKey()) {
      let tell: (setup: BrainSetup) => void = () => {}
      const answer = async (good: boolean) => {
        if (good) tell(after)
        return good ? { ok: true as const, connection: after.apiKeys![0]! } : { ok: false as const, detail: 'That key was rejected by DeepSeek.' }
      }
      const connectApiKey = vi.fn<NonNullable<HostBridge['connectApiKey']>>((_provider, value) => answer(value === KEY))
      const connectFoundApiKey = vi.fn<NonNullable<HostBridge['connectFoundApiKey']>>(() => answer(true))
      const openExternal = vi.fn(async () => {})
      const helm: HostBridge = { brainSetup: async () => none, onBrainsChanged: (l) => { tell = l; return () => {} }, connectApiKey, connectFoundApiKey, openExternal, ...over }
      return { helm, connectApiKey, connectFoundApiKey, openExternal, tell: (setup: BrainSetup) => tell(setup) }
    }
    const step = () => document.querySelector<HTMLElement>('[data-connect-model]')
    const input = () => document.querySelector<HTMLInputElement>('[data-connect-field]')!
    const items = () => [...document.querySelectorAll<HTMLElement>('[data-menu-item]')]
    const named = (text: string) => items().find((e) => e.textContent === text)!
    const rowOf = (k: string) => document.querySelector<HTMLElement>(`[data-picker-row="${k}"] [data-menu-item]`)!
    const click = (el: HTMLElement) => act(async () => { el.click() })
    const frame = () => act(async () => { await new Promise((r) => setTimeout(r, 40)) })
    const press = (key: string, el: Element = document.activeElement!) => act(async () => { el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })
    const paste = (text: string) => act(async () => {
      document.activeElement!.dispatchEvent(Object.assign(new Event('paste', { bubbles: true, cancelable: true }), { clipboardData: { getData: () => text } }))
    })
    const DS = 'deepseek:deepseek/deepseek-flash'
    afterEach(() => applyBrainSetup({ ...none, gate: true, claude: { ...none.claude, loggedIn: true } }))

    it('lead the Default list with "Connect", and nothing there looks picked or dead', async () => {
      await mount({}, 'opus', bridge().helm)
      expect([...document.querySelectorAll<HTMLElement>('[data-picker-provider]')].map((g) => g.dataset.pickerProvider))
        .toEqual(['DeepSeek', 'Kimi', 'MiniMax', 'GLM', 'Qwen', 'Anthropic', 'ChatGPT', 'Gemini', 'Grok', 'Mistral', 'Groq'])
      expect(rows().every((r) => r.querySelector('[data-connect-tag]')?.textContent === 'Connect')).toBe(true)
      expect(document.querySelector('.is-current, .is-down, .ws-model-list [aria-disabled]')).toBeNull()
      expect(document.querySelector('[data-picker-head]')?.textContent).toBe('Pick a model to connect it')
    })

    it('a pasted key connects, picks the clicked model and nothing else; Get a key opens the maker\'s page', async () => {
      const onPick = vi.fn()
      const b = bridge()
      await mount({ onPick }, 'opus', b.helm)
      await click(rowOf(DS))
      expect(document.querySelector('[data-picker-head]')?.textContent).toBe('Connect DeepSeek')
      expect(document.activeElement).toBe(input())
      expect([input().placeholder, input().type]).toEqual(['Paste your DeepSeek key', 'password'])
      expect(items().map((e) => e.textContent)).toEqual(['All models', 'Get a key', 'Add API key', 'Manage models'])
      await click(named('Get a key'))
      expect(b.openExternal).toHaveBeenCalledWith('https://platform.deepseek.com/api_keys')
      await paste('  ' + KEY + '\n')
      expect(b.connectApiKey).toHaveBeenCalledExactlyOnceWith('deepseek', KEY)
      expect(onPick).toHaveBeenCalledExactlyOnceWith('deepseek', 'deepseek/deepseek-flash')
    })

    const kimi = (...ids: ('moonshotai' | 'moonshotai-plan')[]): BrainSetup => ({
      ...none, keys: ids, keyTails: Object.fromEntries(ids.map((id) => [id, 'TEST'])),
      apiKeys: ids.map((provider) => ({ provider, tail: 'TEST', models: [{ id: provider === 'moonshotai' ? 'kimi-k3.1-pro' : 'k3.1-pro', label: 'Kimi K3.1 Pro', hint: '' }] }))
    })

    it('a maker with a plan: one field for every key, nothing to choose, and the clicked model on the plan', async () => {
      const onPick = vi.fn()
      const b = bridge({}, kimi('moonshotai-plan'))
      await mount({ onPick }, 'opus', b.helm)
      await click(rowOf('cli:kimi/kimi-code/k3.1-pro'))
      expect(document.querySelectorAll('[data-connect-field]')).toHaveLength(1)
      expect(input().placeholder).toBe('Paste your plan key or API key')
      expect(step()!.querySelector('[role="radio"]')).toBeNull()
      expect(step()!.textContent).not.toMatch(/international|mainland|china|region|where is your account/i)
      expect(items().map((e) => e.textContent)).toEqual(['All models', 'Log in with Kimi', 'Get your plan key', 'Get an API key', 'Add API key', 'Manage models'])
      await click(named('Get your plan key'))
      expect(b.openExternal).toHaveBeenLastCalledWith('https://www.kimi.ai/code/console')
      await click(named('Get an API key'))
      expect(b.openExternal).toHaveBeenLastCalledWith(providerInfo('moonshotai')!.keyUrl)
      await act(async () => input().focus())
      await paste(KEY)
      expect(b.connectApiKey).toHaveBeenCalledExactlyOnceWith('moonshotai', KEY)
      expect(onPick).toHaveBeenCalledExactlyOnceWith('deepseek', 'moonshotai-plan/k3.1-pro')
    })

    it('Kimi logs in through its own program first: the link while it waits, then the clicked model', async () => {
      const onPick = vi.fn()
      let progress: Parameters<NonNullable<HostBridge['onSubscriptionProgress']>>[0] = () => {}
      let finish = () => {}
      const connectSubscription = vi.fn<NonNullable<HostBridge['connectSubscription']>>(() => new Promise((r) => { finish = () => r({ installed: true, connected: true }) }))
      const b = bridge({ connectSubscription, onSubscriptionProgress: (l) => { progress = l; return () => {} } })
      await mount({ onPick }, 'opus', b.helm)
      await click(rowOf('cli:kimi/kimi-code/k3.1-pro'))
      expect(document.activeElement).toBe(named('Log in with Kimi'))
      await press('Enter')
      expect(connectSubscription).toHaveBeenCalledExactlyOnceWith('kimi')
      await act(async () => progress({ id: 'kimi', step: 'signin', text: 'Enter the code ZZ-TEST on the sign-in page in your browser…', url: 'https://www.kimi.com/ZZ-TEST' }))
      expect(step()!.querySelector('[role="status"]')?.textContent).toContain('ZZ-TEST')
      await click(named('Open the sign-in page'))
      expect(b.openExternal).toHaveBeenLastCalledWith('https://www.kimi.com/ZZ-TEST')
      await act(async () => b.tell({ ...none, subscriptions: { kimi: { installed: true, connected: true, models: [{ id: 'kimi-code/k3.1-pro', label: 'K3.1 Pro', hint: '' }] } } }))
      expect(onPick).toHaveBeenCalledExactlyOnceWith('cli', 'kimi/kimi-code/k3.1-pro')
      await act(async () => finish())
    })

    it.each([['minimax', 'MiniMax'], ['qwen', 'Qwen']])('%s has no login: its plan key comes first, with the page that makes it', async (id, name) => {
      const b = bridge()
      await mount({}, 'opus', b.helm)
      await click(document.querySelector<HTMLElement>(`[data-picker-row^="deepseek:${id}/"] [data-menu-item]`)!)
      expect(items().map((e) => e.textContent)).toEqual(['All models', 'Get your plan key', 'Get an API key', 'Add API key', 'Manage models'])
      expect(step()!.textContent).toContain(`Use your ${name} subscription. It has its own key: copy it from your plan page and paste it here.`)
      expect(document.activeElement).toBe(input())
    })

    it('a maker on an API key offers its plan, and adding it changes no choice', async () => {
      const onPick = vi.fn()
      const b = bridge({ brainSetup: async () => kimi('moonshotai') }, kimi('moonshotai', 'moonshotai-plan'))
      await mount({ onPick }, 'opus', b.helm)
      expect([...document.querySelectorAll<HTMLElement>('[data-add-plan]')].map((e) => e.dataset.addPlan)).toEqual(['moonshotai'])
      await click(document.querySelector<HTMLElement>('[data-add-plan] [data-menu-item]')!)
      expect(step()).not.toBeNull()
      await paste(KEY)
      await frame()
      expect([step(), document.querySelector('[data-add-plan]')]).toEqual([null, null])
      expect(onPick).not.toHaveBeenCalled()
      const tags = [...document.querySelectorAll('[data-picker-provider="Kimi"] .ws-model-badge')].map((e) => e.textContent)
      expect(tags).toEqual(['Subscription', 'API key'])
    })

    it('GLM and DeepSeek say in one line why there is no plan here', async () => {
      await mount({}, 'opus', bridge().helm)
      await click(rowOf('deepseek:zai/glm-5.4'))
      expect(document.querySelector('[data-connect-no-plan="zai"]')?.textContent).toBe('Z.ai’s monthly plan only works in the tools Z.ai lists, so GLM needs an API key here.')
      await click(named('All models'))
      await click(rowOf(DS))
      expect(document.querySelector('[data-connect-no-plan="deepseek"]')?.textContent).toBe('DeepSeek has no subscription. You top up credit on its site and use an API key here.')
    })

    it('a bad key says why and keeps the field', async () => {
      const onPick = vi.fn()
      await mount({ onPick }, 'opus', bridge().helm)
      await click(rowOf(DS))
      await paste('ZZ-TEST-bad')
      await frame()
      expect(document.querySelector('[role="alert"]')?.textContent).toBe('That key was rejected by DeepSeek.')
      expect(document.activeElement).toBe(input())
      expect(onPick).not.toHaveBeenCalled()
      await paste(KEY)
      expect(onPick).toHaveBeenCalledTimes(1)
    })

    it('a key found on this computer waits for Use it', async () => {
      const onPick = vi.fn()
      const b = bridge({ foundApiKeys: async () => [{ provider: 'deepseek', source: 'DEEPSEEK_API_KEY' }] })
      await mount({ onPick }, 'opus', b.helm)
      await click(rowOf(DS))
      expect(document.querySelector('[data-connect-found]')?.textContent).toBe('Found a DeepSeek key on this computerDEEPSEEK_API_KEYUse it')
      expect(input()).toBeNull()
      expect(b.connectFoundApiKey).not.toHaveBeenCalled()
      expect(document.activeElement).toBe(named('Use it'))
      await press('Enter')
      expect(b.connectFoundApiKey).toHaveBeenCalledExactlyOnceWith('deepseek')
      expect(onPick).toHaveBeenCalledExactlyOnceWith('deepseek', 'deepseek/deepseek-flash')
    })

    it('a key that lacks the clicked model picks nothing and says so', async () => {
      const onPick = vi.fn()
      await mount({ onPick }, 'opus', bridge({}, { ...withKey('ZZ-TEST-other'), apiKeys: [{ provider: 'deepseek', tail: 'TEST', models: [{ id: 'ZZ-TEST-other', label: 'Other', hint: '' }] }] }).helm)
      await click(rowOf(DS))
      await paste(KEY)
      expect(onPick).not.toHaveBeenCalled()
      expect(document.querySelector('[data-picker-missing]')?.textContent).toContain('DeepSeek V4.1 Flash is not included')
      expect(rowOf('deepseek:deepseek/ZZ-TEST-other').textContent).toContain('API key')
    })

    it('Claude starts the app\'s own sign-in, with the paste field as the second way', async () => {
      const onPick = vi.fn()
      let finish = () => {}
      const act_ = vi.fn<NonNullable<HostBridge['subscriptionAccounts']>['act']>(() => new Promise((r) => { finish = () => r({ autoSwitch: true, accounts: [] }) }))
      const b = bridge({ subscriptionAccounts: { get: async () => ({ autoSwitch: true, accounts: [] }), act: act_, onProgress: () => () => {} } })
      await mount({ onPick }, 'opus', b.helm)
      await click(rowOf('claude:opus'))
      expect(input().placeholder).toBe('Paste your Anthropic key')
      expect(document.activeElement).toBe(named('Sign in with your Claude plan'))
      await press('Enter')
      expect(act_).toHaveBeenCalledExactlyOnceWith({ kind: 'add', provider: 'claude' })
      expect(document.activeElement).toBe(named('Cancel'))
      await act(async () => b.tell({ ...none, claude: { ...none.claude, loggedIn: true } }))
      expect(onPick).toHaveBeenCalledExactlyOnceWith('claude', 'opus')
      await act(async () => finish())
    })

    it('a key pasted while the sign-in waits stops the sign-in and connects', async () => {
      const onPick = vi.fn()
      let stop = () => {}
      const act_ = vi.fn<NonNullable<HostBridge['subscriptionAccounts']>['act']>(async (a) => {
        if (a.kind === 'cancel') stop()
        else await new Promise((_, no) => { stop = () => no(new Error('Sign-in stopped.')) })
        return { autoSwitch: true, accounts: [] }
      })
      const after: BrainSetup = { ...none, keys: ['anthropic'], apiKeys: [{ provider: 'anthropic', tail: 'TEST', models: [{ id: 'claude-opus-5-6', label: 'Claude Opus 5.6', hint: '' }] }] }
      const b = bridge({ subscriptionAccounts: { get: async () => ({ autoSwitch: true, accounts: [] }), act: act_, onProgress: () => () => {} } }, after)
      await mount({ onPick }, 'opus', b.helm)
      await click(rowOf('claude:opus'))
      await press('Enter')
      await paste(KEY)
      expect(act_).toHaveBeenLastCalledWith({ kind: 'cancel', provider: 'claude' })
      expect(b.connectApiKey).toHaveBeenCalledExactlyOnceWith('anthropic', KEY)
      expect(onPick).toHaveBeenCalledExactlyOnceWith('deepseek', 'anthropic/claude-opus-5-6')
    })

    it('without Claude Code the sign-in is offered all the same: it gets the program first', async () => {
      await mount({}, 'opus', bridge({ brainSetup: async () => ({ ...none, claude: { ...none.claude, path: null } }) }).helm)
      await click(rowOf('claude:opus'))
      expect(named('Sign in with your Claude plan')).toBeDefined()
      expect(named('How to install')).toBeUndefined()
      expect(input()).not.toBeNull()
    })

    it('the arrows reach every row and the field, and Esc goes back to the clicked row', async () => {
      await mount({}, 'opus', bridge().helm)
      await click(rowOf(DS))
      const seen: (string | null)[] = []
      for (let i = 0; i < 5; i++) {
        await press('ArrowDown')
        seen.push(document.activeElement === input() ? 'field' : document.activeElement!.textContent)
      }
      expect(seen).toEqual(['Get a key', 'Add API key', 'Manage models', 'All models', 'field'])
      await press('Escape')
      await frame()
      expect(step()).toBeNull()
      expect(document.activeElement).toBe(rowOf(DS))
      // The app's own Escape (App.tsx) comes first in the real window: also one step back.
      await click(rowOf(DS))
      await act(async () => { dismissActivePopover() })
      await frame()
      expect(step()).toBeNull()
      expect(document.querySelector('[data-workspace-picker]')).not.toBeNull()
    })

    it('search finds them below what already runs', async () => {
      const setup: BrainSetup = { ...none, keys: ['openrouter'], openrouter: { models: Array.from({ length: 40 }, (_, i) => ({ id: `z-ai/glm-zz-${i}`, name: `Z.ai: GLM ZZ ${i}`, free: false, context: 0 })) } }
      await mount({}, 'opus', bridge({ brainSetup: async () => setup }).helm)
      const field = document.querySelector<HTMLInputElement>('[data-model-search]')!
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'glm')
        field.dispatchEvent(new Event('input', { bubbles: true }))
      })
      const keys = rows().map((r) => r.dataset.pickerRow!)
      expect(keys).toHaveLength(30)
      expect(keys[0]).toBe('deepseek:openrouter/z-ai/glm-zz-0')
      expect(keys.slice(20, 22)).toEqual(['deepseek:zai/glm-5.4', 'deepseek:zai/glm-5.3'])
      expect(document.querySelector('[data-search-more]')).not.toBeNull()
    })

    it('a maker shows its newest four, then the way to the rest; the others wait under More makers', async () => {
      const b = bridge()
      await mount({}, 'opus', b.helm)
      const perMaker = (): Record<string, number> => Object.fromEntries([...document.querySelectorAll<HTMLElement>('[data-picker-provider]')].map((g) => [g.dataset.pickerProvider, g.querySelectorAll('[data-picker-row]').length]))
      expect(Math.max(...Object.values(perMaker()))).toBeLessThanOrEqual(5)
      const all = document.querySelector<HTMLElement>('[data-show-all="ChatGPT"] [data-menu-item]')!
      const total = Number(all.textContent!.replace('Show all ', ''))
      expect(total).toBeGreaterThan(12)
      await click(all)
      expect([perMaker().ChatGPT, all.textContent]).toEqual([total, 'Show fewer'])
      await click(all)
      expect(perMaker().ChatGPT).toBe(4)
      const more = document.querySelector<HTMLElement>('[data-more-makers] [data-menu-item]')!
      expect(more.textContent).toBe('More makers')
      await click(more)
      expect(Object.keys(perMaker()).slice(-5)).toEqual(['OpenRouter', 'Together AI', 'Fireworks AI', 'Perplexity', 'Cerebras'])
      // From there it connects like any other: the key goes to that maker.
      await click(rowOf('deepseek:cerebras/gpt-oss-120b'))
      expect(document.querySelector('[data-picker-head]')?.textContent).toBe('Connect Cerebras')
      await paste(KEY)
      expect(b.connectApiKey).toHaveBeenCalledExactlyOnceWith('cerebras', KEY)
    })

    it('a model only the plan runs says so; search finds makers under More makers too', async () => {
      await mount({}, 'opus', bridge().helm)
      expect([...document.querySelectorAll('[data-plan-only]')].map((e) => [e.textContent, e.closest<HTMLElement>('[data-picker-row]')!.dataset.pickerRow])).toEqual([['Needs the plan', 'cli:kimi/kimi-code/k3.2-flash']])
      const field = document.querySelector<HTMLInputElement>('[data-model-search]')!
      const type = (text: string) => act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text)
        field.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await type('grok 4.7')
      expect(rows().map((r) => r.dataset.pickerRow)).toEqual(expect.arrayContaining(['deepseek:xai/grok-4.7', 'deepseek:openrouter/x-ai/grok-4.7', 'deepseek:perplexity/xai/grok-4.7']))
      await type('inkling')
      expect(new Set(rows().map((r) => r.closest<HTMLElement>('[data-picker-provider]')!.dataset.pickerProvider))).toEqual(new Set(['Together AI', 'Fireworks AI', 'Cerebras']))
    })

    it('Gemini logs in with Google, or takes a key', async () => {
      const connectSubscription = vi.fn<NonNullable<HostBridge['connectSubscription']>>(async () => ({ installed: true, connected: true }))
      const b = bridge({ connectSubscription })
      await mount({}, 'opus', b.helm)
      await click(rowOf('deepseek:google/gemini-helium'))
      expect(items().map((e) => e.textContent)).toEqual(['All models', 'Log in with Google', 'Get a key', 'Add API key', 'Manage models'])
      await click(named('Get a key'))
      expect(b.openExternal).toHaveBeenLastCalledWith(providerInfo('google')!.keyUrl)
      await click(named('Log in with Google'))
      expect(connectSubscription).toHaveBeenCalledExactlyOnceWith('gemini')
    })
  })
})
