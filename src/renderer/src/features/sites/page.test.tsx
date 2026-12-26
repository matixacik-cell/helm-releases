// @vitest-environment jsdom
/** The Sites page in the workspace look: cards with a picture, the list, and the view it remembers. */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HelmSitesApi, SiteInfo, SitePicture, SiteRun } from '@shared/sites'
import { localFakeBackend } from '../../lib/backend'
import { ControllerProvider } from '../../state/controller'
import { INITIAL_STATE } from '../../state/store'
import { setSitesApi } from './api'
import SitesPage from './Page'

vi.mock('../../../features/browser', () => ({ BrowserPanel: () => null }))

const site = (name: string): SiteInfo => ({ id: `/zz/${name}`, dir: `/zz/${name}`, name, framework: 'static', favicon: null, root: `/zz/${name}`, updatedAt: Date.now() - 3 * 86_400_000 })
const SITES = [site('ZZ-TEST one'), site('ZZ-TEST two')]
let host: HTMLDivElement
let root: Root
let sendPicture: (p: SitePicture) => void
let started: string[]

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  HTMLImageElement.prototype.decode = async () => undefined
  localStorage.clear()
  started = []
  const runs: SiteRun[] = [{ id: SITES[1]!.id, status: 'running', phone: false, by: 'user', url: 'http://localhost:4100/' }]
  const api: Partial<HelmSitesApi> = {
    list: async () => SITES,
    runs: async () => runs,
    start: async ({ dir }) => (started.push(dir), { id: dir, status: 'running', phone: false, by: 'user', url: 'http://localhost:4101/' }),
    picture: async (dir) => (dir === SITES[0]!.dir ? { id: dir, src: 'data:image/jpeg;base64,AA' } : null),
    onPicture: (on) => ((sendPicture = on), () => undefined),
    onRun: () => () => undefined,
    onLog: () => () => undefined
  }
  setSitesApi(api as HelmSitesApi)
  host = document.body.appendChild(document.createElement('div'))
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  setSitesApi(null)
  vi.unstubAllGlobals()
})
async function open() {
  root = createRoot(host)
  await act(async () => root.render(<ControllerProvider backend={localFakeBackend()} host={{}} initialState={INITIAL_STATE}><SitesPage /></ControllerProvider>))
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
}
const card = (i: number) => host.querySelector(`[data-site="${SITES[i]!.name}"]`)!
const button = (el: Element, label: string) => [...el.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === label || b.textContent === label)!
const click = (el: Element) => act(async () => (el as HTMLElement).click())

it('shows each site with its picture, when it changed and its real state', async () => {
  await open()
  expect(host.querySelector('[data-discovery-title]')!.textContent).toBe('DiscoverySites')
  expect(card(0).querySelector('.ws-site-facts')!.textContent).toBe('Updated 3 days agoStopped')
  expect(card(1).querySelector('.ws-site-facts')!.textContent).toBe('Updated 3 days agoRunning')
  expect(card(0).querySelector('.ws-site-picture img')!.getAttribute('src')).toBe('data:image/jpeg;base64,AA')
  // No picture yet: a quiet tile with the name, until one arrives.
  expect(card(1).querySelector('[data-site-picture="tile"]')!.textContent).toBe('ZZ-TEST two')
  act(() => sendPicture({ id: SITES[1]!.id, src: 'data:image/jpeg;base64,BB' }))
  expect(card(1).querySelector('.ws-site-picture img')!.getAttribute('src')).toBe('data:image/jpeg;base64,BB')
})

it('keeps the list view the next time the page opens', async () => {
  await open()
  expect(host.querySelector('[data-sites-view="grid"]')).toBeTruthy()
  await click(button(host, 'List view'))
  expect(host.querySelector('[data-sites-view="list"]')!.querySelectorAll('.ws-site-row')).toHaveLength(2)
  act(() => root.unmount())
  await open()
  expect(host.querySelector('[data-sites-view="list"]')).toBeTruthy()
})

it('starts a site from its card, and Running shows only the running ones', async () => {
  await open()
  await click(button(card(0), 'Start'))
  expect(started).toEqual([SITES[0]!.dir])
  expect(card(0).querySelector('[data-site-status="running"]')).toBeTruthy()
  act(() => root.unmount())
  await open()
  await click(button(host, 'Running'))
  expect([...host.querySelectorAll('[data-site]')].map((el) => el.getAttribute('data-site'))).toEqual(['ZZ-TEST two'])
})
