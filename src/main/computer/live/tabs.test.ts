import { gateReply } from './model-fixture'
import { afterEach, expect, it, vi } from 'vitest'
import { GATE_MODEL_ID } from '@shared/providers'
// @ts-expect-error The replay desktop is JavaScript without declarations.
import { desktop } from './replay/desktop.mjs'
import { InProcessHelper } from '../helper'
import { ComputerService } from '../service'
import type { OverlayLayer } from '../overlay/layer'
import { Conversation } from './conversation'
import { gateModels } from './model'
import { ReplayMac } from './replay-mac'
import { readTabs, tabSnapshot } from './tabs'
import { Desktop, parseTool } from './tools'
import { LiveTrace } from './timing'

const chrome = 'Google Chrome'
const close: (() => void)[] = []
afterEach(() => { for (const f of close.splice(0)) f() })

type Call = [name: string, args?: Record<string, unknown>]
const visit = (url: string, newTab: boolean): Call => ['visit', { url, browser: '', newTab, clause: url }]
const select = (position: number): Call => ['selectTab', { position }]
const search = (query: string, newTab: boolean): Call => ['searchWeb', { query, browser: '', newTab, clause: query }]
const read: Call = ['read', { target: chrome }]

// Script only the model's choices. The real parser, conversation, permission
// checks, browser gestures and replay desktop produce all observations.
function fixture() {
  const events: { kind: string; text: string }[] = []
  const mac: ReplayMac & { overlays: OverlayLayer } = desktop(ReplayMac, 2, (kind: string, text: string) => {
    const event = { kind, text }
    events.push(event)
    return event
  })
  const service = new ComputerService({
    helper: new InProcessHelper(mac), overlays: mac.overlays, enabled: () => true, unavailable: () => null,
    shotsDir: '', self: { pid: 9999, bundleIds: [] }, emit() {}
  })
  const queue: Call[] = []
  const inputs: { result?: string; lastTabs?: { active: string; ordered: string[]; cached?: boolean } }[] = []
  const models = gateModels({ baseUrl: 'https://gate.invalid', model: GATE_MODEL_ID, key: 'test' }, async (_, init) => {
    const body = JSON.parse(String(init?.body))
    const input = JSON.parse(body.messages[1].content)
    inputs.push(input)
    const [name, args] = queue.shift() ?? [input.allowed.includes('done') ? 'done' : 'report']
    return gateReply(name, { ...args, say: 'I am checking the browser.' })
  }, [chrome])
  const voice = new Conversation(service, 'tabs', 'full', {
    say: () => 1, quiet() {}, emit() {}, activity() {}
  }, { names: [chrome], browser: chrome }, { models: () => models, working: () => false, cancel() {} })
  close.push(() => { voice.dispose(); service.stopAll(); mac.close() })
  const send = (text: string, final: boolean) => voice.receive({ type: 'words', role: 'user', text, final })
  async function ask(text: string, ...calls: Call[]) {
    queue.push(...calls)
    send(text, true)
    await vi.waitFor(() => expect(voice.busy).toBe(false), { interval: 5, timeout: 3500 })
    expect(queue).toHaveLength(0)
    return inputs.at(-1)!
  }
  async function partial(text: string, call: Call) {
    queue.push([call[0], { risk: false, ...call[1] }])
    send(text, false)
    await vi.waitFor(() => expect(queue).toHaveLength(0), { interval: 5 })
  }
  const actions = () => events.filter(e => e.kind === 'action').map(e => e.text)
  const effects = () => events.filter(e => e.kind === 'effect').map(e => e.text)
  return { mac, ask, actions, effects, partial, inputs, events }
}

it.each([
  ['park.test', 'trail.test', false],
  ['ceramics.test', 'kiln.test', true],
  ['atlas.test', 'tides.test', false]
] as const)('keeps the first page when opening %s and then %s in new tabs', async (a, b, separate) => {
  const f = fixture()
  if (separate) await f.ask('Put ' + a + ' in its own tab.', visit(a, true))
  const result = separate
    ? await f.ask('Give ' + b + ' its own tab too.', visit(b, true))
    : await f.ask('Give me separate tabs for ' + a + ' and ' + b, visit(a, true), visit(b, true))
  expect(f.effects()).toEqual(['visit https://' + a + '/', 'visit https://' + b + '/'])
  expect(f.actions().filter(s => s.endsWith('cmd+t'))).toHaveLength(2)
  expect(result.lastTabs?.ordered.slice(-2)).toEqual([
    expect.stringMatching(/^4\. e\d+ /), expect.stringMatching(/^5\. e\d+ /)
  ])
  expect(result.lastTabs?.ordered[3]).toContain(a)
  expect(result.lastTabs?.ordered[4]).toContain(b)
  expect(result.result).toContain('Active tab: ' + b)
})

it.each(['harbor.test', 'looms.test', 'moss.test'])('switches back to %s by a verified tab click', async site => {
  const f = fixture()
  await f.ask('Show ' + site + ' here and reef.test separately.', visit(site,false), visit('reef.test',true))
  const n = f.actions().length
  const next = await f.ask('Take me back to ' + site, select(3))
  expect(f.actions().slice(n)).toEqual(['click Google Chrome ' + site])
  expect(next.lastTabs?.active).toBe(site)
  expect(next.result).toBe('Active tab: ' + site)
})

it.each(['cabin.test', 'bridge.test', 'forest.test'])('visits %s here without creating a tab', async site => {
  const f = fixture()
  await f.ask('Use this tab for ' + site, visit(site,false))
  expect(f.actions().some(s => s.endsWith('cmd+t'))).toBe(false)
  expect(f.effects()).toEqual(['visit https://' + site + '/'])
})

it.each([3, 38, 101])('reads all %i tabs and refreshes the selected site when it changes', async length => {
  const f = fixture()
  const bar = f.mac.front.root.children![0]!
  const strip = Array.from({ length }, (_, i) => ({
    role: 'AXTab', id: 'e' + (9000+i), label: 'pond' + i + '.test', selected: i === 0
  }))
  bar.children = [bar.children![0]!, ...strip]
  const first = await f.ask('Which page am I seeing?', read)
  expect(first.lastTabs?.active).toBe('pond0.test')
  expect(first.lastTabs?.ordered).toHaveLength(length)
  Object.assign(strip[0]!, { selected: false })
  Object.assign(strip.at(-1)!, { selected: true })
  const next = await f.ask('What about the last page now?', read)
  expect(f.inputs.at(-2)?.lastTabs?.cached).toBe(true)
  expect(f.inputs.at(-2)?.lastTabs?.ordered[0]).toBe('1. pond0.test')
  expect(next.lastTabs?.ordered.at(-1)).toBe(length + '. e' + (8999 + length) + ' pond' + (length - 1) + '.test')
  expect(next.lastTabs?.cached).toBeFalsy()
  expect(next.lastTabs?.active).toBe('pond' + (length - 1) + '.test')
  expect(f.actions()).toEqual([])
})

it.each([
  ['paper folding', 'paper making', false],
  ['river heights', 'river locks', true],
  ['lime trees', 'lemon trees', false]
] as const)('submits the corrected query once after hearing %s', async (early, final, newTab) => {
  const f = fixture()
  const start = 'Look up ' + early
  await f.partial(start, search(early, newTab))
  await f.ask(start + ', sorry, ' + final, search(final, newTab))
  expect(f.effects()).toEqual(['search ' + final])
  expect(f.actions().filter(a => a.endsWith('return'))).toHaveLength(1)
  expect(f.actions().filter(a => a.endsWith('cmd+t'))).toHaveLength(Number(newTab))
})

it('does not switch during a question or before hearing a revised tab choice', async () => {
  const f = fixture()
  await f.ask('What pages are open?', read)
  await f.partial('Go back to the first one', select(1))
  await f.ask('Go back to the first one, actually make that the second.', select(2))
  expect(f.actions()).toEqual(['click Google Chrome Analytics'])
})

it('anchors a mark to the checked tab ID without selecting that tab', async () => {
  const f = fixture()
  const scan = await f.ask('Which tab holds the inbox?', read)
  const id = /^1\. (e\d+) Inbox$/.exec(scan.lastTabs!.ordered[0]!)?.[1]
  expect(id).toBeDefined()
  await f.ask('Circle the inbox tab and leave the page alone.', read, ['overlay', { target: 'circle ' + id }])
  expect(f.events.filter(e => e.kind === 'overlay').map(e => e.text)).toEqual(['circle Inbox'])
  expect(f.actions()).toEqual([])
})

it('distinguishes browser tabs from page tabs and flags truncated data', () => {
  const tree = 'Chrome\ne1 tab "Daily | News" on\ne2 web "Forum"\n  e3 tab "Selected" selected\n… more not shown'
  expect(readTabs(tree)).toMatchObject({ partial: true, active: { id: 'e1', title: 'Daily | News' }, tabs: [{ id: 'e1' }] })
})

it('carries only a known hostname for an unchanged background title in the same browser', () => {
  const snapshot = (tree: string, previous?: ReturnType<typeof tabSnapshot>, pid = 1) =>
    tabSnapshot({ pid, app: chrome, front: chrome, tree }, s => s, previous)
  const first = snapshot('Chrome\ne1 tab "Maps" selected\ne2 web "Maps" url "https://terrain.test/private?q=hidden"')
  const next = 'Chrome\ne1 tab "Maps"\ne3 tab "Local" selected\ne4 web "Local" url "https://local.test/"'
  expect(snapshot(next, first).summary.ordered).toEqual(['terrain.test Maps', 'local.test Local'])
  expect(snapshot(next, first, 2).summary.ordered).toEqual(['Maps', 'local.test Local'])
  expect(snapshot(next + '\ne5 tab "Maps"', first).summary.ordered).toEqual(['Maps', 'local.test Local', 'Maps'])
})

it('rejects a stale tab choice after a browser restart and an unconfirmed click', async () => {
  const state = { app: chrome, pid: 7, front: chrome, tree: 'Chrome\ne3 tab "Loft" selected\ne8 tab "Beach"' }
  const choice = parseTool('tabAt 2', { names: [chrome] }, tabSnapshot(state, s => s))!
  const act = vi.fn(async () => ({ title: 'Click', text: '', isError: false }))
  const desktop = new Desktop({ read: async () => state, act, event() {} },
    new AbortController().signal, new LiveTrace('tab', 'none', () => {}))
  state.pid++
  await expect(desktop.execute(choice, true)).rejects.toThrow('Browser changed')
  expect(act).not.toHaveBeenCalled()
  state.pid--
  await expect(desktop.execute(choice, true)).rejects.toThrow('Switch unconfirmed. Active tab: Loft')
  expect(act).toHaveBeenCalledTimes(1)
})

it('waits through the old document after Return and reports the observed tab', async () => {
  const old = 'Chrome\ne1 tab "Old" selected\ne2 web "Old" url "https://old.test/"'
  const fresh = 'Chrome\ne1 tab "South" selected\ne2 web "South" url "https://south.test/"'
  const views = [old, fresh]
  const desktop = new Desktop({
    read: async () => ({ app: chrome, front: chrome, tree: views.shift()! }),
    act: async () => ({ title: 'OK', text: '', isError: false }), event() {}
  }, new AbortController().signal, new LiveTrace('visit', 'none', () => {}))
  const tool = parseTool('urlHere south.test', { names: [chrome], browser: chrome })!
  await expect(desktop.execute(tool, true)).resolves.toContain('Active tab: South (south.test)')
})

it('visits a complete site in a new tab while speech is still partial', async () => {
  const f = fixture()
  const words = 'Go to marsh.test'
  await f.partial(words, visit('marsh.test', true))
  await vi.waitFor(() => expect(f.effects()).toEqual(['visit https://marsh.test/']))
  await f.ask(words + ' in a new tab.')
  expect(f.effects()).toHaveLength(1)
  expect(f.actions().filter(s => s.endsWith('cmd+t'))).toHaveLength(1)
})

it('submits a stable search in an empty tab before the final packet', async () => {
  const f = fixture()
  const words = 'Find coral reefs'
  await f.partial(words, search('coral reefs', false))
  await vi.waitFor(() => expect(f.effects()).toEqual(['search coral reefs']))
  await f.ask(words)
  expect(f.effects()).toHaveLength(1)
  expect(f.actions().some(s => s.endsWith('cmd+t'))).toBe(false)
})

it('protects the existing page and reuses a matching current-tab choice at final', async () => {
  const f = fixture()
  await f.ask('Visit bay.test', visit('bay.test', false))
  const words = 'Go to pier.test here'
  await f.partial(words, visit('pier.test', false))
  await vi.waitFor(() => expect(f.actions().filter(s => s.startsWith('open_app'))).toHaveLength(2))
  expect(f.effects()).toEqual(['visit https://bay.test/'])
  const next = await f.ask(words)
  expect(f.effects()).toEqual(['visit https://bay.test/', 'visit https://pier.test/'])
  expect(next.result).toContain('Active tab: pier.test')
  expect(f.actions().some(s => s.endsWith('cmd+t'))).toBe(false)
})

it('honors a late new-tab choice without overwriting the original page', async () => {
  const f = fixture()
  await f.ask('Visit west.test', visit('west.test', false))
  const words = 'Visit east.test'
  await f.partial(words, visit('east.test', false))
  await vi.waitFor(() => expect(f.actions().filter(s => s.startsWith('open_app'))).toHaveLength(2))
  const next = await f.ask(words + ' in a separate tab.', visit('east.test', true))
  expect(next.lastTabs?.ordered.slice(-2)).toEqual([expect.stringContaining('west.test'), expect.stringContaining('east.test')])
  expect(f.effects()).toHaveLength(2)
})

it('holds a switch until final and reuses the same verified choice without asking again', async () => {
  const f = fixture()
  await f.ask('Read the tab strip.', read)
  const words = 'Go back to my inbox'
  await f.partial(words, select(1))
  expect(f.actions()).toEqual([])
  const next = await f.ask(words)
  expect(f.actions()).toEqual(['click Google Chrome Inbox'])
  expect(next.result).toBe('Active tab: Inbox')
})

it('starts a path visit by launching early and submits the path only on matching final words', async () => {
  const f = fixture()
  const words = 'Open clay.test/pots'
  await f.partial(words, visit('clay.test/pots', true))
  await vi.waitFor(() => expect(f.actions()).toEqual(['open_app Google Chrome']))
  const next = await f.ask(words)
  expect(f.effects()).toEqual(['visit https://clay.test/pots'])
  expect(next.result).toContain('Active tab: clay.test')
})

it.each(['restored', 'changed', 'lost'] as const)('checks both tabs on a late correction to here (%s)', async mode => {
  const original = 'Chrome\ne1 tab "Work" selected'
  const created = 'Chrome\ne1 tab "Work"\ne2 tab "New Tab" selected'
  const visited = created.replace('New Tab', 'chart.test')
  const views = [original, created, visited, mode === 'changed' ? original : visited,
    mode === 'lost' ? 'Chrome\ne3 tab "Different" selected' : original, 'Chrome\ne1 tab "chart.test" selected']
  const actions: string[] = []
  const desktop = new Desktop({
    read: async () => ({ app: chrome, pid: 24, front: chrome, tree: views.shift()! }),
    act: async action => {
      actions.push(action.keys ?? action.text ?? action.do)
      return { title: 'OK', text: '', isError: false }
    },
    event() {}
  }, new AbortController().signal, new LiveTrace('relocate', 'none', () => {}))
  const apps = { names: [chrome], browser: chrome }
  await desktop.execute(parseTool('urlNew chart.test', apps)!, false)
  const move = desktop.execute(parseTool('urlHere chart.test', apps)!, true)
  if (mode === 'restored') await expect(move).resolves.toContain('Active tab: chart.test')
  else await expect(move).rejects.toThrow(/changed|unconfirmed/)
  expect(actions.filter(a => a === 'cmd+w')).toHaveLength(mode === 'changed' ? 0 : 1)
  expect(actions.filter(a => a === 'return')).toHaveLength(mode === 'restored' ? 2 : 1)
})

it('fills a new blank tab created during speech without opening a second one', async () => {
  const f = fixture()
  await f.partial('A new tab', ['visit', { url: '', newTab: true, browser: '', clause: 'new tab' }])
  await vi.waitFor(() => expect(f.actions()).toContain('key Google Chrome cmd+t'))
  await f.ask('A new tab for skates.test', visit('skates.test', true))
  expect(f.effects()).toEqual(['visit https://skates.test/'])
  expect(f.actions().filter(s => s.endsWith('cmd+t'))).toHaveLength(1)
})

it('does not trust an unchanged tab strip after the new-tab shortcut', async () => {
  const actions: string[] = []
  const desktop = new Desktop({
    read: async () => ({ app: chrome, pid: 24, front: chrome, tree: 'Chrome\ne1 tab "Work" selected' }),
    act: async action => {
      actions.push(action.keys ?? action.text ?? action.do)
      return { title: 'OK', text: '', isError: false }
    },
    event() {}
  }, new AbortController().signal, new LiveTrace('no-tab', 'none', () => {}))
  const tool = parseTool('urlNew chart.test', { names: [chrome], browser: chrome })!
  await expect(desktop.execute(tool, false)).rejects.toThrow('New tab unconfirmed')
  expect(actions).toEqual(['open_app', 'cmd+t'])
})

const onSite = (site: string, query: string): Call => ['searchSite', { site, query, browser: '' }]

it('searches on the named site, then again on the page that is open', async () => {
  const f = fixture()
  await f.ask('Look for a desk lamp on shop.example', onSite('shop.example', 'desk lamp'))
  const searched = () => f.events.filter(e => /^(?:site )?search /.test(e.text)).map(e => e.text)
  expect(searched()).toEqual(['site search https://shop.example/ desk lamp'])
  const tabs = f.inputs.at(-1)!.lastTabs!.ordered.length
  await f.ask('And a kettle', onSite('', 'kettle'))
  expect(searched()).toEqual(['site search https://shop.example/ desk lamp', 'site search https://shop.example/ kettle'])
  expect(f.inputs.at(-1)!.lastTabs!.ordered).toHaveLength(tabs)
})

it('leaves a page without one clear search box to the model', async () => {
  const f = fixture()
  await f.ask('Open shop.example', visit('shop.example', true))
  const page = f.mac.front.root.children![1]!
  page.children = page.children!.filter((e: { role?: string }) => e.role !== 'AXTextField')
  const seen = await f.ask('Search it for a kettle', onSite('', 'kettle'))
  expect(seen.result).toContain('Nothing searched yet')
  expect(f.events.some(e => /search /.test(e.text) && /kettle/.test(e.text))).toBe(false)
})
