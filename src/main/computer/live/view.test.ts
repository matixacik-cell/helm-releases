import { expect, it } from 'vitest'
import { applyEdits, loadingOnly, targetChanged, usable, view } from './view'

it('prioritizes focus, tabs and page controls on a crowded browser window', () => {
  const chrome = Array.from({ length: 350 }, (_, i) => 'e' + (i + 10) + ' button "Toolbar control number ' + i + '"')
  const tree = ['Chrome', ...chrome, 'e1 tab "First"', 'e2 web "Results"', '  e3 link "Latest"', '  e4 textfield "Query"'].join('\n')
  const text = view({ front: 'Chrome', tree, focused: 'e4', windows: ['First', 'Second'] })
  expect(text.indexOf('e3 link')).toBeLessThan(text.indexOf('e10 button'))
  expect(text).toContain('Focus: e4')
  expect(text).toContain('e4 textfield')
  expect(text).toContain('e1 tab')
  expect(text).toContain('Second')
  expect(text.length).toBeLessThanOrEqual(12002)
  expect(usable(tree)).toBe(true)
  expect(usable('Chrome\ne1 web "Blank"')).toBe(false)
})

it('leaves pictures with their messages while something can see, and a single canvas on top', () => {
  const tree = ['Chat · window "pets"', 'e1 text "first"', 'e2 canvas 300x200', 'e3 text "second"', 'e4 canvas 300x200', 'e5 button "Send"'].join('\n')
  const ids = (text: string) => text.split('\n').slice(1).map(row => row.split(' ')[0])
  const withEyes = view({ tree } as never, true)
  expect(ids(withEyes)).toEqual(['e5', 'e1', 'e2', 'e3', 'e4'])
  expect(withEyes).toContain('e1 text "first"\ne2 picture 300x200')
  expect(ids(view({ tree } as never))).toEqual(['e2', 'e4', 'e5', 'e1', 'e3'])
  expect(ids(view({ tree: tree.replace('e4 canvas 300x200', 'e4 text "third"') } as never, true))[0]).toBe('e2')
})

it('applies complete edits only and invalidates a reused ID or redirected keyboard focus', () => {
  const state = { front: 'Notes', tree: 'Notes\ne1 button "Add"\ne2 text "Time"', focused: 'e1' }
  const latest = applyEdits(state, 'Changed:\n  e2 text "Now"   (was: text "Time")', 'e1')!
  const click = { do: 'click', id: 'e1' } as const
  expect(latest.tree).toContain('e2 text "Now"')
  expect(targetChanged(state, latest, click)).toBe(false)
  expect(targetChanged(state, { ...latest, tree: latest.tree.replace('Add', 'Delete') }, click)).toBe(true)
  expect(targetChanged(state, { ...latest, focused: 'e2' }, { do: 'type', text: 'a' })).toBe(true)
  expect(targetChanged(state, { ...latest, tree: latest.tree.replace('Notes', 'Another window') }, click)).toBe(true)
  expect(applyEdits(state, 'New (1):\n e3 button "Send"', null)).toBeUndefined()
  expect(applyEdits(state, 'Changed:\n  e2 text "Now"   (was: text "Other")', null)).toBeUndefined()
})

it('only waits for a loading label when there is no other target', () => {
  const tree = 'App\ne1 window "Search"\n  e2 statictext "Loading…"'
  expect(loadingOnly(tree)).toBe(true)
  expect(loadingOnly(tree + '\n  e3 button "Cancel"')).toBe(false)
  expect(loadingOnly('App\ne2 button "Loading settings"')).toBe(false)
})
