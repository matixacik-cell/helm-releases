/**
 * What a typed chat's steps wait for on the Mac. Models put fixed waits between steps ("wait 3000" after Return). Helm
 * handed them to the helper as they were, so a page that was there after 1.2 s still cost 3; Live never does that
 * (live/session.ts: it watches the window). Timed for real on the simulated Mac, whose pages and reads take as long as
 * measured on real ones. HELM_WAITS_TABLE=1 prints the table, HELM_LOOKS_SERVICE=<path> times another checkout's service.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { ComputerAction } from '@shared/computer'
import { FakeComputer } from '../../../scripts/lib/fake-computer.mjs'
import { InProcessHelper } from './helper'
import { judgeChanges } from './click-check'
import { changesBetween, enoughFor } from './page-ready'
import type { ComputerService as Service } from './service'

const { ComputerService } = await import(process.env.HELM_LOOKS_SERVICE ?? './service') as typeof import('./service')
const other = !!process.env.HELM_LOOKS_SERVICE
const dir = mkdtempSync(join(tmpdir(), 'helm-waits-'))
const table: string[] = []
afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
  if (process.env.HELM_WAITS_TABLE) process.stdout.write(['', '| steps | asked to wait | took | steps that ran too early |', '| --- | ---: | ---: | --- |', ...table.sort(), ''].join('\n'))
})

/** Chrome on a simulated Mac. `saw`: the window's title at the moment each step ran. */
function mac(closed: string[] = [], desk?: string) {
  const fake = new FakeComputer(desk ? { desk } : { live: true, sites: { load: 1200, read: 75 }, closed })
  const chrome = fake.apps.find(a => a.name === 'Google Chrome')!
  const saw: string[] = []
  const inner = fake.one.bind(fake)
  fake.one = async (a: ComputerAction, ...rest: unknown[]) => {
    saw.push(a.do + ' ' + (a.keys ?? '') + '@' + chrome.window)
    return inner(a, ...rest as [never, never, never])
  }
  const service: Service = new ComputerService({
    helper: new InProcessHelper(fake), enabled: () => true, accessOf: () => 'full', unavailable: () => null,
    emit: () => {}, shotsDir: dir, self: { pid: 999_999, bundleIds: ['com.matixacik.helm'] }, lingerMs: 5, holdMs: 5
  })
  const run = async (input: object) => {
    const from = performance.now()
    const r = await service.run('c', 'pi', { action: 'act', ...input })
    return { ...r, ms: performance.now() - from }
  }
  return { fake, saw, service, run }
}

const app = 'Google Chrome'
const open = { do: 'open_app', app }, wait = (ms: number) => ({ do: 'wait', ms })
const go = (address: string, bar = 'cmd+l') => [{ do: 'key', keys: bar }, { do: 'type', text: address }, { do: 'key', keys: 'return' }]

/** name, steps, most seconds, what the last step has to see. */
const rows: [string, object, number, string[], string?][] = [
  ['open Chrome, wait 2 s, open a page, wait 3 s', { actions: [open, wait(2000), ...go('youtube.com'), wait(3000)] }, 3.6, []],
  ['the same with Chrome closed', { app, actions: [open, wait(2000), ...go('youtube.com'), wait(3000)] }, 3.6, [app]],
  ['a new tab, wait 1 s, a drawing page, wait 4 s, a key', { app, actions: [{ do: 'key', keys: 'cmd+t' }, wait(1000), { do: 'type', text: 'jspaint.app' }, { do: 'key', keys: 'return' }, wait(4000), { do: 'key', keys: 'b' }] }, 3.8, [], 'key b@Untitled - Paint'],
  // The user's Mac, 23.12.2026, 9:38: 1.4 s and 1.2 s of waiting for a window that was there. Only the page itself is waited for.
  ['open Chrome, wait 1.5 s, the address field, wait 1.2 s, a page', { app, actions: [open, wait(1500), { do: 'key', keys: 'cmd+l' }, wait(1200), { do: 'type', text: 'youtube.com' }, { do: 'key', keys: 'return' }] }, 2.8, []],
  ['a page and nothing else (no wait asked)', { app, actions: go('youtube.com') }, 2.6, []]
]
describe.concurrent('fixed waits in a typed chat', () => {
  for (const [name, input, most, closed, last] of rows) it(name, async () => {
    const m = mac(closed)
    const r = await m.run(structuredClone(input))
    m.service.onTurnEnd('c')
    const asked = (input as { actions: ComputerAction[] }).actions.reduce((n, a) => n + (a.do === 'wait' ? a.ms! : 0), 0)
    const early = last && m.saw.at(-1) !== last ? m.saw.at(-1)! : ''
    table.push(`| ${name} | ${(asked / 1000).toFixed(1)} s | ${(r.ms / 1000).toFixed(1)} s | ${early || 'none'} |`)
    expect(r.isError, r.text).toBe(false)
    if (other) return
    expect(early).toBe('')
    expect(r.ms).toBeLessThan(most * 1000)
  }, 20_000)
})

it('opens a page in a Chrome that was not running, as slow as on the user\'s Mac', async () => {
  // 1.9 s to start, 0.4 s for what is in the window, 1.2 s for the page, 0.6 s until it stands still. The rest was waiting.
  const m = mac([], 'closed')
  const r = await m.run({ app, actions: [open, wait(1500), { do: 'key', keys: 'cmd+t' }, wait(1200), { do: 'type', text: 'youtube.com' }, { do: 'key', keys: 'return' }] })
  expect(r.isError, r.text).toBe(false)
  expect(r.text).toContain('YouTube Home')
  expect(m.fake.desk!.state().page).toBe('YouTube')
  expect(r.ms).toBeLessThan(4800)
}, 20_000)

it.skipIf(other)('goes on early only when the next step has what it needs', () => {
  const key = (keys: string) => ({ do: 'key', keys }) as ComputerAction, type = { do: 'type', text: 'youtube.com' } as ComputerAction, launch = open as ComputerAction
  const tree = (name: string, focused: string, rows = '\n    e3 textfield "Address and search bar"') => `Google Chrome · window "${name}" · focused ${focused}\n  e2 toolbar${rows}\n  e5 web "${name}"\n    e6 textfield "Search"`
  const page = tree('Shop', 'e6'), bar = tree('Shop', 'e3'), tab = tree('New Tab', 'e3')
  const enough = (prev: ComputerAction, next: ComputerAction | undefined, before: string | undefined, now: string) => enoughFor(prev, next, before)?.(now) ?? false
  expect(enough(launch, key('cmd+l'), undefined, page)).toBe(true)
  // The window has no address field yet, only one inside a page.
  expect(enough(launch, key('cmd+l'), undefined, tree('Shop', 'e6', ''))).toBe(false)
  expect(enough(key('cmd+l'), type, page, bar)).toBe(true)
  // The keyboard is still in the page, or in the old tab.
  expect(enough(key('cmd+l'), type, page, page)).toBe(false)
  expect(enough(key('cmd+t'), type, bar, bar)).toBe(false)
  expect(enough(key('cmd+t'), type, undefined, tab)).toBe(false)
  expect(enough(key('cmd+t'), type, bar, tab)).toBe(true)
  // From one empty tab to the next: same name, another page.
  expect(enough(key('cmd+t'), type, tab, tab.replace('e5 web', 'e9 web'))).toBe(true)
  // Everything else keeps its wait: a click, Return, a command of an app, something after the opening that is no address bar.
  for (const [prev, next] of [[launch, type], [launch, undefined], [key('return'), key('cmd+t')], [{ do: 'click', id: 'e6' }, type], [key('cmd+n'), type], [key('cmd+l'), key('return')], [key('cmd+l'), { ...type, id: 'e6' }]] as [ComputerAction, ComputerAction | undefined][])
    expect(enoughFor(prev, next, page)).toBeUndefined()
})

it.skipIf(other)('still tells what a step did while the window was watched', async () => {
  const m = mac()
  const link = { id: 'e9001', role: 'AXLink', label: 'Shop' }, menu = { id: 'e9002', role: 'AXButton', label: 'Menu' }
  const chrome = m.fake.apps.find(a => a.name === app)!
  const web = chrome.root.children![1]!
  web.children = [link, menu]
  const inner = m.fake.one
  m.fake.one = async (a: ComputerAction, ...rest: unknown[]) => {
    const note = await inner(a, ...rest as [never, never, never])
    // The page a link leads to is there 500 ms later. The menu opens after 400 ms and the window keeps its name.
    if (a.id === link.id) setTimeout(() => { chrome.window = 'The shop'; web.children = [{ id: 'e9003', role: 'AXStaticText', label: 'Lamps from 49' }] }, 500)
    if (a.id === menu.id) setTimeout(() => { web.children!.push({ id: 'e9004', role: 'AXMenuItem', label: 'Sign out' }) }, 400)
    return note
  }
  const opened = await m.run({ app, actions: [{ do: 'click', id: menu.id }, wait(1500)] })
  expect(opened.text).toContain('Sign out')
  expect(opened.text).not.toMatch(/real_mouse|Nothing changed/)
  const followed = await m.run({ app, actions: [{ do: 'click', id: link.id }, wait(3000)] })
  expect(followed.text).toContain('Lamps from 49')
  expect(followed.text).toContain('Done: 2 of 2 steps')
  expect(followed.text).not.toMatch(/real_mouse|Nothing changed/)
  expect(followed.ms).toBeLessThan(2000)
  // Something to do after the page is there: the answer still says what the page is.
  const more = await m.run({ app, actions: [...go('jspaint.app'), wait(3000), { do: 'key', keys: 'b' }] })
  expect(more.text).toContain('canvas')
}, 20_000)

it.skipIf(other).each([[[]], [[app]]])('opens an app by the name people use (closed: %j)', async (closed: string[]) => {
  // DeepSeek, 22.12.2026: "Chrome" was refused in 6 of 15 runs, one to three more round trips each.
  for (const [named, opened] of [['Chrome', app], ['Chrome', 'chrome'], [undefined, 'Chrome']]) {
    const r = await mac(closed).run({ ...(named ? { app: named } : {}), actions: [{ do: 'open_app', app: opened }, ...go('youtube.com')] })
    expect(r.isError, r.text).toBe(false)
    expect(r.text).toContain('YouTube')
  }
  // Any other short name: fine when the batch opens the app first. Steps before that would go nowhere.
  const m = mac(['Notes'])
  expect((await m.run({ app: 'My notes', actions: [{ do: 'open_app', app: 'Notes' }] })).isError).toBe(false)
  for (const actions of [[{ do: 'key', keys: 'cmd+t' }, { do: 'open_app', app: 'Notes' }], [{ do: 'key', keys: 'cmd+t' }]]) {
    const no = await mac(['Notes']).run({ app: 'My notes', actions })
    expect(no.isError).toBe(true)
    expect(no.text).toContain('is not open')
  }
}, 30_000)

it.skipIf(other)('does not take the empty new tab for the page that was asked for', async () => {
  // The window was compared with the one before the whole batch: the new tab looked like a finished page (DeepSeek, 22.12.2026).
  const r = await mac().run({ app, actions: [{ do: 'key', keys: 'cmd+t' }, ...go('jspaint.app')] })
  expect(r.text).toContain('Untitled - Paint')
  expect(r.text).toContain('canvas')
}, 20_000)

it.skipIf(other)('says that a drawing is there, and where one can be made', async () => {
  const m = mac()
  await m.run({ app, actions: go('jspaint.app') })
  const canvas = /(e\d+) canvas/.exec((await m.service.run('c', 'pi', { action: 'tree', app })).text)![1]!
  const drawn = await m.run({ app, actions: [{ do: 'focus_app', app }, { do: 'draw', area: canvas, strokes: [{ type: 'circle', cx: 500, cy: 500, r: 300 }] }] })
  expect(drawn.text).toContain('The marks are on the canvas')
  expect(drawn.text).not.toContain('Nothing changed')
  const tab = await m.run({ app, actions: [{ do: 'key', keys: 'cmd+t' }] })
  const web = /(e\d+) web/.exec(tab.text)![1]!
  const none = await m.run({ app, actions: [{ do: 'draw', area: web, strokes: ['M100 100L900 900'] }] })
  expect(none.isError).toBe(true)
  expect(none.text).toContain('open one, e.g. jspaint.app')
}, 20_000)

it('opens a paint page and draws on it in one act', async () => {
  // Two trips to the model before: one to open the page, one to say the canvas's ID back (4.4 to 6.8 s of it, 22.12.2026).
  const strokes = [{ type: 'circle', cx: 500, cy: 500, r: 300 }]
  const m = mac()
  const r = await m.run({ app, actions: [{ do: 'key', keys: 'cmd+t' }, ...go('jspaint.app'), wait(3000), { do: 'draw', strokes }] })
  expect(r.isError, r.text).toBe(false)
  expect(r.text).toContain('Done: 6 of 6 steps.')
  expect(r.text).toContain('The marks are on the canvas')
  // The page's whole text is no news once the picture is on it.
  expect(r.text).not.toContain('toolbar')
  const drew = m.fake.strokes.length
  expect(drew).toBeGreaterThan(0)
  // A label guessed for the page is no reason to stop: the drawing finds its canvas (3 s and one more call, 23.12.2026).
  const guess = mac()
  const guessed = await guess.run({ app, actions: [{ do: 'key', keys: 'cmd+t' }, ...go('jspaint.app'), { do: 'wait_for', label: 'No such label' }, { do: 'draw', strokes }] })
  expect(guessed.isError, guessed.text).toBe(false)
  expect(guessed.text).toContain('The marks are on the canvas')
  // The page is open already: no area, or only the word.
  for (const area of [undefined, 'canvas']) expect((await m.run({ app, actions: [{ do: 'draw', area, strokes }] })).text).toContain('The marks are on the canvas')
  // Strokes that cannot be drawn are refused before a tab opens, and so is a drawing without an app.
  const tabs = m.saw.length
  const bad = await m.run({ app, actions: [{ do: 'key', keys: 'cmd+t' }, { do: 'draw', strokes: ['nonsense'] }] })
  expect(bad.isError).toBe(true)
  expect(bad.text).toContain('Nothing was run')
  expect((await m.run({ actions: [{ do: 'focus_app', app }, { do: 'draw', strokes }] })).text).toContain('Name one app for this drag or drawing.')
  expect(m.saw.length).toBe(tabs)
  // A page with no canvas: what it is comes with the refusal, and nothing was drawn.
  const none = await m.run({ app, actions: [...go('youtube.com'), { do: 'draw', strokes }] })
  expect(none.isError).toBe(true)
  expect(none.text).toMatch(/Did 3 of 4 steps|shows no canvas/)
  expect(none.text).toContain('YouTube')
}, 30_000)

it.skipIf(other)('logs the kind of each step and the wait asked for, never what was typed', async () => {
  const lines: string[] = [], m = mac()
  Object.assign(m.service['o'], { logPhase: (line: string) => lines.push(line) })
  m.service.prepareTyped('c', Date.now(), 'some-model')
  const note = await m.run({ app: 'Notes', actions: [{ do: 'key', keys: 'cmd+n' }, wait(50)] })
  expect(note.isError, note.text).toBe(false)
  await m.run({ app, actions: [...go('private.example'), wait(1000), { do: 'key', keys: 'b' }] })
  await m.run({ app, actions: go('private.example/two') })
  const log = lines.join('\n')
  for (const phase of ['did_key', 'did_type', 'did_wait', 'watched_wait_ms', 'page_there_ms', 'page_wait_ms']) expect(log).toContain(phase)
  expect(log).toMatch(/did_wait \d+ 50\b/)
  expect(log).not.toMatch(/private/i)
}, 20_000)

// native.test.ts holds the helper's own words for these; the judge (click-check.ts) has to read both alike.
it.skipIf(other)('says what is new in the helper\'s words', () => {
  const was = 'Chrome · window "Shop" · focused e2\n  e1 web "Shop"\n    e2 textfield "Search"\n    e3 button "Menu"'
  expect(changesBetween(was, was)).toBe('Nothing changed on screen.')
  const now = 'Chrome · window "Lamps" · focused e3\n  e1 web "Lamps"\n    e3 button "Menu"\n    e4 list\n      e5 link "Desk lamp"'
  expect(changesBetween(was, now)).toBe(['Now in Chrome · window "Lamps"', 'New (2):', '  e4 list', '    e5 link "Desk lamp"',
    'Changed:', '  e1 web "Lamps"   (was: web "Shop")', 'Gone (1): e2 textfield "Search"', 'Focus: e3 button "Menu"'].join('\n'))
  expect(judgeChanges([changesBetween(was, now)]).verdict).toBe('real')
  // Only the link's address in the corner: the click was not followed.
  const hover = changesBetween(was, was + '\n  e9 text "https://example.com/lamps"')
  expect(judgeChanges([hover])).toMatchObject({ verdict: 'hover', linkPreview: true })
  // A list that was cut says nothing about what is missing from it.
  expect(changesBetween(was, 'Chrome · window "Shop" · focused e2\n  e1 web "Shop"\n… more not shown (list cut at 1 items: ask for one window, or max_nodes up to 1500)')).toBe('Partial view. Read the tree again.')
  // A window that shows no text, before and after.
  expect(changesBetween('Spotify · window "Spotify"', 'Spotify · window "Spotify"')).toBe('Nothing changed on screen.')
  // Nothing was there yet: all of it is new.
  expect(changesBetween('Chrome', now)).toBe(now)
})
