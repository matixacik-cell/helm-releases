// @vitest-environment jsdom
/** The one Claude login row, in Settings > Subscriptions. */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BrainSetup } from '@shared/providers'
import type { SubscriptionProgress, SubscriptionState } from '@shared/subscriptions'
import { localFakeBackend } from '../../lib/backend'
import { ControllerProvider, type HostBridge } from '../../state/controller'
import { INITIAL_STATE } from '../../state/store'
import { ClaudeLoginRow } from './ClaudeLogin'
import { SettingsView } from './SettingsView'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  Element.prototype.scrollIntoView ??= () => {}
  globalThis.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never
})
afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ''
})

const off = { path: null, loggedIn: false, auth: 'login' as const }
const on = { path: '/x/claude', version: '2.1.358', loggedIn: true, authMethod: 'claude.ai', auth: 'login' as const }
const setup = (claude: BrainSetup['claude']): BrainSetup => ({ claude, keys: [], gate: false, custom: null, pi: true, gitBash: true })
const button = (name: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === name)
const press = (name: string) => act(async () => button(name)!.click())

function bridge() {
  let now = setup(off)
  let tell: (p: SubscriptionProgress) => void = () => {}
  let end: { ok: (s: SubscriptionState) => void; no: (e: Error) => void } | undefined
  const helm = {
    brainSetup: async () => now,
    onSubscriptionProgress: (l: typeof tell) => { tell = l; return () => {} },
    connectSubscription: vi.fn<NonNullable<HostBridge['connectSubscription']>>(() => new Promise((ok, no) => { end = { ok, no } })),
    cancelSubscription: vi.fn(async () => { end!.no(new Error("Error invoking remote method 'helm:subs:connect': Error: Stopped.")) }),
    sendLoginCode: vi.fn(async () => true)
  } satisfies HostBridge
  return {
    helm,
    tell: (p: Omit<SubscriptionProgress, 'id'>) => act(async () => tell({ id: 'claude', ...p })),
    finish: () => act(async () => { now = setup(on); end!.ok({ installed: true, connected: true }) }),
    fail: (why: string) => act(async () => end!.no(new Error(why)))
  }
}
const mount = (helm: HostBridge) => act(async () => root.render(
  <ControllerProvider backend={localFakeBackend({ stepMs: 0 })} host={helm} initialState={INITIAL_STATE}><ClaudeLoginRow id="claude" label="Claude" /></ControllerProvider>
))

it('one button does it all, no terminal: link, code field, and the row turns connected by itself', async () => {
  const b = bridge()
  await mount(b.helm)
  expect(host.textContent).not.toMatch(/terminal|auth login|How to install/)
  await press('Log in with Claude')
  expect(b.helm.connectSubscription).toHaveBeenCalledExactlyOnceWith('claude')
  await b.tell({ step: 'install', text: 'Downloading Claude Code 2.1.358… 42%', percent: 42 })
  expect(host.textContent).toContain('42%')
  expect(host.querySelector('[data-login-code]')).toBeNull()
  await b.tell({ step: 'signin', text: 'Log in on Claude’s page in your browser…', url: 'https://claude.ai/x', code: true })
  expect(host.textContent).toContain('Open the login page')
  const field = host.querySelector<HTMLInputElement>('[data-login-code] input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, ' a#b ')
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await press('Continue')
  expect(b.helm.sendLoginCode).toHaveBeenCalledExactlyOnceWith('a#b')
  expect(field.value).toBe('')
  await b.finish()
  expect(host.textContent).toContain('Ready on your Claude login')
  expect(button('Log in with Claude')).toBeUndefined()
})

it('Cancel goes back to the button without an error; a failure is one line and the button stays', async () => {
  const b = bridge()
  await mount(b.helm)
  await press('Log in with Claude')
  await press('Cancel')
  expect(b.helm.cancelSubscription).toHaveBeenCalledExactlyOnceWith('claude')
  expect(host.textContent).not.toContain('Stopped')
  await press('Log in with Claude')
  await b.tell({ step: 'error', text: 'Claude did not finish the login. Try again.' })
  expect(host.textContent).not.toContain('did not finish')
  await b.fail('Claude did not finish the login. Try again.')
  expect(host.textContent).toContain('Claude did not finish the login. Try again.')
  expect(button('Log in with Claude')).toBeDefined()
})

it('Settings > Subscriptions has the same row, first in the Claude card, and not as a second Add account', async () => {
  const b = bridge()
  await act(async () => root.render(
    <ControllerProvider backend={localFakeBackend({ stepMs: 0 })} host={b.helm} initialState={{ ...INITIAL_STATE, settingsPage: 'subscriptions' }}><SettingsView /></ControllerProvider>
  ))
  const card = document.querySelector<HTMLElement>('[data-provider-card="accounts-claude"]')!
  expect(card.querySelector('details')).toBeNull()
  expect(card.querySelector('[data-setting="claude-status"]')!.textContent).toContain('Log in with Claude')
  expect(card.querySelector('[data-add-account]')).toBeNull()
  await press('Log in with Claude')
  await b.finish()
  expect(card.textContent).toContain('Ready on your Claude login')
  expect(card.querySelector('[data-add-account="claude"]')).not.toBeNull()
})
