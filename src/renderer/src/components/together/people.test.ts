/** Avatar people: order, colors, initials, hover words, the others' activity lines. */
import { describe, expect, it } from 'vitest'
import { fakeTogetherPeople } from '@shared/together-fake'
import { avatarLook, defaultAvatar } from '@shared/avatar'
import { blobColorId } from '@shared/blob'
import { activityLines, ago, doing, avatarPeople, latestFriend, pillLine, pulledNote, waitingFor, avatarTooltip, type Person } from './people'

const NOW = 1_800_000_000_000
const person = (p: Partial<Person>): Person => ({ id: 'x', name: 'Parker', initial: 'P', me: false, working: false, activity: '', at: NOW, ...p })

describe('avatars', () => {
  it('me first, each with their look', () => {
    const avatars = avatarPeople([person({ id: 'p', name: 'Parker', color: 'red', shape: 'heart' }), person({ id: 'm', name: 'Morgan', me: true }), person({ id: 'a', name: 'Ana' })])
    expect(avatars.map((e) => e.name)).toEqual(['Morgan', 'Parker', 'Ana'])
    expect(avatars[1]!.look).toEqual({ color: 'red', shape: 'heart', character: defaultAvatar('p').character })
  })
  it('an older Tinihero sends no color or shape: the id default is drawn', () => {
    const [p] = avatarPeople([person({ id: 'old-helm' })])
    expect(p!.look).toEqual(defaultAvatar('old-helm'))
    expect(avatarLook({ id: 'x', color: 'not-a-color', shape: 'blob' })).toEqual(defaultAvatar('x'))
  })
  it('two people still on the same default never look alike on one screen', () => {
    const [a, b] = avatarPeople([person({ id: 'same', me: true }), person({ id: 'same' })])
    expect(a!.look.color).not.toBe(b!.look.color)
    // They are the same bot shape: the colours must still differ once drawn.
    expect(blobColorId(a!.look.color)).not.toBe(blobColorId(b!.look.color))
  })
  it('hover text: name, what, when; me says (you)', () => {
    expect(avatarTooltip(person({ working: true, activity: 'making the boss slower', at: NOW - 2 * 60_000 }), NOW)).toBe('Parker · making the boss slower · 2 min ago')
    expect(avatarTooltip(person({ name: 'Morgan', me: true }), NOW)).toBe('Morgan (you) · idle')
  })
  it('ago in plain words', () => {
    expect(ago(NOW - 10_000, NOW)).toBe('just now')
    expect(ago(NOW - 60_000, NOW)).toBe('1 min ago')
    expect(ago(NOW - 3 * 3_600_000, NOW)).toBe('3 h ago')
    expect(ago(NOW + 5000, NOW)).toBe('just now')
  })
  it('activity lines only for the others who are doing something', () => {
    expect(activityLines(fakeTogetherPeople(NOW), NOW)).toEqual([{ id: 'u-parker', text: "Parker's Tinihero: making the boss slower · 1 min ago" }])
    expect(activityLines([person({ id: 'q' })], NOW)).toEqual([])
    expect(doing(person({ working: true }))).toBe('working')
  })
  it('the pill line says what the friend is doing, in a few words', () => {
    expect(pillLine(person({ working: true, editing: ['src/LoginPage.tsx'] }), NOW)).toBe('Parker · editing LoginPage.tsx')
    expect(pillLine(person({ working: true }), NOW)).toBe('Parker · thinking')
    expect(pillLine(person({ at: NOW - 5 * 60_000 }), NOW)).toBe('Parker · idle 5 min')
  })
  it('with several friends, the one working (or most recent) leads', () => {
    const a = person({ id: 'a', name: 'Ana', at: NOW - 100 })
    const b = person({ id: 'b', name: 'Bo', working: true, at: NOW - 9000 })
    expect(latestFriend([a, b])?.name).toBe('Bo')
    expect(latestFriend([])).toBeNull()
  })
  it('waiting only while that friend is still on that file', () => {
    const parker = person({ editing: ['app/Header.tsx'] })
    const wait = { by: 'Parker', path: 'app/Header.tsx', at: NOW }
    expect(waitingFor(wait, [parker], NOW)).toEqual({ by: 'Parker', file: 'Header.tsx' })
    expect(waitingFor(wait, [person({ editing: [] })], NOW)).toBeNull()
    expect(waitingFor(wait, [parker], NOW + 61_000)).toBeNull()
    expect(waitingFor(undefined, [parker], NOW)).toBeNull()
  })
  it('one quiet line per sync, however many files', () => {
    expect(pulledNote(['Parker'], ['src/Header.tsx'])).toBe('Parker changed Header.tsx · synced')
    expect(pulledNote(['Parker'], ['a.ts', 'b.ts', 'c.ts'])).toBe('Parker changed a.ts and 2 more · synced')
  })
})
