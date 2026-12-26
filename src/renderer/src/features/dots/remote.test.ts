import { describe, expect, it } from 'vitest'
import { INITIAL_STATE, newChat, reducer, serializeState } from '../../state/store'
import type { Chat } from '../../types'

const remoteChat = (text: string): Chat => ({ ...newChat(null, { brain: 'claude', access: 'full' }, 'Penny', 1), id: 'dot_p1', timeline: [{ kind: 'user', id: 'u1', text, at: 1 }] }) as Chat

describe('dot chats on the dots computer, in the window', () => {
  it('are put in whole, flagged, never saved, and go when the dots computer says so', () => {
    let s = reducer(INITIAL_STATE, { type: 'chat/mirror', id: 'dot_p1', chat: remoteChat('hi') })
    expect(s.chats.dot_p1).toMatchObject({ remote: true, timeline: [{ text: 'hi' }] })
    s = reducer(s, { type: 'chat/mirror', id: 'dot_p1', chat: remoteChat('hello') })
    expect(s.chats.dot_p1!.timeline[0]).toMatchObject({ text: 'hello' })
    expect(JSON.parse(serializeState(s)).chats).toEqual({})
    s = reducer(s, { type: 'chat/mirror', id: 'dot_p1', chat: null })
    expect(s.chats.dot_p1).toBeUndefined()
  })

  it('never overwrite a dot chat of this Mac (that moves only through Move)', () => {
    const local = { ...remoteChat('mine') }
    let s = reducer(INITIAL_STATE, { type: 'chat/create', chat: local, quiet: true })
    s = reducer(s, { type: 'chat/mirror', id: 'dot_p1', chat: remoteChat('theirs') })
    expect(s.chats.dot_p1!.timeline[0]).toMatchObject({ text: 'mine' })
    expect(s.chats.dot_p1!.remote).toBeUndefined()
    expect(reducer(s, { type: 'chat/mirror', id: 'dot_p1', chat: null })).toBe(s)
  })

  it('splices new words into the mirror without replacing older items', () => {
    const { timeline, ...head } = remoteChat('hi')
    const loaded = reducer(INITIAL_STATE, { type: 'chat/mirror', id: head.id, chat: { ...head, timeline } })
    const updated = reducer(loaded, {
      type: 'chat/mirror-patch', id: head.id, head: { ...head, running: true },
      ops: [{ at: 1, del: 0, items: [{ kind: 'text', id: 'reply', text: 'Hello', done: false }] }]
    })
    expect(updated.chats[head.id]?.timeline[0]).toBe(loaded.chats[head.id]?.timeline[0])
    expect(updated.chats[head.id]).toMatchObject({ remote: true, running: true, timeline: [timeline[0], { text: 'Hello' }] })
  })
})
