// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Automation } from '@shared/automations'
import type { Look } from '@shared/settings'
import { sortAutomations } from '../../features/automations/Cards'
import { LIST_BESIDE_PAGE } from '../../features/keys'
import { localFakeBackend } from '../../lib/backend'
import { ControllerProvider, useController, type UiState } from '../../state/controller'
import { INITIAL_STATE, newChat, reducer } from '../../state/store'
import { App } from '../../App'
import { setSidebarWidth, sidebarWidth } from './sidebar-width'

// Exercise the real shell, navigation and sidebar without starting the page contents.
vi.mock('../../features/registry', () => ({ FeaturePage: () => null, preloadFeaturePages: async () => {} }))
vi.mock('../../features/dots/Desktop', () => ({ DotsDesktop: () => null }))
vi.mock('../../features/terminal/TerminalPanel', () => ({ TerminalPanel: () => null }))
vi.mock('../../features/terminal/sessions', () => ({ allTabs: () => [], subscribeTabs: () => () => {}, tabsVersion: () => 0 }))
vi.mock('../split/ChatArea', () => ({ ChatArea: () => null }))

let setUi: ReturnType<typeof useController>['setUi']
function Grab() {
  setUi = useController().setUi
  return null
}

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

async function open(ui: Partial<UiState>, look: Look = 'codex') {
  const task = reducer(INITIAL_STATE, { type: 'chat/create', chat: newChat(null, INITIAL_STATE.draft, 'My task') })
  const state = { ...task, settings: { ...task.settings, profile: { ...task.settings.profile, onboarded: true }, appearance: { ...task.settings.appearance, look } } }
  await act(async () => root.render(
    <ControllerProvider backend={localFakeBackend()} host={{}} initialState={state}>
      <Grab />
      <App appVersion="ZZ-TEST" fakeEngine />
    </ControllerProvider>
  ))
  await act(async () => setUi(ui))
}
const lit = () => [...host.querySelectorAll('[aria-current="page"]')].map((el) => el.getAttribute('aria-label') ?? el.textContent)

async function click(selector: string) {
  const button = host.querySelector<HTMLButtonElement>(selector)
  expect(button, selector).toBeTruthy()
  await act(async () => button!.click())
}

it.each(['automations', 'friend-chat'] as const)('keeps the task list beside %s, with no task lit', async (key) => {
  expect(LIST_BESIDE_PAGE[key]).toBe('tasks')
  await open({ page: key })
  expect(host.querySelectorAll('[data-chat-row]')).toHaveLength(1)
  expect(host.querySelector('[data-chat-row].is-selected')).toBeNull()
  expect(lit()).not.toContain('My task')
})

it.each(['inbox', 'sites', 'together', 'knowledge', 'wiki', 'archive', 'whats-new', 'dots'] as const)('gives %s the full window', async (key) => {
  expect(LIST_BESIDE_PAGE[key]).toBe('none')
  await open(key === 'inbox' ? { inbox: true } : { page: key })
  expect(host.querySelector('[data-codex-sidebar], [data-sidebar-edge], [aria-label="Hide sidebar"]')).toBeNull()
  expect(host.querySelector('[data-shell-flat]') !== null).toBe(key === 'inbox')
})

it.each([true, false])('restores the task list after Home, Back and Forward (open: %s)', async (sidebarOpen) => {
  const original = sidebarWidth('tasks')
  setSidebarWidth('tasks', 345)
  try {
    await open({ sidebarOpen })
    const checkTask = () => {
      expect(host.querySelector('[data-app-shell]')?.hasAttribute('data-sidebar-shown')).toBe(sidebarOpen)
      expect(host.querySelector('[data-chat-row].is-selected')).toBeTruthy()
      expect(sidebarWidth('tasks')).toBe(345)
      if (sidebarOpen) expect(host.querySelector('[data-sidebar-edge]')?.getAttribute('aria-valuenow')).toBe('345')
    }
    await click('[data-rail-item="inbox"]')
    await click('[aria-label="Back"]')
    checkTask()
    await click('[aria-label="Forward"]')
    expect(host.querySelector('[data-shell-flat]')).toBeTruthy()
    await click('[data-rail-item="home"]')
    checkTask()
    for (const page of ['sites', 'skills', 'dots']) {
      await click(`[data-rail-item="${page}"]`)
      await click('[data-rail-item="home"]')
      checkTask()
    }
  } finally {
    setSidebarWidth('tasks', original)
  }
})

it('goes from Dots to home, a chat and back on the rail alone, by mouse and by keyboard, with no Code / Dots switch', async () => {
  await open({ sidebarOpen: true })
  const onDots = () => lit().includes('Heroes')
  const press = (key: string) => act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key, metaKey: true, bubbles: true, cancelable: true })) })
  await click('[data-rail-item="dots"]')
  expect(onDots()).toBe(true)
  expect(host.querySelector('[data-mode-switch]')).toBeNull()
  await click('[data-rail-item="home"]')
  await click('[data-chat-row] button')
  expect(lit()).toEqual(['Home', 'My task'])
  await press('2')
  expect(onDots()).toBe(true)
  await press('1')
  expect(lit()).toEqual(['Home', 'My task'])
  // Both stops take the keyboard's focus.
  for (const id of ['home', 'dots']) {
    const stop = host.querySelector<HTMLButtonElement>(`[data-rail-item="${id}"]`)!
    stop.focus()
    expect(document.activeElement).toBe(stop)
    expect(stop.tabIndex).toBe(0)
  }
})

it.each(['helm-outline', 'standard'] as const)('keeps the switch in the %s look, whose left strip has no Dots', async (look) => {
  await open({}, look)
  expect(host.querySelector('[data-rail-item="dots"]')).toBeNull()
  await click('[data-mode-switch="code"]')
  await click('[data-mode-switch="dots"]')
  expect(host.querySelector('[data-mode-switch="code"]')).toBeTruthy()
})

it('lights the open task again without a page', async () => {
  await open({})
  expect(lit()).toEqual(['Home', 'My task'])
})

it('lights what opened the page', async () => {
  await open({ page: 'automations' })
  expect(lit()).toEqual(['Home', 'Automations'])
})

it('lights All areas for a page that is not on the strip', async () => {
  await open({ page: 'archive' })
  expect(lit()).toEqual(['All areas'])
})

it('gives Extensions its own list', async () => {
  expect(LIST_BESIDE_PAGE.skills).toBe('own')
  await open({ page: 'skills' })
  expect(host.querySelector('[data-codex-sidebar]')).toBeTruthy()
  expect(host.querySelector('[data-chat-row]')).toBeNull()
  await click('[aria-label="Hide sidebar"]')
  expect(host.querySelector('[data-sidebar-shown]')).toBeNull()
  await click('[aria-label="Show sidebar"]')
  expect(host.querySelector('[data-sidebar-shown]')).toBeTruthy()
})

it('sorts automations by age and by the next run, paused ones last', () => {
  const make = (id: string, createdAt: number, time: string, enabled = true) => ({ id, createdAt, enabled, schedule: { kind: 'daily', time } }) as unknown as Automation
  const list = [make('late', 2, '20:00'), make('paused', 3, '06:00', false), make('early', 1, '08:00')]
  const midnight = new Date(2026, 11, 22).getTime()
  const ids = (by: Parameters<typeof sortAutomations>[1]) => sortAutomations(list, by, midnight).map((a) => a.id)
  expect(ids('newest')).toEqual(['paused', 'late', 'early'])
  expect(ids('oldest')).toEqual(['early', 'late', 'paused'])
  expect(ids('next')).toEqual(['early', 'late', 'paused'])
})

it('moves the sidebar only for his own fold, not when a page brings or hides the list', async () => {
  await open({ sidebarOpen: true })
  const shell = host.querySelector('[data-app-shell]')!
  const moving = () => shell.hasAttribute('data-sidebar-moving')
  await click('[data-rail-item="sites"]')
  expect(moving()).toBe(false)
  await click('[data-rail-item="home"]')
  expect(moving()).toBe(false)
  vi.useFakeTimers()
  try {
    await click('[aria-label="Hide sidebar"]')
    expect([moving(), shell.hasAttribute('data-sidebar-shown')]).toEqual([true, false])
    // Pressed again mid-way: still moving, and the whole way back gets its own time.
    await act(async () => { vi.advanceTimersByTime(200) })
    await click('[aria-label="Show sidebar"]')
    await act(async () => { vi.advanceTimersByTime(300) })
    expect([moving(), shell.hasAttribute('data-sidebar-shown')]).toEqual([true, true])
    await act(async () => { vi.advanceTimersByTime(100) })
    expect(moving()).toBe(false)
  } finally {
    vi.useRealTimers()
  }
})

it.each(['standard', 'helm-outline'] as const)('leaves the %s look its own fold', async (look) => {
  await open({ sidebarOpen: true }, look)
  await click('[aria-label="Hide sidebar"]')
  expect(host.querySelector('[data-sidebar-moving], [data-sidebar-fold]')).toBeNull()
})
