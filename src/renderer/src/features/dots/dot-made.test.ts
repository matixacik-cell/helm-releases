import { describe, expect, it } from 'vitest'
import { madeLine } from './DotMadeCard'

const look = { color: 'sky', shape: 'circle' }
describe('what a dot made, in one line', () => {
  it('created, updated, a group, a member', () => {
    expect(madeLine({ kind: 'dot', id: 'a', name: 'Lead Finder', look, undo: { remove: 'a' } })).toBe('Created Lead Finder')
    expect(madeLine({ kind: 'update', id: 'a', name: 'Writer', look, what: 'its job', undo: {} })).toBe('Updated Writer: its job')
    expect(madeLine({ kind: 'group', id: 'g', name: 'Cold email team', members: ['Ceo', 'Writer'], undo: { removeGroup: 'g' } })).toBe('Made the group Cold email team')
    expect(madeLine({ kind: 'member', id: 'g', name: 'Cold email team', members: [], what: 'Added Writer', undo: { members: [] } })).toBe('Added Writer to Cold email team')
    expect(madeLine({ kind: 'member', id: 'g', name: 'Cold email team', members: [], what: 'Removed Writer', undo: { members: [] } })).toBe('Removed Writer from Cold email team')
  })
})
