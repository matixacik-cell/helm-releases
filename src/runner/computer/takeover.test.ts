/**
 * Taking over a dot's computer from the Dots computer page (no hand-off): its AI's browser steps
 * wait while the user holds it and carry on when the user gives it back (Done, or the user's screen closing); one
 * holder at a time; thumbnails never wake an asleep computer; `list` shows only the user's dots.
 * No Chromium needed: a step that gets through fails on "Chromium is not installed", which is how
 * the test tells "it waited, then went on" from "it was refused".
 */
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TAKEN_SAY, hostLine, isScreenIn } from '@shared/dot-screen'
import { parseCommand } from '../../main/browser/commands'
import type { WsConn } from '../../main/phone/ws'
import { DotComputers } from './computers'
import { openScreen } from './screen'

class FakeConn extends EventEmitter {
  open = true
  backlog = 0
  texts: Record<string, unknown>[] = []
  send(t: string): boolean {
    this.texts.push(JSON.parse(t) as Record<string, unknown>)
    return true
  }
  sendBinary(): boolean {
    return true
  }
  shut(): void {
    this.open = false
    this.emit('close')
  }
}

const HOST = { name: 'dots-box', cpu: 0.37, memUsed: 2.1 * 1024 ** 3, memTotal: 8 * 1024 ** 3, uptime: 100 }
const tick = (ms = 20): Promise<void> => new Promise((r) => setTimeout(r, ms))

describe('taking over a dot’s computer', () => {
  let dir: string
  let computers: DotComputers
  const chat = 'dot_beacon1'

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'helm-takeover-'))
    computers = new DotComputers({
      dataDir: dir,
      chromium: () => null,
      screens: false,
      users: false,
      dot: (id) => ({ beacon1: { name: 'Beacon' }, other1: { name: 'Other' } })[id],
      asks: { handoff: () => ({ id: 'h', done: new Promise(() => undefined) }), respond: () => true },
      log: () => undefined,
      takenWaitMs: 300
    })
    computers.sync(['beacon1', 'other1'])
  })
  afterEach(() => {
    computers.stopAll()
    rmSync(dir, { recursive: true, force: true })
  })

  const viewer = (allows?: (id: string) => boolean) => {
    const conn = new FakeConn()
    const s = openScreen(conn as unknown as WsConn, computers, () => undefined, allows, () => HOST)
    return { conn, s }
  }

  it('lists only the user\'s dots, asleep, with the machine’s load', () => {
    const { conn, s } = viewer((id) => id === 'beacon1')
    s.message({ k: 'list' })
    expect(conn.texts.at(-1)).toEqual({ k: 'computers', host: HOST, dots: [{ dot: 'beacon1', awake: false }] })
    expect(hostLine(HOST)).toBe('37% CPU · 2.1 of 8.0 GB')
  })

  it('a thumbnail never wakes an asleep computer', async () => {
    const { conn, s } = viewer()
    s.message({ k: 'watch', dot: 'beacon1', wake: false, fps: 2, maxWidth: 480 })
    await tick()
    expect(conn.texts).toContainEqual({ k: 'asleep', dot: 'beacon1' })
    expect(computers.awake('beacon1')).toBe(false)
  })

  it('pauses the AI’s steps while the user has it and lets them carry on after Done', async () => {
    const { conn, s } = viewer()
    s.message({ k: 'watch', dot: 'beacon1', wake: false })
    await tick()
    s.message({ k: 'take' })
    expect(computers.takenBy('beacon1')).toBeTruthy()
    expect(computers.list(() => true).find((c) => c.dot === 'beacon1')).toMatchObject({ taken: true })
    // Still the user's after the wait: the AI hears to wait and look again.
    await expect(computers.run(chat, parseCommand('status', {}))).rejects.toThrow(TAKEN_SAY)
    // A step that is waiting goes on the moment the user presses Done.
    const step = computers.run(chat, parseCommand('status', {}))
    await tick(50)
    s.message({ k: 'give' })
    await expect(step).rejects.toThrow(/Chromium is not installed/)
    expect(conn.texts).toContainEqual({ k: 'control', on: false, why: 'done' })
    expect(computers.takenBy('beacon1')).toBeUndefined()
  })

  it('one holder at a time, and a closed screen gives it back', async () => {
    const a = viewer()
    const b = viewer()
    a.s.message({ k: 'watch', dot: 'beacon1', wake: false })
    b.s.message({ k: 'watch', dot: 'beacon1', wake: false })
    await tick()
    a.s.message({ k: 'take' })
    b.s.message({ k: 'take' })
    expect(b.conn.texts).toContainEqual({ k: 'closed', why: 'Someone else is using this computer right now.' })
    a.conn.shut()
    expect(computers.takenBy('beacon1')).toBeUndefined()
    b.s.message({ k: 'take' })
    expect(computers.takenBy('beacon1')).toBeTruthy()
  })

  it('never takes over a dot that is not the user\'s', async () => {
    const { s } = viewer((id) => id === 'other1')
    s.message({ k: 'watch', dot: 'beacon1', wake: false })
    await tick()
    s.message({ k: 'take' })
    expect(computers.takenBy('beacon1')).toBeUndefined()
  })

  it('checks the new messages', () => {
    for (const m of [{ k: 'list' }, { k: 'take' }, { k: 'give' }, { k: 'watch', dot: 'a1', wake: false, fps: 2 }]) expect(isScreenIn(m)).toBe(true)
    expect(isScreenIn({ k: 'watch', dot: 'a1', wake: 'no' })).toBe(false)
  })
})
