import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startFakeRealtime, type FakeRealtime } from '../../../scripts/lib/fake-realtime.mjs'
import type { Person } from '@shared/together'
import { applyPresence, createPresenceChannel, editingConflict, personFromMeta, type PresenceChannel } from './channel'
import { RealtimeClient, backoffMs, socketUrl } from './realtime'

const person = (id: string, name: string, extra: Partial<Person> = {}): Person => ({
  id,
  name,
  initial: name[0]!,
  me: false,
  working: false,
  activity: '',
  editing: [],
  at: Date.now(),
  ...extra
})

const waitFor = async <T>(fn: () => T | undefined | null | false, ms = 4000): Promise<T> => {
  const t0 = Date.now()
  for (;;) {
    const v = fn()
    if (v) return v
    if (Date.now() - t0 > ms) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 20))
  }
}

describe('editingConflict', () => {
  const now = 1_000_000
  it('finds a fresh edit by someone else, ignoring case, slashes and ./', () => {
    const parker = person('p', 'Parker', { editing: ['app/page.tsx'], at: now - 5_000 })
    const hit = editingConflict([person('m', 'Morgan', { me: true, editing: ['app/page.tsx'] }), parker], ['./App\\Page.tsx'], now)
    expect(hit?.by.name).toBe('Parker')
    expect(hit?.path).toBe('./App\\Page.tsx')
  })
  it('my own edits and stale people (heartbeat >= 60 s) never lock', () => {
    expect(editingConflict([person('m', 'Morgan', { me: true, editing: ['a.ts'] })], ['a.ts'], now)).toBeNull()
    expect(editingConflict([person('p', 'Parker', { editing: ['a.ts'], at: now - 60_000 })], ['a.ts'], now)).toBeNull()
    expect(editingConflict([person('p', 'Parker', { editing: ['a.ts'], at: now - 59_000 })], ['b.ts'], now)).toBeNull()
  })
})

describe('presence bookkeeping', () => {
  it('state replaces; diffs add joins then remove leaves by phx_ref (a re-track swaps the meta)', () => {
    const s = new Map<string, Record<string, unknown>[]>()
    applyPresence(s, 'presence_state', { p: { metas: [{ id: 'p', phx_ref: '1' }] } })
    applyPresence(s, 'presence_diff', { joins: { p: { metas: [{ id: 'p', phx_ref: '2', at: 2 }] } }, leaves: { p: { metas: [{ phx_ref: '1' }] } } })
    expect(s.get('p')).toEqual([{ id: 'p', phx_ref: '2', at: 2 }])
    applyPresence(s, 'presence_diff', { joins: {}, leaves: { p: { metas: [{ phx_ref: '2' }] } } })
    expect(s.has('p')).toBe(false)
  })
  it('a person from the network is checked and clipped', () => {
    expect(personFromMeta({})).toBeNull()
    const p = personFromMeta({ id: 'x', name: 'A'.repeat(200), editing: ['a', 3, 'b'], working: 'yes', at: 'later' })!
    expect(p.name.length).toBe(60)
    expect(p.editing).toEqual(['a', 'b'])
    expect(p.working).toBe(false)
    expect(p.at).toBe(0)
    expect(p.me).toBe(false)
  })
})

describe('reconnect backoff', () => {
  it('doubles from 1 s to a 30 s cap, with ±20 % jitter', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 12].map((a) => backoffMs(a, () => 0.5))).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000])
    expect(backoffMs(0, () => 0)).toBe(800)
    expect(backoffMs(0, () => 1)).toBe(1200)
  })
  it('builds the Supabase socket URL', () => {
    expect(socketUrl({ url: 'https://abc.supabase.co/', key: 'k' })).toBe('wss://abc.supabase.co/realtime/v1/websocket?apikey=k&vsn=1.0.0')
    expect(socketUrl({ url: 'http://127.0.0.1:5', key: 'a b' })).toBe('ws://127.0.0.1:5/realtime/v1/websocket?apikey=a%20b&vsn=1.0.0')
  })
})

describe('PresenceChannel on the fake realtime server', () => {
  let fake: FakeRealtime
  const clients: RealtimeClient[] = []
  const client = () => {
    const c = new RealtimeClient({ url: fake.url, key: 'anon' }, { rand: () => 0 })
    clients.push(c)
    return c
  }
  beforeEach(async () => {
    fake = await startFakeRealtime({ key: 'anon' })
  })
  afterEach(async () => {
    for (const c of clients.splice(0)) c.close()
    await fake.close()
  })

  it('two Helms see each other; updates are throttled; broadcast reaches only the others; leave removes', async () => {
    const a = createPresenceChannel(client())
    const b = createPresenceChannel(client())
    let aPeople: Person[] = []
    let bPeople: Person[] = []
    a.onPeople((p) => (aPeople = p))
    b.onPeople((p) => (bPeople = p))
    await a.join('helm-room', person('morgan', 'Morgan'))
    await b.join('helm-room', person('parker', 'Parker'))
    await waitFor(() => aPeople.length === 2 && bPeople.length === 2)
    expect(aPeople.map((p) => [p.name, p.me])).toEqual([
      ['Morgan', true],
      ['Parker', false]
    ])
    expect(bPeople[0]).toMatchObject({ name: 'Parker', me: true })

    const before = fake.log.filter((m) => m.event === 'presence' && (m.payload as { event?: string }).event === 'track').length
    for (let i = 0; i < 10; i++) a.update({ working: true, activity: `step ${i}`, editing: ['app/page.tsx'] })
    await waitFor(() => bPeople.find((p) => p.name === 'Morgan')?.activity === 'step 9')
    const tracks = fake.log.filter((m) => m.event === 'presence' && (m.payload as { event?: string }).event === 'track').length - before
    expect(tracks).toBeLessThanOrEqual(2)
    expect(bPeople.find((p) => p.name === 'Morgan')).toMatchObject({ working: true, editing: ['app/page.tsx'] })

    const got: string[] = []
    const mine: string[] = []
    b.onBroadcast((e) => got.push(e))
    a.onBroadcast((e) => mine.push(e))
    a.broadcast('pushed', { sha: 'abc' })
    await waitFor(() => got.length === 1)
    expect(got).toEqual(['pushed'])
    expect(mine).toEqual([])

    await a.leave()
    await waitFor(() => bPeople.length === 1)
    expect(bPeople[0]!.name).toBe('Parker')
  })

  describe('a room joined twice (the short-code probe, then the owner sitting in the same room)', () => {
    const joinsOf = (room: string) => fake.log.filter((m) => m.event === 'phx_join' && m.topic === `realtime:${room}`).length
    const answered = async (listener: PresenceChannel, room: string) => {
      const asker = createPresenceChannel(client())
      listener.onBroadcast((e) => {
        if (e === 'ask') listener.broadcast('answer', {})
      })
      const got: string[] = []
      asker.onBroadcast((e) => got.push(e))
      await asker.join(room, person('asker', 'Asker'))
      asker.broadcast('ask', {})
      await waitFor(() => got.includes('answer'))
      await asker.leave()
    }

    it('the close for a join that already left must not knock out the join after it', async () => {
      const c = client()
      const keep = createPresenceChannel(c)
      await keep.join('helm-other', person('keep', 'Keep'))
      const probe = createPresenceChannel(c)
      await probe.join('helm-short', person('probe', 'Probe'))
      await probe.leave()
      const listener = createPresenceChannel(c)
      await listener.join('helm-short', person('owner', 'Owner'))
      // Longer than a reconnect wait (0.8 s here): a stale close would have made it rejoin by now.
      await new Promise((r) => setTimeout(r, 1200))
      expect(joinsOf('helm-short')).toBe(2)
      await answered(listener, 'helm-short')
      await keep.leave()
      await listener.leave()
    })

    it('a join still in flight when the probe gave up: the same', async () => {
      const c = client()
      const keep = createPresenceChannel(c)
      await keep.join('helm-other', person('keep', 'Keep'))
      const probe = createPresenceChannel(c)
      void probe.join('helm-short', person('probe', 'Probe'))
      await probe.leave() // before any reply: no phx_leave goes out, the second join replaces it on the server
      const listener = createPresenceChannel(c)
      await listener.join('helm-short', person('owner', 'Owner'))
      await new Promise((r) => setTimeout(r, 1200))
      expect(joinsOf('helm-short')).toBe(2)
      await answered(listener, 'helm-short')
      await keep.leave()
      await listener.leave()
    })

    it('a close for the join that is live still rejoins', async () => {
      const c = client()
      const a = createPresenceChannel(c)
      await a.join('helm-kicked', person('a', 'A'))
      expect(joinsOf('helm-kicked')).toBe(1)
      fake.kick('realtime:helm-kicked')
      await waitFor(() => joinsOf('helm-kicked') === 2)
      await a.leave()
    })
  })

  it('an outage: offline status, the others are kept (to fade), then it reconnects and they come back', async () => {
    const c = client()
    const a = createPresenceChannel(c)
    const b = createPresenceChannel(client())
    const statuses: string[] = []
    let aPeople: Person[] = []
    a.onStatus((s) => statuses.push(s))
    a.onPeople((p) => (aPeople = p))
    await a.join('helm-room2', person('morgan', 'Morgan'))
    await b.join('helm-room2', person('parker', 'Parker'))
    await waitFor(() => aPeople.length === 2)
    fake.offline(true)
    await waitFor(() => statuses.includes('offline'))
    expect(aPeople.map((p) => p.name)).toEqual(['Morgan', 'Parker'])
    fake.offline(false)
    await waitFor(() => c.status === 'online' && aPeople.length === 2 && statuses.at(-1) === 'online', 8000)
    expect(statuses).toContain('connecting')
  })

  it('a second room on an already-online socket is told it is online', async () => {
    const c = client()
    const first = createPresenceChannel(c)
    const second = createPresenceChannel(c)
    const heard: string[] = []
    second.onStatus((s) => heard.push(s))
    await first.join('helm-room-a', person('morgan', 'Morgan'))
    await waitFor(() => c.status === 'online')
    await second.join('helm-room-b', person('morgan', 'Morgan'))
    await waitFor(() => heard.includes('online'))
    expect(heard.at(-1)).toBe('online')
  })

  it('the socket closes with the last room: an idle Tinihero keeps no connection', async () => {
    const c = client()
    const a = createPresenceChannel(c)
    await a.join('helm-room3', person('morgan', 'Morgan'))
    await waitFor(() => fake.sockets() === 1)
    await a.leave()
    await waitFor(() => fake.sockets() === 0)
    expect(c.status).toBe('offline')
  })

  it('a wrong key never connects (it keeps backing off, offline)', async () => {
    const c = new RealtimeClient({ url: fake.url, key: 'wrong' }, { rand: () => 0 })
    clients.push(c)
    const seen: string[] = []
    c.onStatus((s) => seen.push(s))
    const ch: PresenceChannel = createPresenceChannel(c)
    void ch.join('helm-room4', person('morgan', 'Morgan'))
    await waitFor(() => seen.filter((s) => s === 'connecting').length >= 2 && c.status !== 'online', 6000)
    expect(fake.log.length).toBe(0)
    expect(fake.sockets()).toBe(0)
  })
})

describe('avatars over presence', () => {
  const meta = { id: 'p1', name: 'Parker', at: 5 }
  it('a color and shape from a friend come through', () => {
    expect(personFromMeta({ ...meta, color: 'lavender', shape: 'hexagon', body: 'flower' })).toMatchObject({ color: 'lavender', shape: 'hexagon', body: 'flower' })
    expect(personFromMeta({ ...meta, body: 'url(evil)' })!.body).toBeUndefined()
  })
  it('an older Tinihero sends neither; junk is dropped (the window draws the id default)', () => {
    const old = personFromMeta(meta)
    expect(old?.color).toBeUndefined()
    expect(old?.shape).toBeUndefined()
    const junk = personFromMeta({ ...meta, color: 'red;}', shape: 'blob' })
    expect(junk?.color).toBeUndefined()
    expect(junk?.shape).toBeUndefined()
  })
})
