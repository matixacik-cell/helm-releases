import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { StateStore } from '../state-store'
import { indexBatch, prepareIndex, readPassage, searchChats } from './index-db'

let dir: string
let store: StateStore
let db: DatabaseSync
const caller = 'ZZ-TEST-current'
const at = Date.UTC(2026, 11, 22)
const chat = (id: string, text: string, extra = {}) => JSON.stringify({
  id, title: 'ZZ-TEST ' + id, projectId: null, createdAt: at,
  timeline: [{ id: 'm', kind: 'user', text, at }, { id: 'a', kind: 'text', done: true, text: 'ZZ-TEST answer' }], ...extra
})
const drain = () => { while (indexBatch(db)) { /* until idle */ } }
const find = (q: string) => searchChats(db, caller, [], q)

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ZZ-TEST-recall-'))
  store = new StateStore(join(dir, 'helm-state.sqlite'))
  store.save({ chats: { [caller]: chat(caller, 'orchard launch') } })
  db = new DatabaseSync(store.file)
  db.exec('PRAGMA synchronous = NORMAL')
})
afterEach(() => {
  db.close()
  store.close()
  rmSync(dir, { recursive: true, force: true })
})

it('backfills, ranks a phrase first, returns a bounded excerpt and reads its neighbours', () => {
  store.save({ chats: {
    loose: chat('loose', 'orchard harvest launch orchard launchpad launch'),
    exact: chat('exact', 'before '.repeat(400) + 'Orchard launch ' + 'after '.repeat(400))
  } })
  prepareIndex(db)
  drain()
  const hits = find('"orchard launch"')
  expect(hits.map(h => h.chatId)).toEqual(['exact', 'loose'])
  expect(hits[0]).toMatchObject({ title: 'ZZ-TEST exact', speaker: 'user', date: '2026-12-22', itemId: 'm' })
  expect(hits[0]!.excerpt).toContain('Orchard launch')
  expect(hits[0]!.excerpt.length).toBeLessThan(480)
  expect(searchChats(db, caller, [], 'orchard launch', 1)).toHaveLength(1)
  expect(find('*** "')).toEqual([])
  const around = readPassage(db, caller, [], hits[0]!)
  expect(around?.[0]?.text).toContain('Orchard launch')
  expect(around?.[1]).toMatchObject({ speaker: 'assistant', text: 'ZZ-TEST answer' })
  expect(find('answer')).toHaveLength(2)
})

it('revokes stale passages in the save transaction, survives a second edit and removes deleted words', () => {
  prepareIndex(db)
  store.save({ chats: { other: chat('other', 'before') } })
  drain()
  const hit = find('before')[0]!
  store.save({ chats: { other: chat('other', 'changed') } })
  expect(find('before')).toEqual([])
  expect(readPassage(db, caller, [], hit)).toBeUndefined()
  store.save({ chats: { other: chat('other', 'after') } })
  prepareIndex(db)
  drain()
  expect(find('changed')).toEqual([])
  expect(find('after')).toHaveLength(1)
  store.save({ removed: ['other'] })
  expect(find('after')).toEqual([])
  drain()
  expect(db.prepare("SELECT rowid FROM chat_words WHERE chat_words MATCH 'after'").all()).toEqual([])
})

it('excludes private and non-chat rows in both directions and checks a previously issued id again', () => {
  prepareIndex(db)
  const hidden = [{ private: true }, { incognito: true }, { deleted: true }, { deletedAt: at }, { chatSearch: false }, { parentId: 'p' }, { automation: {} }, { archivedAt: at }, { remote: true }]
  store.save({ chats: {
    ...Object.fromEntries(hidden.map((extra, i) => [i, chat(String(i), 'orchard', extra)])),
    dot_test: chat('dot_test', 'orchard'), 'friend:u:c': chat('friend:u:c', 'orchard'),
    other: chat('other', 'orchard'),
    clear: chat('clear', '', { hiddenThrough: 'marker', timeline: [
      { id: 'u', kind: 'user', text: 'orchard' }, { id: 'marker', kind: 'marker' },
      { id: 'secret', kind: 'tools', text: 'orchard' }, { id: 't', kind: 'text', text: 'orchard', done: false },
      { id: 'v', kind: 'user', text: '[Private input]' }
    ] })
  } })
  drain()
  expect(find('orchard').map(h => h.chatId)).toEqual(['other'])
  expect(find('private')).toEqual([])
  for (const id of hidden.keys()) expect(() => searchChats(db, String(id), [], 'orchard')).toThrow()
  const hit = find('orchard')[0]!
  store.save({ chats: { other: chat('other', 'orchard', { chatSearch: false }) } })
  expect(readPassage(db, caller, [], hit)).toBeUndefined()
  drain()
  expect(readPassage(db, caller, [], hit)).toBeUndefined()
})

it('keeps each shared workspace separate, even when sharing changes after a hit', () => {
  prepareIndex(db)
  store.save({ chats: {
    a: chat('a', 'orchard', { projectId: 'a' }), b: chat('b', 'orchard', { projectId: 'b' }),
    c: chat('c', 'orchard', { projectId: 'a' })
  }, meta: { projects: JSON.stringify([{ id: 'a', path: '/ZZ-TEST/a' }, { id: 'b', path: '/ZZ-TEST/b' }]) } })
  drain()
  const hit = find('orchard')[0]!
  const shared = ['/zz-test/A/', '/ZZ-TEST/b']
  expect(searchChats(db, caller, shared, 'orchard')).toEqual([])
  expect(searchChats(db, 'a', shared, 'orchard').map(h => h.chatId)).toEqual(['c'])
  expect(readPassage(db, caller, shared, hit)).toBeUndefined()
})

it('searches 5,000 generated chats in under 50 ms', () => {
  const chats: Record<string, string> = {}
  for (let i = 0; i < 5000; i++) chats[i] = chat(String(i), 'ZZ-TEST release checklist for build ' + i)
  store.save({ chats })
  prepareIndex(db)
  drain()
  const samples = []
  for (let i = 0; i < 21; i++) {
    const start = performance.now()
    const hits = find(i % 2 ? 'build 4999' : 'release checklist')
    samples.push(performance.now() - start)
    expect(hits).toHaveLength(i % 2 ? 1 : 5)
  }
  samples.sort((a, b) => a - b)
  console.info('ZZ-TEST 5000 chat searches in ms', { median: samples[10], p95: samples[19], max: samples[20] })
  expect(samples[19]).toBeLessThan(50)
}, 30_000)
