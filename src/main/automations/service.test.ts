process.env.TZ = 'Europe/London'

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FakeEngine, type FakeStep } from '@shared/fake-engine'
import type { EngineEvent } from '@shared/engine'
import type { NotifyRequest } from '@shared/ipc'
import { AUTOMATIONS_IPC, type AdoptRun, type AutomationInput } from '@shared/automations'
import { ChatManager } from '../chat-manager'
import { AutomationService } from './service'
import { AutomationStore } from './store'
import type { OsEntry, OsScheduler } from './os'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
const scratch = () => {
  const d = mkdtempSync(join(tmpdir(), 'helm-auto-'))
  dirs.push(d)
  return d
}
const until = async (fn: () => boolean, ms = 3000) => {
  const t0 = Date.now()
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 5))
  }
}

/** A long turn that Stop can end (each short pause checks for cancel). */
const LONG: FakeStep[] = [...Array.from({ length: 200 }, () => ({ do: 'pause', ms: 25 }) as FakeStep), { do: 'message-done' }]
const SCRIPT: FakeStep[] = [{ do: 'text', text: 'Checked 3 pages. All links work.' }, { do: 'message-done' }]

function world(o: { script?: FakeStep[]; stepMs?: number; now?: () => number; max?: number; os?: OsScheduler; dir?: string; timeoutMs?: number } = {}) {
  const dir = o.dir ?? scratch()
  const pushed: { channel: string; payload: unknown }[] = []
  const notes: NotifyRequest[] = []
  const events: EngineEvent[] = []
  let idle = 0
  let svc: AutomationService
  const engine = new FakeEngine({ stepMs: o.stepMs ?? 0, script: o.script ?? SCRIPT })
  const chats = new ChatManager(
    () => engine,
    (e) => {
      events.push(e)
      svc.record(e)
    }
  )
  svc = new AutomationService({
    store: new AutomationStore(dir),
    chats,
    reserveFolder: (t) => join(dir, 'Chats', t),
    push: (channel, payload) => pushed.push({ channel, payload }),
    notify: (r) => notes.push(r),
    notificationsOn: () => true,
    ...(o.now ? { now: o.now } : {}),
    ...(o.max ? { maxConcurrent: o.max } : {}),
    ...(o.os ? { os: o.os } : {}),
    ...(o.timeoutMs ? { runTimeoutMs: o.timeoutMs } : {}),
    onIdle: () => idle++,
    log: () => undefined
  })
  return { svc, dir, pushed, notes, events, chats, idle: () => idle }
}

const input = (over: Partial<AutomationInput> = {}): AutomationInput => ({
  name: 'Morning site check',
  prompt: 'Check the links.',
  workspace: null,
  brain: 'claude',
  model: 'haiku',
  effort: 'low',
  access: 'full',
  schedule: { kind: 'daily', time: '8:00' },
  notify: { finished: true, needsYou: true },
  ...over
})

const T = (h: number, m = 0, d = 7) => new Date(2026, 10, d, h, m).getTime()

describe('AutomationService', () => {
  it('a new automation never runs for slots before it existed', () => {
    let now = T(12)
    const w = world({ now: () => now })
    w.svc.save(input())
    w.svc.tick()
    expect(w.svc.state().runs).toHaveLength(0)
    now = T(8, 0, 8) // the next morning
    w.svc.tick()
    expect(w.svc.state().runs).toHaveLength(1)
    expect(w.svc.state().runs[0]).toMatchObject({ trigger: 'schedule', slot: T(8, 0, 8) })
  })

  it('a run is a task: adopt is pushed, the transcript is saved, the summary and notification follow', async () => {
    const w = world()
    const a = w.svc.save(input())
    const run = w.svc.runNow(a.id)
    expect(run.trigger).toBe('manual')
    await until(() => w.svc.state().runs[0]!.status === 'done')
    const done = w.svc.state().runs[0]!
    expect(done.summary).toBe('Checked 3 pages. All links work.')
    expect(done.chatId).toBe(`auto_${run.id}`)
    const adopt = w.pushed.find((p) => p.channel === AUTOMATIONS_IPC.adopt)!.payload as AdoptRun
    expect(adopt.seed).toMatchObject({ title: 'Morning site check', prompt: 'Check the links.', automation: { id: a.id, runId: run.id } })
    // The AI was told it is an unattended run.
    expect(w.events.some((e) => e.type === 'turn-done')).toBe(true)
    // A window that opens later gets the whole run as a task.
    w.pushed.length = 0
    w.svc.hello([])
    const later = w.pushed.find((p) => p.channel === AUTOMATIONS_IPC.adopt)!.payload as AdoptRun
    expect(later.events.some((e) => e.type === 'message-done')).toBe(true)
    // A window that has it already gets nothing.
    w.pushed.length = 0
    w.svc.hello([run.id])
    expect(w.pushed.some((p) => p.channel === AUTOMATIONS_IPC.adopt)).toBe(false)
    expect(w.notes).toEqual([{ chatId: done.chatId, title: 'Morning site check', body: 'Done · Checked 3 pages. All links work.' }])
    expect(w.idle()).toBe(1)
  })

  it('persists automations and history, and marks runs cut off by a crash as failed', async () => {
    const dir = scratch()
    const w = world({ dir, script: [{ do: 'pause', ms: 10_000 }] })
    const a = w.svc.save(input())
    w.svc.runNow(a.id)
    await until(() => w.svc.state().runs[0]!.status === 'running')
    // "Helm quits" mid-run: a new service on the same folder.
    const again = new AutomationService({
      store: new AutomationStore(dir),
      chats: w.chats,
      reserveFolder: (t) => t,
      push: () => undefined,
      notify: () => undefined,
      notificationsOn: () => true,
      log: () => undefined
    })
    expect(again.state().automations.map((x) => x.name)).toEqual(['Morning site check'])
    expect(again.state().runs[0]).toMatchObject({ status: 'failed', error: 'Tinihero closed during this run.' })
    const file = JSON.parse(readFileSync(join(dir, 'automations.json'), 'utf8'))
    expect(file.version).toBe(1)
    await w.chats.disposeAll()
  })

  it('one run per automation; at most 3 in all, the rest queue', async () => {
    const w = world({ script: [{ do: 'pause', ms: 60 }, { do: 'text', text: 'ok' }, { do: 'message-done' }], max: 3 })
    const ids = [1, 2, 3, 4, 5].map((i) => w.svc.save(input({ name: `A${i}` })).id)
    const first = w.svc.runNow(ids[0]!)
    // Run now on a running automation = the same run, never a second one.
    expect(w.svc.runNow(ids[0]!).id).toBe(first.id)
    for (const id of ids.slice(1)) w.svc.runNow(id)
    const st = w.svc.state().runs
    expect(st.filter((r) => r.status === 'running')).toHaveLength(3)
    expect(st.filter((r) => r.status === 'queued')).toHaveLength(2)
    await until(() => w.svc.state().runs.every((r) => r.status === 'done'), 5000)
    expect(w.svc.state().runs).toHaveLength(5)
  })

  it('a slot runs once: the OS trigger, the timer and the launch catch-up never double up', async () => {
    let now = T(12)
    const w = world({ now: () => now, script: [{ do: 'pause', ms: 5 }, { do: 'message-done' }] })
    const a = w.svc.save(input())
    // Helm (or the computer) was off for 2 days: at launch, ONE catch-up run.
    now = T(9, 30, 9)
    w.svc.tick()
    expect(w.svc.state().runs).toHaveLength(1)
    expect(w.svc.state().runs[0]).toMatchObject({ trigger: 'catch-up', slot: T(8, 0, 9) })
    // The OS fires late for the same slot: nothing.
    expect(w.svc.triggerFromOs(a.id)).toBeNull()
    w.svc.tick()
    expect(w.svc.state().runs).toHaveLength(1)
    await until(() => w.svc.state().runs[0]!.status === 'done')
    // Next morning: the OS trigger runs it; the timer a second later does not.
    now = T(8, 0, 10)
    expect(w.svc.triggerFromOs(a.id, true)).toMatchObject({ trigger: 'schedule', headless: true })
    w.svc.tick()
    expect(w.svc.state().runs).toHaveLength(2)
  })

  it('a paused automation never runs on schedule, but Run now works; unknown ids ask the OS to forget them', async () => {
    let now = T(12)
    const synced: OsEntry[][] = []
    const os: OsScheduler = { kind: 'launchd', sync: async (e) => (synced.push(e), { registered: e.length, problems: [] }) }
    const w = world({ now: () => now, os })
    w.svc.start()
    const a = w.svc.save(input())
    w.svc.setEnabled(a.id, false)
    now = T(8, 0, 8)
    expect(w.svc.triggerFromOs(a.id)).toBeNull()
    w.svc.tick()
    expect(w.svc.state().runs).toHaveLength(0)
    expect(w.svc.runNow(a.id).trigger).toBe('manual')
    expect(w.svc.triggerFromOs('gone123')).toBeNull()
    await until(() => synced.length > 0)
    await w.svc.repair()
    expect(synced.at(-1)).toEqual([]) // paused = no OS entry
    w.svc.setEnabled(a.id, true)
    await w.svc.syncOs()
    expect(synced.at(-1)!.map((e) => e.id)).toEqual([a.id])
    expect(w.svc.state().scheduler).toMatchObject({ kind: 'launchd', registered: 1, problems: [] })
    w.svc.stop()
  })

  it('approvals: the run waits as needs-you with a notification', async () => {
    const w = world({ script: [{ do: 'approval-tool', kind: 'write', title: 'Write report.md' }, { do: 'message-done' }] })
    const a = w.svc.save(input({ access: 'ask' }))
    const run = w.svc.runNow(a.id)
    await until(() => w.svc.state().runs[0]!.status === 'needs-you')
    expect(w.notes[0]).toMatchObject({ title: 'Morning site check', body: 'Needs your OK: Write report.md' })
    const req = w.events.find((e) => e.type === 'approval-request') as Extract<EngineEvent, { type: 'approval-request' }>
    await w.chats.respond(`auto_${run.id}`, req.requestId, true)
    await until(() => w.svc.state().runs[0]!.status === 'done')
  })

  it('Stop ends a run as stopped (no notification); a long run times out', async () => {
    const w = world({ script: LONG })
    const a = w.svc.save(input())
    const run = w.svc.runNow(a.id)
    await until(() => w.svc.state().runs[0]!.status === 'running')
    await w.svc.stopRun(run.id)
    await until(() => w.svc.state().runs[0]!.status === 'stopped')
    expect(w.notes).toHaveLength(0)

    const t = world({ script: LONG, timeoutMs: 50 })
    const b = t.svc.save(input())
    t.svc.runNow(b.id)
    await until(() => t.svc.state().runs[0]!.status === 'failed')
    expect(t.svc.state().runs[0]!.error).toMatch(/Took longer/)
  })

  it('a missing workspace folder fails the run in plain words; a deleted task is never adopted again', async () => {
    const w = world()
    const a = w.svc.save(input({ workspace: '/no/such/folder' }))
    w.svc.runNow(a.id)
    await until(() => w.svc.state().runs[0]!.status === 'failed')
    expect(w.svc.state().runs[0]!.error).toMatch(/is gone/)

    const ok = w.svc.save(input({ name: 'B' }))
    const r = w.svc.runNow(ok.id)
    await until(() => w.svc.state().runs[0]!.status === 'done')
    w.svc.dismiss(r.id)
    w.pushed.length = 0
    w.svc.hello([])
    expect(w.pushed.filter((p) => p.channel === AUTOMATIONS_IPC.adopt)).toHaveLength(0)
  })

  it('editing the schedule starts it from now; deleting stops its run', async () => {
    let now = T(12)
    const w = world({ now: () => now, script: LONG })
    const a = w.svc.save(input())
    now = T(13)
    w.svc.save({ ...input({ schedule: { kind: 'daily', time: '12:30' } }), id: a.id })
    w.svc.tick() // 12:30 today happened before the edit: not owed
    expect(w.svc.state().runs).toHaveLength(0)
    w.svc.runNow(a.id)
    await until(() => w.svc.state().runs[0]!.status === 'running')
    await w.svc.remove(a.id)
    await until(() => w.svc.state().runs[0]!.status === 'stopped')
    expect(w.svc.state().automations).toHaveLength(0)
  })
})
