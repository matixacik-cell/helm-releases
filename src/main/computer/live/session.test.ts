import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComputerAction } from '@shared/computer'
import type { EngineEvent } from '@shared/engine'
import { FakeComputer } from '../../../../scripts/lib/fake-computer.mjs'
import { InProcessHelper } from '../helper'
import { ComputerService, MSG_OFF, MSG_PLAN, MSG_SELF, MSG_STOPPED } from '../service'
import { REFUSE_CARD, REFUSE_SECURE } from '../safety'
import { LiveSession, USER_INPUT, type LiveEvent } from './session'
import { ChatCompletions, type ReflexBrain } from './provider'
import { SpeechTargets } from './spoken-target'

let fake: FakeComputer
let service: ComputerService
let helper: InProcessHelper
let events: EngineEvent[]
let feed: LiveEvent[]
let prompts: string[]
let model: ReflexBrain | undefined
let dir: string
let access: 'full' | 'ask'
let enabled: boolean
let plan: boolean
const id = 'chat'
const job = (app?: string, goal = 'the job') => service.runVoice(id, goal, app, {
  access, final: true, target: { app }, targets: new SpeechTargets({ names: fake.apps.map(a => a.name) }),
  history: '', event() {}, card() {}, answered() {}
})
const commands = () => fake.log.filter((e) => e.cmd === 'act')
const approvals = () => events.filter((e) => e.type === 'approval-request')
const card = async (index: number) => {
  await vi.waitFor(() => expect(approvals()[index]).toBeDefined(), { interval: 5 })
  return approvals()[index]!
}
const appOf = (name: string) => fake.apps.find((a) => a.name === name)!
const element = (app: string, label: string) => {
  const children = appOf(app).root.children!
  return children.flatMap((e) => [e, ...e.children ?? []]).find((e) => e.label === label)!.id
}
const script = (...responses: string[]) => {
  model = { async *stream(prompt) {
    prompts.push(prompt)
    yield responses.shift() ?? 'fail no more steps'
  } }
}

beforeEach(() => {
  fake = new FakeComputer({ closed: ['Notes'] })
  dir = mkdtempSync(join(tmpdir(), 'helm-live-'))
  events = []
  feed = []
  prompts = []
  access = 'full'
  enabled = true
  plan = false
  model = undefined
  helper = new InProcessHelper(fake)
  service = new ComputerService({
    helper, enabled: () => enabled, unavailable: () => null,
    accessOf: () => access, planning: () => plan, reflex: () => model,
    shotsDir: dir, holdMs: 1, lingerMs: 1, self: { pid: 99999, bundleIds: ['com.helm'] },
    emit: (e) => events.push(e), liveEvent: (_, e) => feed.push(e)
  })
})
afterEach(() => {
  service.onTurnEnd(id)
  rmSync(dir, { recursive: true, force: true })
})

describe('one Live job through the computer service', () => {
  it('resolves a typed search before the first read can mistake its subject for a drawing', async () => {
    const app = 'Google Chrome'
    const goal = 'Search Vimeo for an ink sketch tutorial in Chrome'
    let drawingOnRead: boolean | undefined
    let query = ''
    const host = {
      read: async () => {
        drawingOnRead = session.drawing
        return { app, front: app, tree: `Vimeo\ne1 textfield "Search" = "${query}" focused`, focused: 'e1', picture: drawingOnRead }
      },
      act: vi.fn(async (action: ComputerAction) => {
        if (action.do === 'type') query = action.text ?? ''
        return { title: '', text: '', isError: false }
      }), event: vi.fn()
    }
    const stream = vi.fn(async function* (_prompt: string) { yield 't@e1 ink sketch tutorial\nk return\ndone Submitted the search.' })
    const session = new LiveSession('Make that an ink sketch tutorial.', { stream }, host)
    session.startWritten({ targets: new SpeechTargets({ names: [app] }),
      target: { app, open: 'o ' + app, meant: Promise.resolve(goal) }, history: '', canDelegate: true })
    expect(await session.run()).toMatchObject({ isError: false })
    expect(host.act.mock.calls[0]?.[0]).toEqual({ do: 'open_app', app })
    expect(drawingOnRead).toBe(false)
    expect(stream.mock.calls[0]?.[0]).toContain(goal)
    expect(query).toBe('ink sketch tutorial')
  })

  it('reveals Maps directions controls and verifies the destination before typing', async () => {
    let panel = false
    const actions: ComputerAction[] = []
    const host = {
      read: async () => ({ app: 'Maps', front: 'Maps', picture: !panel, tree: panel ? 'Maps\ne19 textfield "Destination"' : 'Maps' }),
      act: async (action: ComputerAction) => {
        actions.push(action)
        if (action.do === 'key' && action.keys === 'cmd+r') panel = true
        return { title: 'Done', text: 'Updated Maps', isError: false }
      },
      event: vi.fn(),
    }
    const brain = { async *stream(prompt: string, _signal: AbortSignal, tree?: string) {
      if (tree?.includes('e19 textfield "Destination"')) yield 't@e19 East Pier\ndone Entered the destination.'
      else if (prompt.includes('k cmd+r toggles Directions')) yield 'k cmd+r\nt Do not enter this before the new view'
      else yield 'fail IMAGE'
    } }
    const session = new LiveSession('Get directions to East Pier', brain, host)
    session.startWritten({ targets: new SpeechTargets({ names: ['Maps'] }),
      target: { app: 'Maps', open: 'o Maps' }, history: '', canDelegate: true })
    expect(await session.run()).toMatchObject({ isError: false })
    expect(actions).toEqual([
      { do: 'open_app', app: 'Maps' }, { do: 'key', keys: 'cmd+r' }, { do: 'type', id: 'e19', text: 'East Pier' },
    ])
  })

  it.each([
    ['Jump to the conclusion', 'k cmd+end', 'conclusion'],
    ['Take me to Night Shift', 'findToChange Night Shift', 'Night Shift']
  ])('finds the location without pressing a control for %s', async (goal, step, target) => {
    const find = vi.fn(async () => ({ app: 'Pages', window: 'Draft', rows: 1, cut: false,
      found: { id: 'e1', kind: 'heading', label: target, shown: true } }))
    const host = { find, read: async () => ({ app: 'Pages', front: 'Pages', tree: `Draft\ne1 heading "${target}"` }),
      act: vi.fn(async () => ({ title: '', text: '', isError: false })), event: vi.fn() }
    const brain = { pick: async () => '1', async *stream() { yield step + '\ndone Found.' } }
    const session = new LiveSession(goal, brain, host)
    session.startWritten({ targets: new SpeechTargets({ names: ['Pages'] }), target: { app: 'Pages' }, history: '', canDelegate: true })

    expect(await session.run()).toMatchObject({ isError: false })
    expect(find).toHaveBeenCalledWith('Pages', target, expect.any(Function), undefined)
    expect(host.act).not.toHaveBeenCalled()
  })

  it.each(['0', '1'])('finishes the request after finding a switch in state %s', async initial => {
    const control = { id: 'e793', role: 'AXCheckBox', label: 'Keep drafts visible', value: initial, press: 'toggle' }
    appOf('TextEdit').root.children!.push(control)
    const handle = fake.handle.bind(fake)
    fake.handle = async (req, gen) => {
      if (req.cmd === 'outline') return { ok: true, result: { stamp: 1, window: 'Settings', cut: false, elements: 1, rows: [['switch', control.label, -1, 0]] } }
      if (req.cmd === 'reveal') return { ok: true, result: { shown: true, how: 'action', id: control.id } }
      const reply = await handle(req, gen)
      if (req.cmd === 'perms' && reply.ok) Object.assign((reply.result as { capabilities: object }).capabilities, { find: true })
      return reply
    }
    const changed = initial === '0'
    const summary = changed ? 'Enabled Keep drafts visible.' : 'Keep drafts visible is already on.'
    const find = changed ? 'find' : 'findToChange'
    script(`${find} ${control.label}\ndone Found the setting.`, (changed ? `c ${control.id}\n` : '') + 'done ' + summary)
    model!.pick = async () => '1'

    const result = await job('TextEdit', 'Find the setting that keeps drafts visible and turn it on.')

    expect(result.isError).toBe(false)
    expect(result.text).toContain(summary)
    expect(prompts[1]).toContain('Finding it made no change.')
    expect(control.value).toBe('1')
    expect(commands().filter(command => command.do === 'click')).toHaveLength(changed ? 1 : 0)
  })

  it('hands a capacity refusal back with a fresh read, no retry and no unfinished line', async () => {
    const request = vi.fn(async () => {
      const chunks = [
        { choices: [{ delta: { content: 't first\nt unfinished' } }] },
        { error: { message: 'at capacity' } }
      ]
      return new Response(chunks.map((c) => 'data: ' + JSON.stringify(c) + '\n\n').join(''))
    })
    model = new ChatCompletions({ model: 'test', baseUrl: 'https://test.invalid', key: 'dummy' }, id, request)
    const calls = vi.spyOn(fake, 'handle')
    const result = await job('TextEdit')
    expect(result.isError).toBe(true)
    expect(request).toHaveBeenCalledOnce()
    expect(commands().map((c) => c.text)).toEqual(['first'])
    expect(calls.mock.calls.filter(([q]) => q.cmd === 'tree')).toHaveLength(4)
    expect(result.text).toMatch(/unavailable.*What changed:.*first/s)
    expect(result.text).not.toContain('at capacity')
  })

  it('returns fresh app text after a failed job and discards buffered lines', async () => {
    script('t draft\nfail cannot finish\nt discarded')
    const result = await job('TextEdit')
    expect(result.text.split('\n')[0]).toBe('cannot finish')
    expect(result.text).toMatch(/cannot finish.*What changed:.*draft/s)
    expect(commands().map((c) => c.text)).toEqual(['draft'])
  })

  it('executes a split line before the next token, accepts a growing goal and discards buffered steps', async () => {
    model = { async *stream(prompt, signal) {
      prompts.push(prompt)
      if (prompts.length > 1) {
        yield 't more\ndone Added more'
        return
      }
      yield 't fir'
      expect(commands()).toHaveLength(0)
      yield 'st\n'
      expect(commands()[0]?.text).toBe('first')
      service.liveSession(id)!.appendGoal('and more')
      expect(signal.aborted).toBe(true)
      yield 't discarded\ndone stale'
    } }
    const result = await job('TextEdit')
    expect(result.image).toBeUndefined()
    expect(prompts[1]).toContain('the job and more')
    expect(prompts[1]).toContain('first')
    expect(commands().map((c) => c.text)).toEqual(['first', 'more'])
    expect(feed.map((e) => e.type)).toEqual(['step-started', 'step-finished', 'step-started', 'step-finished', 'text', 'done'])
    expect(events.filter((e) => e.type === 'tool-start').map((e) => e.title)).toEqual(['Typed in TextEdit', 'Typed in TextEdit'])
    expect(events.filter((e) => e.type === 'tool-end')).toHaveLength(2)
    expect(result.text).toContain('What changed:')
  })

  it('waits for Send and never executes the tail on Deny', async () => {
    access = 'ask'
    script('t draft\nc ' + element('Mail', 'Send') + '\nt later\ndone Sent')
    const result = job('Mail')
    const send = await card(0)
    expect(send.title).toContain('Send')
    expect(feed.at(-1)).toMatchObject({ type: 'paused', reason: 'approval' })
    expect(commands().map((x) => x.do)).toEqual(['type'])
    service.respond(send.requestId, false)
    expect((await result).isError).toBe(true)
    expect(fake.log.some((x) => x.sent || x.text === 'later')).toBe(false)
  })

  it.each([
    ['Mail', 'Send', ''],
    ['Mail', 'Reply', 'm Message>Reply'],
    ['Finder', 'Empty Trash…', 'm Finder>Empty Trash…'],
    ['Safari', 'Buy', ''],
    ['Safari', 'Publish', '']
  ])('Ask for approval waits before %s %s and Deny discards the entire response', async (app, label, menu) => {
    access = 'ask'
    if (app === 'Safari') {
      const buttons = appOf(app).root.children![0]!.children!
      buttons.find((e) => e.label === 'Sign in')!.label = label
    }
    script((menu || 'c ' + element(app, label)) + '\nt discarded\ndone stale')
    const result = job(app)
    const pending = await card(0)
    expect(pending.title).toContain(label)
    expect(commands()).toEqual([])
    service.respond(pending.requestId, false)
    expect((await result).isError).toBe(true)
    expect(commands()).toEqual([])
    expect(prompts).toHaveLength(1)
  })

  it('Bypass permissions runs a precise act at once', async () => {
    const result = await service.run(id, 'claude', { action: 'act', app: 'Mail', actions: [{ do: 'menu', path: ['Message', 'Reply'] }] })
    expect(result.isError).toBe(false)
    expect(approvals()).toEqual([])
  })

  it.each(['ask', 'full'] as const)('deletes on %s: only Ask for approval waits for a card', async mode => {
    access = mode
    script('m File>Move to Trash\nw 1\ndone Moved')
    const result = job('Finder')
    if (mode === 'ask') {
      const ask = await card(0)
      expect(ask.title).toContain('Move to Trash')
      expect(commands()).toEqual([])
      service.respond(ask.requestId, true)
    }
    expect((await result).isError).toBe(false)
    expect(approvals()).toHaveLength(mode === 'ask' ? 1 : 0)
    expect(commands().map((x) => x.do)).toEqual(['menu', 'wait'])
  })

  it('does not use a pending approval after the target changes', async () => {
    access = 'ask'
    const result = service.run(id, 'claude', { action: 'act', app: 'Finder', actions: [{ do: 'menu', path: ['File', 'Move to Trash'] }] })
    const ask = await card(0)
    appOf('Finder').window = 'Another window'
    service.respond(ask.requestId, true)
    expect((await result).text).toContain('target changed')
    expect(commands()).toEqual([])
  })

  it('lets another chat use the computer while a Live approval is open', async () => {
    access = 'ask'
    script('m File>Move to Trash\nw 1\ndone Moved')
    const result = job('Finder')
    const pending = await card(0)
    try {
      expect(await service.run('other', 'claude', { action: 'tree', app: 'TextEdit' })).toMatchObject({ isError: false })
      expect(commands()).toEqual([])
      service.respond(pending.requestId, true)
      expect((await result).isError).toBe(false)
      expect(commands().map(command => command.do)).toEqual(['menu', 'wait'])
    } finally { service.respond(pending.requestId, false) }
  })

  it('refuses an id from a different app and cannot claim success after a failed step', async () => {
    script('t draft\nc ' + element('Mail', 'Send') + '\nt later', 'done sent')
    expect((await job('TextEdit')).isError).toBe(true)
    expect(commands().map((c) => c.text)).toEqual(['draft'])
  })

  it('uses advertised settle and watch support, replans on a watched sheet and closes the watch', async () => {
    const calls = vi.spyOn(helper, 'call')
    model = { async *stream(s) {
      prompts.push(s)
      if (prompts.length > 1) { yield 'ask Continue?'; return }
      yield 't hello\n'
      fake.onEvent({ event: 'changes', app: appOf('TextEdit'), changes: 'New (1):\n  e300 sheet "Save"', time_ms: Date.now() })
      yield 't discarded\n'
    } }
    await job('TextEdit')
    expect(prompts[1]).toContain('e300 sheet "Save"')
    expect(commands().map((c) => c.text)).toEqual(['hello'])
    expect(calls.mock.calls.find(([k]) => k === 'act')?.[1]).toMatchObject({ gap_ms: 0, settle_ms: 150 })
    expect(calls.mock.calls.filter(([k]) => k === 'watch')).toEqual([
      ['watch', { app: String(appOf('TextEdit').pid), on: true }], ['watch', { on: false }]
    ])
  })

  it('does not replan when v5 reports the same sheet after the updated tree or reports its removal', async () => {
    const updates: string[] = []
    helper.onEvent((e) => {
      if (e.event === 'changes') updates.push(String(e.changes))
    })
    model = { async *stream(s) {
      prompts.push(s)
      if (prompts.length === 1) { yield 't hello\nk cmd+s\nt discarded'; return }
      if (prompts.length !== 2) { yield 'fail unexpected extra request'; return }
      await vi.waitFor(() => expect(updates.join('\n')).toMatch(/New .*sheet/s), { interval: 5 })
      yield 't filename\nk return\n'
      await vi.waitFor(() => expect(updates.join('\n')).toMatch(/Gone .*sheet/s), { interval: 5 })
      yield 'done Saved'
    } }
    const result = await job('TextEdit')
    expect(prompts).toHaveLength(2)
    expect(result.isError).toBe(false)
    expect(commands().map((c) => c.do)).toEqual(['type', 'key', 'type', 'key'])
  })

  it('drops the action and queued lines when the user takes over during approval', async () => {
    access = 'ask'
    let response!: AbortSignal
    model = { async *stream(_, signal) {
      response = signal
      yield 'm File>Move to Trash\nt discarded\ndone stale'
    } }
    const result = job('Finder')
    const pending = await card(0)
    await fake.handle({ cmd: 'test_input', app: 'Mail', kind: 'click' })
    expect(response.aborted).toBe(false)
    await fake.handle({ cmd: 'test_input', app: 'Finder', kind: 'key' })
    expect(response.aborted).toBe(true)
    expect((await result).text).toContain(USER_INPUT)
    expect(service.isActive).toBe(false)
    expect(service.respond(pending.requestId, true)).toBe(false)
    expect(commands()).toEqual([])
  })

  it('gives keys and scrolls the full late-effect window and only marks clicks for another look', async () => {
    const calls = vi.spyOn(fake, 'handle')
    script('k left\ns 3\ndone Scrolled')
    await job('TextEdit')
    script('c ' + element('Mail', 'Subject') + '\ndone Focused')
    await job('Mail')
    const acts = calls.mock.calls.map(([q]) => q).filter((q) => q.cmd === 'act')
    expect(acts.slice(0, 2).map((q) => [q.settle_ms, q.recheck_click])).toEqual([[150, undefined], [150, undefined]])
    expect(acts[2]?.recheck_click).toBe(true)
  })

  it('refuses passwords and payment cards, including every later line', async () => {
    script('t@' + element('Safari', 'Password') + ' secret\nt more\ndone Typed')
    expect((await job('Safari')).text).toContain(REFUSE_SECURE)
    script('t 4111 1111 1111 1111\nt more\ndone Typed')
    expect((await job('TextEdit')).text).toContain(REFUSE_CARD)
    expect(commands()).toEqual([])
  })

  it('respects disabled, planning, self, and System Settings guards', async () => {
    expect((await job()).text).toBe('The fast model is unavailable.')
    const battery = { id: 'e9010', role: 'AXButton', label: 'Battery' }
    const password = { id: 'e9011', role: 'AXButton', label: 'Change Password' }
    appOf('System Settings').root.children!.push(battery, password)
    script(`c ${battery.id}\nc ${password.id}\ndone Changed`)
    enabled = false
    expect((await job()).text).toContain(MSG_OFF)
    enabled = true
    plan = true
    expect((await job()).text).toContain(MSG_PLAN)
    plan = false
    appOf('TextEdit').bundleId = 'com.helm'
    expect((await job('TextEdit')).text).toContain(MSG_SELF)
    access = 'ask'
    const result = job('System Settings')
    const change = await card(0)
    expect(change.title).toContain(password.label)
    service.respond(change.requestId, false)
    expect((await result).isError).toBe(true)
    expect(commands()).toMatchObject([{ do: 'click', id: battery.id }])
  })

  it('Esc interrupts a stream waiting for the next chunk and locks the turn', async () => {
    let release!: () => void
    let aborted = false
    model = { async *stream(_, signal) {
      signal.addEventListener('abort', () => { aborted = true })
      yield 't before\n'
      await new Promise<void>((resolve) => { release = resolve })
      yield 't after\ndone stale'
    } }
    const result = job('TextEdit')
    await vi.waitFor(() => expect(release).toBeDefined(), { interval: 5 })
    const start = performance.now()
    expect(service.escPressed()).toBe(true)
    expect((await result).text).toContain(MSG_STOPPED)
    expect(performance.now() - start).toBeLessThan(205)
    expect(aborted).toBe(true)
    release()
    expect((await job('TextEdit')).text).toContain(MSG_STOPPED)
    expect(commands().map((x) => x.text)).toEqual(['before'])
    expect(service.isActive).toBe(false)
  })

  it.each(['user_input', 'stop', 'esc'])('aborts in-flight work on %s and drops complete buffered lines', async (why) => {
    script('w 8000\nt discarded\ndone stale')
    const result = job('TextEdit')
    await vi.waitFor(() => expect(service.liveSession(id)?.timing.actions[0]?.dispatch).toBeTruthy(), { interval: 5 })
    const start = performance.now()
    if (why === 'user_input') await fake.handle({ cmd: 'test_input', app: 'TextEdit', kind: 'click' })
    else if (why === 'esc') service.escPressed()
    else service.onCancel(id)
    expect((await result).text).toContain(why === 'user_input' ? USER_INPUT : MSG_STOPPED)
    expect(performance.now() - start).toBeLessThan(205)
    if (why === 'user_input') expect(feed).toContainEqual({ type: 'paused', reason: 'user_input', text: USER_INPUT })
    expect(fake.abortGen).toBeGreaterThan(0)
    expect(commands()).toHaveLength(0)
  })

  it('on a dialog, discards pending lines and sends both the sheet and the changes', async () => {
    script('t hello\nk cmd+s\nt discarded\ndone stale', 't filename\nk return\ndone Saved')
    const r = await job('TextEdit')
    expect(r.isError).toBe(false)
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toMatch(/New .*sheet.*Current app.*sheet/s)
    expect(fake.log.find((e) => e.saved)?.saved).toBe('filename.rtf')
  })

  it('discards the rest when focus changes while the model writes', async () => {
    model = { async *stream(s) {
      prompts.push(s)
      if (prompts.length === 1) {
        yield 't here\n'
        fake.front = appOf('Mail')
        yield 't discarded\n'
      } else yield 'ask Continue?'
    } }
    const r = await job('TextEdit')
    expect(commands().map((e) => e.text)).toEqual(['here'])
    expect(prompts[1]).toContain('changed')
    expect(feed).toContainEqual({ type: 'paused', reason: 'question', text: 'Continue?' })
    expect(r.text).toContain('Ask the user')
  })

  it.each(['c e99999', 'm File>Missing'])('replans on %s and stops before a repeat on unchanged state', async (step) => {
    script(step + '\nt discarded', step + '\nt later')
    expect((await job('TextEdit')).text).toContain('same step')
    expect(prompts[1]).toContain('failed')
    expect(commands()).toEqual([])
  })

  it('opens a closed readable app and ends on the text change', async () => {
    script('o Notes\nc ' + element('Notes', 'New Note') + '\nt hello\ndone Added')
    expect((await job('Notes')).isError).toBe(false)
    expect(fake.log.at(-1)).toMatchObject({ cmd: 'act', app: 'Notes', text: 'hello' })
  })

  it('bounds time even on a silent connection and caps steps in the middle of a chunk', async () => {
    const host = { read: async () => ({ app: 'Notes', front: 'Notes', tree: '' }), act: vi.fn(async () => ({ isError: false, text: '', title: 'Typed' })), event: vi.fn() }
    const silent = { async *stream() { await new Promise(() => {}); yield '' } }
    const timeout = new LiveSession('job', silent, host, { calls: 1, steps: 2, ms: 20 })
    expect((await timeout.run()).text).toContain('time limit')
    const many = { async *stream() { yield 't a\nt b\nt c' } }
    expect((await new LiveSession('job', many, host, { calls: 1, steps: 2, ms: 500 }).run()).text).toContain('step limit')
    expect(host.act).toHaveBeenCalledTimes(2)
  })
})
