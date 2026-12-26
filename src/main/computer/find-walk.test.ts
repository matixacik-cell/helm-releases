import { expect, it, vi } from 'vitest'
import { describeFound, saySearch, type OutlineRow, type PickRow, type Place } from './find'
import { findAnywhere, mapRows, ORDER, WHERE, type WalkHelper } from './find-walk'

const signal = new AbortController().signal
type Section = string[]
interface App { title: string; nav?: Place['kind']; open: string; sections: Record<string, Section>; menus?: string[]; search?: Record<string, string[]>; typed?: boolean; secret?: string; asks?: string; settings?: App; links?: Record<string, string> }

/** A made-up app. Every press is written down. */
function desk(main: App) {
  let app = main, at = main.open, stamp = 0, list: OutlineRow[] = [], found = ''
  const did: string[] = []
  const helper: WalkHelper = {
    async outline() {
      const nav = app.nav ? Object.keys(app.sections).map(n => [{ sidebar: 'row', tab: 'tab', link: 'link' }[app.nav!], n, -1, 1] as OutlineRow) : []
      const rows = found ? app.search![found] ?? [] : app.sections[at]!
      list = [...nav, ...rows.map(r => { const [, kind, label] = /^(\w+) (.+)$/.exec(r)!; return [kind!, label!, -1, 0] as OutlineRow }),
        ...(app.menus ?? []).map(m => ['menu', m, -1, 0] as OutlineRow)]
      return { stamp: ++stamp, window: app.title, rows: list, cut: false, elements: 1, ...(app.typed && { typed: true }), ...(app.secret === at && { secret: true }), ...(app.search && !found && { search: true }),
        places: app.nav ? Object.keys(app.sections).map(label => ({ label, kind: app.nav!, selected: label === at })) : [] }
    },
    async reveal(s, n) { expect(s).toBe(stamp); did.push('show ' + list[n]![1]); return { shown: true, id: 'e' + n } },
    async go(s, n) {
      expect(s).toBe(stamp)
      const name = Object.keys(app.sections)[n]!
      did.push('go ' + name)
      if (name === app.asks) return { moved: true, asks: true }
      at = name
      return { moved: true }
    },
    async settings() { if (!main.settings) return false; did.push('settings'); app = main.settings; at = app.open; return true },
    async close() { did.push('close'); app = main; at = main.open },
    async search(words) { did.push('search ' + words); found = words },
    async open(link) { did.push('open ' + link); at = main.links![link]!; return true }
  }
  return { helper, did, at: () => at }
}
/** Says the line that holds `want`, and what kind of thing it is. */
const model = (want: RegExp | null, where = 'setting', order = '') => vi.fn<PickRow>(async (system, prompt) =>
  system === WHERE ? where : system === ORDER ? order : (want && prompt.split('\n').find(l => /^\d+ /.test(l) && want.test(l))?.split(' ')[0]) || '0')

const prefs: App = { title: 'Settings', nav: 'sidebar', open: 'General', sections: {
  General: ['popup Theme', 'switch Open at login', 'button Delete all chats'], Sounds: ['switch Chime', 'slider Volume'],
  'Hands-free': ['heading Talking instead of typing', 'switch Dictate anywhere', 'popup Shortcut'], Data: ['switch Improve the model', 'button Export data'] } }

it('goes to the section that has it, by meaning, and only ever opens sections', async () => {
  const { helper, did } = desk(prefs)
  const r = await findAnywhere(helper, 'voice typing', model(/Dictate/), signal)
  expect(r).toMatchObject({ found: { label: 'Dictate anywhere', kind: 'switch', shown: true }, section: 'Hands-free' })
  expect(did.every(d => /^(go|show) /.test(d))).toBe(true)
  expect(did.at(-1)).toBe('show Dictate anywhere')
  expect(r.learned!.find(l => l.name === 'Hands-free')!.rows).toContainEqual(['switch', 'Dictate anywhere'])
})

it('needs no model when the words are there in another section', async () => {
  const { helper, did } = desk(prefs)
  const pick = model(null)
  expect(await findAnywhere(helper, 'dictate anywhere', pick, signal)).toMatchObject({ section: 'Hands-free' })
  expect(did).toEqual(['go Sounds', 'go Hands-free', 'show Dictate anywhere'])
})

it('opens a section the user names, and looks inside one that fits', async () => {
  const a = desk(prefs)
  expect(await findAnywhere(a.helper, 'Sounds', model(null), signal)).toMatchObject({ found: { label: 'Sounds' } })
  expect(a.did).toEqual(['go Sounds', 'show Sounds'])
  const b = desk(prefs)
  // The model points at the section first, then at the row in it.
  const pick = vi.fn<PickRow>(async (_, prompt) => prompt.split('\n').find(l => / (?:Volume|Sounds)$/.test(l))?.split(' ')[0] ?? '0')
  expect(await findAnywhere(b.helper, 'how loud it is', pick, signal)).toMatchObject({ found: { label: 'Volume' }, section: 'Sounds' })
  expect(b.did).toEqual(['go Sounds', 'show Volume'])
})

it('opens the section itself when the user wants to be there', async () => {
  // The user's words hold the whole name, and nothing in it fits better.
  const a = desk(prefs), picksName = model(/ Sounds$/)
  expect(await findAnywhere(a.helper, 'the sounds page', picksName, signal)).toMatchObject({ opened: true, found: { label: 'Sounds' } })
  expect(a.at()).toBe('Sounds')
  // By meaning only: opened for "go to", looked through like the others for "where is".
  const b = desk(prefs)
  expect(await findAnywhere(b.helper, 'the noisy stuff', model(/ Sounds$/), signal, { open: true })).toMatchObject({ opened: true })
  expect(b.at()).toBe('Sounds')
  // What is found in a section is not a section.
  expect((await findAnywhere(desk(prefs).helper, 'volume', model(null), signal, { open: true })).opened).toBeUndefined()
})

it('goes straight there from what it read before', async () => {
  const first = desk(prefs)
  const { learned } = await findAnywhere(first.helper, 'nothing like this', model(null), signal)
  expect(learned!.map(l => l.name)).toEqual(['General', 'Sounds', 'Hands-free', 'Data'])
  const { helper, did } = desk(prefs)
  const pick = model(/Dictate/)
  expect(await findAnywhere(helper, 'voice typing', pick, signal, { map: learned })).toMatchObject({ section: 'Hands-free' })
  expect(did).toEqual(['go Hands-free', 'show Dictate anywhere'])
  expect(pick).toHaveBeenCalledTimes(1)
})

it('looks everywhere else when the app changed since', async () => {
  const { helper, did } = desk(prefs)
  const map = [{ name: 'Sounds', rows: [['switch', 'Dictate anywhere']] as [string, string][] }]
  expect(await findAnywhere(helper, 'dictate anywhere', model(null), signal, { map })).toMatchObject({ section: 'Hands-free' })
  expect(did).toEqual(['go Sounds', 'go Hands-free', 'show Dictate anywhere'])
})

it('goes back when it is nowhere, and says where it looked', async () => {
  const { helper, did, at } = desk(prefs)
  const r = await findAnywhere(helper, 'monthly spending limit', model(null), signal)
  expect(r.found).toBeUndefined()
  expect(r).toMatchObject({ looked: ['General', 'Sounds', 'Hands-free', 'Data'], sections: 4, nowhere: true })
  expect(saySearch({ ...r, app: 'Chat' }, 'a spending limit')).toBe('I can’t find a spending limit in Chat. I looked through all 4 sections, it’s not there.')
  expect(at()).toBe('General')
  expect(did.at(-1)).toBe('go General')
})

it('takes the likely sections first when there are many, and stops in time', async () => {
  const sections = Object.fromEntries(Array.from({ length: 30 }, (_, i) => ['Part ' + String.fromCharCode(65 + i % 26) + i, ['switch Option ' + i, 'popup Mode ' + i]]))
  const { helper, did } = desk({ title: 'Big', nav: 'sidebar', open: 'Part A0', sections })
  expect(await findAnywhere(helper, 'the special one', model(/Option 21/, '', '21 4'), signal)).toMatchObject({ section: 'Part V21' })
  expect(did[0]).toBe('go Part V21')
  let t = 0
  const slow = desk({ title: 'Big', nav: 'sidebar', open: 'Part A0', sections })
  const r = await findAnywhere(slow.helper, 'the special one', model(null), signal, { now: () => (t += 600) })
  expect(r.looked!.length).toBeLessThan(12)
  expect(r.sections).toBe(30)
  expect(r.nowhere).toBeUndefined()
  expect(slow.at()).toBe('Part A0')
})

it('never leaves a view with something typed in it, and stops where the app asks something', async () => {
  const a = desk({ ...prefs, typed: true })
  expect((await findAnywhere(a.helper, 'dictate anywhere', model(null), signal)).found).toBeUndefined()
  expect(a.did).toEqual([])
  const b = desk({ ...prefs, asks: 'Sounds' })
  expect(await findAnywhere(b.helper, 'dictate anywhere', model(null), signal)).toMatchObject({ asked: true })
  expect(b.did).toEqual(['go Sounds'])
})

it('opens the settings of an app for a setting, and closes them again when it is not there', async () => {
  const chat: App = { title: 'Chat', nav: 'sidebar', open: 'Trip', sections: { Trip: ['text Hello'], Work: ['text Plan'] }, settings: prefs }
  const a = desk(chat)
  expect(await findAnywhere(a.helper, 'voice typing', model(/Dictate/), signal)).toMatchObject({ section: 'Hands-free' })
  // Never through the user's chats.
  expect(a.did).not.toContain('go Work')
  expect(a.did[0]).toBe('settings')
  const b = desk(chat)
  expect(await findAnywhere(b.helper, 'fax machine', model(null), signal)).toMatchObject({ nowhere: true })
  expect(b.did.at(-1)).toBe('close')
  // The second time the settings are opened for it, not searched.
  const c = desk(chat)
  const { learned } = await findAnywhere(a.helper, 'voice typing', model(/Dictate/), signal)
  await findAnywhere(c.helper, 'dictate anywhere', model(null), signal, { map: learned })
  expect(c.did).toEqual(['settings', 'go Hands-free', 'show Dictate anywhere'])
})

it('closes the settings it opened from memory when the thing is gone', async () => {
  const { helper, did } = desk({ title: 'Chat', nav: 'sidebar', open: 'Trip', sections: { Trip: ['text Hello'], Work: ['text Plan'] }, settings: prefs })
  const map = [{ name: 'Sounds', rows: [['switch', 'Old chime']] as [string, string][] }]
  expect((await findAnywhere(helper, 'old chime', model(null, 'bell'), signal, { map })).found).toBeUndefined()
  expect(did).toEqual(['settings', 'go Sounds', 'close'])
})

it('uses the search field of the app for content, and empties it when nothing comes', async () => {
  const mail: App = { title: 'Inbox', open: 'list', sections: { list: ['row Jon · fence'] }, search: { loan: ['row Bank · Your loan'] } }
  const a = desk(mail)
  expect(await findAnywhere(a.helper, 'the mail from the bank about the loan', model(/Bank/, 'loan'), signal)).toMatchObject({ found: { label: 'Bank · Your loan' } })
  expect(a.did).toEqual(['search loan', 'show Bank · Your loan'])
  const b = desk(mail)
  expect((await findAnywhere(b.helper, 'the mail about the goat', model(null, 'goat'), signal)).found).toBeUndefined()
  expect(b.did).toEqual(['search goat', 'search '])
})

it('names a menu command without opening the menu, and opens nothing with a helper that cannot', async () => {
  const a = desk({ title: 'Book', open: 'doc', sections: { doc: ['heading Chapter 1'] }, menus: ['Insert > Table of Contents', 'View > Show Word Count'] })
  expect(await findAnywhere(a.helper, 'table of contents', model(null), signal)).toMatchObject({ menu: 'Insert > Table of Contents' })
  expect(a.did).toEqual([])
  const b = desk(prefs)
  expect((await findAnywhere({ outline: b.helper.outline, reveal: b.helper.reveal }, 'dictate anywhere', model(null), signal)).found).toBeUndefined()
  expect(b.did).toEqual([])
})

it('opens a part of System Settings by its link', async () => {
  const system: App = { title: 'General', nav: 'sidebar', open: 'General', links: { 'com.apple.Displays?night': 'Displays' }, sections: { General: ['row About'], Mouse: ['slider Tracking speed'], Displays: ['popup Resolution', 'button Night Shift'] } }
  const map = [{ name: 'Displays', open: 'com.apple.Displays?night', rows: [['setting', 'Night Shift']] as [string, string][] }]
  const a = desk(system)
  expect(await findAnywhere(a.helper, 'night shift', model(null), signal, { map, settings: true })).toMatchObject({ found: { label: 'Night Shift' }, section: 'Displays' })
  expect(a.did).toEqual(['open com.apple.Displays?night', 'show Night Shift'])
})

it('returns settings names to the chat without choosing a semantic match', async () => {
  const a = desk(prefs)
  const pick = model(/Dictate/)
  const r = await findAnywhere(a.helper, 'voice typing', pick, signal, { named: true })
  expect(a.did.splice(0)).toEqual(['go Sounds', 'go Hands-free', 'go Data', 'go General'])
  expect(r.found).toBeUndefined()
  expect(r.names).toEqual(expect.arrayContaining(['General', 'Theme', 'Volume', 'Dictate anywhere']))
  expect(pick).not.toHaveBeenCalled()
  await findAnywhere(a.helper, 'Hands-free', pick, signal, { named: true })
  expect(a.did).toEqual(['go Hands-free', 'show Hands-free'])
})

it('leaves other page links alone during a local settings lookup', async () => {
  const a = desk({ ...prefs, nav: 'link' })
  const r = await findAnywhere(a.helper, 'voice typing', model(null), signal, { named: true })
  expect(r.found).toBeUndefined()
  expect(a.did).toEqual([])
})

it('remembers names of settings only', () => {
  const rows = [['row', 'Anna · see you at six'], ['text', 'My secret note'], ['heading', 'Sound'], ['switch', 'Chime'], ['button', 'anna@example.test'], ['button', 'Card 4111'], ['popup', 'Output'], ['menu', 'File > New']].map(([k, l]) => [k, l, -1, 1] as OutlineRow)
  expect(mapRows(rows, [])).toEqual([['heading', 'Sound'], ['switch', 'Chime'], ['popup', 'Output']])
  // A chat or a list is content, nothing of it is kept.
  expect(mapRows([['heading', 'Trip with Anna', -1, 1], ['button', 'Call Anna', -1, 1]], [])).toEqual([])
})

it('sends only the names of buttons and links of a window with a password field on it', async () => {
  const bank: App = { title: 'Northbank, Mia', nav: 'link', open: 'Sign in', secret: 'Sign in', sections: { 'Sign in': ['heading Welcome back Mia', 'text Last sign-in from Lisbon', 'textfield Customer number', 'button Forgot password', 'popup Account 12'] } }
  const { helper } = desk(bank)
  const pick = model(/Forgot/)
  const r = await findAnywhere(helper, 'I lost my code', pick, signal)
  expect(r).toMatchObject({ found: { label: 'Forgot password', kind: 'button' }, secret: true, window: '' })
  pick.mockResolvedValue('0')
  const none = await findAnywhere(helper, 'last sign-in', pick, signal, { named: true })
  expect(none.found).toBeUndefined()
  expect(none.names).toEqual(['Sign in', 'Forgot password'])
  const left = JSON.stringify([pick.mock.calls, r, none]) + describeFound({ ...r, app: 'Safari' }) + describeFound({ ...none, app: 'Safari' }) + saySearch({ ...none, app: 'Safari' }, 'that')
  expect(left).not.toMatch(/Mia|Lisbon|Customer|Account 12|Northbank/)
  expect(saySearch({ ...none, app: 'Safari' })).toContain('a password on it')
  expect(r).not.toHaveProperty('learned')
})

it('leaves out a section with a password field, and never claims that it is nowhere', async () => {
  const { helper, at } = desk({ ...prefs, secret: 'Data' })
  const pick = model(null)
  const r = await findAnywhere(helper, 'fax machine', pick, signal)
  expect(JSON.stringify(pick.mock.calls)).not.toContain('Improve the model')
  expect(r).toMatchObject({ secret: true })
  expect(r).not.toHaveProperty('nowhere')
  expect(saySearch({ ...r, app: 'Vault' })).toContain('One section has a password')
  expect(at()).toBe('General')
  // One without it is still found.
  expect(await findAnywhere(desk({ ...prefs, secret: 'Sounds' }).helper, 'dictate anywhere', model(null), signal)).toMatchObject({ section: 'Hands-free', found: { label: 'Dictate anywhere' } })
})
