// @vitest-environment jsdom
/** Settings that nobody needs are gone: from the pages, the search and the saved values. */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, normalizeSettings } from '@shared/settings'
import { localFakeBackend } from '../../lib/backend'
import { ControllerProvider, useController, type Controller } from '../../state/controller'
import { INITIAL_STATE, type SettingsPage } from '../../state/store'
import { useExtensionsTab } from '../../features/connectors/route'
import { SETTINGS_INDEX, SETTINGS_PAGES, searchSettings, SettingsNav } from './SettingsNav'
import { SettingsView } from './SettingsView'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** Everything an older version could have saved, each away from its default. */
const OLD = {
  general: { autoCompactTokens: 0, defaultAccess: 'ask' },
  browser: { homePage: 'http://localhost:3000' },
  computer: { fast: true, showCursor: false },
  taskMonitor: { mode: 'floating', showByDefault: true, openOnLongJobs: false, sections: { plan: false, steps: false } },
  appearance: { sidebarWidth: 340, compact: true, fileIcons: 'plain', textSize: 'large' },
  island: { enabled: true, showIdle: false, size: 'large', otherDisplays: true }
}

describe('saved values', () => {
  it('a removed choice is at its default for everyone; the choices that stayed keep his value', () => {
    const s = normalizeSettings(OLD)
    const D = DEFAULT_SETTINGS
    expect(s.general).toEqual({ ...D.general, defaultAccess: 'ask' })
    expect(s.browser).toEqual(D.browser)
    expect(s.computer).toEqual({ ...D.computer, showCursor: false })
    expect(s.taskMonitor).toEqual({ ...D.taskMonitor, openOnLongJobs: false })
    expect(s.appearance).toEqual({ ...D.appearance, textSize: 'large' })
    expect(s.island).toEqual({ ...D.island, enabled: true, showIdle: false })
  })
})

describe('the pages and the search', () => {
  let host: HTMLDivElement
  let root: Root
  let ctl: Controller
  let tab: string
  const Probe = () => {
    ctl = useController()
    tab = useExtensionsTab()[0]
    return null
  }
  beforeEach(() => {
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    Element.prototype.scrollIntoView ??= () => {}
    globalThis.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never
  })
  afterEach(() => {
    act(() => root.unmount())
    document.body.innerHTML = ''
  })
  const open = async (settingsPage: SettingsPage) => {
    await act(async () => root.render(
      <ControllerProvider key={settingsPage} backend={localFakeBackend({ stepMs: 0 })} host={{}} initialState={{ ...INITIAL_STATE, settingsPage }}>
        <Probe /><SettingsNav /><SettingsView />
      </ControllerProvider>))
  }
  const rows = () => [...host.querySelectorAll('[data-settings-surface] [data-setting]')].map((r) => r.getAttribute('data-setting'))

  it('the pages are gone from the list', () => {
    const ids = SETTINGS_PAGES.map((p) => p.id)
    for (const id of ['task-monitor', 'island', 'helpers', 'commands', 'connectors']) expect(ids).not.toContain(id)
  })

  it('search finds nothing that is gone', () => {
    for (const q of ['task monitor mode', 'floating', 'recap', 'background commands', 'sidebar width', 'compact', 'file icons', 'other displays', 'island size', 'faster', 'built-in commands', 'home page', 'electron', 'helpers', 'concurrent', 'docs']) {
      expect([q, searchSettings(q).map((s) => s.id)]).toEqual([q, []])
    }
  })

  it('every search result is a row on the page it opens', async () => {
    for (const page of ['general', 'appearance', 'browser', 'about'] as const) {
      await open(page)
      for (const s of SETTINGS_INDEX.filter((x) => x.page === page)) expect(rows(), s.label).toContain(s.id)
    }
  })

  it('the switches that stayed work from their new place', async () => {
    const flip = (id: string) => act(async () => host.querySelector<HTMLElement>(`[data-setting="${id}"] [role="switch"]`)!.click())
    await open('general')
    await flip('monitor-long-jobs')
    expect(ctl.state.settings.taskMonitor.openOnLongJobs).toBe(false)
    await open('appearance')
    await flip('island-on')
    await flip('island-idle')
    expect(ctl.state.settings.island).toEqual({ ...DEFAULT_SETTINGS.island, enabled: true, showIdle: false })
  })

  it('computer use says its rules in one line, without rows of their own', async () => {
    await open('computer')
    expect(rows().filter((id) => /rule|never|fast/.test(id ?? ''))).toEqual([])
    expect(host.querySelector('[data-setting="computer-on"]')!.textContent).toContain('The AI never types a password or a card number.')
  })

  it('About has no developer rows', async () => {
    await open('about')
    const text = host.querySelector('[data-settings-surface]')!.textContent
    expect(text).toContain('Claude Code')
    expect(text).not.toMatch(/Pi \(|Docs/)
  })

  it.each([['connectors', 'mcp'], ['mcp', 'mcp'], ['skills', 'skills'], ['slash', 'skills']])('looking for %s opens Skills in the app', async (query, where) => {
    await open('general')
    const box = host.querySelector<HTMLInputElement>('[aria-label="Search settings"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, query)
      box.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => host.querySelector<HTMLElement>('[data-settings-results] button')!.click())
    expect([ctl.state.settingsPage, ctl.ui.page, tab]).toEqual([null, 'skills', where])
  })
})
