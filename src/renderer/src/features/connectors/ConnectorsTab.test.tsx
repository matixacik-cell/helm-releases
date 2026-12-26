// @vitest-environment jsdom
/**
 * The Connectors page and Discover's Connectors section: what the user can add shows at once as
 * tiles, the user's own connectors under it, then the whole list; on Discover skills and connectors never share a
 * list.
 */
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setConnectorOn, type ConnectorInfo, type ConnectorList, type MarketView } from '@shared/connectors'
import { FEATURED } from '@shared/mcp-featured'
import { DEFAULT_SETTINGS } from '@shared/settings'
import type { MarketSkill } from '@shared/skill-market'

const ctl = { showToast: vi.fn(), dispatch: vi.fn(), state: { projects: [], chats: {}, settings: DEFAULT_SETTINGS }, host: {}, selectedChat: null, activeProject: null as { path: string } | null }
vi.mock('../../state/controller', () => ({ useController: () => ctl }))
vi.mock('../../components/settings/SettingsView', () => ({ useSettings: () => [
  ctl.state.settings, (fn: (s: typeof DEFAULT_SETTINGS) => typeof DEFAULT_SETTINGS) => { ctl.state.settings = fn(ctl.state.settings) }
] }))

const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean; IntersectionObserver?: unknown }
g.IS_REACT_ACT_ENVIRONMENT = true
g.IntersectionObserver = class { observe() {} disconnect() {} }

const user = (name: string, extra: Partial<ConnectorInfo> = {}): ConnectorInfo => ({
  scope: 'user', name, kind: 'local', detail: 'uvx zz-test', hiddenValues: 0, brand: null, missingVars: [], check: { state: 'ready', tools: 3, detail: '', ms: 1 }, ...extra
})
const notes: MarketView['featured'][number] = { ...FEATURED[0]!, id: 'registry:zz-test', name: 'zz-test-notes', title: 'ZZ-TEST Notes', featured: false, remote: { url: 'https://zz-test.example/mcp', auth: 'none' } }
const market: MarketView = { featured: [...FEATURED], registry: { entries: [notes], fetchedAt: Date.now(), problem: null, skipped: 0 }, gh: false, programs: { npx: true, uvx: true, docker: true } }

let host: HTMLDivElement
let root: Root
const check = vi.fn(async () => null)
beforeEach(() => {
  vi.resetModules()
  check.mockClear()
  ctl.activeProject = null
  ctl.state.settings = DEFAULT_SETTINGS
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
async function tab(lists: Partial<ConnectorList>) {
  const list: ConnectorList = { helm: [], user: [], project: [], dir: null, problem: null, ...lists }
  ;(window as unknown as { helm: unknown }).helm = { connectors: { list: async () => list, market: async () => market, refreshRegistry: async () => null, icon: async () => null, check } }
  const { default: ConnectorsTab } = await import('./ConnectorsTab')
  const header = await import('./header')
  return { ConnectorsTab, header }
}
const render = (node: ReactNode) => act(async () => root.render(node))
const all = (selector: string) => [...host.querySelectorAll(selector)]
const titles = () => all('[data-section-title] h2').map((h) => h.textContent)
const card = (id: string, inside = '') => host.querySelector(`${inside} [data-market-card="${id}"]`)!
const click = (el: Element) => act(async () => (el as HTMLElement).click())

describe('the Connectors page', () => {
  it('shows what the user can add as tiles, then the user\'s own connectors, then the whole list', async () => {
    const { ConnectorsTab } = await tab({ user: [user('zz-test-maps'), user('zz-test-notes-index')] })
    await render(<ConnectorsTab layout="page" />)
    expect(titles()).toEqual(['Featured', 'From Claude Code', 'All connectors'])
    expect(all('[data-market-section="featured"] [data-market-card]')).toHaveLength(6)
    expect(all('[data-connector]').map((r) => r.getAttribute('data-connector'))).toEqual(['zz-test-maps', 'zz-test-notes-index'])
    expect(all('[data-connector] [role="switch"]')).toHaveLength(2)
    expect(host.querySelector('[data-connectors-totals]')).not.toBeNull()
    expect(card(notes.id, '[data-market-section="all"]')).not.toBeNull()
    expect(host.textContent).not.toContain('Nothing added yet')
    await click(host.querySelector('[data-market-more]')!)
    expect(all('[data-market-section="featured"] [data-market-card]')).toHaveLength(FEATURED.length)
  })
  it('shows a changed project connector as off and uses the ordinary switch to approve it', async () => {
    const dir = '/project'
    ctl.activeProject = { path: dir }
    const row = user('maps', { scope: 'project', fingerprint: 'b'.repeat(64), check: null })
    const connectors = setConnectorOn(DEFAULT_SETTINGS.connectors, { ...row, fingerprint: 'a'.repeat(64) }, dir, true)
    ctl.state.settings = { ...DEFAULT_SETTINGS, connectors }
    const { ConnectorsTab } = await tab({ dir, project: [row] })
    await render(<ConnectorsTab layout="page" />)
    const toggle = () => host.querySelector('[data-connector="maps"] [role="switch"]')!
    expect(toggle().getAttribute('aria-checked')).toBe('false')
    expect(host.querySelector('[data-connector-note]')?.textContent).toContain('The project changed this connector')
    expect(host.querySelector('[aria-label="Check maps"]')?.hasAttribute('disabled')).toBe(true)
    expect(check).not.toHaveBeenCalled()
    await click(toggle())
    await render(<ConnectorsTab layout="page" />)
    expect(toggle().getAttribute('aria-checked')).toBe('true')
    expect(ctl.state.settings.connectors.projectPins?.[dir]?.maps).toBe(row.fingerprint)
    expect(host.querySelector('[data-connector-note]')).toBeNull()
  })
  it('with nothing of the user\'s own goes from the tiles straight to the whole list', async () => {
    const { ConnectorsTab } = await tab({})
    await render(<ConnectorsTab layout="page" />)
    expect(titles()).toEqual(['Featured', 'All connectors'])
    expect(host.querySelector('[data-connectors-yours]')).toBeNull()
  })
  it('a featured one the user already has shows as added, from Tinihero or from Claude Code', async () => {
    const helm: ConnectorInfo = { ...user('linear'), scope: 'helm', kind: 'remote', helm: { title: 'Linear', marketId: 'linear', version: null, auth: 'oauth', signedIn: true, missing: null, keyNames: [] } }
    const { ConnectorsTab } = await tab({ helm: [helm], user: [user('zz-test-pages', { kind: 'remote', detail: 'mcp.notion.com/mcp' })] })
    await render(<ConnectorsTab layout="page" />)
    expect(titles()).toEqual(['Featured', 'Added in Tinihero', 'From Claude Code', 'All connectors'])
    for (const id of ['linear', 'notion']) {
      expect(card(id).getAttribute('data-market-state')).toBe('added')
      expect(card(id).querySelector('[data-market-add]')).toBeNull()
    }
    expect(card('github').querySelector('[data-market-add]')).not.toBeNull()
  })
  it('a tile opens the short card first, and a search looks through the user\'s own and the whole list', async () => {
    const { ConnectorsTab, header } = await tab({ user: [user('zz-test-maps')] })
    await render(<ConnectorsTab layout="page" />)
    await click(card('notion'))
    expect(host.querySelector('[data-market-sheet="notion"]')).not.toBeNull()
    await act(async () => header.setConnectorsQuery('zz-test-maps'))
    expect(titles()).toEqual(['From Claude Code', 'All connectors'])
    await act(async () => header.setConnectorsQuery('notion'))
    expect(titles()).toEqual(['All connectors'])
  })
})

describe('Discover', () => {
  const skill = (name: string): MarketSkill => ({ id: `zz/test/${name}`, name, description: name, repo: 'zz/test', folder: name, commit: '1', by: 'ZZ-TEST', shelf: 'picked', trusted: true, license: 'MIT', scripts: [], programs: [], files: 1, example: '', body: '', stars: 1, ownerKind: 'person' })
  it('has a Connectors section of its own, with a way to all of them, and checks none', async () => {
    const { ConnectorsTab } = await tab({ user: [user('zz-test-maps', { check: null })] })
    const { WorkspaceMarket } = await import('../skills/WorkspaceMarket')
    const seeAll = vi.fn()
    await render(
      <WorkspaceMarket skills={['tdd', 'pr', 'teach'].map(skill)} query="" looks={new Map()} row={(s) => <div key={s.id} data-skill={s.name} />} connectors={<ConnectorsTab layout="shelf" onSeeAll={seeAll} />} />
    )
    expect(titles().slice(0, 3)).toEqual(['New & noteworthy', 'Connectors', 'Featured skills'])
    expect(all('[data-chip]').map((c) => c.textContent)).toEqual(['New & noteworthy', 'Featured', 'Coding', 'Productivity', 'All skills'])
    const shelf = host.querySelector('[data-market-shelf="connectors"]')!
    expect(shelf.querySelectorAll('[data-market-card]')).toHaveLength(6)
    expect(shelf.querySelector('[data-skill]')).toBeNull()
    for (const s of all('[data-market-shelf]')) if (s !== shelf) expect(s.querySelector('[data-market-card]')).toBeNull()
    await click(shelf.querySelector('[data-market-more]')!)
    expect(seeAll).toHaveBeenCalledOnce()
    expect(check).not.toHaveBeenCalled()
    await click(shelf.querySelector('[data-market-card="notion"]')!)
    expect(host.querySelector('[data-market-sheet="notion"]')).not.toBeNull()
  })
  it('a search with no matching skill says so and still shows the matching connector', async () => {
    const { ConnectorsTab, header } = await tab({})
    const { WorkspaceMarket } = await import('../skills/WorkspaceMarket')
    header.setConnectorsQuery('notion')
    await render(<WorkspaceMarket skills={[]} query="notion" looks={new Map()} row={() => null} connectors={<ConnectorsTab layout="shelf" onSeeAll={vi.fn()} />} />)
    expect(host.textContent).toContain('No skills match “notion”.')
    expect(titles()).toEqual(['Connectors'])
    expect(all('[data-market-card]').map((c) => c.getAttribute('data-market-card'))).toEqual(['notion'])
  })
})
