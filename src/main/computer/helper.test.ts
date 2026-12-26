/**
 * HelperProcess against a tiny scripted helper (plain Node, the same JSON lines as Helm Computer.app):
 * what the AI hears when the helper restarts, crashes or hangs. Nothing here touches the Mac.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HelperFailure, HelperProcess, exitReason, type HelperEvent } from './helper'

/**
 * argv: <state file>. The state file holds {launches, crashOn: {<launch number>: <cmd>}, slowMs, silent}.
 * Every command is answered after slowMs; a command named in crashOn for this launch ends the process (exit 3).
 */
const SCRIPT = `
const fs = require('node:fs')
const file = process.argv[2]
const st = JSON.parse(fs.readFileSync(file, 'utf8'))
st.launches = (st.launches || 0) + 1
st.seen = st.seen || []
fs.writeFileSync(file, JSON.stringify(st))
const launch = st.launches
process.stdout.write(JSON.stringify({ event: 'ready', version: st.version, capabilities: st.capabilities }) + '\\n')
let buf = ''
let waiting = 0
let ended = false
const maybeExit = () => { if (ended && waiting === 0) process.exit(0) }
process.stdin.setEncoding('utf8')
process.stdin.on('data', (d) => {
  buf += d
  let nl
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const req = JSON.parse(buf.slice(0, nl))
    buf = buf.slice(nl + 1)
    const now = JSON.parse(fs.readFileSync(file, 'utf8'))
    now.seen.push(launch + ':' + req.cmd)
    fs.writeFileSync(file, JSON.stringify(now))
    if ((st.crashOn || {})[launch] === req.cmd) process.exit(3)
    if (st.silent) continue
    if (st.refuse) { process.stdout.write(JSON.stringify({ id: req.id, ok: false, error: st.refuse }) + '\\n'); continue }
    waiting++
    setTimeout(() => {
      process.stdout.write(JSON.stringify({ id: req.id, ok: true, result: { launch, cmd: req.cmd } }) + '\\n')
      waiting--
      maybeExit()
    }, st.slowMs || 0)
  }
})
process.stdin.on('end', () => { ended = true; maybeExit() })
`

let dir: string
let state: string
let helper: HelperProcess

const setState = (st: Record<string, unknown>) => writeFileSync(state, JSON.stringify(st))
const seen = (): string[] => (JSON.parse(readFileSync(state, 'utf8')) as { seen?: string[] }).seen ?? []
const message = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p
  } catch (err) {
    expect(err).toBeInstanceOf(HelperFailure)
    return (err as Error).message
  }
  throw new Error('the call did not fail')
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'helm-helper-test-'))
  state = join(dir, 'state.json')
  const script = join(dir, 'helper.cjs')
  writeFileSync(script, SCRIPT)
  setState({})
  helper = new HelperProcess(() => ({ command: process.execPath, args: [script, state], env: { PATH: process.env.PATH ?? '' } }))
})

afterEach(async () => {
  await helper.shutdown()
  rmSync(dir, { recursive: true, force: true })
})

it('a helper says Helm for the app: people read Tinihero, and the helper keeps its own name', async () => {
  setState({ refuse: 'Helm stopped: switch on Helm Computer in System Settings.' })
  expect(await message(helper.call('tree'))).toBe('Tinihero stopped: switch on Tinihero Computer in System Settings.')
})

describe('the helper restarts (Settings does it after a permission was granted)', () => {
  it('a call sent to the NEW helper is not failed when the OLD one exits (was: "Tinihero Computer stopped. Try again.")', async () => {
    setState({ slowMs: 150 })
    const first = helper.call<{ launch: number }>('perms')
    await vi.waitFor(() => expect(seen()).toEqual(['1:perms']), { timeout: 3000, interval: 10 })
    const stopped = helper.stop()
    // Asked while the old helper is still finishing: goes to a fresh one.
    const second = helper.call<{ launch: number }>('perms')
    expect((await first).launch).toBe(1)
    await stopped
    expect((await second).launch).toBe(2)
  })
})

describe('the helper quits before it answered', () => {
  it('a call that only reads is sent once more to a fresh helper: the AI never hears of it', async () => {
    setState({ crashOn: { 1: 'tree' } })
    const r = await helper.call<{ launch: number; cmd: string }>('tree', { app: 'Notes' })
    expect(r).toMatchObject({ launch: 2, cmd: 'tree' })
    expect(seen()).toEqual(['1:tree', '2:tree'])
  })

  it('twice in a row: it fails with the reason, and says it was tried again', async () => {
    setState({ crashOn: { 1: 'tree', 2: 'tree' } })
    const m = await message(helper.call('tree', { app: 'Notes' }))
    expect(m).toBe('Tinihero Computer (the helper app) quit before it answered: it crashed (exit code 3). Tinihero started it again and it quit a second time. Try once more; if it keeps happening, tell the user computer use is not working right now.')
    expect(seen()).toEqual(['1:tree', '2:tree'])
  })

  it('an act is never sent twice (its clicks may have happened): it fails with the reason and what to do', async () => {
    setState({ crashOn: { 1: 'act' } })
    const m = await message(helper.call('act', { actions: [{ do: 'click', id: 'e1' }] }))
    expect(m).toMatch(/^Tinihero Computer \(the helper app that clicks and types\) quit in the middle of this: it crashed \(exit code 3\)\./)
    expect(m).toContain('Tinihero did not repeat them')
    expect(m).toContain('Read the app (tree)')
    expect(seen()).toEqual(['1:act'])
    // The next call starts a fresh helper by itself.
    expect((await helper.call<{ launch: number }>('perms')).launch).toBe(2)
  })

  it('a helper that cannot start says so', async () => {
    const missing = new HelperProcess(() => ({ command: join(dir, 'no-such-helper'), args: [], env: {} }))
    expect(await message(missing.call('perms'))).toMatch(/^Tinihero Computer \(the helper app\) quit before it answered: it could not start \(ENOENT\)\./)
  })

  it('no answer in time: the reason, and for an act that steps may have happened', async () => {
    setState({ silent: true })
    expect(await message(helper.call('tree', {}, 80))).toMatch(/^Tinihero Computer did not answer within 0 s \(the app may be busy or not responding\)\. Try again/)
    expect(await message(helper.call('act', { actions: [] }, 80))).toMatch(/Some of the steps may already have happened: read the app \(tree\) before repeating them\.$/)
  })

  it('names why a process ended in plain words', () => {
    expect(exitReason(0, null)).toBe('it closed')
    expect(exitReason(3, null)).toBe('it crashed (exit code 3)')
    expect(exitReason(null, 'SIGKILL')).toBe('it was stopped by the system (SIGKILL)')
  })
})

it('an argument called id cannot take the place of the number an answer comes back under', async () => {
  await expect(helper.call('around', { id: 'e12' }, 2000)).resolves.toMatchObject({ cmd: 'around' })
})

describe('optional live features', () => {
  it.each([
    ['4', undefined, {}],
    ['win-2', undefined, {}],
    ['win-2', { time: true, user_input: false }, { time: true }],
    ['5', { time: true, settle: 'events', user_input: true, watch: true }, { time: true, settle: 'events', user_input: true, watch: true }],
    ['5', { time: 'true', watch: 'false' }, {}]
  ])('detects only advertised features of %s', async (version, capabilities, want) => {
    setState({ version, capabilities })
    await helper.call('ping')
    expect(helper.capabilities).toEqual(want)
    await helper.stop()
    expect(helper.capabilities).toEqual({})
  })

  it('coalesces rapid updates, limits bytes, stops cleanly and wakes wait_for during a batch', async () => {
    const fake = join(__dirname, '../../../scripts/lib/fake-computer.mjs')
    const h = new HelperProcess(() => ({ command: process.execPath, args: [fake], env: {} }))
    const changes: HelperEvent[] = []
    h.onEvent(e => { if (e.event === 'changes') changes.push(e) })
    const app = 'TextEdit'
    try {
      const first = await h.call('watch', { app, on: true })
      expect(h.capabilities.watch).toBe(true)
      const pending = h.call('act', { app, actions: [{ do: 'wait_for', label: 'ready' }], settle_ms: 0 })
      const burst = () => Promise.all(Array.from({ length: 60 }, (_, i) =>
        h.call('test_change', { app, value: 'ready ' + i + 'a'.repeat(3000) })))
      await burst()
      expect(await pending).toMatchObject({ done: 1 })
      await vi.waitFor(() => expect(changes.length).toBeGreaterThan(0))
      expect(changes.length).toBeLessThan(10)
      expect(changes[0]!.time_ms).toBeGreaterThanOrEqual(Number(first.time_ms))
      expect(changes[0]!.changes).toContain('more changes')
      expect(changes.every(e => Buffer.byteLength(String(e.changes)) <= 2048)).toBe(true)
      expect(changes.every((e, i) => !i || e.time_ms! - changes[i - 1]!.time_ms! >= 49)).toBe(true)
      await h.call('test_change', { app, value: 'stop before the next tick' })
      await h.call('watch', { app, on: false })
      const count = changes.length
      await burst()
      await new Promise(resolve => setTimeout(resolve, 100))
      expect(changes).toHaveLength(count)
      await expect(h.call('bad')).rejects.toMatchObject({ time_ms: expect.any(Number) })
    } finally {
      await h.shutdown()
    }
  })
})
