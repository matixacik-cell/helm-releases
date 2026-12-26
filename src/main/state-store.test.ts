import { mkdtempSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { packDotChat } from '../shared/saved-timeline'
import { StateStore } from './state-store'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5 })
})
const fresh = () => {
  const d = mkdtempSync(join(tmpdir(), 'helm-state-'))
  dirs.push(d)
  return join(d, 'sub', 'helm-state.sqlite')
}

describe('StateStore', () => {
  it('empty at first; loads back exactly the JSON it was given, in the screen\'s old shape', () => {
    const s = new StateStore(fresh())
    expect(s.load()).toBeNull()
    expect(s.count()).toBe(0)
    s.save({ chats: { a: '{"id":"a","title":"A"}', b: '{"id":"b"}' }, meta: { projects: '[{"id":"p"}]', draft: '{"brain":"claude"}', activeProjectId: 'null', helpers: '{}' } })
    expect(s.count()).toBe(2)
    expect(JSON.parse(s.load()!)).toEqual({ chats: { a: { id: 'a', title: 'A' }, b: { id: 'b' } }, projects: [{ id: 'p' }], draft: { brain: 'claude' }, activeProjectId: null, helpers: {} })
    s.close()
  })

  it('a patch changes only what it names; removed chats go; unknown meta keys are ignored', () => {
    const file = fresh()
    const s = new StateStore(file)
    s.save({ chats: { a: '{"v":1}', b: '{"v":1}' }, meta: { projects: '[]' } })
    s.save({ chats: { a: '{"v":2}' }, removed: ['b', 'never-there'], meta: { activeProjectId: '"p"', bogus: '1' } })
    s.close()
    // Survives a reopen (it is on disk).
    const again = new StateStore(file)
    expect(JSON.parse(again.load()!)).toEqual({ chats: { a: { v: 2 } }, projects: [], activeProjectId: 'p' })
    expect(again.count()).toBe(1)
    again.save({})
    again.close()
  })

  it('keeps the user\'s order of Recent tasks beside the chats, and a file without one loads as before', () => {
    const file = fresh()
    const s = new StateStore(file)
    s.save({ chats: { a: '{"id":"a"}', b: '{"id":"b"}' }, meta: { projects: '[]' } })
    expect(JSON.parse(s.load()!)).toEqual({ chats: { a: { id: 'a' }, b: { id: 'b' } }, projects: [] })
    s.save({ meta: { recentOrder: '["b","a"]' } })
    s.close()
    const again = new StateStore(file)
    expect(JSON.parse(again.load()!)).toEqual({ chats: { a: { id: 'a' }, b: { id: 'b' } }, projects: [], recentOrder: ['b', 'a'] })
    again.close()
  })

  it('a big chat is fine, and a failed patch leaves the rest untouched', () => {
    const s = new StateStore(fresh())
    const big = JSON.stringify({ text: 'x'.repeat(5 * 1024 * 1024) })
    s.save({ chats: { big } })
    expect(s.load()!.length).toBeGreaterThan(5 * 1024 * 1024)
    expect(() => s.save({ chats: { ok: '{}' }, removed: [null as unknown as string, 3 as unknown as string], meta: { projects: 5 as unknown as string } })).not.toThrow()
    expect(s.count()).toBe(2)
    s.close()
  })

  it('replaces an older whole Dot row, survives abrupt exit and drops stale chunks on trim and delete', () => {
    const file = fresh()
    const dot = { id: 'dot_long', timeline: Array.from({ length: 170 }, (_, i) => ({ id: i, text: `row ${i} ${'x'.repeat(3_200)}` })) }
    const s = new StateStore(file)
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite')
    const older = new DatabaseSync(file)
    older.prepare('INSERT INTO chats VALUES (?, ?, ?)').run(dot.id, JSON.stringify(dot), Date.now())
    older.close()
    expect(JSON.parse(s.load()!).chats[dot.id]).toEqual(dot)
    s.close()

    const updated = { ...dot, timeline: [...dot.timeline, { id: 170, text: 'The committed reply' }] }
    const program = `
      import { StateStore } from ${JSON.stringify(new URL('./state-store.ts', import.meta.url).href)}
      import { packDotChat } from ${JSON.stringify(new URL('../shared/saved-timeline.ts', import.meta.url).href)}
      import { DatabaseSync } from 'node:sqlite'
      import { readFileSync } from 'node:fs'
      const s = new StateStore(process.argv[1])
      const chat = JSON.parse(readFileSync(0, 'utf8'))
      s.save({ dotChats: { dot_long: packDotChat(chat) } })
      const db = new DatabaseSync(process.argv[1])
      db.exec('BEGIN IMMEDIATE; DELETE FROM chat_timeline; DELETE FROM chats')
      process.kill(process.pid, 'SIGKILL')
    `
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', program, file], { input: JSON.stringify(updated), encoding: 'utf8', timeout: 10_000 })
    expect(child.signal, child.stderr).toBe('SIGKILL')

    const after = new StateStore(file)
    expect(JSON.parse(after.load()!).chats[dot.id]).toEqual(updated)
    const trimmed = { ...dot, timeline: dot.timeline.slice(0, 133) }
    after.save({ dotChats: { [dot.id]: packDotChat(trimmed) } })
    expect(JSON.parse(after.load()!).chats[dot.id]).toEqual(trimmed)
    const short = { ...dot, timeline: dot.timeline.slice(0, 2) }
    after.save({ chats: { [dot.id]: JSON.stringify(short) } })
    expect(JSON.parse(after.load()!).chats[dot.id]).toEqual(short)
    after.save({ dotChats: { [dot.id]: packDotChat(dot) } })
    after.save({ removed: [dot.id] })
    expect(after.count()).toBe(0)
    expect(after.load()).toBeNull()
    after.close()
  })
})
