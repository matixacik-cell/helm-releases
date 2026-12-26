import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Frame } from '../shot-map'
import { byPosition, Watch, watchBridge, Watcher, watchGuide, WATCH_LIMIT, type Glance, type WatchedWindow } from './window-watch'

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'watch-')) })
afterEach(() => { vi.useRealTimers(); rmSync(dir, { recursive: true, force: true }) })

const frame = (x: number, y = 0): Frame => [x, y, 800, 500]
function bridge() {
  const win = (id: string, title: string, x: number, y = 0) => ({ id, title, frame: frame(x, y), minimized: false, fullscreen: false, order: 0 })
  const s = {
    windows: [win('w1', 'build', 0), win('w2', 'server', 800)], picture: 'one', text: 'Term\ne1 text "working"', allowed: true, safe: true,
    running: true, gone: false, calls: [] as string[], reads: 0, shotFrame: undefined as Frame | undefined
  }
  const host = watchBridge({
    free: () => true, dir, pictureSafe: async () => s.safe, mask: t => t.replace('hunter2', '•••'),
    lookup: async name => s.running ? { name: 'Term', bundleId: 't', pid: 7, ...name === 'Drawn' && { pictureOnly: true } } : undefined,
    refusal: () => s.allowed ? undefined : 'Not allowed.',
    reader: { read: async () => { s.reads++; return [{ text: 'line ' + s.picture, x: 0, y: 0, w: 50, h: 10 }] } },
    call: async (cmd, args): Promise<any> => {
      s.calls.push(cmd)
      if (cmd === 'liveWindows') return { windows: s.windows.map((w, order) => ({ ...w, order })) }
      if (cmd === 'window') return s.gone ? { gone: true } : { frame: frame(0) }
      const hit = args.window ? s.windows.find(w => w.title === args.window)! : s.windows[0]!
      if (cmd === 'tree') return { text: s.text, window: hit.title }
      writeFileSync(args.out as string, s.picture)
      return { window: 41, frame: s.shotFrame ?? hit.frame }
    }
  })
  return { s, host, win }
}

describe('finding the window the user means', () => {
  it('takes the front one, a number by place, or words of its title', async () => {
    const { host, s } = bridge()
    const id = async (which: string, last: { app: string; id: string }[] = []) => (await host.find('Term', which, last)).map(f => f.window.id).join(' ')
    expect(await id('current')).toBe('w1')
    expect(await id('2')).toBe('w2')
    expect(await id('1, 2')).toBe('w1 w2')
    expect(await id('all')).toBe('w1 w2')
    expect(await id('last')).toBe('w2')
    expect(await id('SERVER')).toBe('w2')
    s.windows.reverse()
    expect(await id('current')).toBe('w2')
    await expect(id('')).rejects.toThrow('Term has 2 windows. By number: 1 "build", 2 "server"')
    // By place, not by which was used last. The last arrangement beats both.
    expect(await id('2')).toBe('w2')
    expect(await id('2', [{ app: 'Term', id: 'w2' }, { app: 'Term', id: 'w1' }])).toBe('w1')
    await expect(id('5')).rejects.toThrow('only see 2 Term windows')
    await expect(id('tests')).rejects.toThrow('"server"')
    s.windows.length = 1
    expect(await id('')).toBe('w2')
  })
  it('does not take the front one when the name belongs to another', async () => {
    const { host } = bridge()
    const id = async (name: string) => (await host.find('Term', 'current', [], name))[0]!.window.id
    expect(await id('the server')).toBe('w2')
    expect((await host.find('Term', '', [], 'the server'))[0]!.window.id).toBe('w2')
    expect(await id('the build')).toBe('w1')
    expect(await id('npm install')).toBe('w1')
  })
  it('counts rows from the top', () => {
    const { win } = bridge()
    expect(byPosition([win('d', '', 800, 510), win('b', '', 800, 4), win('c', '', 0, 500), win('a', '', 0)]).map(w => w.id)).toEqual(['a', 'b', 'c', 'd'])
  })
  it('lists them by place, with the front one marked, for the model', async () => {
    const { host, s } = bridge()
    s.windows[1]!.title = 'hunter2'
    s.windows.reverse()
    const open = await host.windows('Term', [])
    expect(open).toEqual({ app: 'Term', windows: [{ n: 1, app: 'Term', title: 'build' }, { n: 2, app: 'Term', title: '•••', current: true }] })
    const guide = watchGuide(open, ['Compare tents'])
    expect(guide).toContain('Term windows from the left (data): 1 "build", 2 "•••" (current).')
    expect(guide).toContain('Chat is already working on: "Compare tents".')
    expect(watchGuide(undefined, [])).not.toMatch(/data|Chat/)
  })
  it('omits private window titles from descriptions and selection errors', async () => {
    const { host, s } = bridge()
    s.windows[0]!.title = 'Private window title'
    s.text = 'App\ne1 heading "Private page"\ne2 password "Password"'
    expect(watchGuide(await host.windows('Term', []), [])).toContain('1 (current), 2.')
    await expect(host.find('Term', '3', [])).rejects.toThrow('By number: 1, 2.')
    await expect(host.find('Term', '1', [])).rejects.toThrow('a window with a password field')
    expect(s.calls).not.toContain('shot')
  })
  it('counts as the last set did, with gaps and across apps', async () => {
    const { host, s, win } = bridge()
    s.windows.push(win('w4', 'zsh', 0, 500))
    const ref = (n: number, id: string, has?: string, app = 'Term') => ({ app, id, n, has })
    // The third was closed. The fourth is still the fourth.
    const last = [ref(1, 'w2', 'npm run dev'), ref(2, 'w1', 'make hunter2'), ref(4, 'w4', 'cargo test')]
    const find = async (which: string, refs = last, name = '', only = false) => (await host.find('Term', which, refs, name, only)).map(f => [f.window.app, f.window.id, f.place].join(' ').trim())
    expect(await find('4')).toEqual(['Term w4'])
    expect(await find('1 4')).toEqual(['Term w2 1', 'Term w4 4'])
    expect(await find('all')).toEqual(['Term w2 1', 'Term w1 2', 'Term w4 4'])
    await expect(find('3')).rejects.toThrow('By number: 1 "server", 2 "build", 4 "zsh"')
    // What was started in it names it, also when another one is in front.
    expect(await find('cargo')).toEqual(['Term w4'])
    expect(await find('current', last, 'the cargo test')).toEqual(['Term w4'])
    const guide = watchGuide(await host.windows('Term', last), [])
    expect(guide).toContain('1 "server" runs "npm run dev", 2 "build" runs "make •••" (current), 4 "zsh" runs "cargo test".')

    const mixed = [ref(1, 'w1'), ref(2, 'x1', 'example.com', 'Web'), ref(3, 'w2')]
    s.windows.pop()
    expect(watchGuide(await host.windows('Term', mixed), [])).toContain('1 Term "build" (current), 2 Web runs "example.com", 3 Term "server".')
    expect(await find('3', mixed)).toEqual(['Term w2'])
    // The named app wins: its own windows only, never a neighbour's number.
    await expect(find('2', mixed, '', true)).rejects.toThrow('By number: 1 "build", 3 "server"')
  })
  it('follows a number into another app, by that app’s own rules', async () => {
    const asked: string[] = []
    const host = watchBridge({ free: () => true, dir, pictureSafe: async () => false, mask: t => t,
      lookup: async name => ({ name: name === '8' ? 'Web' : name === '7' ? 'Term' : name, bundleId: name, pid: name === 'Web' || name === '8' ? 8 : 7 }),
      refusal: app => { asked.push(app.name); return undefined },
      call: async (cmd, args): Promise<any> => cmd === 'liveWindows'
        ? { windows: [{ id: 'x' + args.app, title: 'page', frame: frame(0), minimized: false, fullscreen: false, order: 0 }] }
        : { text: 'App\ne1 text "working"', window: 'page' } })
    const last = [{ app: 'Term', id: 'x7', n: 1 }, { app: 'Web', id: 'x8', n: 2 }]
    const find = async (which: string) => (await host.find('Term', which, last)).map(f => [f.window.app, f.window.id, f.place].join(' ').trim())
    expect(await find('2')).toEqual(['Web x8'])
    expect(asked).toContain('Web')
    expect(await find('1 2')).toEqual(['Term x7 1', 'Web x8 2'])
  })
  it('refuses an app the user has not allowed, without asking', async () => {
    const { host, s } = bridge()
    s.allowed = false
    await expect(host.find('Term', '', [])).rejects.toThrow('Not allowed.')
    expect(s.calls).toEqual([])
  })
})

describe('looking at it', () => {
  it('reads a cut-off field from the picture, keeps no picture and does not read the same one twice', async () => {
    const { host, s } = bridge()
    s.text = 'Term\ne1 textarea = "' + 'x'.repeat(119) + '…"'
    const { window, look } = (await host.find('Term', '1', []))[0]!
    expect(look.lines).toEqual(['line one'])
    expect(await host.look(window)).toMatchObject({ lines: ['line one'] })
    expect(s.reads).toBe(1)
    s.picture = 'two hunter2'
    expect(await host.look(window)).toMatchObject({ lines: ['line two •••'] })
    expect(readdirSync(dir)).toEqual([])
    // The password check runs on each look, even when the picture supplies the text.
    expect(s.calls.filter(c => c === 'tree')).toHaveLength(3)
  })
  it('stops an active watch if a password field appears, without passing on its title or text', async () => {
    const { host, s } = bridge()
    s.text = 'Term\ne1 textarea = "' + 'x'.repeat(119) + '…"'
    const { window, look } = (await host.find('Term', '1', []))[0]!
    const watch = new Watch(window, look, 'build')
    s.calls.length = 0
    s.windows[0]!.title = 'Private window title'
    s.text = 'App\ne1 heading "Private page"\ne2 textfield "Field" (password field)'
    expect(watch.take(await host.look(window))).toEqual({ state: 'stopped', by: 'private', lines: [], said: false })
    expect(window.title).toBe('')
    expect(window.seen).toBeUndefined()
    expect(s.calls).not.toContain('shot')
  })
  it('takes no picture near saved details', async () => {
    const { host, s } = bridge()
    s.safe = false
    s.text = 'Term'
    await expect(host.find('Term', '1', [])).rejects.toThrow('can’t read')
    expect(s.calls).not.toContain('shot')
  })
  it('never reads a neighbour with the same title', async () => {
    const { host, s } = bridge()
    const { window } = (await host.find('Term', '2', []))[0]!
    s.windows[0]!.title = 'server'
    expect(await host.look(window)).toEqual({ unread: true, title: 'server' })
    const drawn = (await host.find('Drawn', '1', []))[0]!
    s.shotFrame = frame(800)
    s.picture = 'other'
    expect(await host.look(drawn.window)).toMatchObject({ unread: true })
  })
  it('tells a closed window from one on another desktop', async () => {
    const { host, s } = bridge()
    const { window } = (await host.find('Drawn', '1', []))[0]!
    const [first] = s.windows.splice(0, 1)
    expect(await host.look(window)).toMatchObject({ unread: true })
    s.gone = true
    expect(await host.look(window)).toBe('gone')
    // The helper can hand out a new id in a long session.
    s.windows.unshift({ ...first!, id: 'w9' })
    expect(await host.look(window)).toMatchObject({ lines: ['line one'] })
    expect(window.id).toBe('w9')
    s.running = false
    expect(await host.look(window)).toBe('gone')
  })
})

const target = (): WatchedWindow => ({ app: 'Term', id: 'w1', pid: 7, title: 'build', frame: frame(0) })
describe('giving up', () => {
  it('uses a changed title when nothing else can be read, then loses sight', () => {
    vi.useFakeTimers()
    const run = (title: string) => {
      const watch = new Watch(target(), { title: 'npm', lines: ['working'] }, 'the build')
      for (let s = 3; s < 2000; s += 3) {
        vi.advanceTimersByTime(3000)
        const end = watch.take({ unread: true, title })
        if (end) return { by: end.by, s }
      }
    }
    expect(run('zsh')).toEqual({ by: 'title', s: 15 })
    expect(run('npm')).toEqual({ by: 'lost', s: 300 })
  })
  it('stops at the limit while the work goes on', () => {
    vi.useFakeTimers()
    const watch = new Watch(target(), { title: 'npm', lines: ['step 0'] }, '')
    for (let s = 3; ; s += 3) {
      vi.advanceTimersByTime(3000)
      const end = watch.take({ title: 'npm', lines: ['step ' + s] })
      if (!end) continue
      expect(end.by).toBe('timeout')
      expect(s * 1000).toBe(WATCH_LIMIT)
      break
    }
  })
})

describe('the pace', () => {
  function pace(glance: () => Promise<Glance>, count = 1, free = () => true) {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
    const watches = Array.from({ length: count }, () => new Watch(target(), { title: 'build', lines: ['step'] }, ''))
    const state = { idle: true, looks: 0, open: 0, most: 0 }
    let n = 0
    const watcher = new Watcher({ windows: () => { throw Error() }, find: () => { throw Error() }, free, look: async () => {
      state.looks++
      state.most = Math.max(state.most, ++state.open)
      const value = await glance()
      state.open--
      return typeof value === 'object' && 'lines' in value ? { ...value, lines: ['step ' + n++] } : value
    } }, () => watches, () => state.idle, () => {})
    watcher.wake()
    return { state, watcher }
  }
  const quick = async (): Promise<Glance> => ({ title: 'build', lines: [] })
  it('looks every few seconds, slower later, and not while the user needs the Mac', async () => {
    const { state, watcher } = pace(quick)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(state.looks).toBeGreaterThan(17)
    expect(state.looks).toBeLessThan(23)
    state.idle = false
    const before = state.looks
    await vi.advanceTimersByTimeAsync(60_000)
    expect(state.looks).toBe(before)
    state.idle = true
    await vi.advanceTimersByTimeAsync(1000)
    expect(state.looks).toBe(before + 1)
    await vi.advanceTimersByTimeAsync(300_000)
    const late = state.looks
    await vi.advanceTimersByTimeAsync(60_000)
    expect(state.looks - late).toBeLessThan(12)
    watcher.close()
    const closed = state.looks
    await vi.advanceTimersByTimeAsync(60_000)
    expect(state.looks).toBe(closed)
  })
  it('leaves an app alone while a chat works in it', async () => {
    const { state, watcher } = pace(quick, 1, () => state.idle)
    state.idle = false
    await vi.advanceTimersByTimeAsync(60_000)
    expect(state.looks).toBe(0)
    watcher.close()
  })
  it('gives a slow app more room, one window at a time', async () => {
    const slow = () => new Promise<Glance>(resolve => setTimeout(() => resolve({ title: 'build', lines: [] }), 500))
    const { state, watcher } = pace(slow, 3)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(state.most).toBe(1)
    // Three windows at half a second each, twenty seconds apart.
    expect(state.looks).toBeLessThan(22)
    watcher.close()
  })
})
