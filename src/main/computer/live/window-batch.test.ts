import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ComputerAction } from '@shared/computer'
import type { EngineEvent } from '@shared/engine'
import { FakeComputer } from '../../../../scripts/lib/fake-computer.mjs'
import { InProcessHelper } from '../helper'
import { ComputerService, type VoiceJob } from '../service'
import { Conversation } from './conversation'
import { Jobs } from './jobs'
import { byUse } from './terminal'
import { SpeechTargets, type VoiceApps } from './spoken-target'
import { LiveTrace } from './timing'
import { Desktop, parseTool, reversible } from './tools'
import { consequential, describeWindows, type BatchTool } from './window-batch'
import { namesNewShellWindow } from './window-authority'
import { adjust, setUp, type BatchContext } from './window-fill'
import type { WindowChange, WindowInfo, WindowRef } from './window-tools'

const apps = { names: ['Ghostty', 'Terminal', 'Finder', 'Firefox', 'TextEdit'], browser: 'Firefox', terminals: ['Ghostty', 'Terminal'] }
const parse = (op: string, data: object) => parseTool(op + ' ' + JSON.stringify(data), apps) as BatchTool | undefined

// Windows with a frame and what was typed into each.
function mac(options: { running?: string[]; refuse?: number[]; allow?: boolean } = {}) {
  const running = options.running ?? ['Finder', 'Ghostty']
  const windows: (WindowInfo & { app: string; typed: string })[] = []
  let created = 0
  const add = (app: string) => windows.unshift({ app, typed: '', id: 'w' + (windows.length + ++created * 10), title: 'New',
    frame: [40, 60, 600, 400], minimized: false, fullscreen: false, order: 0 })
  if (running.includes('Ghostty')) add('Ghostty')
  const own = windows[0]
  const of = (app: string) => windows.filter(w => w.app === app).map((w, order) => ({ ...w, order }))
  const confirm = vi.fn(async (_question: string, _detail: string) => options.allow ?? true)
  let tries = 0
  const stop = new AbortController()
  const context: BatchContext = {
    last: [], signal: stop.signal, fresh: app => !running.includes(app),
    open: async app => { add(app) },
    read: async app => ({ app, front: app, tree: 'e1 textarea "Body" = "" focused' }),
    progress: () => () => {},
    act: async (app, action: ComputerAction) => {
      const win = windows.find(w => w.app === app)!
      if (action.do === 'click') windows.splice(windows.findIndex(w => w.id === action.id), 1)
      if (action.do === 'type') win.typed += action.text
      if (action.do === 'key' && action.keys === 'return' && app === 'Finder') win.title = win.typed.split('/').at(-1)!
    },
    host: {
      confirm, screens: async () => [[0, 30, 1600, 900]], drag: vi.fn(), closeButton: async (_app, id) => id,
      apps: async () => ({ running, front: windows[0]?.app ?? '' }),
      windows: async (app, changes: WindowChange[] = []) => {
        for (const change of changes) {
          if (change.op === 'new') {
            if (options.refuse?.includes(tries++)) throw Error('I couldn’t confirm one new window in ' + app + '.')
            add(app)
            continue
          }
          const i = windows.findIndex(w => 'id' in change && w.id === change.id)
          if (change.op === 'set') windows[i]!.frame = change.frame
          if (change.op === 'raise' && i >= 0) windows.unshift(...windows.splice(i, 1))
        }
        return of(app)
      }
    }
  }
  return { windows, context, confirm, own, stop }
}
const held = (m: ReturnType<typeof mac>) => m.context.last.map(ref => m.windows.find(w => w.id === ref.id)!.typed)

it('chooses a visible keyboard option in every terminal instead of typing its words', async () => {
  const m = mac()
  await setUp(parse('windows', { apps: ['terminal'], count: 4 }) as never, m.context)
  const selected = new Set<string>()
  const verified = new Set<string>()
  const completed = new Set<string>()
  m.context.read = async app => {
    const id = m.windows[0]!.id
    if (selected.has(id)) verified.add(id)
    return { app, front: app, tree: completed.has(id) ? 'p1 text "Ready at the command prompt" at 100,40' : [
      'p1 text "Select a workspace option" at 100,40',
      'p2 text "' + (selected.has(id) ? '' : '> ') + 'No, exit" at 100,60',
      'p3 text "' + (selected.has(id) ? '> ' : '') + 'Yes, use this folder" at 100,80',
      'p4 text "Enter to confirm" at 100,110'
    ].join('\n') }
  }
  m.context.act = async (_app, action) => {
    expect(action.do).toBe('key')
    const id = m.windows[0]!.id
    if (action.keys === 'down') selected.add(id)
    if (action.keys === 'return') {
      expect(verified.has(id)).toBe(true)
      completed.add(id)
    }
  }
  const action = parse('nth', { n: [], all: true, action: 'choose Yes, use this folder' })
  expect(action).toBeDefined()
  expect(m.context.last).toHaveLength(4)
  m.context.voice = { words: 'Yes, use this folder in every one', batch: { commands: new Map() } }
  await adjust(action as never, m.context)
  expect(completed).toEqual(new Set(m.context.last.map(w => w.id)))
  expect(m.confirm).not.toHaveBeenCalled()
  m.context.voice = { words: 'Put them all in a grid', batch: { commands: new Map() } }
  const layout = parse('nth', { all: true, action: 'grid' })
  await expect(adjust(layout as never, m.context)).resolves.toMatchObject({ uneventful: true })
  expect(m.windows).toHaveLength(5)
  m.context.voice = { words: 'Yes, use this folder in all four', batch: { commands: new Map() } }
  m.context.act = vi.fn()
  await expect(adjust(action as never, m.context)).resolves.toMatchObject({ say: expect.stringContaining('already confirmed') })
  expect(m.context.act).not.toHaveBeenCalled()
})

it('rechecks placement if a terminal reports its old frame immediately after a move', async () => {
  const m = mac()
  const windows = m.context.host.windows
  let delayed = false
  m.context.host.windows = async (app, changes) => {
    if (!delayed && changes?.some(change => change.op === 'set')) {
      delayed = true
      const before = await windows(app)
      await windows(app, changes)
      return before
    }
    return windows(app, changes)
  }
  const result = await setUp(parse('windows', { apps: ['terminal'], count: 4 }) as never, m.context)
  expect(result.uneventful).toBe(true)
  expect(describeWindows(m.context.last).map(w => w.place)).toEqual(['top left', 'top right', 'bottom left', 'bottom right'])
})

it('accepts one entry per window and never a second operation', () => {
  expect(parse('windows', { apps: ['terminal'], count: 3, each: ['run ls', '', 'confirm make clean'] })).toMatchObject({
    layout: 'grid', windows: [{ app: 'Ghostty', job: { value: 'ls' } }, { app: 'Ghostty' }, { job: { value: 'make clean', confirm: true } }] })
  expect(parse('windows', { apps: ['terminal'], each: ['run ls\nrm x'] })).toMatchObject({
    windows: [{ job: { do: 'run', value: 'ls\nrm x', confirm: true } }] })
  for (const each of [['run ls\rrm x'], ['visit file:///etc/hosts'], ['visit https://me:secret@site.example']])
    expect(parse('windows', { apps: ['Firefox'], count: 2, each })).toBeUndefined()
  // Anything that is not a web address is only ever searched for.
  expect(parse('windows', { apps: ['Firefox'], count: 2, each: ['visit javascript:alert(1)'] })).toMatchObject({
    windows: [{ job: { value: 'https://www.google.com/search?q=javascript%3Aalert(1)' } }, {}] })
  for (const bad of [{ apps: ['Unknown'], count: 2 }, { apps: ['Ghostty'], count: 17 }, { apps: ['Ghostty', 'Finder'], count: 3 }, { apps: [] }])
    expect(parse('windows', bad)).toBeUndefined()
  expect(parse('nth', { n: [1, 1], action: 'close' })).toBeUndefined()
  expect(parse('nth', { n: [1], action: 'swap' })).toBeUndefined()
  expect(parse('nth', { n: ['1', '3'], action: 'swap' })).toMatchObject({ numbers: [1, 3], op: 'swap' })
  expect(parse('nth', { n: ['one'], action: 'close' })).toBeUndefined()
  expect(parse('nth', { n: [2], action: 'visit localhost:3000' })).toMatchObject({ job: { value: 'http://localhost:3000/' } })
  expect(reversible(parse('windows', { apps: ['Ghostty'], count: 2 })!)).toBe(false)
})

it('sends a command to a terminal and an address to a browser, whatever the app field says', () => {
  expect(parse('windows', { apps: ['Firefox'], each: ['run ls', 'visit example.com', 'folder Downloads'] })).toMatchObject({
    windows: [{ app: 'Ghostty' }, { app: 'Firefox', job: { value: 'https://example.com/' } }, { app: 'Finder', job: { value: '~/Downloads' } }] })
})

it('reads an entry without a verb by its kind of window, and still checks the command', () => {
  expect(parse('windows', { apps: ['terminal', 'Firefox', 'Finder', 'TextEdit', 'terminal'],
    each: ['npm run dev', 'example.com', '~/Music', 'Buy milk', 'rm -rf dist'] })).toMatchObject({ windows: [
    { job: { do: 'run', value: 'npm run dev' } }, { job: { do: 'visit' } }, { job: { do: 'folder' } },
    { job: { do: 'text', value: 'Buy milk' } }, { job: { do: 'run', confirm: true } }] })
  // A follow-up has to say what it does.
  expect(parse('nth', { n: [1], action: 'npm run dev' })).toBeUndefined()
})

it('means the terminal the user uses by a plain terminal, and still reaches Apple’s by its fuller name', () => {
  expect(byUse([{ name: 'Terminal', running: false, days: 4, last: 9 }, { name: 'Ghostty', running: true, days: 2, last: 1 }])[0]).toBe('Ghostty')
  expect(byUse([{ name: 'Terminal', running: false, days: 4, last: 9 }, { name: 'Ghostty', running: false, days: 12, last: 8 }])[0]).toBe('Ghostty')
  expect(parseTool('open Terminal', apps)).toEqual({ kind: 'open', app: 'Ghostty' })
  expect(parseTool('open Apple Terminal', apps)).toEqual({ kind: 'open', app: 'Terminal' })
  expect(new SpeechTargets(apps).resolve('open a terminal').app).toBe('Ghostty')
  expect(new SpeechTargets({ names: ['Terminal'] }).match('terminal')).toBe('Terminal')
})

it('distinguishes a new terminal from the terminal already on screen', () => {
  expect(namesNewShellWindow('Safari on the left and a terminal running htop', ['Ghostty'])).toBe(true)
  expect(namesNewShellWindow('put a new Ghostty on the left', ['Ghostty'])).toBe(true)
  expect(namesNewShellWindow('put my Ghostty on the left', ['Ghostty'])).toBe(false)
})

it('asks about commands that delete, overwrite, force or use sudo even when the model did not', () => {
  for (const command of ['rm -rf build', 'sudo reboot', 'git push --force', 'git reset --hard', 'echo a > b.txt', 'cd x && sudo ls'])
    expect(consequential(command), command).toBe(true)
  for (const command of ['npm run dev', 'git status', 'git push', 'echo a >> b.txt', 'ls 2>/dev/null', 'npm test 2>&1 | tail'])
    expect(consequential(command), command).toBe(false)
})

it('gives every window its own job and never types into one the user already had', async () => {
  const m = mac()
  const r = await setUp(parse('windows', { apps: ['terminal'], count: 4, each: ['run a', 'run b', 'run c', ''] }) as never, m.context)
  expect(held(m)).toEqual(['a\n', 'b\n', 'c\n', ''])
  expect(m.own!.typed).toBe('')
  expect(r.say).toBe('Four terminals up, three running.')
  expect(describeWindows(m.context.last).map(w => w.place)).toEqual(['top left', 'top right', 'bottom left', 'bottom right'])
  expect(new Set(m.context.last.map(w => String(w.frame))).size).toBe(4)
})

it('uses the first window of an app it started itself', async () => {
  const m = mac({ running: ['Finder'] })
  await setUp(parse('windows', { apps: ['terminal'], count: 2, each: ['run a', 'run b'] }) as never, m.context)
  expect(m.windows).toHaveLength(2)
  expect(held(m)).toEqual(['a\n', 'b\n'])
})

it('keeps a single terminal at its normal size and runs a follow-up in the same window', async () => {
  const m = mac()
  await setUp(parse('windows', { apps: ['terminal'], each: ['run pwd'] }) as never, m.context)
  expect(m.context.last[0]!.frame).toEqual([40, 60, 600, 400])
  await adjust(parse('nth', { n: [1], action: 'run date' }) as never, m.context)
  expect(held(m)).toEqual(['pwd\ndate\n'])
  expect(m.own!.typed).toBe('')
  expect(m.windows).toHaveLength(2)
})

it('carries on past a window that fails to open and says which', async () => {
  const m = mac({ refuse: [1] })
  const r = await setUp(parse('windows', { apps: ['terminal'], count: 3, each: ['run a', 'run b', 'run c'] }) as never, m.context)
  expect(held(m)).toEqual(['a\n', 'c\n'])
  expect(m.context.last.map(w => w.n)).toEqual([1, 3])
  expect(r.say).toBe('Two terminals up, both running. I couldn’t open the second one.')
})

it('confirms only the destructive command, after the rest has started', async () => {
  const m = mac({ allow: false })
  m.confirm.mockImplementation(async () => { expect(held(m)).toEqual(['', 'ls\n']); return false })
  const r = await setUp(parse('windows', { apps: ['terminal'], count: 2, each: ['run rm -rf dist', 'run ls'] }) as never, m.context)
  expect(m.confirm).toHaveBeenCalledOnce()
  expect(m.confirm.mock.calls[0]![0]).toBe('run rm -rf dist in the first window')
  expect(held(m)).toEqual(['', 'ls\n'])
  expect(r.say).toBe('Two terminals up, one running. I left the first one empty.')
})

it('rejects a swapped or repeated plan and assigns each shell job once to its own window', async () => {
  const m = mac()
  m.context.voice = {
    words: 'two terminals side by side, list the files in the left one and in the right one remove the node modules folder',
    batch: { commands: new Map() }
  }
  const plan = (each: string[]) => parse('windows', { apps: ['terminal'], count: 2, layout: 'columns', each }) as never
  await expect(setUp(plan(['run rm -rf node_modules', 'run ls']), m.context)).rejects.toThrow('right window')
  await expect(setUp(plan(['run ls', 'run ls -la']), m.context)).rejects.toThrow('repeated')
  expect(m.windows).toHaveLength(1)
  expect(m.confirm).not.toHaveBeenCalled()
  await setUp(plan(['run ls', 'run rm -rf node_modules']), m.context)
  expect(m.confirm.mock.calls).toEqual([['run rm -rf node_modules in the right window', 'rm -rf node_modules']])
  await setUp(plan(['run ls -la', 'run rm -rf node_modules']), m.context)
  await adjust(parse('nth', { n: [1], action: 'run ls' }) as never, m.context)
  expect(held(m)).toEqual(['ls\n', 'rm -rf node_modules\n'])
  expect(m.windows).toHaveLength(3)
  expect(m.confirm).toHaveBeenCalledOnce()
})

it('checks the actual terminal position again after approval, before any terminal input', async () => {
  const m = mac()
  m.context.voice = { words: 'two terminals with ls in the left one and delete dist in the right one', batch: { commands: new Map() } }
  m.confirm.mockImplementation(async () => {
    const [a, b] = m.context.last.map(ref => m.windows.find(w => w.id === ref.id)!)
    ;[a!.frame, b!.frame] = [b!.frame, a!.frame]
    const [left, right] = m.context.last
    ;[left!.n, right!.n] = [right!.n, left!.n]
    return true
  })
  const plan = parse('windows', { apps: ['terminal'], count: 2, layout: 'columns', each: ['run ls', 'run rm -rf dist'] })
  await expect(setUp(plan as never, m.context)).rejects.toThrow('right window')
  expect(m.confirm).toHaveBeenCalledOnce()
  expect(held(m)).toEqual(['ls\n', ''])
})

it('holds the approved command if a different terminal has the keyboard at input time', async () => {
  const m = mac()
  m.context.voice = { words: 'two terminals with ls in the left one and delete dist in the right one', batch: { commands: new Map() } }
  const listWindows = m.context.host.windows
  let approved = false
  m.confirm.mockImplementation(async () => { approved = true; return true })
  m.context.host.windows = async (app, changes) => {
    const windows = await listWindows(app, changes)
    return approved && !changes?.length ? windows.map(w => ({ ...w, order: w.order === 0 ? 1 : 0 })) : windows
  }
  const plan = parse('windows', { apps: ['terminal'], count: 2, layout: 'columns', each: ['run ls', 'run rm -rf dist'] })
  await expect(setUp(plan as never, m.context)).rejects.toThrow('approved terminal window is unavailable')
  expect(held(m)).toEqual(['ls\n', ''])
})

it('keeps a declined command declined on a later plan for the same window', async () => {
  const m = mac({ allow: false })
  m.context.voice = { words: 'two terminals with ls in the left one and delete dist in the right one', batch: { commands: new Map() } }
  const plan = parse('windows', { apps: ['terminal'], count: 2, layout: 'columns', each: ['run ls', 'run rm -rf dist'] })
  await setUp(plan as never, m.context)
  const result = await adjust(parse('nth', { n: [2], action: 'run rm -rf dist' }) as never, m.context)
  expect(result.say).toContain('left the second one alone')
  expect(m.confirm).toHaveBeenCalledOnce()
  expect(held(m)).toEqual(['ls\n', ''])
})

it('keeps numbers across follow-ups: run, close, swap', async () => {
  const m = mac()
  await setUp(parse('windows', { apps: ['terminal'], count: 4, each: ['run a', 'run b', 'run c', 'run d'] }) as never, m.context)
  await adjust(parse('nth', { n: [2], action: 'run e' }) as never, m.context)
  expect(held(m)[1]).toBe('b\ne\n')
  await adjust(parse('nth', { n: [3], action: 'close' }) as never, m.context)
  expect(m.context.last.map(w => w.n)).toEqual([1, 2, 4])
  await expect(adjust(parse('nth', { n: [3], action: 'run x' }) as never, m.context)).rejects.toThrow('third')
  const [first, , fourth] = m.context.last as [WindowRef, WindowRef, WindowRef]
  const frames = [first.frame, fourth.frame]
  await adjust(parse('nth', { n: [1, 4], action: 'swap' }) as never, m.context)
  expect([first.n, fourth.n, first.frame, fourth.frame]).toEqual([4, 1, frames[1], frames[0]])
  expect(m.windows.find(w => w.id === first.id)!.frame).toEqual(frames[1])
})

it('never types a command into another kind of window, or runs text as commands', async () => {
  const m = mac()
  await setUp(parse('windows', { apps: ['terminal', 'TextEdit'], each: ['run a', 'text note'] }) as never, m.context)
  await expect(adjust(parse('nth', { n: [2], action: 'run ls' }) as never, m.context)).rejects.toThrow('It’s a TextEdit window')
  await expect(adjust(parse('nth', { n: [1], action: 'visit example.com' }) as never, m.context)).rejects.toThrow('Ghostty')
  await expect(adjust(parse('nth', { n: [1], action: 'text rm -rf x\nls' }) as never, m.context)).rejects.toThrow('Ghostty')
  expect(held(m)).toEqual(['a\n', 'note'])
  expect(parse('windows', { apps: ['terminal'], count: 2, each: ['text rm -rf x\nls'] })).toBeUndefined()
})

it('stops typing the moment the user takes over', async () => {
  const m = mac()
  const act = m.context.act
  m.context.act = async (app, action) => { await act(app, action); m.stop.abort(Error('his keys')) }
  await expect(setUp(parse('windows', { apps: ['terminal'], count: 2, each: ['run a', 'run b'] }) as never, m.context)).rejects.toThrow('his keys')
  expect(held(m)).toEqual(['a\n', ''])
})

// The whole path, from words to the simulated Mac, in both lanes.
const cleanups: (() => void)[] = []
afterEach(() => { for (const close of cleanups.splice(0)) close() })

function lane(refuse?: number, menu = false) {
  let made = 0
  const mac = new FakeComputer({ live: true })
  const shell = mac.apps.find(a => a.name === 'Notes')!
  const windows = [{ id: 'own', title: 'Mine', frame: [40, 60, 600, 400], order: 0 }]
  const typed: Record<string, string> = {}
  const keys: Record<string, string[]> = {}
  const pictures = new Map<string, string[]>()
  const shotsDir = menu ? mkdtempSync(join(tmpdir(), 'helm-window-menu-')) : ''
  if (menu) cleanups.push(() => rmSync(shotsDir, { recursive: true, force: true }))
  const original = mac.handle.bind(mac)
  mac.handle = async (req, gen) => {
    const ok = (result: object) => ({ id: req.id, ok: true, result })
    if (req.cmd === 'screens') return ok({ screens: [[0, 30, 1600, 970]] })
    const action = (req.actions as { do: string; text: string; keys?: string }[] | undefined)?.[0]
    if (menu && req.cmd === 'tree') return ok({ count: 0, text: '', textAvailable: false })
    if (menu && req.cmd === 'shot' && typeof req.out === 'string') {
      const inputs = keys[windows[0]!.id] ?? []
      pictures.set(req.out, inputs.includes('return') ? ['Workspace ready'] : inputs.includes('down')
        ? ['No, exit', '> Yes, continue'] : ['> No, exit', 'Yes, continue'])
      return ok({ path: req.out, width: 600, height: 400, label: 'Keyboard menu' })
    }
    if (menu && req.cmd === 'act' && action?.do === 'key' && (action.keys === 'down' || action.keys === 'return')) {
      ;(keys[windows[0]!.id] ??= []).push(action.keys)
      return original({ ...req, actions: [{ do: 'focus_app', app: 'Notes' }] }, gen)
    }
    if (req.cmd === 'act' && action?.do === 'type') {
      typed[windows[0]!.id] = (typed[windows[0]!.id] ?? '') + action.text
      return original({ ...req, actions: [{ do: 'focus_app', app: 'Notes' }] }, gen)
    }
    if (req.cmd === 'tree' && req.window) return ok({ text: 'Notes\ne1 text "working"', window: req.window })
    if (req.cmd !== 'liveWindows' || String(req.app) !== String(shell.pid)) return original(req, gen)
    for (const change of (req.changes ?? []) as { op: string; id?: string; frame?: number[] }[]) {
      if (menu) mac.front = shell
      if (change.op === 'new' && ++made === refuse) return { id: req.id, ok: false, error: 'No new window appeared.' }
      if (change.op === 'new') windows.unshift({ id: 'w' + windows.length, title: 'New ' + windows.length, frame: [40, 60, 600, 400], order: 0 })
      else windows.unshift(...windows.splice(windows.findIndex(w => w.id === change.id), 1))
      if (change.op === 'set') windows[0]!.frame = change.frame!
    }
    windows.forEach((w, i) => { w.order = i })
    return ok({ windows: structuredClone(windows) })
  }
  const events: EngineEvent[] = []
  const exits = new Map<string, (code?: number) => void>()
  const service = new ComputerService({
    helper: new InProcessHelper(mac), enabled: () => true, unavailable: () => null, shotsDir,
    ...(menu && { reader: { async read(path: string) {
      const rows = pictures.get(path) ?? []
      pictures.delete(path)
      return rows.map((text, i) => ({ text, x: 10, y: i * 22, w: 200, h: 20 }))
    } } }),
    terminalRuns: { async prepare(window, command) {
      let end!: (code?: number) => void
      const finished = new Promise<number | undefined>(resolve => { end = resolve })
      exits.set(window.id, end)
      return { input: command, started: Promise.resolve(true), finished, abandon: () => end() }
    } },
    self: { pid: 9999, bundleIds: ['com.helm'] }, emit: e => events.push(e),
    reflex: () => ({ modelId: 'flash', async *stream() { yield 'done Ready.' } })
  })
  cleanups.push(() => service.stopAll())
  const shells: VoiceApps = { names: mac.apps.map(a => a.name), browser: 'Google Chrome', terminals: ['Notes'] }
  return { mac, service, events, typed, windows, shells, exits, keys }
}
const two = 'windows ' + JSON.stringify({ apps: ['terminal'], count: 2, layout: 'columns', each: ['run date', 'run cal'] })

it('reads an opaque window locally and treats the next spoken window request as its own plan', async () => {
  const f = lane(undefined, true)
  const speech: string[] = []
  const stream = vi.fn(async function* (input: string) {
    const { words, toolsUsed } = JSON.parse(input)
    if (words.startsWith('Open')) yield 'windows {"apps":["terminal"],"count":4}\ndone'
    else if (!toolsUsed?.length) yield 'choose {"choice":"Yes","app":"Notes"}\nmore'
    else yield 'nth {"all":true,"action":"grid"}\ndone'
  })
  const voice = new Conversation(f.service, 'live', 'full', { say: text => speech.push(text), quiet() {}, emit() {}, activity() {} }, f.shells, {
    working: () => false, cancel() {}, models: () => [{ id: 'flash', stream }]
  })
  cleanups.push(() => voice.dispose())
  voice.receive({ type: 'words', role: 'user', text: 'Open four new terminals.', final: true })
  await vi.waitFor(() => expect(voice.busy).toBe(false))
  voice.receive({ type: 'words', role: 'user', text: 'Yes, continue in every one and put them all in a grid.', final: true })
  await vi.waitFor(() => expect(voice.busy).toBe(false))
  expect(f.windows).toHaveLength(5)
  expect(Object.values(f.keys), speech.join(' ')).toEqual(Array.from({ length: 4 }, () => ['down', 'return']))
  expect(f.typed).toEqual({})
  expect(f.events.some(event => event.type === 'approval-request')).toBe(false)
  expect(stream).toHaveBeenCalledTimes(3)
  expect(speech.join(' ')).toContain('Selected the matching option in all 4 windows')
})

it('makes a fresh final decision on a command that needs approval', async () => {
  const f = lane()
  const requests: boolean[] = []
  const voice = new Conversation(f.service, 'live', 'ask', { say: () => 1, quiet() {}, emit() {}, activity() {} }, f.shells, {
    working: () => false, cancel() {}, models: () => [{ id: 'flash', async *stream(input) {
      const { final } = JSON.parse(input)
      requests.push(final)
      const each = final ? ['run ls', 'run rm -rf dist'] : ['run rm -rf dist', 'run ls']
      yield 'windows ' + JSON.stringify({ apps: ['terminal'], count: 2, layout: 'columns', each }) + '\ndone'
    } }]
  })
  cleanups.push(() => voice.dispose())
  const text = 'two terminals with ls in the left one and delete dist in the right one'
  voice.receive({ type: 'words', role: 'user', text, final: false })
  await vi.waitFor(() => expect(requests).toEqual([false]))
  expect(f.events.some(e => e.type === 'approval-request')).toBe(false)
  voice.receive({ type: 'words', role: 'user', text, final: true })
  await vi.waitFor(() => expect(f.events.some(e => e.type === 'approval-request')).toBe(true))
  const approval = f.events.find(e => e.type === 'approval-request')!
  if (approval.type !== 'approval-request') throw Error('Expected the terminal approval.')
  expect(requests).toEqual([false, true])
  expect(approval.title).toContain('right window')
  f.service.respond(approval.requestId, false)
  await vi.waitFor(() => expect(voice.busy).toBe(false))
  expect(f.typed).toEqual({ w1: 'ls\n' })
})

it('gives the model a numbered reference to a sole terminal for the next utterance', async () => {
  const f = lane()
  const stream = vi.fn(async function* (input: string) {
    const state = JSON.parse(input)
    if (state.words === 'open a terminal and run pwd') {
      yield 'windows {"apps":["terminal"],"each":["run pwd"]}\ndone'
    } else {
      expect(state.lastWindows).toEqual([{ n: 1, app: 'Notes', has: 'pwd' }])
      yield 'nth {"n":[1],"action":"run date"}\ndone'
    }
  })
  const voice = new Conversation(f.service, 'live', 'full', { say: () => 1, quiet() {}, emit() {}, activity() {} }, f.shells, {
    working: () => false, cancel() {}, models: () => [{ id: 'flash', stream }]
  })
  cleanups.push(() => voice.dispose())
  voice.receive({ type: 'words', role: 'user', text: 'open a terminal and run pwd', final: true })
  await vi.waitFor(() => expect(voice.busy).toBe(false))
  f.exits.get('w1')!(0)
  voice.receive({ type: 'words', role: 'user', text: 'run date in the first one', final: true })
  await vi.waitFor(() => expect(voice.busy).toBe(false))
  expect(f.windows).toHaveLength(2)
  expect(f.typed).toEqual({ w1: 'pwd\ndate\n' })
})

it('holds a spoken set until the sentence ends, then runs it without asking the model again', async () => {
  const f = lane()
  const speech: string[] = []
  const scripts = [two + '\nsay On it.', 'done']
  let asked = 0
  const voice = new Conversation(f.service, 'live', 'full', { say: s => speech.push(s), quiet() {}, emit() {}, activity() {} }, f.shells, {
    working: () => false, cancel() {}, models: () => [{ id: 'flash', async *stream() { asked++; yield scripts.shift() ?? 'done' } }] })
  cleanups.push(() => voice.dispose())
  const words = 'two terminals, date and cal'
  voice.receive({ type: 'words', role: 'user', text: words, final: false })
  await vi.waitFor(() => expect(asked).toBe(1))
  await new Promise(resolve => setTimeout(resolve, 50))
  expect(f.windows).toHaveLength(1)
  voice.receive({ type: 'words', role: 'user', text: words, final: true })
  await vi.waitFor(() => expect(f.service.windowGroup('live')).toHaveLength(2), { timeout: 3000 })
  await vi.waitFor(() => expect(voice.busy).toBe(false))
  expect(speech.filter(s => /up|running/.test(s))).toEqual([])
  expect(f.typed).toEqual({ w1: 'date\n', w2: 'cal\n' })
  expect(f.service.windowGroup('live').map(w => w.id)).toEqual(['w1', 'w2'])
})

it('automatically reports both terminal exits once, without a model request or extra watch', async () => {
  const f = lane()
  const speech: string[] = []
  const jobs = new Jobs('live')
  let guide = ''
  const scripts = [() => two + '\nsay On it.\nmore', (input: any) => {
    // Taken as finished, the model sees nothing left to watch.
    expect(input.result).toBe('Windows up, commands just started. 1 Notes: date; 2 Notes: cal')
    expect(input.completed).toEqual([input.result])
    expect(JSON.stringify(input)).not.toContain('done date')
    return 'watch'
  }, (input: any) => {
    guide = input.result
    return 'watch |1 2|the jobs\nsay I’ll tell you.\ndone'
  }]
  const report = vi.fn()
  const voice = new Conversation(f.service, 'live', 'full', { say: s => speech.push(s), quiet() {}, emit() {}, activity() {} }, f.shells, {
    working: () => false, cancel() {}, models: () => [{ id: 'flash', report, async *stream(input) { yield scripts.shift()?.(JSON.parse(input)) ?? 'done' } }] }, jobs)
  cleanups.push(() => voice.dispose())
  voice.receive({ type: 'words', role: 'user', text: 'two terminals, date and cal, and tell me when they are done', final: true })
  await vi.waitFor(() => expect(voice.busy).toBe(false), { timeout: 4000 })
  expect(guide).toContain('1 "New 1" runs "date"')
  expect(guide).toContain('2 "New 2" runs "cal"')
  expect(jobs.watches).toHaveLength(0)
  expect(jobs.terminals.map(j => j.terminal!.id)).toEqual(['w1', 'w2'])
  f.exits.get('w1')!(0)
  f.exits.get('w2')!(2)
  await vi.waitFor(() => expect(speech.at(-1)).toBe('The command in terminal 1 finished successfully.'))
  voice.receive({ type: 'played', id: speech.length })
  await vi.waitFor(() => expect(speech.at(-1)).toBe('The command in terminal 2 failed with exit code 2.'), { timeout: 2000 })
  voice.receive({ type: 'played', id: speech.length })
  expect(jobs.untold).toHaveLength(0)
  expect(report).not.toHaveBeenCalled()
})

it('leaves a running terminal alone on hangup and never speaks its later exit', async () => {
  const f = lane()
  const speech: string[] = []
  const jobs = new Jobs('live')
  const scripts = [two + '\ndone']
  const voice = new Conversation(f.service, 'live', 'full', { say: s => speech.push(s), quiet() {}, emit() {}, activity() {} }, f.shells, {
    working: () => false, cancel() {}, models: () => [{ id: 'flash', async *stream() { yield scripts.shift() ?? 'done' } }] }, jobs)
  cleanups.push(() => voice.dispose())
  voice.receive({ type: 'words', role: 'user', text: 'two terminals, date and cal', final: true })
  await vi.waitFor(() => expect(voice.busy).toBe(false))
  voice.dispose()
  f.exits.get('w1')!(0)
  f.exits.get('w2')!(2)
  await vi.waitFor(() => expect(jobs.list.map(j => j.state)).toEqual(['finished', 'failed']))
  expect(jobs.untold).toHaveLength(0)
  expect(speech).toEqual([])
})

it('remembers a set for the next request as it was put up, not as running', async () => {
  const f = lane()
  const inputs: any[] = []
  const scripts = [two + '\nsay On it.\ndone', 'say Sure.\ndone']
  const voice = new Conversation(f.service, 'live', 'full', { say: () => 1, quiet() {}, emit() {}, activity() {} }, f.shells, {
    working: () => false, cancel() {}, models: () => [{ id: 'flash', async *stream(input) { inputs.push(JSON.parse(input)); yield scripts.shift() ?? 'done' } }] })
  cleanups.push(() => voice.dispose())
  const said = (text: string) => voice.receive({ type: 'words', role: 'user', text, final: true })
  said('two terminals, date and cal')
  await vi.waitFor(() => expect(f.typed).toEqual({ w1: 'date\n', w2: 'cal\n' }), { timeout: 3000 })
  await vi.waitFor(() => expect((voice as any).active.size).toBe(0))
  const before = inputs.length
  said('thanks')
  await vi.waitFor(() => expect(inputs.length).toBeGreaterThan(before))
  expect(JSON.stringify(inputs.at(-1))).toContain('Batch finished. 1 Notes: done date; 2 Notes: done cal')
  expect(JSON.stringify(inputs.at(-1))).not.toContain('just started')
})

it('says out loud which window of a spoken set is missing', async () => {
  const f = lane(2)
  const speech: string[] = []
  const scripts = [two]
  const voice = new Conversation(f.service, 'live', 'full', { say: s => speech.push(s), quiet() {}, emit() {}, activity() {} }, f.shells, {
    working: () => false, cancel() {}, models: () => [{ id: 'flash', async *stream() { yield scripts.shift() ?? 'done' } }] })
  cleanups.push(() => voice.dispose())
  voice.receive({ type: 'words', role: 'user', text: 'two terminals, date and cal', final: true })
  await vi.waitFor(() => expect(speech.at(-1)).toMatch(/couldn’t open the second one/), { timeout: 3000 })
  expect(f.typed).toEqual({ w1: 'date\n' })
})

it('moves only named windows while the user is still talking', async () => {
  const targets = new SpeechTargets({ names: ['Google Chrome', 'Notes', 'Visual Studio Code'], browser: 'Google Chrome' })
  expect(targets.named('Google Chrome', 'put chrome next to notes')).toBe(true)
  expect(targets.named('Google Chrome', 'put my browser on the left')).toBe(true)
  expect(targets.named('Visual Studio Code', 'vs code on the right')).toBe(true)
  expect(targets.named('Notes', 'split my screen into')).toBe(false)
})

it('types in a picture-only ordinary app and refuses unreadable terminal input', async () => {
  const action: ComputerAction = { do: 'type', text: 'Vienna' }
  const act = vi.fn(async () => ({ title: 'Typed', text: '', isError: false }))
  const options = { batchWords: 'Type Vienna', terminals: ['Terminal'] }
  const desktop = (app: string) => new Desktop({
    read: async () => ({ app, front: app, tree: '', picture: true }),
    act, event() {},
  }, new AbortController().signal, new LiveTrace('input', 'none', () => {}))
  const tool = { kind: 'act', action } as const

  await expect(desktop('Maps').execute(tool, true, undefined, options)).resolves.toBe('Typed')
  expect(act).toHaveBeenCalledWith(action, expect.objectContaining({ app: 'Maps' }), expect.any(Function))
  act.mockClear()
  await expect(desktop('Terminal').execute(tool, true, undefined, options)).rejects.toThrow('couldn’t read the window')
  expect(act).not.toHaveBeenCalled()
})

it.each([false, true])('closes the tab it opened mid-sentence before the set, but not once the user left it (left=%s)', async left => {
  const tab = (title: string, open: boolean) => 'Firefox\ne1 tab "Work"' + (open ? '' : ' selected') + '\ne2 tab "' + title + '"' + (open ? ' selected' : '')
  const views = ['Firefox\ne1 tab "Work" selected', tab('New Tab', true), tab('a.com', true)]
  const keys: string[] = []
  const m = mac({ running: ['Firefox'] })
  const desktop = new Desktop({
    event() {}, windowHost: m.context.host,
    async read() { return { pid: 64, app: 'Firefox', front: 'Firefox', tree: views.shift() ?? tab('A, loaded', !left) } },
    async act(action) {
      if (action.keys) keys.push(action.keys)
      return { title: 'OK', text: '', isError: false }
    }
  }, m.stop.signal, new LiveTrace('set', 'none', () => {}), ['Firefox'])
  await desktop.execute({ kind: 'url', app: 'Firefox', value: 'https://a.com/' }, false)
  await desktop.execute(parse('windows', { apps: ['Firefox'], count: 2, each: ['visit a.com', 'visit b.com'] })!, true)
  expect(keys.filter(k => k === 'cmd+w')).toHaveLength(left ? 0 : 1)
  expect(m.windows).toHaveLength(2)
})
