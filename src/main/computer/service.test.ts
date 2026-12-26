import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DENIED_MESSAGE, type EngineEvent } from '@shared/engine'
import { FakeComputer } from '../../../scripts/lib/fake-computer.mjs'
import { InProcessHelper } from './helper'
import { ClickLog } from './click-log'
import { ANSWER_NOW, LATER_SETTLE_MS, CURSOR_LEAD_CAP_MS, CURSOR_PACE_MS, CLICK_HOVERED, CLICK_IGNORED, CLICK_RESCUED, CLICK_STILL_IGNORED, ComputerService, lastClickIndex, MSG_NO_AX, MSG_OFF, MSG_PLAN, MSG_SELF, MSG_STOPPED, MSG_WINDOWS, NOTHING_CHANGED, ONLY_NOISE, parseInput, SHOT_AIM, typingVerdict, withAnswerNow } from './service'
import { MSG_SHOT_GONE, MSG_SHOT_RESIZED } from './shot-map'
import { REFUSE_CARD, REFUSE_SECURE } from './safety'

type Approval = Extract<EngineEvent, { type: 'approval-request' }>

let dir: string
let fake: FakeComputer
let events: EngineEvent[]
let activity: { active: boolean }[]
let opts: { enabled: boolean; unavailable: string | null; answer: (a: Approval) => boolean | undefined; access: 'full' | 'ask' }
let svc: ComputerService
let clickLog: ClickLog

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'helm-computer-test-'))
  fake = new FakeComputer()
  events = []
  activity = []
  clickLog = new ClickLog(join(dir, 'clicks.json'))
  // These suites pin "Ask for approval" (every risky kind has a card); Bypass permissions has its own below.
  opts = { enabled: true, unavailable: null, answer: () => true, access: 'ask' }
  svc = new ComputerService({
    helper: new InProcessHelper(fake),
    enabled: () => opts.enabled,
    accessOf: () => opts.access,
    unavailable: () => opts.unavailable,
    emit: (e) => {
      events.push(e)
      // Answer approval cards like the user would (async, as from the screen).
      if (e.type === 'approval-request') {
        const yes = opts.answer(e)
        if (yes !== undefined) setTimeout(() => svc.respond(e.requestId, yes), 0)
      }
    },
    shotsDir: join(dir, 'shots'),
    clickLog,
    self: { pid: 999_999, bundleIds: ['com.matixacik.helm'] },
    onActivity: (s) => activity.push(s),
    lingerMs: 10,
    holdMs: 10,
    settleMs: 1
  })
})

afterEach(() => rmSync(dir, { recursive: true, force: true }))

const approvals = () => events.filter((e): e is Approval => e.type === 'approval-request')
/** The id of the element with this label in the app's tree. */
async function idOf(app: string, label: string): Promise<string> {
  const r = (await fake.handle({ cmd: 'tree', app })) as { result: { text: string } }
  const line = r.result.text.split('\n').slice(1).find((l) => l.includes(`"${label}"`))
  if (!line) throw new Error(`${label} not in ${app}`)
  return line.trim().split(' ')[0]!
}

describe("the shell guard's card never outlives the command that asked", () => {
  const card = { title: 'Delete ~/elsewhere?', detail: 'rm -rf ~/elsewhere' }
  const done = () => events.filter((e) => e.type === 'approval-done')

  it('when the asker is gone the card comes off the screen as not allowed, and a late click does nothing', async () => {
    opts.answer = () => undefined
    const gone = new AbortController()
    const answer = svc.askShell('c1', card, gone.signal)
    const id = approvals()[0]!.requestId
    expect(approvals()[0]).toMatchObject({ kind: 'bash', title: card.title, heading: 'Tinihero asks first' })
    expect(svc.owns(id)).toBe(true)
    gone.abort()
    expect(await answer).toBe(false)
    expect(done()).toEqual([{ type: 'approval-done', chatId: 'c1', requestId: id, allowed: false }])
    expect(svc.owns(id)).toBe(false)
    // The user clicks Allow on a card that was still painted: nothing waits behind it, nothing happens.
    expect(svc.respond(id, true)).toBe(false)
    expect(done()).toHaveLength(1)
  })
  it('an asker that is already gone shows no card at all', async () => {
    const gone = new AbortController()
    gone.abort()
    expect(await svc.askShell('c1', card, gone.signal)).toBe(false)
    expect(approvals()).toEqual([])
  })
  it('the user\'s answer still counts, and the signal firing afterwards changes nothing', async () => {
    opts.answer = () => true
    const gone = new AbortController()
    expect(await svc.askShell('c1', card, gone.signal)).toBe(true)
    gone.abort()
    expect(done()).toEqual([{ type: 'approval-done', chatId: 'c1', requestId: approvals()[0]!.requestId, allowed: true }])
  })
})

describe('every app is allowed', () => {
  it('reads and opens a new app without a card', async () => {
    const r = await svc.run('c1', 'claude', { action: 'tree', app: 'Mail' })
    expect(r).toMatchObject({ isError: false, title: 'Looked at Mail' })
    expect(r.text).toContain('button "Send"')
    expect(await svc.run('c1', 'claude', { action: 'act', app: 'TextEdit', actions: [{ do: 'open_app', app: 'TextEdit' }] })).toMatchObject({ isError: false, title: 'Opened TextEdit' })
    expect((await svc.run('c1', 'claude', { action: 'shot' })).isError).toBe(false)
    expect(approvals()).toEqual([])
  })

  it('never controls Tinihero itself', async () => {
    fake.apps[0]!.bundleId = 'com.matixacik.helm'
    const r = await svc.run('c1', 'claude', { action: 'tree', app: 'Finder' })
    expect(r).toMatchObject({ isError: true, text: MSG_SELF })
    expect(approvals()).toHaveLength(0)
  })
})

describe('batches', () => {
  it("runs several actions in one go and says what changed; the title says what it did in Codex's words", async () => {
    const note = await idOf('Notes', 'New Note')
    const r = await svc.run('c1', 'claude', { action: 'act', app: 'Notes', actions: [{ do: 'click', id: note }, { do: 'type', text: 'Milk' }, { do: 'key', keys: 'cmd+s' }] })
    expect(r.isError).toBe(false)
    expect(r.title).toBe('Clicked, typed and pressed ⌘S in Notes')
    expect(r.text).toContain('Done: 3 of 3 steps.')
    expect(r.text).toContain('= "Milk"')
    expect(fake.log.filter((l) => l.cmd === 'act')).toHaveLength(3)
  })

  it('stops at the first failure and reports which step', async () => {
    const note = await idOf('Notes', 'New Note')
    const r = await svc.run('c1', 'claude', { action: 'act', app: 'Notes', actions: [{ do: 'click', id: note }, { do: 'menu', path: ['File', 'Nope'] }, { do: 'type', text: 'b' }] })
    expect(r.isError).toBe(true)
    expect(r.text).toMatch(/^Step 2 \(Choose File > Nope in Notes\) failed: No menu item "Nope"/)
    expect(r.text).toContain('Did 1 of 3 steps.')
  })

  it('accepts the actions list as a JSON string (some models send that)', () => {
    expect(parseInput({ action: 'act', app: 'Notes', actions: '[{"do":"CLICK","id":"e1","key":"x"}]' })).toEqual({ action: 'act', app: 'Notes', actions: [{ do: 'click', id: 'e1', keys: 'x' }] })
    expect(parseInput({ action: 'nope' })).toBeNull()
  })
})

describe('risky actions ask first with exactly what they do', () => {
  it('Send in Mail: the card says Click "Send" in Mail; Allow runs it', async () => {
    const send = await idOf('Mail', 'Send')
    const body = await idOf('Mail', 'Message')
    const r = await svc.run('c1', 'claude', { action: 'act', app: 'Mail', actions: [{ do: 'type', id: body, text: 'Hi dad' }, { do: 'click', id: send }] })
    expect(r.isError).toBe(false)
    const cards = approvals().map((a) => [a.heading, a.title, a.detail])
    expect(cards).toEqual([
      ['Tinihero asks first', 'Click "Send" in Mail', 'This sends a message.']
    ])
    // The typing ran before the card (it is not risky); Send ran after the user allowed it.
    expect(fake.log.find((l) => l.sent)).toEqual({ sent: { to: 'dad@example.com', body: 'Hi dad' } })
    expect(r.title).toBe('Typed and clicked in Mail')
  })

  it('Deny: Send never happens, the AI is told not to try another way', async () => {
    const send = await idOf('Mail', 'Send')
    opts.answer = () => false
    const r = await svc.run('c1', 'claude', { action: 'act', app: 'Mail', actions: [{ do: 'type', text: 'Hi' }, { do: 'click', id: send }, { do: 'type', text: 'more' }] })
    expect(r.isError).toBe(true)
    expect(r.text).toContain(DENIED_MESSAGE)
    expect(r.text).toContain('Not allowed: Click "Send" in Mail.')
    expect(r.text).toContain('Did 1 of 3 steps.')
    expect(fake.log.some((l) => l.sent)).toBe(false)
  })

  it('System Settings asks for every action', async () => {
    const wifi = await idOf('System Settings', 'Wi-Fi')
    await svc.run('c1', 'claude', { action: 'act', app: 'System Settings', actions: [{ do: 'click', id: wifi }] })
    await svc.run('c1', 'claude', { action: 'act', app: 'System Settings', actions: [{ do: 'click', id: wifi }] })
    expect(approvals().map((a) => a.title)).toEqual(['Click "Wi-Fi" in System Settings', 'Click "Wi-Fi" in System Settings'])
  })

  it('a pending card is denied when the turn ends or Stop is pressed', async () => {
    const send = await idOf('Mail', 'Send')
    opts.answer = () => undefined
    const run = svc.run('c1', 'claude', { action: 'act', app: 'Mail', actions: [{ do: 'click', id: send }] })
    await new Promise((r) => setTimeout(r, 20))
    expect(approvals()).toHaveLength(1)
    svc.onCancel('c1')
    const r = await run
    expect(r.isError).toBe(true)
    expect(events.filter((e) => e.type === 'approval-done').at(-1)).toMatchObject({ allowed: false })
    expect(fake.log.some((l) => l.sent)).toBe(false)
  })
})

describe('never types passwords or card numbers', () => {
  it('refuses a password field with a plain message (nothing typed)', async () => {
    const pw = await idOf('Safari', 'Password')
    const r = await svc.run('c1', 'claude', { action: 'act', app: 'Safari', actions: [{ do: 'type', id: pw, text: 'hunter2' }] })
    expect(r).toMatchObject({ isError: true })
    expect(r.text.split('\n')[0]).toBe(REFUSE_SECURE)
    expect(fake.log.filter((l) => l.cmd === 'act')).toHaveLength(0)
  })
  it('refuses a card number anywhere', async () => {
    const r = await svc.run('c1', 'pi', { action: 'act', app: 'Notes', actions: [{ do: 'type', text: '4242 4242 4242 4242' }] })
    expect(r.text.split('\n')[0]).toBe(REFUSE_CARD)
    expect(fake.log.filter((l) => l.cmd === 'act')).toHaveLength(0)
  })
})

describe('Esc stops everything', () => {
  it('aborts the running batch at once and refuses the rest of the turn', async () => {
    const t0 = Date.now()
    await svc.run('c1', 'claude', { action: 'tree', app: 'Notes' })
    const run = svc.run('c1', 'claude', { action: 'act', app: 'Notes', actions: [{ do: 'wait_for', label: 'Never shows', timeout_ms: 10_000 }] })
    await new Promise((r) => setTimeout(r, 60))
    expect(svc.isActive).toBe(true)
    expect(svc.escPressed()).toBe(true)
    const r = await run
    expect(Date.now() - t0).toBeLessThan(2000)
    expect(r).toMatchObject({ isError: true })
    expect(r.text).toContain(MSG_STOPPED)
    expect((await svc.run('c1', 'claude', { action: 'tree', app: 'Notes' })).text).toBe(MSG_STOPPED)
    svc.onTurnEnd('c1')
    expect((await svc.run('c1', 'claude', { action: 'tree', app: 'Notes' })).isError).toBe(false)
  })

  it('Esc: Tinihero lets go and says it was stopped (the name tag reads this)', async () => {
    await svc.run('c1', 'claude', { action: 'tree', app: 'Notes' })
    svc.stopAll()
    expect(activity.at(-1)).toEqual({ active: false, ending: 'stopped' })
  })

  it("ignores the helper's own Escape key press", async () => {
    await svc.run('c1', 'claude', { action: 'act', app: 'Notes', actions: [{ do: 'key', keys: 'escape' }] })
    expect(svc.escPressed()).toBe(false)
  })

  it('between steps of a running turn Tinihero stays in control (no glow flicker); the turn ending lets go', async () => {
    const mine: { active: boolean }[] = []
    const s4 = new ComputerService({ helper: new InProcessHelper(fake), enabled: () => true, unavailable: () => null, emit: () => undefined, shotsDir: join(dir, 's4'), self: { pid: 1, bundleIds: [] }, holdMs: 5000, lingerMs: 10, onActivity: (a) => void mine.push(a) })
    await s4.run('c4', 'claude', { action: 'tree', app: 'Notes' })
    await new Promise((r) => setTimeout(r, 40))
    expect(mine.at(-1)).toEqual({ active: true })
    s4.onTurnEnd('c4')
    await new Promise((r) => setTimeout(r, 40))
    expect(mine.at(-1)).toEqual({ active: false, ending: 'done' })
  })

  it('Tinihero is in control while it acts (the cursor shows, Esc is registered), then lets go', async () => {
    const note = await idOf('Notes', 'New Note')
    await svc.run('c1', 'claude', { action: 'act', app: 'Notes', actions: [{ do: 'click', id: note }] })
    expect(activity.find((a) => a.active)).toEqual({ active: true })
    await new Promise((r) => setTimeout(r, 30))
    expect(activity.at(-1)).toEqual({ active: false, ending: 'done' })
  })
})

describe('a wrong guess at a name does not cost a turn', () => {
  beforeEach(() => {
    opts.access = 'full'
  })
  it.each([
    [{ action: 'open', app: 'Notes' }, 'open_app'],
    [{ action: 'launch', app: 'Notes' }, 'open_app'],
    [{ action: 'activate', app: 'Notes' }, 'focus_app']
  ])('%j runs as an act', async (raw, want) => {
    const r = await svc.run('c1', 'claude', raw)
    expect(r.isError).toBe(false)
    expect(parseInput(raw)?.actions?.[0]).toMatchObject({ do: want, app: 'Notes' })
  })
  it('reading names: list -> apps, read -> tree, screenshot -> shot', () => {
    expect(parseInput({ action: 'list_apps' })?.action).toBe('apps')
    expect(parseInput({ action: 'read', app: 'Notes' })).toMatchObject({ action: 'tree', app: 'Notes' })
    expect(parseInput({ action: 'Screenshot', app: 'Notes' })).toMatchObject({ action: 'shot', app: 'Notes' })
  })
  it('names inside a batch; open_app takes the batch app; press = a click on an element, else a key', () => {
    const p = parseInput({ action: 'act', app: 'Notes', actions: [{ do: 'launch' }, { do: 'press', id: 'e1' }, { do: 'press', keys: 'cmd+n' }, { do: 'hotkey', key: 'cmd+s' }, { do: 'type_text', value: 'hi' }, { do: 'tap', x: 1, y: 2 }, { do: 'Double-Click', id: 'e2' }] })
    expect(p?.actions).toEqual([{ do: 'open_app', app: 'Notes' }, { do: 'click', id: 'e1' }, { do: 'key', keys: 'cmd+n' }, { do: 'key', keys: 'cmd+s' }, { do: 'type', text: 'hi' }, { do: 'click', x: 1, y: 2 }, { do: 'double_click', id: 'e2' }])
  })
  it('a name it really does not know stays an error', async () => {
    expect(parseInput({ action: 'dance' })).toBeNull()
    const r = await svc.run('c1', 'claude', { action: 'act', app: 'Notes', actions: [{ do: 'dance' }] })
    expect(r.isError).toBe(true)
  })
  it('a guessed name cannot get around the safety rules: Move to Trash still asks, a password is still refused', async () => {
    opts.access = 'ask'
    const r = await svc.run('c1', 'claude', { action: 'select_menu', app: 'Finder', path: ['File', 'Move to Trash'] })
    expect(r.isError).toBe(false)
    expect(approvals().map((a) => a.title)).toEqual(['Choose File > Move to Trash in Finder'])
    const pw = await idOf('Safari', 'Password')
    expect((await svc.run('c1', 'claude', { action: 'act', app: 'Safari', actions: [{ do: 'input', id: pw, text: 'x' }] })).text.split('\n')[0]).toBe(REFUSE_SECURE)
  })
})

describe('the user\'s mouse pointer is off limits', () => {
  const click = (id: string, extra = {}) => svc.run('c1', 'claude', { action: 'act', app: 'Sketchpad', actions: [{ do: 'click', id, ...extra }] })
  beforeEach(() => {
    opts.access = 'full'
  })
  it('a button goes through accessibility: nothing about the pointer reaches the AI', async () => {
    const r = await svc.run('c1', 'claude', { action: 'act', app: 'Notes', actions: [{ do: 'click', id: await idOf('Notes', 'New Note') }] })
    expect(r.text).not.toContain('real_mouse')
    expect(clickLog.rows['com.apple.Notes']).toMatchObject({ ax: 1, pid: 0, warp: 0 })
  })
  it('asking for a real click out of the blue is ignored: the click goes to the app alone', async () => {
    await click(await idOf('Sketchpad', 'Canvas'), { real_mouse: true })
    expect(clickLog.rows['com.example.sketchpad']).toMatchObject({ pid: 1, warp: 0 })
  })
  it('a click the app ignored is reported, and only then may the next one be real; the app is remembered', async () => {
    const canvas = await idOf('Sketchpad', 'Canvas')
    const first = await click(canvas)
    expect(first.text).toContain(CLICK_IGNORED)
    const second = await click(canvas, { real_mouse: true })
    expect(second.text).toContain('drawn on')
    expect(second.text).not.toContain(CLICK_IGNORED)
    expect(clickLog.rows['com.example.sketchpad']).toMatchObject({ pid: 1, warp: 1, needsWarp: true })
    expect(clickLog.warpApps()).toEqual(['com.example.sketchpad'])
    // From now on that app goes the last-resort way by itself, without a wasted turn.
    await click(canvas)
    expect(clickLog.rows['com.example.sketchpad']).toMatchObject({ pid: 1, warp: 2 })
  })
  it('the permission is one click, and another chat does not get it', async () => {
    const margin = await idOf('Sketchpad', 'Blank margin')
    await click(margin)
    await svc.run('c2', 'claude', { action: 'act', app: 'Sketchpad', actions: [{ do: 'click', id: margin, real_mouse: true }] })
    expect(clickLog.rows['com.example.sketchpad']).toMatchObject({ pid: 2, warp: 0 })
    await click(margin, { real_mouse: true })
    await click(margin, { real_mouse: true })
    expect(clickLog.rows['com.example.sketchpad']).toMatchObject({ pid: 3, warp: 1 })
  })
  it('a real click that changed nothing does not put the app on the last resort', async () => {
    const margin = await idOf('Sketchpad', 'Blank margin')
    await click(margin)
    await click(margin, { real_mouse: true })
    expect(clickLog.rows['com.example.sketchpad']).toMatchObject({ warp: 1 })
    expect(clickLog.warpApps()).toEqual([])
  })
  it('the tally survives a restart', async () => {
    await click(await idOf('Sketchpad', 'Canvas'))
    expect(new ClickLog(join(dir, 'clicks.json')).rows['com.example.sketchpad']).toMatchObject({ pid: 1 })
  })
  it('real_mouse survives parsing only as true', () => {
    expect(parseInput({ action: 'act', actions: [{ do: 'click', id: 'e1', real_mouse: true }] })!.actions![0]!.real_mouse).toBe(true)
    expect(parseInput({ action: 'act', actions: [{ do: 'click', id: 'e1', real_mouse: 'yes' }] })!.actions![0]!.real_mouse).toBeUndefined()
  })
})

/**
 * A real Chrome window. The FakeComputer's Browser is that window in
 * small: 1536x1006 at 169,33, photographed as 1280x838, with "Home", "Events" and the "Planéty" row where they were.
 */
describe('a click aimed at a screenshot lands where the AI aimed', () => {
  const chrome = (actions: object[]) => svc.run('c1', 'claude', { action: 'act', app: 'Browser', actions })
  const lastAct = () => fake.log.filter((l) => l.cmd === 'act' && l.do === 'click').at(-1) as { x?: number; y?: number } | undefined
  beforeEach(() => {
    opts.access = 'full'
    fake.browser().mode = 'fine'
  })
  it('the user\'s first miss: aimed at the "Planéty" row (336,258 in the picture), the click goes to that row, not to "Home"', async () => {
    const shot = await svc.run('c1', 'claude', { action: 'shot', app: 'Browser', see: 'the layout' })
    expect(shot.text).toContain('(1280x838)')
    expect(shot.text).toContain(SHOT_AIM)
    const r = await chrome([{ do: 'click', x: 336, y: 258 }])
    expect(lastAct()).toMatchObject({ x: 572.2, y: 342.7 })
    expect(fake.browser().window).toBe('Licencie - Učebňa')
    expect(r.isError).toBe(false)
  })
  it('the old way for comparison: the same numbers taken as screen points open "Home" (what the user saw light up)', async () => {
    // No screenshot in this chat: x,y stay screen points.
    await chrome([{ do: 'click', x: 336, y: 258 }])
    expect(lastAct()).toMatchObject({ x: 336, y: 258 })
    expect(fake.browser().window).toBe('Domov - Učebňa')
    expect(fake.browser().root.children[1]?.children[0]).toMatchObject({ role: 'AXHeading', label: 'Domov' })
  })
  it('the user\'s second miss: 354,326 no longer lands on "Events"', async () => {
    await svc.run('c1', 'claude', { action: 'shot', app: 'Browser', see: 'the layout' })
    await chrome([{ do: 'click', x: 354, y: 326 }])
    expect(lastAct()).toMatchObject({ x: 593.8, y: 424.4 })
    expect(fake.browser().window).not.toBe('Kalendár - Učebňa')
  })
  it('every x,y in the batch is mapped (a scroll too), ids are left alone', async () => {
    await svc.run('c1', 'claude', { action: 'shot', app: 'Browser', see: 'the layout' })
    await chrome([{ do: 'scroll', dy: 3, x: 640, y: 419 }])
    expect(fake.log.at(-1)).toMatchObject({ do: 'scroll', x: 937, y: 536 })
  })
  it('the window moved since the picture: the click follows it', async () => {
    await svc.run('c1', 'claude', { action: 'shot', app: 'Browser', see: 'the layout' })
    fake.windowFrames.set(1090, [69, 133, 1536, 1006])
    await chrome([{ do: 'click', x: 336, y: 258 }])
    expect(lastAct()).toMatchObject({ x: 472.2, y: 442.7 })
  })
  it('the window changed size, or is gone: no blind click, the AI is told to look again', async () => {
    await svc.run('c1', 'claude', { action: 'shot', app: 'Browser', see: 'the layout' })
    fake.windowFrames.set(1090, [169, 33, 1100, 1006])
    const resized = await chrome([{ do: 'click', x: 336, y: 258 }])
    expect(resized).toMatchObject({ isError: true })
    expect(resized.text).toContain(MSG_SHOT_RESIZED)
    fake.windowFrames.delete(1090)
    expect((await chrome([{ do: 'click', x: 336, y: 258 }])).text).toContain(MSG_SHOT_GONE)
    expect(lastAct()).toBeUndefined()
    // A new picture and it works again.
    fake.windowFrames.set(1090, [169, 33, 1536, 1006])
    await svc.run('c1', 'claude', { action: 'shot', app: 'Browser', see: 'the layout' })
    expect((await chrome([{ do: 'click', x: 336, y: 258 }])).isError).toBe(false)
  })
  it('a spot outside the picture is refused with its size', async () => {
    await svc.run('c1', 'claude', { action: 'shot', app: 'Browser', see: 'the layout' })
    const r = await chrome([{ do: 'click', x: 1500, y: 300 }])
    expect(r.isError).toBe(true)
    expect(r.text).toContain('inside your last screenshot (1280x838)')
    expect(lastAct()).toBeUndefined()
  })
  it('the whole screen: half-size picture of a 1728x1117 display', async () => {
    await svc.run('c1', 'claude', { action: 'shot' })
    await svc.run('c1', 'claude', { action: 'act', actions: [{ do: 'click', x: 320, y: 200 }] })
    // The point has no identifiable recipient. Never risk clicking Helm.
    expect(lastAct()).toBeUndefined()
    await svc.run('c1', 'claude', { action: 'act', actions: [{ do: 'click', x: 212, y: 122 }] })
    expect(lastAct()).toMatchObject({ x: 572.4, y: 340.7 })
  })
  it('pictures are per chat, and of the app the batch names', async () => {
    await svc.run('c1', 'claude', { action: 'shot', app: 'Browser', see: 'the layout' })
    await svc.run('c1', 'claude', { action: 'shot', app: 'Notes' })
    await chrome([{ do: 'click', x: 336, y: 258 }])
    expect(lastAct()).toMatchObject({ x: 572.2, y: 342.7 })
    await svc.run('c2', 'claude', { action: 'act', app: 'Browser', actions: [{ do: 'click', x: 336, y: 258 }] })
    expect(lastAct()).toMatchObject({ x: 336, y: 258 })
  })
  it('a helper that does not say where its pictures were taken (Windows today): x,y as before, and no promise in the text', async () => {
    fake.frames = false
    const shot = await svc.run('c1', 'claude', { action: 'shot', app: 'Browser', see: 'the layout' })
    expect(shot.text).not.toContain(SHOT_AIM)
    await chrome([{ do: 'click', x: 336, y: 258 }])
    expect(lastAct()).toMatchObject({ x: 336, y: 258 })
  })
})

describe('a hover is not a click (the user\'s four clicks in Chrome)', () => {
  const chrome = (actions: object[], chat = 'c1') => svc.run(chat, 'claude', { action: 'act', app: 'Browser', actions })
  const row = () => clickLog.rows['com.example.browser']
  const LICENCIE = 'Školská úloha Licencie Trieda INF 2'
  beforeEach(() => {
    opts.access = 'full'
  })
  it('what the user got: the app showed the link preview and a tooltip, and Tinihero called that a change', async () => {
    // Without the second click (the last resort switched off), the result is at least honest now.
    fake.noWarp = true
    const r = await chrome([{ do: 'click', id: await idOf('Browser', LICENCIE) }])
    expect(r.text).toContain('text "https://classroom.google.com/u/6/c/Q291cnNlMTIzNDU2/a/VGFzazEyMzQ1Njc4/details"')
    expect(r.text).toContain('text "Licencie"')
    expect(fake.browser().window).toBe('Domov - Učebňa')
    expect(r.text).toContain(CLICK_HOVERED)
    expect(r.text).not.toContain(ANSWER_NOW)
    expect(row()).toMatchObject({ pid: 1, warp: 0, hover: 1, axMiss: 'no AXPress action' })
  })
  it('first try: Tinihero sees the hover, clicks again with the real mouse itself, and the link opens', async () => {
    const r = await chrome([{ do: 'click', id: await idOf('Browser', LICENCIE) }, { do: 'wait', ms: 1 }])
    expect(fake.browser().window).toBe('Licencie - Učebňa')
    expect(r.isError).toBe(false)
    expect(r.text).toContain(CLICK_RESCUED)
    expect(r.text).toContain('heading "Licencie"')
    expect(r.text.endsWith(ANSWER_NOW)).toBe(true)
    expect(row()).toMatchObject({ pid: 1, warp: 1, needsWarp: true, hover: 1 })
  })
  it('and the app is remembered: its next click goes the real way at once', async () => {
    await chrome([{ do: 'click', id: await idOf('Browser', LICENCIE) }])
    const r = await chrome([{ do: 'click', id: await idOf('Browser', 'Príloha: Microsoft Word: Pracovny_list.docx') }])
    expect(row()).toMatchObject({ pid: 1, warp: 2 })
    expect(r.text).not.toContain(CLICK_RESCUED)
  })
  it('by x,y from a screenshot too: mapped, hovered, clicked again, opened', async () => {
    await svc.run('c1', 'claude', { action: 'shot', app: 'Browser', see: 'the layout' })
    const r = await chrome([{ do: 'click', x: 336, y: 258 }])
    expect(fake.browser().window).toBe('Licencie - Učebňa')
    expect(r.text).toContain(CLICK_RESCUED)
  })
  it('the window did not have the keyboard: the same click again is enough, the user\'s pointer is not touched, nothing is learned', async () => {
    fake.browser().mode = 'key'
    fake.browser().key = false
    const r = await chrome([{ do: 'click', id: await idOf('Browser', LICENCIE) }])
    expect(fake.browser().window).toBe('Licencie - Učebňa')
    expect(r.text).toContain(CLICK_RESCUED)
    expect(row()).toMatchObject({ pid: 2, warp: 0, notKey: 1 })
    expect(clickLog.warpApps()).toEqual([])
  })
  it('no keyboard AND an app that needs the real mouse: three clicks at most, and the app is learned the next time', async () => {
    fake.browser().key = false
    await chrome([{ do: 'click', id: await idOf('Browser', LICENCIE) }])
    expect(fake.browser().window).toBe('Licencie - Učebňa')
    expect(row()).toMatchObject({ pid: 2, warp: 1 })
    expect(clickLog.warpApps()).toEqual([])
    await chrome([{ do: 'click', id: await idOf('Browser', 'Príloha: Microsoft Word: Pracovny_list.docx') }])
    expect(clickLog.warpApps()).toEqual(['com.example.browser'])
  })
  it('a page that answers late is not clicked twice', async () => {
    fake.browser().mode = 'late'
    const r = await chrome([{ do: 'click', id: await idOf('Browser', LICENCIE) }])
    expect(fake.browser().window).toBe('Licencie - Učebňa')
    expect(row()).toMatchObject({ pid: 1, warp: 0 })
    expect(r.text).not.toContain(CLICK_RESCUED)
    expect(r.text).not.toContain(CLICK_HOVERED)
    expect(r.text.endsWith(ANSWER_NOW)).toBe(true)
  })
  it('the look after a click that showed nothing yet waits 150 ms, not 600, and still catches the late page', async () => {
    fake.browser().mode = 'late'
    const quick = new ComputerService({ helper: new InProcessHelper(fake), enabled: () => true, accessOf: () => 'full', unavailable: () => null, emit: () => undefined, shotsDir: join(dir, 'late'), self: { pid: 999_999, bundleIds: [] }, clickLog, lingerMs: 10, holdMs: 10 })
    const asked = vi.spyOn(fake, 'handle')
    const r = await quick.run('c1', 'claude', { action: 'act', app: 'Browser', actions: [{ do: 'click', id: await idOf('Browser', LICENCIE) }] })
    expect(asked.mock.calls.filter(([q]) => q.cmd === 'act').map(([q]) => q.recheck_click)).toEqual([true, undefined])
    const looks = asked.mock.calls.map(([q]) => q as { cmd?: string; actions?: { do: string }[]; settle_ms?: number }).filter((q) => q.cmd === 'act' && q.actions?.[0]?.do === 'wait')
    expect(looks.map((q) => q.settle_ms)).toEqual([LATER_SETTLE_MS])
    expect(LATER_SETTLE_MS).toBe(150)
    expect(fake.browser().window).toBe('Licencie - Učebňa')
    expect(r.text).not.toContain(CLICK_RESCUED)
  })
  it('something came after the click in the batch: Tinihero does not repeat it by itself, it tells the AI', async () => {
    const asked = vi.spyOn(fake, 'handle')
    const r = await chrome([{ do: 'click', id: await idOf('Browser', LICENCIE) }, { do: 'key', keys: 'cmd+c' }])
    expect(asked.mock.calls.filter(([q]) => q.cmd === 'act').map(([q]) => q.recheck_click)).toEqual([undefined])
    expect(row()).toMatchObject({ pid: 1, warp: 0 })
    expect(r.text).toContain(CLICK_HOVERED)
    // ...and then the real click is allowed, once.
    const again = await chrome([{ do: 'click', id: await idOf('Browser', LICENCIE), real_mouse: true }])
    expect(fake.browser().window).toBe('Licencie - Učebňa')
    expect(again.text).not.toContain(CLICK_HOVERED)
    expect(row()).toMatchObject({ pid: 1, warp: 1, needsWarp: true })
  })
  it('even the real mouse only hovers: said plainly, and no third try', async () => {
    fake.browser().mode = 'never'
    fake.browser().key = true
    const r = await chrome([{ do: 'click', id: await idOf('Browser', LICENCIE) }])
    expect(r.text).toContain(CLICK_STILL_IGNORED)
    expect(r.text).not.toContain(ANSWER_NOW)
    expect(row()).toMatchObject({ pid: 1, warp: 1 })
    expect(clickLog.warpApps()).toEqual([])
  })
  it('Esc stops the second click too', async () => {
    fake.slowMs = 30
    const p = chrome([{ do: 'click', id: await idOf('Browser', LICENCIE) }])
    setTimeout(() => svc.stopAll(), 45)
    await p
    expect(row()?.warp ?? 0).toBe(0)
  })
  it('only the last click of a batch may be clicked again, and only when nothing but waiting followed', () => {
    const a = (d: string) => ({ do: d })
    expect(lastClickIndex([a('click')], 1)).toBe(0)
    expect(lastClickIndex([a('focus_app'), a('click'), a('wait')], 3)).toBe(1)
    expect(lastClickIndex([a('click'), a('type')], 2)).toBe(-1)
    expect(lastClickIndex([a('click'), a('click')], 1)).toBe(0)
    expect(lastClickIndex([a('type')], 1)).toBe(-1)
  })
})

describe('Claude is told when it can stop', () => {
  beforeEach(() => {
    opts.access = 'full'
  })
  it('after an act that visibly did something', async () => {
    const note = await idOf('Notes', 'New Note')
    const r = await svc.run('c1', 'claude', { action: 'act', app: 'Notes', actions: [{ do: 'click', id: note }, { do: 'type', text: 'Milk' }] })
    expect(r.isError).toBe(false)
    expect(r.text.endsWith(ANSWER_NOW)).toBe(true)
    // The first two lines stay the title and the status the chat row shows.
    expect(r.text.split('\n')[1]).toBe('Done: 2 of 2 steps.')
    expect(r.image).toBeUndefined()
  })
  it('DeepSeek keeps the replies it was measured with; a failure or nothing changing never says it', async () => {
    const note = await idOf('Notes', 'New Note')
    expect((await svc.run('c1', 'pi', { action: 'act', app: 'Notes', actions: [{ do: 'click', id: note }, { do: 'type', text: 'x' }] })).text).not.toContain(ANSWER_NOW)
    expect((await svc.run('c1', 'claude', { action: 'act', app: 'Notes', actions: [{ do: 'wait', ms: 1 }] })).text).not.toContain(ANSWER_NOW)
    expect((await svc.run('c1', 'claude', { action: 'act', app: 'Notes', actions: [{ do: 'click', id: 'e9999' }] })).text).not.toContain(ANSWER_NOW)
  })
  it('only when the app visibly answered: not on a hover, not on lines that change by themselves (the loops report, 2a)', async () => {
    const ok = { title: 't', text: 'Clicked\nDone: 1 of 1 step.\nWhat changed:\nNew (1):\n  e9 button "Open"', isError: false }
    expect(withAnswerNow(ok, 'real').text.endsWith(ANSWER_NOW)).toBe(true)
    // The same words with "What changed:" in them, as before: the list alone no longer earns the line.
    expect(withAnswerNow(ok, 'hover')).toBe(ok)
    expect(withAnswerNow(ok, 'none')).toBe(ok)
    expect(withAnswerNow({ ...ok, isError: true }, 'real').text).not.toContain(ANSWER_NOW)
  })
  it('a key press that did nothing, while Chrome\'s tab name ticked over its memory figure: no "answer now", and it says so', async () => {
    fake.browser().ticking = true
    const r = await svc.run('c1', 'claude', { action: 'act', app: 'Browser', actions: [{ do: 'key', keys: 'cmd+shift+x' }] })
    expect(r.text).toContain('What changed:')
    expect(r.text).toContain('Memory usage - 168 MB')
    expect(r.text).toContain(ONLY_NOISE)
    expect(r.text).not.toContain(ANSWER_NOW)
  })
  it('a real change next to that noise still earns it', async () => {
    fake.browser().ticking = true
    fake.browser().mode = 'fine'
    const r = await svc.run('c1', 'claude', { action: 'act', app: 'Browser', actions: [{ do: 'click', id: await idOf('Browser', 'Kalendár') }] })
    expect(r.text.endsWith(ANSWER_NOW)).toBe(true)
    expect(r.text).not.toContain(ONLY_NOISE)
  })
  it('tree and act never carry an image: a screenshot only when asked for', async () => {
    expect((await svc.run('c1', 'claude', { action: 'tree', app: 'Notes' })).image).toBeUndefined()
    expect((await svc.run('c1', 'claude', { action: 'shot', app: 'Notes', see: 'the font' })).image?.mime).toBe('image/jpeg')
  })
})

describe('screenshots', () => {
  it('passes along the window filter and caps a request for more detail', async () => {
    const calls = vi.spyOn(fake, 'handle')
    await svc.run('c1', 'claude', { action: 'shot', app: 'TextEdit', window: 'Document', max_pixels: 4000, see: 'small print' })
    expect(calls).toHaveBeenCalledWith(
      expect.objectContaining({ cmd: 'shot', app: 'com.apple.TextEdit', window: 'Document', max: 2560 }),
      expect.any(Number)
    )
  })
  it('Claude gets the picture; the chat gets a screenshot card', async () => {
    const r = await svc.run('c1', 'claude', { action: 'shot', app: 'TextEdit', see: 'the font' })
    expect(r.isError).toBe(false)
    expect(r.image?.mime).toBe('image/jpeg')
    const ev = events.find((e) => e.type === 'computer-shot')
    expect(ev).toMatchObject({ chatId: 'c1', shot: { app: 'TextEdit', width: 640, height: 400 } })
    expect(svc.shotPath((ev as { shot: { id: string } }).shot.id)).toBe(r.image?.path)
  })
  it('DeepSeek (text only) gets the app as text instead', async () => {
    const r = await svc.run('c1', 'pi', { action: 'shot', app: 'TextEdit' })
    expect(r.image).toBeUndefined()
    expect(r.text).toContain('textarea "Document"')
  })
  it('a Pi model that sees pictures (GPT, Gemini, a vision model on OpenRouter) gets the file to open with its read tool', async () => {
    const r = await svc.run('c1', 'pi', { action: 'shot', app: 'TextEdit', see: 'the font' }, { images: true })
    expect(r.isError).toBe(false)
    expect(r.image?.mime).toBe('image/jpeg')
    expect(r.text).toContain(`saved at ${r.image!.path}`)
    expect(r.text).toContain('read tool')
    expect(r.text).not.toContain('textarea "Document"')
  })
})

describe('when it cannot', () => {
  it('Accessibility off: one plain line telling the user where to switch it on', async () => {
    fake.perms = 'none'
    opts.answer = () => true
    const r = await svc.run('c1', 'claude', { action: 'tree', app: 'Notes' })
    expect(r).toMatchObject({ isError: true, text: MSG_NO_AX })
    expect(await svc.status()).toMatchObject({ available: true, accessibility: false, screenRecording: false, helperName: 'Tinihero Computer' })
    expect((await svc.test()).detail).toContain('Accessibility is off')
  })
  it('the chat gets ONE Set up card per turn, naming what is missing', async () => {
    fake.perms = 'none'
    await svc.run('c1', 'claude', { action: 'tree', app: 'Notes' })
    await svc.run('c1', 'claude', { action: 'act', app: 'Notes', actions: [{ do: 'type', text: 'x' }] })
    expect(events.filter((e) => e.type === 'computer-setup')).toEqual([{ type: 'computer-setup', chatId: 'c1', missing: ['accessibility', 'screen'] }])
    svc.onTurnEnd('c1')
    fake.perms = 'ax'
    await svc.run('c1', 'claude', { action: 'shot', app: 'Notes' })
    expect(events.filter((e) => e.type === 'computer-setup').at(-1)).toEqual({ type: 'computer-setup', chatId: 'c1', missing: ['screen'] })
  })
  it('switched off in Settings, or on Windows', async () => {
    opts.enabled = false
    expect((await svc.run('c1', 'claude', { action: 'apps' })).text).toBe(MSG_OFF)
    opts.enabled = true
    opts.unavailable = MSG_WINDOWS
    expect((await svc.run('c1', 'claude', { action: 'apps' })).text).toBe(MSG_WINDOWS)
    expect(await svc.status()).toMatchObject({ available: false, reason: MSG_WINDOWS })
  })
  it('plan mode (any brain): looking works, acting is refused before anything is asked or done', async () => {
    const planning = new Set<string>(['c1'])
    const svc2 = new ComputerService({
      helper: new InProcessHelper(fake),
      enabled: () => true,
      // Bypass permissions: nothing else would stop the action, so only plan mode can.
      accessOf: () => 'full',
      planning: (id) => planning.has(id),
      unavailable: () => null,
      emit: (e) => events.push(e),
      shotsDir: join(dir, 'shots2'),
      self: { pid: 999_999, bundleIds: [] },
      lingerMs: 10,
      holdMs: 10,
      settleMs: 1
    })
    expect((await svc2.run('c1', 'claude', { action: 'apps' })).isError).toBe(false)
    const r = await svc2.run('c1', 'claude', { action: 'act', app: 'TextEdit', actions: [{ do: 'type', text: 'x' }] })
    expect(r).toMatchObject({ isError: true, text: MSG_PLAN })
    expect(approvals()).toEqual([])
    expect(fake.log.filter((l) => l.cmd === 'act')).toEqual([])
    planning.delete('c1')
    expect((await svc2.run('c2', 'claude', { action: 'act', app: 'TextEdit', actions: [{ do: 'type', text: 'x' }] })).text).not.toBe(MSG_PLAN)
  })
  it('Test reads the Dock and says how long it took', async () => {
    const t = await svc.test()
    expect(t.ok).toBe(true)
    expect(t.detail).toMatch(/^Read the Dock in \d+ ms \(4 items\)\.$/)
    // Read-only: the Dock is never allowed or acted on by the test.
    expect(fake.log).toHaveLength(0)
    expect(approvals()).toHaveLength(0)
  })
  it('apps lists the open apps (Tinihero itself left out)', async () => {
    const r = await svc.run('c1', 'claude', { action: 'apps' })
    expect(r.text).toContain('- Finder (in front): "Downloads"')
    expect(approvals()).toHaveLength(0)
  })
})

describe('Bypass permissions (the default): every app, no card', () => {
  beforeEach(() => {
    opts.access = 'full'
    opts.answer = () => false
  })

  it('sending, System Settings and deleting run at once', async () => {
    const send = await idOf('Mail', 'Send')
    const wifi = await idOf('System Settings', 'Wi-Fi')
    for (const input of [
      { app: 'Mail', actions: [{ do: 'type', text: 'Hi' }, { do: 'click', id: send }] },
      { app: 'System Settings', actions: [{ do: 'click', id: wifi }] },
      { app: 'Finder', actions: [{ do: 'menu', path: ['File', 'Move to Trash'] }] }
    ]) expect((await svc.run('c1', 'claude', { action: 'act', ...input })).isError).toBe(false)
    expect(approvals()).toEqual([])
    expect(fake.log.some((l) => l.sent)).toBe(true)
    expect(fake.log.filter((l) => l.do === 'menu')).toHaveLength(1)
  })

  it('passwords and card numbers are still refused', async () => {
    const pw = await idOf('Safari', 'Password')
    expect((await svc.run('c1', 'claude', { action: 'act', app: 'Safari', actions: [{ do: 'type', id: pw, text: 'x' }] })).text.split('\n')[0]).toBe(REFUSE_SECURE)
    expect((await svc.run('c1', 'claude', { action: 'act', app: 'Notes', actions: [{ do: 'type', text: '4242 4242 4242 4242' }] })).text.split('\n')[0]).toBe(REFUSE_CARD)
  })
})

describe("Tinihero's cursor: glides to the first target, then follows the run without holding it up", () => {
  it('glides to every target in order, blooms on clicks only; a run waits <= CURSOR_LEAD_CAP_MS per helper call (~0.2 s)', async () => {
    opts.access = 'full'
    const calls: string[] = []
    const cursor = {
      animated: () => true,
      to: (p: { x: number; y: number }) => {
        calls.push(`to ${p.x},${p.y}`)
        return 150
      },
      click: (_p: unknown, d: number) => void calls.push(`click @${d}`),
      setActive: () => undefined
    }
    const s2 = new ComputerService({ helper: new InProcessHelper(fake), enabled: () => true, unavailable: () => null, emit: () => undefined, shotsDir: join(dir, 's2'), self: { pid: 1, bundleIds: [] }, cursor, lingerMs: 5 })
    const asked = vi.spyOn(fake, 'handle')
    const note = await idOf('Notes', 'New Note')
    const t0 = Date.now()
    const r = await s2.run('c9', 'claude', { action: 'act', app: 'Notes', actions: [{ do: 'click', id: note }, { do: 'type', text: 'Milk' }, { do: 'key', keys: 'cmd+s' }] })
    const took = Date.now() - t0
    expect(r.isError).toBe(false)
    expect(r.text).toContain('Done: 3 of 3 steps.')
    // Two helper calls (the run is cut after the checked type), not one per action; each waits <= 100 ms for the cursor.
    expect(asked.mock.calls.filter(([q]) => (q as { cmd?: string }).cmd === 'act')).toHaveLength(2)
    expect(took).toBeLessThan(2 * CURSOR_LEAD_CAP_MS + 150)
    await new Promise((res) => setTimeout(res, 3 * CURSOR_PACE_MS))
    expect(calls[0]).toMatch(/^to \d+,\d+$/)
    expect(calls.slice(1)).toEqual(['click @150', expect.stringMatching(/^to /), expect.stringMatching(/^to /)])
  })

  it('cursor off (or Faster): one call for the whole batch, no waiting', async () => {
    const cursor = { animated: () => false, to: () => 150, click: () => undefined, setActive: () => undefined }
    const s3 = new ComputerService({ helper: new InProcessHelper(fake), enabled: () => true, unavailable: () => null, emit: () => undefined, shotsDir: join(dir, 's3'), self: { pid: 1, bundleIds: [] }, cursor, lingerMs: 5 })
    const t0 = Date.now()
    await s3.run('c9', 'claude', { action: 'act', app: 'Notes', actions: [{ do: 'type', text: 'a' }, { do: 'type', text: 'b' }] })
    expect(Date.now() - t0).toBeLessThan(100)
  })
})

describe('one chat at a time (split view)', () => {
  let busy: ComputerService
  beforeEach(() => {
    busy = new ComputerService({ helper: new InProcessHelper(fake), enabled: () => true, unavailable: () => null, emit: () => undefined, shotsDir: join(dir, 'busy-default'), self: { pid: 1, bundleIds: [] } })
  })

  it('the app list is never busy, and the driver itself keeps going', async () => {
    await busy.run('c1', 'claude', { action: 'tree', app: 'Notes' })
    expect((await busy.run('c2', 'claude', { action: 'apps' })).isError).toBeFalsy()
    expect((await busy.run('c1', 'claude', { action: 'tree', app: 'Notes' })).isError).toBeFalsy()
  })

  it('queues a second chat and shows its waiting message once', async () => {
    opts.access = 'full'
    const handle = fake.handle.bind(fake)
    let started!: () => void
    let release!: () => void
    const active = new Promise<void>(resolve => { started = resolve })
    const released = new Promise<void>(resolve => { release = resolve })
    const order: string[] = []
    vi.spyOn(fake, 'handle').mockImplementation(async (request, generation) => {
      if (request.cmd === 'act') {
        const app = (request.actions as { app: string }[])[0]!.app
        order.push(app)
        if (app === 'Notes') {
          started()
          await released
        }
      }
      return handle(request, generation)
    })
    const open = (id: string, app: string) => svc.run(id, 'claude',
      { action: 'act', app, actions: [{ do: 'open_app', app }] })
    const first = open('c1', 'Notes')
    await active
    const second = open('c2', 'Mail')
    try {
      await vi.waitFor(() => expect(events).toContainEqual({ type: 'computer-note', chatId: 'c2', message: 'Waiting for the other task' }))
      expect(order).toEqual(['Notes'])
    } finally { release() }
    expect((await Promise.all([first, second])).map(result => result.isError)).toEqual([false, false])
    expect(order).toEqual(['Notes', 'Mail'])
    expect(events.filter(event => event.type === 'computer-note')).toHaveLength(1)
  })

  it.each([false, true])('releases the computer for approval and rechecks the window (changed: %s)', async changed => {
    opts.answer = () => undefined
    const send = await idOf('Mail', 'Send')
    const first = svc.run('c1', 'claude', { action: 'act', app: 'Mail', actions: [{ do: 'click', id: send }] })
    try {
      await vi.waitFor(() => expect(approvals()).toHaveLength(1))
      const read = await svc.run('c2', 'claude', { action: 'tree', app: 'Notes' })
      expect(read.isError).toBe(false)
      expect(fake.log.filter(action => action.do === 'click')).toEqual([])
      if (changed) fake.apps.find(app => app.name === 'Mail')!.window = 'Another draft'
      svc.respond(approvals()[0]!.requestId, true)
      const result = await first
      expect(result.isError).toBe(changed)
      if (changed) expect(result.text).toContain('The target changed while waiting for approval.')
      expect(fake.log.filter(action => action.do === 'click')).toHaveLength(changed ? 0 : 1)
    } finally {
      for (const card of approvals()) svc.respond(card.requestId, false)
      await first
    }
  })
})

// Scout report helm-loops, cause 2: Helm told the AI a step worked when it did not, or gave a wrong reason.
describe('honest answers: the batch keeps its app, typing that goes nowhere is said, wrong shapes are named', () => {
  const NOTES_BATCH = { action: 'act', app: 'Notes', actions: [{ do: 'open_app', app: 'Notes' }, { do: 'wait', ms: 20 }, { do: 'menu', path: ['File', 'New Note'] }] }
  const cursorOn = { animated: () => true, to: () => 0, click: () => undefined, setActive: () => undefined }
  const cursorOff = { ...cursorOn, animated: () => false }
  const service = (f: FakeComputer, cursor: typeof cursorOn, self = { pid: 1, bundleIds: [] as string[] }) =>
    new ComputerService({ helper: new InProcessHelper(f), enabled: () => true, unavailable: () => null, emit: () => undefined, shotsDir: join(dir, `honest-${Math.random().toString(36).slice(2)}`), self, cursor, lingerMs: 5 })

  it('the report\'s batch: Notes is not running, the cursor is on -> the menu still goes to Notes (was: "menu needs the app")', async () => {
    const f = new FakeComputer({ closed: ['Notes'] })
    const r = await service(f, cursorOn).run('c1', 'pi', NOTES_BATCH)
    expect(r.text).not.toContain('menu needs the app')
    expect(r.isError).toBe(false)
    expect(r.text).toContain('Done: 3 of 3 steps.')
    expect(r.text.split('\n')[0]).toMatch(/Notes/)
    // Every step went to Notes, not to the app that happened to be in front.
    expect(f.log.filter((l) => l.cmd === 'act').map((l) => l.app)).toEqual(['Notes', 'Notes', 'Notes'])
  })

  it('the same batch with the cursor off, and with no app on the batch at all', async () => {
    const off = await service(new FakeComputer({ closed: ['Notes'] }), cursorOff).run('c1', 'pi', NOTES_BATCH)
    expect(off.text).toContain('Done: 3 of 3 steps.')
    const { app: _app, ...bare } = NOTES_BATCH
    const on = await service(new FakeComputer({ closed: ['Notes'] }), cursorOn).run('c1', 'pi', bare)
    expect(on.text).toContain('Done: 3 of 3 steps.')
  })

  it('after focus_app the rest of the batch goes to that app, also when the batch named another one', async () => {
    for (const cursor of [cursorOn, cursorOff]) {
      const f = new FakeComputer()
      const r = await service(f, cursor).run('c1', 'pi', { action: 'act', app: 'Finder', actions: [{ do: 'focus_app', app: 'TextEdit' }, { do: 'wait', ms: 5 }, { do: 'menu', path: ['File', 'New'] }, { do: 'type', text: 'hi' }] })
      expect(r.text).toContain('Done: 4 of 4 steps.')
      expect(f.log.filter((l) => l.cmd === 'act').map((l) => l.app)).toEqual(['TextEdit', 'TextEdit', 'TextEdit', 'TextEdit'])
    }
  })

  it("a step's own app counts (a menu with app on the step), and an app that is not open is named", async () => {
    for (const cursor of [cursorOn, cursorOff]) {
      const f = new FakeComputer({ closed: ['Mail'] })
      const ok = await service(f, cursor).run('c1', 'pi', { action: 'act', actions: [{ do: 'wait', ms: 5 }, { do: 'menu', app: 'Notes', path: ['File', 'New Note'] }] })
      expect(ok.text).toContain('Done: 2 of 2 steps.')
      const no = await service(f, cursor).run('c1', 'pi', { action: 'act', actions: [{ do: 'wait', ms: 5 }, { do: 'menu', app: 'Mail', path: ['Message', 'Reply'] }] })
      expect(no.isError).toBe(true)
      expect(no.text).toMatch(/^Step 2 \(Choose Message > Reply in Mail\) failed: "Mail" is not open\. Use open_app/)
      expect(no.text).toContain('Did 1 of 2 steps.')
    }
  })

  it("a step's own app is never Tinihero itself", async () => {
    const f = new FakeComputer()
    const r = await service(f, cursorOn, { pid: 106, bundleIds: [] }).run('c1', 'pi', { action: 'act', actions: [{ do: 'menu', app: 'Notes', path: ['File', 'New Note'] }] })
    expect(r.isError).toBe(true)
    expect(r.text.split('\n')[0]).toBe(MSG_SELF)
    expect(f.log.filter((l) => l.cmd === 'act')).toHaveLength(0)
  })

  it('typing that leaves the field as it was is said (cursor on and off); typing that lands is not', async () => {
    for (const cursor of [cursorOn, cursorOff]) {
      const f = new FakeComputer()
      const s = service(f, cursor)
      const caption = (await f.handle({ cmd: 'tree', app: 'Sketchpad' }) as { result: { text: string } }).result.text.split('\n').find((l) => l.includes('"Caption"'))!.trim().split(' ')[0]!
      const r = await s.run('c1', 'pi', { action: 'act', app: 'Sketchpad', actions: [{ do: 'type', id: caption, text: 'Sunset' }] })
      expect(r.text).toContain('Typed, but no text appeared in "Caption"')
      expect(r.text).toContain('before typing again')
      // Claude is not told "answer now" on top of that, even when something else on screen changed.
      f.front = f.apps.find((a) => a.name === 'Finder')!
      const c = await s.run('c1', 'claude', { action: 'act', app: 'Sketchpad', actions: [{ do: 'click', id: await idOf('Mail', 'Subject') }, { do: 'type', id: caption, text: 'Sunset' }] })
      expect(c.text).toContain('Typed, but no text appeared in "Caption"')
      expect(c.text).toContain('What changed:')
      expect(c.text).not.toContain(ANSWER_NOW)
      const fine = await s.run('c1', 'pi', { action: 'act', app: 'TextEdit', actions: [{ do: 'type', text: 'Milk' }, { do: 'type', text: ' and eggs' }] })
      expect(fine.text).not.toContain('Typed, but')
      expect(fine.text).toContain('Done: 2 of 2 steps.')
    }
  })

  it('typed text that did not land is typed once more into the same field, by its ID, before anything is said', async () => {
    for (const cursor of [cursorOn, cursorOff]) {
      const f = new FakeComputer()
      const field = f.apps.find((a) => a.name === 'Sketchpad')!.root.children!.find((c) => c.label === 'Caption')!
      const act = { action: 'act', app: 'Sketchpad', actions: [{ do: 'type', id: field.id, text: 'Sunset' }] }
      const typed = () => f.log.filter((l) => l.cmd === 'act' && l.do === 'type')
      field.deaf = 1
      const r = await service(f, cursor).run('c1', 'pi', act)
      expect(r.text).not.toContain('Typed, but')
      expect(field.value).toBe('Sunset')
      expect(typed().map((a) => a.id)).toEqual([field.id, field.id])
      // Still nothing after the second try: said, never a third.
      field.deaf = true
      field.value = ''
      f.log.length = 0
      expect((await service(f, cursor).run('c1', 'pi', act)).text).toContain('Typed, but no text appeared in "Caption"')
      expect(typed()).toHaveLength(2)
    }
  })

  it('a text area that reads empty is never typed into twice: the text may be drawn on the page', async () => {
    for (const role of ['AXTextArea', 'AXComboBox']) {
      const f = new FakeComputer()
      const field = f.apps.find((a) => a.name === 'Sketchpad')!.root.children!.find((c) => c.label === 'Caption')!
      field.role = role
      const r = await service(f, cursorOff).run('c1', 'pi', { action: 'act', app: 'Sketchpad', actions: [{ do: 'type', id: field.id, text: 'Sunset' }] })
      expect(r.text).toContain('Typed, but no text appeared in "Caption"')
      expect(f.log.filter((l) => l.cmd === 'act' && l.do === 'type')).toHaveLength(1)
    }
  })

  it('a web address over another one of the same page has arrived, although the helper leaves its query out', async () => {
    const f = new FakeComputer({ live: true })
    const s = service(f, cursorOff)
    // One step per call, as on a Live call: the field is read right before and right after the typing.
    const step = (action: object) => s.run('c1', 'pi', { action: 'act', app: 'Google Chrome', actions: [action] })
    const queries = ['tea', 'shop.example%20tea', 'shop.example%20cups'].map((q) => 'https://www.google.com/search?q=' + q)
    for (const text of queries) {
      await step({ do: 'key', keys: 'cmd+l' })
      expect((await step({ do: 'type', text })).text).not.toContain('Typed, but')
      await step({ do: 'key', keys: 'return' })
    }
    expect(f.log.flatMap((l) => l.query ?? [])).toEqual(queries)
    // Typed once each: text that arrived is never typed again.
    expect(f.log.filter((l) => l.do === 'type')).toHaveLength(3)
  })

  it('typing while the keyboard is on something that is no text field is said', async () => {
    for (const cursor of [cursorOn, cursorOff]) {
      const f = new FakeComputer()
      const pad = f.apps.find((a) => a.name === 'Sketchpad')!
      f.front = pad
      f.setFocus(pad, pad.root.children!.find((c) => c.label === 'Canvas')!)
      const r = await service(f, cursor).run('c1', 'pi', { action: 'act', app: 'Sketchpad', actions: [{ do: 'type', text: 'Sunset' }] })
      expect(r.text).toContain('Typed, but the keyboard was on "Canvas" (a button), not in a text field')
    }
  })

  it('a field that takes the text is never doubted: long text, a newline that sends, a password field', async () => {
    const f = new FakeComputer()
    const s = service(f, cursorOn)
    const long = 'x'.repeat(400)
    expect((await s.run('c1', 'pi', { action: 'act', app: 'TextEdit', actions: [{ do: 'type', text: long }] })).text).not.toContain('Typed, but')
    expect((await s.run('c1', 'pi', { action: 'act', app: 'TextEdit', actions: [{ do: 'type', text: 'more\n' }] })).text).not.toContain('Typed, but')
  })

  it('parseInput accepts the two wrong shapes from the user\'s chats', () => {
    expect(parseInput({ action: 'act', actions: [{ open_app: { app: 'Messages' } }] })).toEqual({ action: 'act', actions: [{ do: 'open_app', app: 'Messages' }] })
    expect(parseInput({ action: 'act', actions: [{ action: 'click', id: 'e820' }] })).toEqual({ action: 'act', actions: [{ do: 'click', id: 'e820' }] })
    // Their cousins: the action's name as the key with its main value, "type" as the name, one action not in a list.
    expect(parseInput({ action: 'act', app: 'Notes', actions: [{ click: 'e12' }, { type: 'hello' }, { key: 'cmd+s' }, { open_app: 'Notes' }, { wait: 300 }, { menu: ['File', 'New Note'] }] })?.actions).toEqual([
      { do: 'click', id: 'e12' },
      { do: 'type', text: 'hello' },
      { do: 'key', keys: 'cmd+s' },
      { do: 'open_app', app: 'Notes' },
      { do: 'wait', ms: 300 },
      { do: 'menu', path: ['File', 'New Note'] }
    ])
    expect(parseInput({ action: 'act', actions: [{ type: 'click', id: 'e3' }, { type: 'type', text: 'hi' }] })?.actions).toEqual([{ do: 'click', id: 'e3' }, { do: 'type', text: 'hi' }])
    expect(parseInput({ action: 'act', actions: { do: 'click', id: 'e3' } })?.actions).toEqual([{ do: 'click', id: 'e3' }])
    // A right one stays as it is, extra fields and all.
    expect(parseInput({ action: 'act', actions: [{ do: 'type', id: 'e4', text: 'hi' }] })?.actions).toEqual([{ do: 'type', id: 'e4', text: 'hi' }])
  })

  it('an action that still cannot be read is named, with the right shape, and nothing runs', async () => {
    const r = await svc.run('c1', 'claude', { action: 'act', app: 'Notes', actions: [{ do: 'type', text: 'a' }, { element: 'e820', button: 'left' }] })
    expect(r.isError).toBe(true)
    expect(r.text).toBe('Action 2 has no "do". You sent {"element":"e820","button":"left"}. Write it like {"do":"click","id":"e12"}. Nothing was run.')
    expect(fake.log.filter((l) => l.cmd === 'act')).toHaveLength(0)
    const s = await svc.run('c1', 'claude', { action: 'act', app: 'Notes', actions: 'click the button' })
    expect(s.text).toBe('actions must be a list like [{"do":"click","id":"e12"}]. You sent "click the button". Nothing was run.')
    const none = await svc.run('c1', 'claude', { action: 'act', app: 'Notes' })
    expect(none.text).toBe('act needs actions, e.g. [{"do":"click","id":"e12"}]. You sent none.')
  })

  it('a batch cut where its app changes says "nothing changed" once at most, and Claude still hears "answer now" when something did change', async () => {
    const f = new FakeComputer()
    const r = await service(f, cursorOn).run('c1', 'claude', { action: 'act', app: 'TextEdit', actions: [{ do: 'open_app', app: 'TextEdit' }, { do: 'type', text: 'A line' }] })
    expect(r.text).toContain('Done: 2 of 2 steps.')
    expect(r.text).not.toContain(NOTHING_CHANGED)
    expect(r.text).toContain(ANSWER_NOW)
    const idle = await service(f, cursorOn).run('c1', 'claude', { action: 'act', app: 'TextEdit', actions: [{ do: 'focus_app', app: 'TextEdit' }, { do: 'key', keys: 'f13' }] })
    expect(idle.text.split(NOTHING_CHANGED)).toHaveLength(2)
    // Only going there: the window itself is the answer.
    const there = await service(f, cursorOn).run('c1', 'claude', { action: 'act', app: 'TextEdit', actions: [{ do: 'focus_app', app: 'TextEdit' }, { do: 'wait', ms: 5 }] })
    expect(there.text).not.toContain(NOTHING_CHANGED)
    expect(there.text).toMatch(/The window now:\nTextEdit · window/)
  })

  it('typingVerdict only speaks when Tinihero is sure', () => {
    const type = { do: 'type', text: 'Milk' }
    const app = { name: 'Notes', bundleId: 'com.apple.Notes', pid: 106 }
    const field = (value: string, extra: object = {}) => ({ id: 'e5', role: 'AXTextArea', label: 'Note', value, app, ...extra })
    // The same field, read before and after.
    expect(typingVerdict(type, field(''), field('Milk'))).toBeNull()
    expect(typingVerdict(type, field('Eggs'), field('Eggs'))).toBe('Typed, but no text appeared in "Note" (it still reads "Eggs"). Read the app (tree or shot) before typing again: typing twice would double the text.')
    // Typing the same words over a selection leaves the field as it was, and that is fine.
    expect(typingVerdict(type, field('Milk'), field('Milk'))).toBeNull()
    // The helper shows a web address without its sign-in, query and fragment: the rest of it matching is all there is to see.
    const page = 'https://shop.example/find'
    for (const text of [page + '?q=tea', page + '#top', 'https://me:pw@shop.example/find?q=tea'])
      expect(typingVerdict({ do: 'type', text }, field(page), field(page))).toBeNull()
    for (const text of ['https://shop.example/other?q=tea', 'find?q=tea', 'tea'])
      expect(typingVerdict({ do: 'type', text }, field(page), field(page))).toMatch(/^Typed, but no text appeared/)
    // A field Helm cannot see whole, a password field, a field that is gone: no claim.
    expect(typingVerdict(type, field('x'.repeat(199)), field('x'.repeat(199)))).toBeNull()
    expect(typingVerdict(type, field(''), { id: 'e5', role: 'AXTextField', secure: true, app })).toBeNull()
    expect(typingVerdict(type, field(''), { id: 'e5', gone: true })).toBeNull()
    expect(typingVerdict(type, field(''), { unknown: true })).toBeNull()
    expect(typingVerdict(type, field(''), { id: 'e5', role: 'AXTextArea', app })).toBeNull()
    // The keyboard moved to another field of the same app while typing (one box per digit): no claim.
    expect(typingVerdict(type, field(''), { id: 'e6', role: 'AXTextField', label: 'Digit 2', value: '', app })).toBeNull()
    // The keyboard was elsewhere before (Helm's own window): the app's field is judged by itself.
    const helm = { name: 'Helm', bundleId: 'com.matixacik.helm', pid: 1 }
    expect(typingVerdict(type, { id: 'e1', role: 'AXTextArea', value: 'hi', app: helm }, field(''))).toMatch(/^Typed, but no text appeared in "Note" \(it is still empty\)/)
    expect(typingVerdict(type, { id: 'e1', role: 'AXTextArea', value: 'hi', app: helm }, field('Milk'))).toBeNull()
    expect(typingVerdict(type, undefined, field('Old text'))).toBeNull()
    // A field without a name is called by what it is.
    expect(typingVerdict(type, undefined, { id: 'e9', role: 'AXTextField', value: '', app })).toMatch(/no text appeared in the text field/)
    // Typing by id into something that is no field is the helper's business, not this check's.
    expect(typingVerdict({ do: 'type', id: 'e2', text: 'Milk' }, undefined, { id: 'e2', role: 'AXButton', label: 'OK', app })).toBeNull()
    // Tables and web areas can take typing: never doubted.
    expect(typingVerdict(type, undefined, { id: 'e3', role: 'AXTable', label: 'Sheet', app })).toBeNull()
    expect(typingVerdict(type, undefined, { id: 'e3', role: 'AXOutline', label: 'Folders', app })).toMatch(/^Typed, but the keyboard was on "Folders" \(an outline\)/)
  })
})

describe('a message instead of Allow / Deny', () => {
  it("denyChat answers this chat's waiting cards with the reason; other chats keep theirs", async () => {
    opts.answer = () => undefined
    const mine = svc.askShell('c1', { title: 'Delete ~/x?', detail: 'rm ~/x' })
    const other = svc.askShell('c2', { title: 'Delete ~/y?', detail: 'rm ~/y' })
    expect(svc.denyChat('c1', 'READ THE NEXT MESSAGE')).toBe(1)
    expect(await mine).toBe('READ THE NEXT MESSAGE')
    expect(events.filter((e) => e.type === 'approval-done')).toMatchObject([{ chatId: 'c1', allowed: false }])
    const left = approvals().find((e) => e.chatId === 'c2')!
    svc.respond(left.requestId, true)
    expect(await other).toBe(true)
  })
})

describe('speed: fewer round trips per step', () => {
  const calls = (cmd: string) => fake.log.filter((l) => l.cmd === cmd).length
  beforeEach(() => {
    opts.access = 'full'
  })
  it('reads shot only on act', () => {
    expect(parseInput({ action: 'act', app: 'Notes', actions: [{ do: 'type', text: 'x' }], shot: true })).toMatchObject({ action: 'act', shot: true })
    expect(parseInput({ action: 'tree', app: 'Notes', shot: true })).not.toHaveProperty('shot')
    expect(parseInput({ action: 'act', app: 'Notes', actions: [{ do: 'type', text: 'x' }], shot: true, max_pixels: 1600 })).toMatchObject({ max_pixels: 1600 })
  })
  it('ignores legacy shot:true on readable apps', async () => {
    const id = await idOf('Notes', 'New Note')
    const r = await svc.run('c1', 'claude', { action: 'act', app: 'Notes', actions: [{ do: 'click', id }, { do: 'type', text: 'Milk' }], shot: true })
    expect(r.isError).toBe(false)
    expect(r.image).toBeUndefined()
    expect(r.text).toContain('Milk')
    expect(calls('shot')).toBe(0)
  })
  it('no picture when the steps failed, or for a model that cannot see pictures', async () => {
    const bad = await svc.run('c1', 'claude', { action: 'act', app: 'Notes', actions: [{ do: 'click', id: 'e999' }], shot: true })
    expect(bad.isError).toBe(true)
    expect(bad.image).toBeUndefined()
    const pi = await svc.run('c1', 'pi', { action: 'act', app: 'Notes', actions: [{ do: 'type', text: 'x' }], shot: true })
    expect(pi.image).toBeUndefined()
    expect(calls('shot')).toBe(0)
  })
  it('permissions: asked once for a run of steps, every time while one is missing', async () => {
    const asked = vi.spyOn(fake, 'handle')
    const perms = () => asked.mock.calls.filter(([req]) => (req as { cmd?: string }).cmd === 'perms').length
    await svc.run('c1', 'claude', { action: 'tree', app: 'Notes' })
    await svc.run('c1', 'claude', { action: 'act', app: 'Notes', actions: [{ do: 'type', text: 'x' }] })
    await svc.run('c1', 'claude', { action: 'shot', app: 'Notes' })
    expect(perms()).toBe(1)
    const fresh = new ComputerService({ helper: new InProcessHelper(fake), enabled: () => true, accessOf: () => 'full', unavailable: () => null, emit: () => undefined, shotsDir: join(dir, 'shots2'), self: { pid: 999_999, bundleIds: [] }, lingerMs: 10, holdMs: 10, settleMs: 1 })
    fake.perms = 'ax'
    const before = perms()
    await fresh.run('c2', 'claude', { action: 'tree', app: 'Notes' })
    await fresh.run('c2', 'claude', { action: 'tree', app: 'Notes' })
    expect(perms() - before).toBe(2)
  })
})

describe('the user takes over the controlled app', () => {
  const wait = { do: 'wait_for', label: 'never', timeout_ms: 10000 }
  const input = (app: string, kind: string) => fake.handle({ cmd: 'test_input', app, kind })
  const message = 'The user is using TextEdit. Read the app again before continuing.'

  it.each(['click', 'scroll', 'drag', 'key'])('yields to %s, ignores movement and other apps, and allows a fresh read in the same turn', async kind => {
    opts.access = 'full'
    const listener = vi.fn()
    const off = svc.onUserInput(listener)
    const calls = vi.spyOn(fake, 'handle')
    const run = svc.run('c1', 'claude', { action: 'act', app: 'TextEdit', actions: [wait, { do: 'type', text: 'must not run' }], shot: true })
    await vi.waitFor(() => expect(calls.mock.calls.some(([q]) => q.cmd === 'act')).toBe(true))
    await input('TextEdit', 'move')
    await input('Mail', kind)
    expect(fake.abortGen).toBe(0)
    expect(listener).not.toHaveBeenCalled()
    await input('TextEdit', kind)
    expect(fake.abortGen).toBe(1)
    expect(svc.isActive).toBe(false)
    expect(listener).toHaveBeenCalledWith({ chatId: 'c1', app: expect.objectContaining({ name: 'TextEdit', pid: 102 }), kind, time_ms: expect.any(Number) })
    expect(await run).toMatchObject({ isError: true, text: message })
    expect(fake.log).toEqual([])
    off()
    expect((await svc.run('c1', 'claude', { action: 'tree', app: 'TextEdit' })).isError).toBe(false)
    await input('TextEdit', kind)
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('leaves a pending approval in place and never runs its stale action, even after Allow', async () => {
    opts.answer = () => undefined
    const pending = svc.run('c1', 'pi', { action: 'act', app: 'Finder', actions: [{ do: 'menu', path: ['File', 'Move to Trash'] }] })
    await vi.waitFor(() => expect(approvals()).toHaveLength(1))
    const id = approvals()[0]!.requestId
    const batch = svc.run('c1', 'pi', { action: 'act', app: 'TextEdit', actions: [wait] })
    await vi.waitFor(() => expect(svc.isActive).toBe(true))
    await input('TextEdit', 'click')
    expect(await batch).toMatchObject({ text: message })
    expect(svc.owns(id)).toBe(true)
    svc.respond(id, true)
    expect(await pending).toMatchObject({ text: message })
    expect(fake.log).toEqual([])
  })

  it('cancels the cursor lead and any queued action before it reaches the helper', async () => {
    const move = vi.fn(() => 180)
    const s = new ComputerService({
      helper: new InProcessHelper(fake), enabled: () => true, unavailable: () => null,
      emit: () => undefined, shotsDir: dir, self: { pid: 1, bundleIds: [] },
      cursor: { animated: () => true, to: move, click: () => undefined, setActive: () => undefined }
    })
    const batch = s.run('c1', 'pi', { action: 'act', app: 'TextEdit', actions: [{ do: 'click', x: 1, y: 1 }, { do: 'click', x: 2, y: 2 }] })
    await vi.waitFor(() => expect(move).toHaveBeenCalled(), { interval: 2 })
    await input('TextEdit', 'key')
    expect(await batch).toMatchObject({ text: message })
    await new Promise(resolve => setTimeout(resolve, 125))
    expect(fake.log).toEqual([])
    expect(move).toHaveBeenCalledTimes(1)
  })
})

it('a second app queued in the same chat cannot steal control or run after a takeover', async () => {
  opts.access = 'full'
  const first = svc.run('c1', 'pi', { action: 'act', app: 'TextEdit', actions: [{ do: 'wait', ms: 5000 }] })
  await vi.waitFor(() => expect(svc.isActive).toBe(true))
  const queued = svc.run('c1', 'pi', { action: 'act', app: 'Notes', actions: [{ do: 'key', keys: 'cmd+n' }] })
  await new Promise(resolve => setTimeout(resolve, 25))
  await fake.handle({ cmd: 'test_input', app: 'TextEdit', kind: 'key' })
  for (const result of await Promise.all([first, queued])) {
    expect(result).toMatchObject({ isError: true, text: 'The user is using TextEdit. Read the app again before continuing.' })
  }
  expect(fake.log).toEqual([])
})

it('returns a window on the first read even when the Discord input check fails', async () => {
  const discord = fake.apps[0]!
  discord.name = 'Discord'
  const original = fake.handle.bind(fake)
  fake.handle = async (req, gen) => {
    if (req.cmd === 'control' && req.on) return { ok: false, error: 'Tinihero could not check for your input in Discord. Read the app again.' }
    if (req.cmd === 'tree') return { ok: true, result: { text: '', elements: 0 } }
    return original(req, gen)
  }
  const read = await svc.run('c1', 'claude', { action: 'tree', app: 'Discord' })
  expect(read.isError, read.text).toBe(false)
  expect(read.image).toBeDefined()
})

it.each([true, false])('retries a picture-only app once when text mode comes on (recovers %s)', async recovers => {
  opts.access = 'full'
  const handle = fake.handle.bind(fake)
  let reads = 0
  let textMode = false
  fake.handle = async (req, gen) => {
    const reply = await handle(req, gen)
    if (reply.ok && req.cmd === 'app') Object.assign(reply.result as object, { textMode })
    if (reply.ok && req.cmd === 'tree') {
      reads++
      const textAvailable = textMode && recovers
      Object.assign(reply.result as object, { textAvailable, textMode, text: textAvailable ? 'e1 button "Recovered"' : 'e2 button "Close"' })
    }
    return reply
  }
  const read = () => svc.run('c1', 'pi', { action: 'tree', app: 'Notes' })
  expect((await read()).text).toContain('Text is unavailable')
  await read()
  expect(reads).toBe(1)
  textMode = true
  for (let i = 0; i < 2; i++) expect((await read()).text).toContain(recovers ? 'Recovered' : 'Text is unavailable')
  expect(reads).toBe(recovers ? 3 : 2)
})

it.each(['app', 'tree', 'act'])('handles a refusal from %s once and skips every subsequent text request', async source => {
  opts.access = 'full'
  const handle = fake.handle.bind(fake)
  let reads = 0
  fake.handle = async (req, gen) => {
    const reply = await handle(req, gen)
    if (req.cmd === 'tree') reads++
    if (reply.ok && req.cmd === 'app') Object.assign(reply.result as object, { textMode: true })
    if (reply.ok && req.cmd === source) Object.assign(reply.result as object, { refused: true })
    return reply
  }
  if (source === 'act') await svc.run('c1', 'pi', { action: 'act', app: 'Notes', actions: [{ do: 'open_app', app: 'Notes' }] })
  for (const chat of ['c1', 'c1', 'c2']) {
    const result = await svc.run(chat, 'pi', { action: 'tree', app: 'Notes' })
    expect(result.text).toContain('Notes refuses accessibility. Use the window picture.')
    expect(result.text).not.toContain('no window')
  }
  expect(reads).toBe(source === 'tree' ? 1 : 0)
  expect(events.filter(e => e.type === 'computer-note')).toEqual([{
    type: 'computer-note', chatId: 'c1',
    message: 'Notes is refusing text reading, so Tinihero will use shortcuts or pictures.'
  }])
})

it('stays on pictures for excluded editors even with a named window', async () => {
  opts.access = 'full'
  const handle = fake.handle.bind(fake)
  let reads = 0
  fake.handle = async (req, gen) => {
    const reply = await handle(req, gen)
    if (reply.ok && req.cmd === 'app') Object.assign(reply.result as object, { pictureOnly: true })
    if (req.cmd === 'tree') reads++
    return reply
  }
  const result = await svc.run('c1', 'pi', { action: 'tree', app: 'Notes', window: 'Editor' })
  expect(result.text).toContain('Text is unavailable')
  expect(reads).toBe(0)
  expect(events.some(e => e.type === 'computer-note')).toBe(false)
})

describe('a click in a window without readable text', () => {
  const click = { action: 'act', app: 'Notes', actions: [{ do: 'click', x: 100, y: 100 }] }
  const sent: Record<string, unknown>[] = []
  beforeEach(async () => {
    sent.length = 0
    opts.access = 'full'
    const handle = fake.handle.bind(fake)
    fake.handle = async (req, gen) => {
      if (req.cmd === 'act') sent.push(...(req.actions as Record<string, unknown>[]).filter(a => a.do === 'click'))
      const reply = await handle(req, gen)
      if (reply.ok && req.cmd === 'app') Object.assign(reply.result as object, { pictureOnly: true })
      return reply
    }
    await svc.run('c1', 'claude', { action: 'shot', app: 'Notes' })
  })

  it('is told by its pixels, and a change is never called proof', async () => {
    const r = await svc.run('c1', 'claude', click)
    expect(r.isError).toBe(false)
    expect(sent).toMatchObject([{ pixels: true, seen: 1 }])
    expect(r.text).toContain('The window changed where you clicked. This is no proof that anything was sent, paid, saved or deleted')
    expect(r.text).not.toContain(ANSWER_NOW)
    expect(r.text).not.toContain(NOTHING_CHANGED)
  })

  it.each([
    [{ answer: 'nothing' }, 'Nothing in the window changed right after that click.'],
    [{ answer: 'nothing', caret: true }, 'Only a text cursor showed where you clicked'],
    [{ answer: 'elsewhere' }, 'Nothing changed where you clicked, but something changed elsewhere']
  ])('says %o in words, and does not click again', async (pixels, words) => {
    fake.pixels = pixels
    expect((await svc.run('c1', 'claude', click)).text).toContain(words)
    expect(sent).toHaveLength(1)
  })

  it('claims nothing when the spot could not be judged', async () => {
    fake.pixels = { answer: 'unsure' }
    expect((await svc.run('c1', 'claude', click)).text).not.toMatch(/where you clicked|right after that click/)
  })

  it('does not happen when the spot has changed since the picture', async () => {
    fake.moved.add(1)
    const before = fake.log.length
    const r = await svc.run('c1', 'claude', click)
    expect(r.isError).toBe(true)
    expect(r.text).toContain('so nothing was clicked. Look at it again and aim anew.')
    expect(fake.log.slice(before).some((l: { do?: string }) => l.do === 'click')).toBe(false)
  })
})

it('leaves a click in a window with text to the text check', async () => {
  opts.access = 'full'
  const calls = vi.spyOn(fake, 'handle')
  await svc.run('c1', 'claude', { action: 'shot', app: 'Notes' })
  const r = await svc.run('c1', 'claude', { action: 'act', app: 'Notes', actions: [{ do: 'click', x: 100, y: 100 }] })
  expect(JSON.stringify(calls.mock.calls.filter(([q]) => q.cmd === 'act'))).not.toContain('pixels')
  expect(r.text).not.toContain('where you clicked')
})

describe('typing over something', () => {
  const answers = { action: 'act', app: 'Notes', actions: [{ do: 'click', x: 100, y: 100 }, { do: 'type', text: 'One' }, { do: 'click', x: 100, y: 140 }, { do: 'type', text: 'Two' }] }
  beforeEach(() => {
    opts.access = 'full'
    fake.findApp('Notes').root.children![1]!.focused = true
  })

  it('names every spot before the first step, and the same batch with each call after it', async () => {
    const calls = vi.spyOn(fake, 'handle')
    await svc.run('c1', 'claude', { action: 'shot', app: 'Notes' })
    await svc.run('c1', 'claude', answers)
    const sent = calls.mock.calls.map(([q]) => q)
    const spots = sent.filter(q => q.cmd === 'spots'), acts = sent.filter(q => q.cmd === 'act' && JSON.stringify(q.actions).includes('click'))
    expect(spots).toHaveLength(1)
    expect(spots[0]!.points).toHaveLength(2)
    expect(sent.indexOf(spots[0]!)).toBeLessThan(sent.indexOf(acts[0]!))
    expect(acts.map(q => q.batch)).toEqual([1, 1])
    // The picture the spots were read from goes along.
    expect((acts[0]!.actions as object[])[0]).toMatchObject({ do: 'click', seen: 1 })
  })

  it.each([
    [{ error: 'TEXT_SELECTED', there: 'When is it finished?' }, 'Nothing was typed: “When is it finished?” is selected there and would be gone.'],
    [{ error: 'TEXT_ON_LINE', there: 'Who pays?' }, 'that place is not empty, it holds “Who pays?”'],
    [{ error: 'TEXT_DRAWN' }, 'this app does not say what'],
    [{ error: 'PLACE_MOVED' }, 'could not be found again, so nothing was clicked or typed there'],
    [{ error: 'NOT_THERE', there: 'Who pays?' }, 'The place holds “Who pays?”']
  ])('stops the batch, says what is there and shows the window: %o', async (why, words) => {
    await svc.run('c1', 'claude', { action: 'shot', app: 'Notes' })
    fake.typing = why
    const from = fake.log.length
    const r = await svc.run('c1', 'claude', answers)
    expect(r.isError).toBe(true)
    expect(r.text).toContain('Step 2 ')
    expect(r.text).toContain(words)
    expect(r.text).toContain('The window now:')
    expect(r.text).not.toContain(ANSWER_NOW)
    expect(fake.log.slice(from).filter((l: { do?: string }) => l.do === 'type')).toHaveLength(0)
  })

  it('passes on what a step replaces or follows, and nothing else', () => {
    expect(parseInput({ action: 'act', actions: [{ do: 'type', text: 'b', replaces: 'a', after: 'c', batch: 4, seen: 2 }] })?.actions).toEqual([{ do: 'type', text: 'b', replaces: 'a', after: 'c' }])
  })

  it('says it when the app made another word of it', async () => {
    const handle = fake.handle.bind(fake)
    fake.handle = async (req, gen) => {
      const reply = await handle(req, gen)
      if (reply.ok && req.cmd === 'act') Object.assign(reply.result as object, { typed: [{ index: 0, reads: 'The helmet' }] })
      return reply
    }
    const r = await svc.run('c1', 'claude', { action: 'act', app: 'Notes', actions: [{ do: 'type', text: 'The helm' }] })
    expect(r.text).toContain('The app changed what was typed, it now reads “The helmet”.')
    expect(r.text).not.toContain(ANSWER_NOW)
  })
})

it('strips private login authority from every model action shape', () => {
  const fields = { secure: true, expect: { host: 'example.test' }, text: 'sample' }
  const action = { do: 'type', ...fields }
  for (const raw of [
    { action: 'type', ...fields }, { action: 'act', ...action },
    { action: 'act', actions: [action] }, { action: 'act', actions: JSON.stringify([action]) }
  ]) expect(parseInput(raw)?.actions).toEqual([{ do: 'type', text: 'sample' }])
})

it('warms with one silent preflight, shares it with focus, and times readiness even with a denial', async () => {
  const calls = vi.spyOn(fake, 'handle')
  const timing = vi.spyOn(svc, 'logPhase')
  fake.perms = 'ax'
  await Promise.all([svc.warmHelper(Date.now()), svc.status()])
  expect(calls.mock.calls.map(([r]) => r.cmd)).toEqual(['perms'])
  expect(events).toHaveLength(0)
  expect(timing).toHaveBeenCalledWith(expect.stringMatching(/ direct none helper_ready_ms \d+ \d+$/))
  fake.perms = 'all'
  expect((await svc.status()).screenRecording).toBe(true)
  fake.perms = 'ax'
  expect((await svc.status()).screenRecording).toBe(false)
  expect((await svc.run('c', 'claude', { action: 'shot' })).isError).toBe(true)
  expect(events.filter(e => e.type === 'computer-setup')).toEqual([{ type: 'computer-setup', chatId: 'c', missing: ['screen'] }])
})

it('a replaced or already dismissed offer can never strand a typed request', async () => {
  fake.perms = 'none'
  const tree = { action: 'tree', app: 'Notes' }
  await svc.run('a', 'claude', tree)
  const waiting = svc.waitForSetup('a')
  await svc.run('b', 'claude', tree)
  expect(await waiting).toBe(false)
  svc.finishSetup(false)
  expect(await svc.waitForSetup('b')).toBe(false)
  expect(await svc.waitForSetup('a')).toBe(false)
})
