// @vitest-environment jsdom
/** The model menu's "Add API key" row: one click, then a paste alone connects the key. */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ControllerProvider, useController, type HostBridge } from '../../state/controller'
import { INITIAL_STATE } from '../../state/store'
import { localFakeBackend } from '../../lib/backend'
import { WorkspaceModelPicker } from '../WorkspaceModelPicker'
import { openSubscriptionSetting } from './ProviderSettings'
import { PasteApiKey } from './PasteApiKey'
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

function Screen() {
  const ctl = useController()
  if (ctl.state.settingsPage) return <SettingsView />
  return (
    <WorkspaceModelPicker open brain="claude" choice={{ model: 'opus', effort: 'high' }} brains={['claude', 'deepseek', 'cli']}
      onPick={() => {}} onEffort={() => {}} onManage={() => {}} onSettings={(target) => openSubscriptionSetting(ctl, target)} />
  )
}

it('Add API key puts the cursor in the paste box, a paste connects, and it says where the models are', async () => {
  const connectApiKey = vi.fn<NonNullable<HostBridge['connectApiKey']>>(async (provider) => ({ ok: true, connection: { provider, tail: 'TEST', models: [{ id: 'zz-test/chat', label: 'Chat', hint: '' }] } }))
  await act(async () => root.render(
    <ControllerProvider backend={localFakeBackend({ stepMs: 0 })} host={{ connectApiKey }} initialState={INITIAL_STATE}><Screen /></ControllerProvider>
  ))
  const row = [...document.querySelectorAll<HTMLElement>('.ws-picker-foot [data-menu-item]')].find((e) => e.textContent === 'Add API key')!
  await act(async () => {
    row.click()
    await new Promise((r) => setTimeout(r, 120))
  })
  const field = document.activeElement as HTMLInputElement
  expect(field.id).toBe('paste-key-input')
  const paste = Object.assign(new Event('paste', { bubbles: true, cancelable: true }), { clipboardData: { getData: () => 'sk-or-ZZ-TEST-key' } })
  await act(async () => { field.dispatchEvent(paste) })
  expect(connectApiKey).toHaveBeenCalledExactlyOnceWith('openrouter', 'sk-or-ZZ-TEST-key')
  expect(host.textContent).toContain('Key verified. Its models are now in the model menu, marked API key.')
})

it('a maker with a plan has one field and nothing to choose: one calm check, then one line when the key is turned down', async () => {
  let answer: (result: { ok: false; detail: string }) => void = () => {}
  const connectApiKey = vi.fn<NonNullable<HostBridge['connectApiKey']>>(() => new Promise((r) => { answer = r }))
  await act(async () => root.render(
    <ControllerProvider backend={localFakeBackend({ stepMs: 0 })} host={{ connectApiKey }} initialState={INITIAL_STATE}><PasteApiKey provider="moonshotai" /></ControllerProvider>
  ))
  await act(async () => document.querySelector<HTMLElement>('[aria-label="Add Kimi (Moonshot) key"]')!.click())
  expect(host.querySelectorAll('input')).toHaveLength(1)
  expect(host.querySelector('[role="radiogroup"], [role="radio"]')).toBeNull()
  expect(host.textContent).not.toMatch(/international|mainland|china|region|where is your/i)
  const paste = Object.assign(new Event('paste', { bubbles: true, cancelable: true }), { clipboardData: { getData: () => 'sk-ZZ-TEST-key' } })
  await act(async () => { host.querySelector('input')!.dispatchEvent(paste) })
  expect(connectApiKey).toHaveBeenCalledExactlyOnceWith('moonshotai', 'sk-ZZ-TEST-key')
  expect(host.querySelector('[role="status"]')?.textContent).toBe('Checking the key…')
  expect(host.querySelector('[role="alert"]')).toBeNull()
  await act(async () => answer({ ok: false, detail: 'Kimi turned that key down. Check it and paste it again.' }))
  expect([...host.querySelectorAll('[role="alert"]')].map((e) => e.textContent)).toEqual(['Kimi turned that key down. Check it and paste it again.'])
  expect(host.querySelector('[role="status"]')).toBeNull()
})
