// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BrainSetup } from '@shared/providers'
import { PICKER_PROVIDERS } from '@shared/model-picker'
import { ACCOUNT_PROVIDERS, type AccountProvider, type SubscriptionAccountsView } from '@shared/subscription-accounts'
import { localFakeBackend } from '../../lib/backend'
import { ControllerProvider } from '../../state/controller'
import { INITIAL_STATE } from '../../state/store'
import { WorkspaceUsagePanel } from './WorkspaceUsagePanel'
import { plansOf } from './usage-limits'

const NOW = new Date('2026-12-22T12:00:00Z').getTime()
const H = 3_600_000
type Account = SubscriptionAccountsView['accounts'][number]
const account = (id: string, provider: AccountProvider, more: Partial<Account>): Account => ({ id, provider, email: null, plan: null, enabled: true, connected: true, inUse: false, ...more })

let root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.useFakeTimers({ now: NOW, toFake: ['Date', 'setInterval', 'clearInterval'] })
  root = createRoot(document.body.appendChild(document.createElement('div')))
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

type Get = (force?: boolean) => Promise<SubscriptionAccountsView>
async function show(accounts: Account[] | Get, keys: BrainSetup['keys'] = []) {
  const setup: BrainSetup = { keys, claude: { auth: 'login', path: null, loggedIn: false }, gate: false, pi: true, gitBash: true }
  const get: Get = typeof accounts === 'function' ? accounts : async () => ({ autoSwitch: false, accounts })
  const anchor = { current: document.body.appendChild(document.createElement('button')) }
  await act(async () => root.render(
    <ControllerProvider backend={localFakeBackend()} host={{ brainSetup: async () => setup, subscriptionAccounts: { get, act: () => get(), onProgress: () => () => {} } }} initialState={INITIAL_STATE}>
      <WorkspaceUsagePanel open onClose={() => {}} anchor={anchor} />
    </ControllerProvider>
  ))
  const plans = [...document.querySelectorAll('[data-usage-provider]')]
  const lines = [...document.querySelectorAll('[role="meter"]')]
  const text = (sel: string) => document.querySelector(sel)?.textContent ?? ''
  return { plans, lines, text, read: lines.map((r) => `${r.getAttribute('aria-label')}, ${r.getAttribute('aria-valuetext')}`) }
}
const refresh = () => act(async () => document.querySelector<HTMLElement>('[aria-label="Refresh usage"]')!.click())

it('says what is left per plan, the limit that stops it first on top, and reads every line out whole', async () => {
  const { plans, lines, read } = await show([
    account('g', 'gemini', { fiveHour: { used: 0, resetsAt: NOW + 5 * H } }),
    account('o', 'chatgpt', { fiveHour: { used: 0, resetsAt: NOW + 1.75 * H }, weekly: { used: 96, resetsAt: NOW + 25 * H } }),
    account('c', 'claude', { weekly: { used: 76, resetsAt: NOW + 50 * H }, modelWeeks: [{ model: 'Fable', used: 65 }] })
  ])
  expect(plans.map((p) => [p.querySelector('h3')?.textContent, p.querySelector('svg')?.getAttribute('data-brand')])).toEqual([['Claude', 'claude'], ['Codex', 'openai'], ['Google AI', 'gemini']])
  expect(lines.map((l) => [l.textContent, l.getAttribute('data-level'), l.hasAttribute('data-lead')])).toEqual([
    ['Weeklyresets in 2d 2h24% left', 'fine', true], ['Weekly Fable35% left', 'fine', false],
    ['Weeklyresets in 1d 1h4% left', 'near', true], ['5-hourresets in 1h 45m100% left', 'fine', false],
    ['5-hourresets in 5h100% left', 'fine', true]
  ])
  expect(read).toEqual([
    'Claude, weekly limit, 24 percent left, resets in 2 days 2 hours',
    'Claude, weekly Fable limit, 35 percent left',
    'Codex, weekly limit, 4 percent left, resets in 1 day 1 hour',
    'Codex, 5-hour limit, 100 percent left, resets in 1 hour 45 minutes',
    'Google AI, 5-hour limit, 100 percent left, resets in 5 hours'
  ])
  expect(document.body.textContent).not.toContain('used')
})

it('lists providers in the model picker\'s order', () => {
  const picker = PICKER_PROVIDERS.map((p) => (p.id === 'anthropic' ? 'claude' : p.sub)).filter((p) => ACCOUNT_PROVIDERS.some((a) => a === p))
  expect(picker).toEqual([...ACCOUNT_PROVIDERS])
})

it.each([[-5, '100', 'fine'], [0.6, '99', 'fine'], [89.9, '10', 'fine'], [90, '10', 'near'], [99.6, '<1', 'near'], [100, '0', 'out'], [130, '0', 'out']])('%s%% used is %s%% left (%s)', (used, shown, level) => {
  expect(plansOf([account('c', 'claude', { weekly: { used } })])[0]?.limits).toMatchObject([{ shown, level }])
})

it('picks the limit that really stops the plan', () => {
  const labels = (more: Partial<Account>, provider: AccountProvider = 'claude') => plansOf([account('a', provider, more)])[0]?.limits.map((l) => l.label)
  // One model that is out does not make the whole plan look out.
  expect(labels({ weekly: { used: 20 }, modelWeeks: [{ model: 'Fable', used: 100 }] })).toEqual(['Weekly', 'Weekly Fable'])
  // Two that are out: it works again when the last one resets.
  expect(labels({ fiveHour: { used: 100, resetsAt: NOW + H }, weekly: { used: 100, resetsAt: NOW + 26 * H } }, 'chatgpt')).toEqual(['Weekly', '5-hour'])
  // The program says it is out, whatever its windows still show.
  expect(plansOf([account('a', 'claude', { weekly: { used: 40 }, outUntil: NOW + 3 * H })])[0]?.limits[0]).toMatchObject({ label: 'Plan limit', level: 'out', reset: '3h' })
})

it('says whose limits they are when a provider has two accounts, and why there are none', async () => {
  const { plans, read } = await show([
    account('o1', 'chatgpt', { email: 'zz-test-one@example.com', weekly: { used: 10 } }),
    account('o2', 'chatgpt', { weekly: { used: 99.6 } }),
    account('c', 'claude', { connected: false, weekly: { used: 10 } }),
    account('g', 'gemini', {})
  ])
  expect(read).toEqual(['Codex, zz-test-one@example.com, weekly limit, 90 percent left', 'Codex, Account 2, weekly limit, less than 1 percent left'])
  expect(plans.map((p) => p.textContent)).toEqual(['ClaudeSigned out', 'Codexzz-test-one@example.comWeekly90% left', 'CodexAccount 2Weekly<1% left', 'Google AINo limit reported'])
})

it('keeps every key on one small line', async () => {
  const one = await show([account('o', 'chatgpt', { weekly: { used: 42 } })], ['openrouter'])
  expect(one.text('[data-usage-keys]')).toBe('OpenRouter API key, no limit known')
  expect(one.lines).toHaveLength(1)
  await act(async () => root.unmount())
  document.body.replaceChildren()
  root = createRoot(document.body.appendChild(document.createElement('div')))
  const many = await show([], ['openrouter', 'google', 'anthropic', 'openai', 'deepseek'])
  expect(many.text('[data-usage-keys]')).toBe('5 API keys, no limit known')
  expect(many.text('.ws-usage-body')).toBe('')
  expect(many.text('.ws-usage-details')).toBe('Connect a plan')
})

it('has words for the first check and for nothing connected', async () => {
  expect((await show(() => new Promise(() => {}))).text('.ws-usage-body')).toBe('Checking your plans…')
  await act(async () => root.unmount())
  document.body.replaceChildren()
  root = createRoot(document.body.appendChild(document.createElement('div')))
  expect((await show([])).text('.ws-usage-body')).toBe('Nothing connected yetConnect a plan to see what you have left.')
})

it('keeps the last numbers when a refresh fails, and drops the error once one works', async () => {
  let offline = true
  const { text } = await show(async (force) => {
    if (force && offline) throw new Error('offline')
    return { autoSwitch: false, accounts: [account('c', 'claude', { weekly: { used: 76 } })] }
  })
  await refresh()
  expect(text('[role="alert"]')).toBe('Could not refresh subscription usage. These are the last numbers.')
  expect(text('[role="meter"]')).toContain('24% left')
  offline = false
  await refresh()
  expect(document.querySelector('[role="alert"]')).toBeNull()
})
