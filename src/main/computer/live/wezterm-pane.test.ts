import { expect, it } from 'vitest'
import { activePane } from './wezterm-pane'

const chosen = { window_id: 1, tab_id: 2, pane_id: 3, title: 'Claude Code', is_active: true }
const beside = { window_id: 4, tab_id: 5, pane_id: 6, title: 'Shell', is_active: true }

it('finds the unique pane belonging to the observed window title', () => {
  expect(activePane([beside, chosen], 'Claude Code')).toBe(3)
  expect(activePane([beside, chosen], 'A different title')).toBeUndefined()
})

it('leaves panes unread when their title, visible tab or selection is ambiguous', () => {
  expect(activePane([chosen, { ...beside, title: chosen.title }], chosen.title)).toBeUndefined()
  expect(activePane([chosen, { ...beside, window_id: 1 }], chosen.title)).toBeUndefined()
  expect(activePane([{ ...chosen, is_active: false }], chosen.title)).toBeUndefined()
})
