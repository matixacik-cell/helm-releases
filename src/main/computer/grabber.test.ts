import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { FakeComputer } from '../../../scripts/lib/fake-computer.mjs'
import { Grabber } from './grabber'
import { heldText, pinBox, regionPart, shortName, tidyPart, type Held } from './held'
import { InProcessHelper } from './helper'
import { OverlayLayer, type Drawing } from './overlay/layer'
import { WindowView } from './overlay/view'
import type { Visibility } from './overlay/watch'
import type { AppInfo } from './safety'

const WINDOW = [100, 100, 1000, 800] as const
describe('tidyPart', () => {
  const web = { role: 'AXWebArea', frame: WINDOW }, win = { role: 'AXWindow', frame: WINDOW }
  it('goes from a temperature out to its card, not to the page', () => {
    expect(tidyPart([{ role: 'AXStaticText', frame: [300, 300, 60, 40] }, { role: 'AXGroup', frame: [290, 280, 90, 70] },
      { role: 'AXGroup', frame: [240, 200, 400, 220] }, { role: 'AXGroup', frame: [110, 150, 980, 700] }, web, win], WINDOW)).toEqual([232, 192, 416, 236])
  })
  it('keeps a card that already means something and leaves its row of cards', () => {
    expect(tidyPart([{ role: 'AXImage', frame: [200, 200, 300, 200] }, { role: 'AXGroup', frame: [200, 200, 900, 220] }, win], WINDOW)).toEqual([192, 192, 316, 216])
  })
  it.each(['AXImage', 'AXTable', 'AXHeading'])('keeps a named %s within its own bounds', role => {
    const picked = { role, frame: [270, 210, 300, 300] as const }
    const parent = { role: 'AXGroup', frame: [260, 200, 320, 420] as const }
    expect(tidyPart([picked, parent, win], WINDOW)).toEqual([262, 202, 316, 316])
  })
  it('stays inside the window and refuses nothing', () => {
    expect(tidyPart([{ role: 'AXImage', frame: [100, 100, 200, 100] }, win], WINDOW)).toEqual([100, 100, 208, 108])
    expect(tidyPart([], WINDOW)).toBeUndefined()
  })
})
it('cuts corners, names things and sizes pins', () => {
  expect(regionPart('top-right', WINDOW)).toEqual([600, 100, 500, 400])
  expect(regionPart('center', WINDOW)).toEqual([350, 300, 500, 400])
  expect(regionPart('somewhere', WINDOW)).toBeUndefined()
  expect(shortName('the weather', [])).toBe('weather')
  expect(shortName('The Weather!', ['weather', 'weather-2'])).toBe('weather-3')
  expect(shortName('a screenshot of my', [])).toBe('picture')
  // Its own size, in the corner. Too big for the window: shrunk, with its shape kept.
  expect(pinBox({ width: 200, height: 100 }, { w: 1000, h: 800 }, 'bottom-left')).toEqual([3, 84.5, 20, 12.5])
  const [, , w, h] = pinBox({ width: 2000, height: 1000 }, { w: 1000, h: 800 })
  expect([w, h]).toEqual([45, 28.125])
})

const dir = mkdtempSync(join(tmpdir(), 'helm-grab-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
let layer: OverlayLayer | undefined
afterEach(() => layer?.clearAll())
function desk(refuse: string | null = null) {
  const fake = new FakeComputer(), helper = new InProcessHelper(fake)
  let scene: Drawing[] = [], move!: (v: Visibility) => void, ready = true
  const asked: string[] = []
  const frame = { x: 360, y: 140, w: 640, h: 400 }
  const overlays = layer = new OverlayLayer({ dataDir: dir, enabled: () => true, paint: s => { scene = s },
    observe: (_id, _pid, fn) => { move = fn; fn({ frame }); return () => {} }, source: new WindowView(helper, dir, undefined) })
  const g = new Grabber({ call: (cmd, args) => helper.call(cmd, args), app: name => helper.call<AppInfo>('app', { app: name }) as never,
    permit: async (_c, a) => { asked.push(typeof a === 'string' ? a : a.name); return refuse }, protected: async () => false,
    ready: () => ready, exclude: () => [77], overlays, folders: { desktop: '/fake/Desktop' } })
  const id = (label: string) => { const walk = (e: { id: string; label?: string; children?: never[] }): string | undefined =>
    e.label === label ? e.id : (e.children ?? []).map(walk).find(Boolean)
  return fake.apps.map(a => walk(a.root as never)).find(Boolean)! }
  return { fake, g, overlays, asked, id, scene: () => scene, move: (v: Visibility) => move(v), stop: () => { ready = false } }
}

it('grabs a part by its element and holds it by name, without a path or a picture', async () => {
  const d = desk()
  expect(await d.g.grab('c', { kind: 'part', id: d.id('Subject') }, 'the subject', 4, 'Mail')).toMatchObject({ isError: false, name: 'subject' })
  expect(d.fake.log.filter(l => l.cmd === 'grab')).toHaveLength(1)
  const [item] = d.g.held('c')
  expect(item).toEqual({ name: 'subject', kind: 'part', app: 'Mail', title: 'New Message', turn: 4, width: expect.any(Number), height: expect.any(Number) })
  expect(heldText(d.g.held('c'))).toBe('@subject = part of Mail "New Message"')
  expect(d.g.held('other')).toEqual([])
})
it('leaves Tinihero’s own marks out of the whole screen and can take the other display', async () => {
  const d = desk()
  await d.g.grab('c', { kind: 'screen' }, 'my screen', 1)
  await d.g.grab('c', { kind: 'screen', display: 1 }, 'the other screen', 1)
  expect(d.fake.log).toMatchObject([{ exclude_windows: [77] }, { exclude_windows: [77], display: 1 }])
  expect(d.asked).toEqual(['your screen', 'your screen'])
})
it('takes nothing while a password field is in view, or when the user said no', async () => {
  const d = desk()
  const r = await d.g.grab('c', { kind: 'window' }, 'this', 1, 'Safari')
  expect(r).toMatchObject({ isError: true, text: expect.stringContaining('password') })
  d.fake.front = d.fake.apps.find(a => a.name === 'Safari')!
  expect((await d.g.grab('c', { kind: 'screen' }, 'screen', 1)).isError).toBe(true)
  const no = desk('The user did not allow Tinihero to use Mail.')
  expect((await no.g.grab('c', { kind: 'window' }, 'mail', 1, 'Mail')).isError).toBe(true)
  for (const x of [d, no]) { expect(x.fake.shelf.size).toBe(0); expect(x.g.held('c')).toEqual([]) }
})
it('keeps the last eight and forgets them with the call', async () => {
  const d = desk()
  for (let n = 0; n < 10; n++) await d.g.grab('c', { kind: 'window' }, 'mail', n, 'Mail')
  expect(d.g.held('c').map(h => h.name)).toEqual(['mail-3', 'mail-4', 'mail-5', 'mail-6', 'mail-7', 'mail-8', 'mail-9', 'mail-10'])
  d.g.forget('c')
  await Promise.resolve()
  expect(d.g.held('c')).toEqual([])
  expect(d.fake.shelf.size).toBe(0)
})
it('pastes only into a field, says so when the app took nothing, and never sends', async () => {
  const d = desk()
  await d.g.grab('c', { kind: 'window' }, 'notes', 1, 'Notes')
  const mail = d.fake.front = d.fake.apps.find(a => a.name === 'Mail')!
  expect(await d.g.paste('c', 'notes', 'Mail')).toMatchObject({ isError: false, text: 'It’s in Mail.' })
  expect(d.g.held('c')[0]!.placed).toEqual(['Mail'])
  const body = mail.root.children!.find(e => e.label === 'Message')!
  expect(body.pictures).toHaveLength(1)
  expect(d.fake.log.some(l => l.do === 'click' || l.cmd === 'act')).toBe(false)
  expect(d.fake.clipboard).toBe('his own words')
  d.fake.takesPictures = false
  expect(await d.g.paste('c', 'notes', 'Mail')).toMatchObject({ isError: true, text: expect.stringContaining('didn’t take') })
  d.fake.takesPictures = 'read'
  expect(await d.g.paste('c', 'notes', 'Mail')).toMatchObject({ isError: true, text: expect.stringContaining('can’t see it') })
  expect(d.g.held('c')[0]!.placed).toEqual(['Mail'])
  expect(body.pictures).toHaveLength(1)
  d.fake.setFocus(mail, null)
  expect((await d.g.paste('c', 'notes', 'Mail')).isError).toBe(true)
  expect((await d.g.paste('c', 'weather', 'Mail')).isError).toBe(true)
})
it('pastes into the field that was asked for and no other', async () => {
  const d = desk()
  await d.g.grab('c', { kind: 'window' }, 'notes', 1, 'Notes')
  const mail = d.fake.front = d.fake.apps.find(a => a.name === 'Mail')!
  const body = mail.root.children!.find(e => e.label === 'Message')!, other = mail.root.children!.find(e => e.role === 'AXTextField')!
  d.fake.setFocus(mail, other as never)
  expect(await d.g.paste('c', 'notes', 'Mail', d.id('Message'))).toMatchObject({ isError: true, text: expect.stringContaining('another field') })
  expect(other.pictures).toBeUndefined()
  d.fake.setFocus(mail, body as never)
  expect((await d.g.paste('c', 'notes', 'Mail', d.id('Message'))).isError).toBe(false)
  expect(body.pictures).toHaveLength(1)
})
it('cuts a box out of the window when the text cannot name the part, and says so when an element is gone', async () => {
  const d = desk()
  expect(await d.g.grab('c', { kind: 'part', box: [50, 0, 50, 25] }, 'logo', 1, 'Mail')).toMatchObject({ isError: false, name: 'logo' })
  expect(d.fake.log.findLast(l => l.cmd === 'grab')!.rect).toEqual([680, 140, 320, 100])
  for (const box of [[60, 0, 50, 25], [0, 0, 0, 10], [-5, 0, 20, 20], [0, NaN, 10, 10]] as const)
    expect((await d.g.grab('c', { kind: 'part', box: [...box] }, 'logo', 1, 'Mail')).isError).toBe(true)
  expect(await d.g.grab('c', { kind: 'part', id: 'e99999' }, 'weather', 1, 'Mail')).toMatchObject({ isError: true, text: 'I can’t find that part in the window.' })
})
it('copies, and saves next to a file of the same name', async () => {
  const d = desk()
  await d.g.grab('c', { kind: 'window' }, 'mail', 1, 'Mail')
  await d.g.copy('c', 'mail')
  expect(d.fake.clipboard).toMatchObject({ app: 'Mail' })
  expect((await d.g.save('c', 'mail', 'desktop')).text).toBe('Saved as mail.png.')
  expect((await d.g.save('c', 'mail', 'Desktop')).text).toBe('Saved as mail-2.png.')
  expect((await d.g.save('c', 'mail', '/etc')).isError).toBe(true)
  expect([...d.fake.files!]).toEqual(['/fake/Desktop/mail.png', '/fake/Desktop/mail-2.png'])
})
it('pins over a window, changes size, place and see-through, hides and goes with it', async () => {
  const d = desk()
  await d.g.grab('c', { kind: 'part', id: d.id('Subject') }, 'the subject', 1, 'Mail')
  expect(await d.g.pin('c', 'subject', 'Notes', { region: 'bottom-left', opacity: .5 })).toMatchObject({ isError: false })
  const pin = () => d.scene().find(p => p.item.type === 'picture')
  expect(pin()!.item).toMatchObject({ opacity: .5, src: expect.stringMatching(/^data:image\/png;base64,/) })
  expect(d.g.held('c')[0]!.pinned).toEqual({ app: 'Notes', spot: 'bottom left', opacity: .5 })
  const before = pin()!.bounds
  expect(await d.overlays.arrange('c', 'subject', { region: 'top-right', opacity: 1 })).toBe(true)
  expect(pin()!.item).toMatchObject({ opacity: 1 })
  expect(pin()!.bounds.x).toBeGreaterThan(before.x)
  expect(d.overlays.list('c')).toHaveLength(1)
  d.move('hidden')
  expect(pin()).toBeUndefined()
  d.move({ frame: { x: 400, y: 200, w: 640, h: 400 } })
  await vi.waitFor(() => expect(pin()!.bounds.y).toBeGreaterThan(200))
  expect(d.overlays.remove('c', 'subject')).toBe(true)
  expect(d.g.held('c')[0]!.pinned).toBeUndefined()
  expect(d.g.held('c')).toHaveLength(1)
})
it('does nothing once the call was stopped', async () => {
  const d = desk()
  d.stop()
  expect((await d.g.grab('c', { kind: 'screen' }, 'screen', 1)).isError).toBe(true)
  expect(d.fake.log).toEqual([])
})
const held: Held = { name: 'map', kind: 'part', width: 10, height: 10, app: 'Maps', turn: 1, pinned: { app: 'Notes', spot: 'middle', opacity: 1 }, placed: ['Mail', 'Slack'] }
it('tells a model names and places only', () => expect(heldText([{ ...held, name: 'a', pinned: undefined, placed: undefined }, held])).toBe(
  '@map = part of Maps, pinned over Notes, already in Mail and Slack; @a = part of Maps'))
