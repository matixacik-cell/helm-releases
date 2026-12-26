/**
 * Everyday jobs in Mac apps, as a chat's model does them (scripts/lib/fake-desk.mjs).
 * Each test is something that can cost a model seconds or whole extra round trips.
 * HELM_LOOKS_SERVICE=<path> runs them on another checkout's service.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it } from 'vitest'
import { FakeComputer } from '../../../scripts/lib/fake-computer.mjs'
import { HOURS, PARKING } from '../../../scripts/lib/fake-desk.mjs'
import { InProcessHelper } from './helper'

const { ComputerService, parseInput } = await import(process.env.HELM_LOOKS_SERVICE ?? './service') as typeof import('./service')
const dir = mkdtempSync(join(tmpdir(), 'helm-everyday-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

function desk(page: string) {
  const fake = new FakeComputer({ desk: page })
  const service = new ComputerService({
    helper: new InProcessHelper(fake), enabled: () => true, accessOf: () => 'full', unavailable: () => null,
    emit: () => {}, shotsDir: dir, self: { pid: 999_999, bundleIds: ['com.matixacik.helm'] }, lingerMs: 5, holdMs: 5
  })
  // 'claude' = a model that gets pictures, also DeepSeek with images on.
  const run = async (input: object) => {
    const from = performance.now()
    return { ...await service.run('c', (input as { action: string }).action === 'shot' ? 'claude' : 'pi', input), ms: performance.now() - from }
  }
  return { fake, run, state: () => fake.desk!.state(), act: (app: string, ...actions: object[]) => run({ action: 'act', app, actions }) }
}
const Chrome = 'Google Chrome', key = (keys: string) => ({ do: 'key', keys }), type = (text: string) => ({ do: 'type', text }), wait = (ms: number) => ({ do: 'wait', ms })

it('gives a chat the whole of a long line, in a look and with a page it opened', async () => {
  // Cut at 80 characters, "copy this line" took a picture, the clipboard, the shell and 15 calls, and never ended.
  const d = desk('cafe')
  const seen = await d.run({ action: 'tree', app: Chrome })
  expect(seen.text).toContain('text ' + JSON.stringify(HOURS))
  expect(seen.text).not.toMatch(/is cut/)
  const opened = await desk('form').act(Chrome, key('cmd+l'), type('https://zz-test.example/x'), key('return'))
  expect(opened.isError, opened.text).toBe(false)
  // A very long text is still cut, and says so. A card number never comes with it.
  const doc = desk('cafe')
  await doc.act('TextEdit', { do: 'open_app', app: 'TextEdit' })
  const page = doc.fake.front.root.children!.find(e => e.role === 'AXTextArea')!
  page.value = 'A long text. '.repeat(20) + '4111 1111 1111 1111 ' + 'and so on '.repeat(200)
  const long = await doc.run({ action: 'tree', app: 'TextEdit' })
  expect(long.text).toContain('and so on and so on')
  expect(long.text).toMatch(/\[cut\]"/)
  expect(long.text).toContain('is cut')
  expect(long.text).not.toContain('4111 1111 1111 1111')
  expect(long.text.length).toBeLessThan(2000)
}, 20_000)

it('goes to an app that is open without waiting for it', async () => {
  const d = desk('cafe')
  const r = await d.act('Notes', { do: 'open_app', app: 'Notes' }, wait(1000), key('cmd+n'), type('Buy milk\nCall Eva'))
  expect(r.isError, r.text).toBe(false)
  expect(d.state().notes).toEqual(['Buy milk\nCall Eva'])
  expect(r.ms).toBeLessThan(700)
  // One that has to start gets its time.
  const text = await d.act('TextEdit', { do: 'open_app', app: 'TextEdit' }, wait(1000), type('Buy paint'))
  expect(text.ms).toBeGreaterThan(1300)
  expect(d.state().textEdit).toBe('Buy paint')
}, 20_000)

it('answers a switch to an open app with its window', async () => {
  // "Nothing changed on screen" is true and useless there: the next call was always a look.
  const d = desk('cafe')
  for (const go of ['open_app', 'focus_app']) {
    // With a wait behind it, as in the user's real run: 1.4 s for a window that was there.
    const r = await d.act('Notes', { do: go, app: 'Notes' }, wait(1500))
    expect(r.isError, r.text).toBe(false)
    expect(r.ms).toBeLessThan(500)
    expect(r.text).toMatch(/button "New Note"/)
    expect(r.text).not.toContain('Nothing changed')
  }
  // What was done before the switch is told as well.
  const both = await d.act('Notes', key('cmd+n'), type('Call Eva'), { do: 'open_app', app: 'Numbers' })
  expect(both.text).toContain('Call Eva')
  expect(both.text).toMatch(/The window now:\nNumbers/)
}, 20_000)

it('fills a table from one typed text, and cell by cell', async () => {
  const d = desk('new'), rows = [['Month', 'Visitors', 'Sales'], ['January', '120', '340'], ['February', '95', '280'], ['March', '143', '410']]
  const cells = Object.fromEntries(rows.flatMap((r, y) => r.map((text, x) => ['ABC'[x] + String(y + 1), text])))
  expect((await d.act('Numbers', type(rows.map(r => r.join('\t')).join('\n')))).isError).toBe(false)
  expect(d.state().cells).toEqual(cells)
  // 23 small steps: the first twenty run and the rest is asked for. All of them used to be refused, and were written again.
  const e = desk('new'), steps = rows.flatMap(r => [...r.flatMap((text, x) => [...(x ? [key('tab')] : []), type(text)]), key('return')])
  expect(steps.length).toBeGreaterThan(20)
  const first = await e.act('Numbers', ...steps)
  expect(first.isError, first.text).toBe(false)
  expect(first.text).toMatch(/Only the first 20 steps ran.* from step 21 /)
  expect(first.text).not.toContain('answer now')
  expect((await e.act('Numbers', ...steps.slice(20))).isError).toBe(false)
  expect(e.state().cells).toEqual(cells)
}, 20_000)

it('says how to fill cells where there are cells, and that a pictured window is covered', async () => {
  const d = desk('new'), hint = /To fill cells: click the first one, unless it is selected already, then ONE type/
  for (const action of ['tree', 'shot']) expect((await d.run({ action, app: 'Numbers', ...(action === 'shot' && { see: 'the cells' }) })).text).toMatch(hint)
  expect((await d.run({ action: 'tree', app: 'Notes' })).text).not.toMatch(hint)
  // Numbers lies under Chrome. A click by x,y in its picture was refused, one act and one switch later the same act was written again.
  const seen = await d.run({ action: 'shot', app: 'Numbers', see: 'where A1 is' })
  expect(seen.text).toContain('Google Chrome lies over this window. To click by x,y here, put focus_app first in the same act.')
  const y = d.fake.apps.find(a => a.name === 'Numbers')!.grid!.top + 24 + 8
  const click = { do: 'click', x: 16 + 160 + 60, y }
  // The check itself stays: without the switch the click is refused.
  const refused = await d.act('Numbers', click, type('x'))
  expect(refused.isError).toBe(true)
  expect(refused.text).toContain('Another app covers that spot')
  const r = await d.act('Numbers', { do: 'focus_app', app: 'Numbers' }, click, type('Month\tSales\nJanuary\t340'))
  expect(r.isError, r.text).toBe(false)
  expect(d.state().cells).toEqual({ A1: 'Month', B1: 'Sales', A2: 'January', B2: '340' })
  // Two of seven tables went in one row too low, and were called done. Typing where the sheet stands needs no such look.
  const check = 'A click by x,y can land a cell off. Look with one shot where the text went before you answer.'
  expect(r.text).toContain(check)
  expect(r.text).not.toContain('answer now')
  expect((await d.act('Numbers', type('x'))).text).not.toContain(check)
  expect((await d.run({ action: 'shot', app: 'Numbers', see: 'the table' })).text).not.toContain('lies over')
}, 20_000)

it('clicks at a spot written in one field, with the checks a spot has', async () => {
  // {"at":[x,y]} reached the helper with no place at all: refused there, one more call to the model.
  const d = desk('new')
  await d.run({ action: 'shot', app: 'Numbers', see: 'the cells' })
  const top = d.fake.apps.find(a => a.name === 'Numbers')!.grid!.top, C3 = [16 + 160 * 3 + 60, top + 24 * 3 + 8]
  const covered = await d.act('Numbers', { do: 'click', at: C3 }, type('x'))
  expect(covered.text).toContain('Another app covers that spot')
  for (const [n, spot] of [{ at: C3 }, { point: { x: C3[0], y: C3[1] } }, { coordinate: C3 }].entries()) {
    const r = await d.act('Numbers', { do: 'focus_app', app: 'Numbers' }, { do: 'click', ...spot }, type('here' + n))
    expect(r.isError, r.text).toBe(false)
    expect(r.text).toContain('A click by x,y can land a cell off')
    expect(d.state().cells).toEqual({ C3: 'here' + n })
  }
  // With no place it is still refused.
  const none = await d.act('Numbers', { do: 'click' }, type('nowhere'))
  expect(none.isError).toBe(true)
  expect(none.text).toContain('click needs an id (from the tree) or x and y.')
  expect(d.state().cells).toEqual({ C3: 'here2' })
}, 20_000)

it('takes a menu written as a click', async () => {
  for (const menu of [['File', 'New Note'], { path: ['File', 'New Note'] }]) {
    const d = desk('cafe')
    const r = await d.act('Notes', { do: 'open_app', app: 'Notes' }, { do: 'click', menu }, type('Call Eva'))
    expect(r.isError, r.text).toBe(false)
    expect(d.state()).toMatchObject({ notes: ['Call Eva'], oldNotes: 'as before' })
  }
  // An id says more than a menu's name, and a delete in a menu is asked about like every other.
  expect(parseInput({ action: 'act', app: 'Notes', actions: [{ do: 'click', id: 'e1', menu: ['File'] }] })!.actions).toEqual([{ do: 'click', id: 'e1' }])
  expect(parseInput({ action: 'act', app: 'Finder', actions: [{ do: 'click', menu: ['File', 'Move to Trash'] }] })!.actions).toEqual([{ do: 'menu', path: ['File', 'Move to Trash'] }])
}, 20_000)

it('gives a long line whole that a scroll brought in', async () => {
  const d = desk('long')
  const r = await d.act(Chrome, { do: 'scroll', dy: 1500 })
  expect(r.isError, r.text).toBe(false)
  expect(r.text).toContain(JSON.stringify(PARKING))
  expect(r.text).not.toContain('is cut')
}, 20_000)

it('works in two apps and back in one act', async () => {
  const d = desk('cafe')
  const r = await d.act('Notes', { do: 'open_app', app: 'Notes' }, key('cmd+n'), type('Call Eva'), { do: 'open_app', app: 'TextEdit' }, type('Buy paint'),
    { do: 'focus_app', app: 'Notes' }, type('\nFriday at 10'))
  expect(r.text).toContain('Done: 7 of 7 steps.')
  expect(d.state()).toMatchObject({ notes: ['Call Eva\nFriday at 10'], textEdit: 'Buy paint', oldNotes: 'as before' })
}, 20_000)
