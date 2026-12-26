/**
 * Smoke test against the REAL Supabase project (skipped unless asked). After creating it:
 *
 *   HELM_TOGETHER_SMOKE=1 HELM_TOGETHER_URL=https://<ref>.supabase.co HELM_TOGETHER_KEY=<publishable key> \
 *     npx vitest run --config config/vitest.config.mts src/main/together/supabase.smoke.test.ts
 *
 * Two clients join one random room: each sees the other (presence), an update arrives,
 * a broadcast arrives, leaving removes the person. Nothing is stored; the room is gone after.
 */
import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { Person } from '@shared/together'
import { createPresenceChannel } from './channel'
import { RealtimeClient } from './realtime'

const url = process.env.HELM_TOGETHER_URL ?? ''
const key = process.env.HELM_TOGETHER_KEY ?? ''
const person = (id: string, name: string): Person => ({ id, name, initial: name[0]!, me: false, working: false, activity: '', editing: [], at: Date.now() })
const waitFor = async (ok: () => boolean, ms = 15_000) => {
  const t0 = Date.now()
  while (!ok()) {
    if (Date.now() - t0 > ms) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 50))
  }
}

describe.skipIf(process.env.HELM_TOGETHER_SMOKE !== '1')('Supabase Realtime (real project)', () => {
  it('presence, an update, a broadcast and leave between two clients', async () => {
    expect(url, 'HELM_TOGETHER_URL').toMatch(/^https:\/\//)
    expect(key, 'HELM_TOGETHER_KEY').not.toBe('')
    const room = `helm-smoke-${randomBytes(8).toString('hex')}`
    const ca = new RealtimeClient({ url, key })
    const cb = new RealtimeClient({ url, key })
    const a = createPresenceChannel(ca)
    const b = createPresenceChannel(cb)
    let seenByB: Person[] = []
    const casts: string[] = []
    b.onPeople((p) => (seenByB = p))
    b.onBroadcast((e) => casts.push(e))
    try {
      await a.join(room, person('smoke-a', 'Smoke A'))
      await b.join(room, person('smoke-b', 'Smoke B'))
      await waitFor(() => seenByB.length === 2)
      a.update({ working: true, activity: 'Testing', editing: ['a.txt'] })
      await waitFor(() => seenByB.some((p) => p.name === 'Smoke A' && p.editing.includes('a.txt')))
      a.broadcast('pushed', {})
      await waitFor(() => casts.includes('pushed'))
      await a.leave()
      await waitFor(() => seenByB.length === 1)
    } finally {
      await b.leave()
      ca.close()
      cb.close()
    }
  }, 60_000)
})
