import { expect, it } from 'vitest'
import { chooseDatedRow, datedRows } from './dated-choices'

const now = new Date(2026, 11, 20, 16, 30)
const shown = (...labels: string[]) => datedRows(labels.map((label, index) => ({ id: 'e' + index, kind: 'button', label })), now)

it('filters by caller-specified subject and compares dates rather than list order', () => {
  const rows = shown('Estimate, Monday at 09:00', 'Estimate, Monday at 14:30', 'Invoice, Tuesday at 10:00')
  const matching = { ids: ['e0', 'e1'] }
  expect(chooseDatedRow(rows, { ...matching, order: 'newest' }, now)?.id).toBe('e1')
  expect(chooseDatedRow(rows, { ...matching, order: 'oldest' }, now)?.id).toBe('e0')
})

it.each([
  ['12:00', ['Today 13:15', 'Today 10:50', 'Today 11:45'], 'e2'],
  ['16:00', ['Today 16:05', 'Today 15:12', 'Today 15:58'], 'e2'],
  ['Tuesday', ['Monday 17:40', 'Tuesday 08:10', 'Monday 10:05'], 'e0'],
  ['current', ['18 December 14:40, current', '18 December 12:10', '18 December 14:05'], 'e2']
] as const)('picks the nearest preceding choice at the boundary %s', (before, labels, expected) => {
  const rows = shown(...labels)
  expect(chooseDatedRow(rows, { ids: rows.map(row => row.id), before, order: 'newest' }, now)?.id).toBe(expected)
})

it('uses the Monday through Sunday preceding the current calendar week', () => {
  const rows = shown('December 20', '2026-12-13', '07 December', 'Dec 6, 2026')
  const range = { ids: rows.map(row => row.id), period: 'last-week' }
  expect(chooseDatedRow(rows, { ...range, order: 'newest' }, now)?.id).toBe('e1')
  expect(chooseDatedRow(rows, { ...range, order: 'oldest' }, now)?.id).toBe('e2')
})

it('asks for clarification when dates overlap, a boundary is missing or the model invents an ID', () => {
  const rows = shown('19 December', '19 December 11:00', '18 December 15:00')
  const choice = { order: 'newest', ids: rows.map(row => row.id) }
  expect(chooseDatedRow(rows, choice, now)).toBeUndefined()
  expect(chooseDatedRow(rows, { ...choice, before: 'current' }, now)).toBeNull()
  expect(chooseDatedRow(rows, { ...choice, ids: ['e999', 'e2'] }, now)).toBeNull()
  expect(chooseDatedRow(rows, { ...choice, before: '2026-12-19T13:00' }, now)).toBeUndefined()
  expect(chooseDatedRow(rows, { ...choice, ids: ['e1', 'e2'], after: '2026-12-18T15:00' }, now)?.id).toBe('e1')
})
