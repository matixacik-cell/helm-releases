/** The user's own order of Recent tasks: a list of ids on top of today's order, nothing more. */
import { describe, expect, it } from 'vitest'
import { applyOrder, cleanOrder, edgeAt, moveInOrder } from './recent-order'

const chats = (...ids: string[]) => ids.map((id) => ({ id }))
const ids = (list: { id: string }[]) => list.map((c) => c.id)

describe('recent order', () => {
  it('no order, an empty one or one that names nobody here: today\'s order, untouched', () => {
    const today = chats('c', 'b', 'a')
    expect(ids(applyOrder(today, undefined))).toEqual(['c', 'b', 'a'])
    expect(ids(applyOrder(today, []))).toEqual(['c', 'b', 'a'])
    expect(ids(applyOrder(today, ['gone', 'also-gone']))).toEqual(['c', 'b', 'a'])
    expect(applyOrder(today, undefined)).not.toBe(today)
  })

  it('placed chats follow the user\'s order; a chat the user never placed (a new one) sits on top, newest first', () => {
    const today = chats('new2', 'new1', 'c', 'b', 'a')
    expect(ids(applyOrder(today, ['a', 'c', 'b']))).toEqual(['new2', 'new1', 'a', 'c', 'b'])
  })

  it('ids of chats that are gone are skipped, and never bring a chat back', () => {
    expect(ids(applyOrder(chats('b', 'a'), ['a', 'deleted', 'b']))).toEqual(['a', 'b'])
  })

  it('a saved value that is not a list of ids is no order', () => {
    expect(cleanOrder(undefined)).toEqual([])
    expect(cleanOrder('a,b')).toEqual([])
    expect(cleanOrder({ 0: 'a' })).toEqual([])
    expect(cleanOrder(['a', 7, null, '', 'b', 'a', { id: 'c' }])).toEqual(['a', 'b'])
  })

  it('a drop on a row\'s upper half lands above it, on its lower half below it', () => {
    const list = ['a', 'b', 'c', 'd']
    expect(moveInOrder(list, 'd', 'a', 'before')).toEqual(['d', 'a', 'b', 'c'])
    expect(moveInOrder(list, 'd', 'b', 'before')).toEqual(['a', 'd', 'b', 'c'])
    expect(moveInOrder(list, 'a', 'c', 'after')).toEqual(['b', 'c', 'a', 'd'])
    expect(moveInOrder(list, 'a', 'd', 'after')).toEqual(['b', 'c', 'd', 'a'])
  })

  it('a drop that changes nothing, or names a chat outside the list, is no move', () => {
    const list = ['a', 'b', 'c']
    expect(moveInOrder(list, 'b', 'b', 'before')).toBeNull()
    expect(moveInOrder(list, 'b', 'a', 'after')).toBeNull()
    expect(moveInOrder(list, 'b', 'c', 'before')).toBeNull()
    expect(moveInOrder(list, 'x', 'a', 'before')).toBeNull()
    expect(moveInOrder(list, 'a', 'x', 'after')).toBeNull()
    expect(list).toEqual(['a', 'b', 'c'])
  })

  it('the pointer above a row\'s middle means before, at or under it after', () => {
    expect(edgeAt(109, { top: 100, height: 28 })).toBe('before')
    expect(edgeAt(114, { top: 100, height: 28 })).toBe('after')
    expect(edgeAt(120, { top: 100, height: 28 })).toBe('after')
  })
})
