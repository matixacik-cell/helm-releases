import { describe, expect, it } from 'vitest'
import type { Person, SharedProject } from '@shared/together'
import { chatWaiting, pillModel } from './pill-model'

const NOW = 1_800_000_000_000
const person = (id: string, name: string, extra: Partial<Person> = {}): Person => ({ id, name, me: false, working: false, activity: '', editing: [], at: NOW, ...extra }) as Person
const me = person('me', 'Morgan', { me: true })
const project = (workspace: string, people: Person[]): SharedProject => ({ workspace, people, sync: { state: 'idle', lastAt: NOW } }) as unknown as SharedProject
const parker = person('p', 'Parker', { working: true, editing: ['app/Header.tsx'] })

describe('the one presence pill', () => {
  it('four panes on the same project list each friend once, in one group', () => {
    const open = ['a', 'b', 'c', 'd'].map((id) => ({ id, dir: '/work/site' }))
    const m = pillModel([project('/work/site', [me, parker])], open, {}, NOW)!
    expect(m.groups).toHaveLength(1)
    expect(m.friends.map((f) => f.name)).toEqual(['Parker'])
  })
  it('panes on two shared projects make two groups, and a friend in both is listed once, where busiest', () => {
    const idleParker = person('p', 'Parker', { at: NOW - 60_000 })
    const ana = person('a', 'Ana')
    const projects = [project('/work/site', [me, idleParker, ana]), project('/work/game', [me, parker])]
    const m = pillModel(projects, [{ id: '1', dir: '/work/site' }, { id: '2', dir: '/work/game' }], {}, NOW)!
    expect(m.groups.map((g) => [g.project.workspace, g.friends.map((f) => f.name)])).toEqual([
      ['/work/site', ['Ana']],
      ['/work/game', ['Parker']]
    ])
    expect(m.friends.map((f) => f.name).sort()).toEqual(['Ana', 'Parker'])
  })
  it('shows nothing when no open chat is shared, or nobody else is there', () => {
    expect(pillModel([project('/work/site', [me, parker])], [{ id: '1', dir: '/other' }], {}, NOW)).toBeNull()
    expect(pillModel([project('/work/site', [me])], [{ id: '1', dir: '/work/site' }], {}, NOW)).toBeNull()
  })
  it('a share that needs the user shows on the pill, even when nobody else is in; the worst one wins', () => {
    const held = { count: 412, bytes: 96 * 1024 * 1024, where: ['public/renders/'], committed: false }
    const stuck = { bytes: 130 * 1024 * 1024, tries: 2, since: NOW }
    const alone = { ...project('/work/site', [me]), sync: { state: 'idle', lastAt: NOW, held } } as SharedProject
    const m = pillModel([alone], [{ id: '1', dir: '/work/site' }], {}, NOW)!
    expect(m.lead).toBeNull()
    expect(m.friends).toEqual([])
    expect(m.trouble).toMatchObject({ kind: 'held', tone: 'warn', short: '412 new files (96 MB) not shared', share: 'Share them', keep: 'Keep private' })
    const other = { ...project('/work/game', [me, parker]), sync: { state: 'error', lastAt: NOW, message: "Can't send 130 MB to GitHub, so the share is stuck.", stuck } } as SharedProject
    const both = pillModel([alone, other], [{ id: '1', dir: '/work/site' }, { id: '2', dir: '/work/game' }], {}, NOW)!
    expect(both.trouble).toMatchObject({ kind: 'stuck', tone: 'bad', short: 'The share is stuck', retry: 'Try again' })
    expect(both.lead?.name).toBe('Parker')
    // A project that is not open in any pane does not put its trouble on this window's pill.
    expect(pillModel([alone, other], [{ id: '2', dir: '/elsewhere' }], {}, NOW)).toBeNull()
  })
  it('a wait from any pane reaches the pill, the newest one first', () => {
    const projects = [project('/work/site', [me, parker, person('a', 'Ana', { editing: ['b.ts'] })])]
    const open = [{ id: '1', dir: '/work/site' }, { id: '2', dir: '/work/site' }]
    const waits = { 1: { by: 'Parker', path: 'app/Header.tsx', at: NOW - 5000 }, 2: { by: 'Ana', path: 'b.ts', at: NOW - 1000 } }
    expect(pillModel(projects, open, waits, NOW)!.waiting).toEqual({ by: 'Ana', file: 'b.ts' })
  })
  it('a chat is only waiting on its own refusal, while the friend is still on the file', () => {
    const projects = [project('/work/site', [me, parker])]
    const wait = { by: 'Parker', path: 'app/Header.tsx', at: NOW }
    expect(chatWaiting(projects, '/work/site', wait, NOW)).toEqual({ by: 'Parker', file: 'Header.tsx' })
    expect(chatWaiting(projects, '/work/site', undefined, NOW)).toBeNull()
    expect(chatWaiting([project('/work/site', [me, person('p', 'Parker')])], '/work/site', wait, NOW)).toBeNull()
  })
})
