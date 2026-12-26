import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { contentWords } from '@shared/dictation-smart'
import type { AppInfo } from '../safety'
import { isFrame, type Frame } from '../shot-map'
import type { WindowReader } from '../window-reader'
import { hasPasswordField, liveNodes, usable } from './view'
import { outcomeLine, pictureLook, treeLook, WindowProgress, type Ending, type Look } from './window-progress'
import { describeWindows } from './window-batch'
import type { WindowInfo, WindowRef } from './window-tools'

/** A window being watched. Found by the helper's own id, never by its title. */
export interface WatchedWindow extends WindowRef {
  pid: number
  title: string
  frame: Frame
  /** Its text is only in the picture: a long terminal, or an app that draws itself. */
  picture?: boolean
  /** The system's number for it, known once it was photographed. */
  number?: number
  /** Pictures seen lately, so one that did not change is not read again. */
  seen?: { hash: string; look: Look }[]
  missing?: number
}

/** 'unread' = it is there, but nobody could say what it shows right now. */
export type Glance = Look | { unread: true; title: string } | 'gone' | 'private'

interface WatchTree { text: string; window?: string; refused?: boolean; textAvailable?: boolean }

/** One window the user can name: its number, and what is known about it. */
export interface Listed { n: number; app: string; title?: string; has?: string; place?: string; current?: boolean }

export interface WatchHost {
  /** An app's windows by number, and the numbered ones of other apps. */
  windows(app: string, last: WindowRef[]): Promise<{ app: string; windows: Listed[] }>
  /** `place` is set when one request names several windows. `only` = the user named the app themselves. */
  find(app: string, window: string, last: WindowRef[], name?: string, only?: boolean): Promise<{ window: WatchedWindow; look: Look; place?: number }[]>
  look(win: WatchedWindow): Promise<Glance>
  /** Nothing else needs the helper, or is at work in this window's app. */
  free(win: WatchedWindow): boolean
}

interface Access {
  /** Nothing = it isn't running. */
  lookup(app: string): Promise<AppInfo & { pictureOnly?: boolean } | undefined>
  /** Why this app can't be read in this chat. Never asks. */
  refusal(app: AppInfo): string | undefined
  pictureSafe(app: AppInfo): Promise<boolean>
  mask(text: string, app: AppInfo): string
  call<T>(cmd: string, args: Record<string, unknown>): Promise<T>
  free(win: WatchedWindow): boolean
  reader?: Pick<WindowReader, 'read'>
  dir: string
}

// Left to right, and top to bottom once windows no longer share a row.
export function byPosition(windows: WindowInfo[]) {
  const rest = windows.slice().sort((a, b) => a.frame[1] - b.frame[1])
  const sorted: WindowInfo[] = []
  while (rest.length) {
    const [, y, , h] = rest[0]!.frame
    const row = rest.filter(w => w.frame[1] < y + h / 2)
    sorted.push(...row.sort((a, b) => a.frame[0] - b.frame[0]))
    for (const w of row) rest.splice(rest.indexOf(w), 1)
  }
  return sorted
}

interface Placed { win: WindowInfo; n: number; has?: string; place?: string }
// The numbers of the windows put up last, as everything else on the call
// counts them: across apps, and with a gap where one was closed. Windows
// nobody numbered are counted by place.
function placed(windows: WindowInfo[], last: WindowRef[], app: string): { list: Placed[]; numbered: boolean } {
  const group = describeWindows(last).flatMap(({ n, has, place }, i) => {
    const win = last[i]!.app === app && windows.find(w => w.id === last[i]!.id)
    return win ? [{ win, n, has, place }] : []
  })
  const numbered = group.length > 1 || last.length > 1 && !!group.length && windows.every(w => group.some(g => g.win === w))
  return { numbered, list: numbered ? group : byPosition(windows.filter(w => !w.minimized)).map((win, i) => ({ win, n: i + 1 })) }
}
const frontOf = (windows: WindowInfo[]) => windows.slice().sort((a, b) => Number(a.minimized) - Number(b.minimized) || a.order - b.order)[0]

// What the model needs to call watch properly, given only on a turn that
// asked for one.
export function watchGuide(open: { app: string; windows: Listed[] } | undefined, chat: string[]) {
  const mixed = open?.windows.some(w => w.app !== open.app)
  return 'Not watching yet. ' + (chat.length ? 'Chat is already working on: ' + chat.map(c => JSON.stringify(c)).join(', ') +
    '. That reports by itself: if the caller meant that, also under another name, set "own":true. ' : '') +
    'Call {"watch":{"app":"","window":"","running":"",' + (chat.length ? '"own":false,' : '') + '"thenDo":"","last":true},"say":""} again, filled in. app = empty for the current app, or its name. ' +
    'window = the one they named: its number below ("2", several "1 4"), last for the rightmost, all, or a word of its title; current only if none was named. Empty uses running if it identifies one window. ' +
    'running = what runs there, 1-5 words. thenDo = empty, unless they also asked for another action after it ends (telling them is not one). last = true if nothing else was asked.' +
    (open?.windows.length ? (mixed ? ' Windows (data; for numbers in several apps leave app empty): ' : ' ' + open.app + ' windows from the left (data): ') +
      open.windows.map(w => [w.n, mixed && w.app, w.title && JSON.stringify(w.title), w.has && 'runs ' + JSON.stringify(w.has), w.place, w.current && '(current)'].filter(Boolean).join(' ')).join(', ') + '.' : '')
}

/** The two name the same thing: "comparing tents" and "Compare three lightweight tents". */
export function alike(a: string, b: string) {
  const others = contentWords(b)
  return contentWords(a).some(x => others.some(y => x === y || x.length > 3 && y.length > 3 &&
    (x.startsWith(y) || y.startsWith(x) || x.length > 5 && y.length > 5 && x.slice(0, 5) === y.slice(0, 5))))
}

/** Asked to watch something no window shows, while she has work of her own. */
export const notShown = (chat: string[]) => 'Not watching. No window shows that. It can be your own work: ' + chat.map(c => JSON.stringify(c)).join(', ') +
  '. If so, use watch again with "own":true. If they named a window, use watch again with its number.'

const NUMBERS = /^\d{1,2}(?:[ ,]+\d{1,2})*$/
const numbersIn = (words: string) => [...new Set(words.split(/[ ,]+/).map(Number))]

async function choose(windows: WindowInfo[], which: string, last: WindowRef[], app: string,
  label: (win: WindowInfo) => Promise<string | undefined>, name = ''): Promise<{ win: WindowInfo; place?: number }[]> {
  if (!windows.length) throw Error(app + ' has no window open.')
  const { list, numbered } = placed(windows, last, app)
  const words = which.toLowerCase()
  const numbers = NUMBERS.test(words)
  if (windows.length === 1 && !(numbers && numbered)) return [{ win: windows[0]! }]
  const started = (w: WindowInfo) => list.find(p => p.win === w)?.has ?? ''
  const offer = async () => (await Promise.all(list.slice(0, 8).map(async ({ win, n }) => {
    const title = await label(win)
    return title ? n + ' ' + JSON.stringify(title) : String(n)
  }))).join(', ')
  if (words === 'current' || !words && name) {
    // "The tests" with a window called "tests" behind this one is that window.
    const called = (w: WindowInfo) => contentWords(name).some(word => contentWords(w.title + ' ' + started(w)).includes(word))
    const matches = windows.filter(called)
    if (matches.length === 1) return [{ win: matches[0]! }]
    if (words === 'current') return [{ win: frontOf(windows)! }]
  }
  if (words === 'last') return [{ win: list.at(-1)?.win ?? windows[0]! }]
  if (words === 'all') return list.map(({ win, n }) => ({ win, place: n }))
  if (numbers) {
    const places = numbersIn(words)
    const chosen = []
    for (const place of places) {
      const win = list.find(p => p.n === place)?.win
      if (!win) throw Error('I can only see ' + list.length + ' ' + app + ' window' + (list.length === 1 ? '' : 's') + '. By number: ' + await offer() + '.')
      chosen.push({ win, ...places.length > 1 && { place } })
    }
    return chosen
  }
  const named = words && windows.filter(w => (w.title + '\n' + started(w)).toLowerCase().includes(words)).sort((a, b) => a.order - b.order)[0]
  if (named) return [{ win: named }]
  // Guessing the front one would watch the wrong window without a word.
  throw Error((which ? 'No ' + app + ' window is called ' + JSON.stringify(which) : app + ' has ' + windows.length + ' windows') +
    '. By number: ' + await offer() + '. Give the number, last, current or all.')
}

export function watchBridge(access: Access): WatchHost {
  const list = async (app: AppInfo) => {
    const { windows } = await access.call<{ windows: WindowInfo[] }>('liveWindows', { app: String(app.pid) })
    if (!Array.isArray(windows) || windows.some(w => !isFrame(w.frame) || !w.id)) throw Error('Invalid accessibility window data.')
    return windows
  }
  async function readWindow(app: AppInfo, win: WindowInfo, query?: string) {
    const read = await access.call<WatchTree>('tree', { app: String(app.pid), max_nodes: liveNodes,
      ...query && { window: query } }).catch(() => undefined)
    if (read && typeof read.text === 'string' && !read.refused && (read.window === undefined || read.window === win.title)) return read
  }
  async function label(app: AppInfo, windows: WindowInfo[], win: WindowInfo) {
    const same = windows.filter(w => w.title === win.title).length > 1
    if (same && win.order !== 0) return
    const read = await readWindow(app, win, same ? undefined : win.title)
    if (read && !hasPasswordField(read.text)) return access.mask(win.title.slice(0, 60), app)
  }
  async function photograph(win: WatchedWindow, app: AppInfo, query?: string): Promise<Look | undefined> {
    if (!access.reader || !await access.pictureSafe(app)) return
    await mkdir(access.dir, { recursive: true })
    const out = join(access.dir, randomUUID() + '.jpg')
    try {
      const shot = await access.call<{ window?: number; frame?: Frame }>('shot', { app: String(win.pid), out, max: 1600, ...query && { window: query } })
      // Titles can repeat. Where the picture was taken says whose it is.
      if (!isFrame(shot.frame) || shot.frame.some((n, i) => Math.abs(n - win.frame[i]!) > 2)) return
      win.number = shot.window
      const hash = createHash('sha1').update(await readFile(out)).digest('base64')
      const known = win.seen?.find(s => s.hash === hash)
      if (known) return { ...known.look, title: win.title }
      const boxes = await access.reader.read(out)
      if (!boxes.length) return
      const look = pictureLook(win.title, boxes)
      look.lines = look.lines.map(line => access.mask(line, app))
      win.seen = [{ hash, look }, ...win.seen ?? []].slice(0, 4)
      return look
    } finally { await unlink(out).catch(() => undefined) }
  }
  async function allowed(name: string) {
    const app = await access.lookup(name)
    if (!app?.pid) throw Error((name || 'The app') + ' isn’t open.')
    const no = access.refusal(app)
    if (no) throw Error(no)
    return { ...app, pid: app.pid }
  }
  const host: WatchHost = {
    free: access.free,
    async windows(name, last) {
      const app = await allowed(name)
      const windows = await list(app)
      const { list: own, numbered } = placed(windows, last, app.name)
      const front = frontOf(windows)
      const text = (value: string | undefined) => value && access.mask(value.slice(0, 60), app)
      const shown: Listed[] = await Promise.all(own.slice(0, 16).map(async ({ win, n, has, place }) =>
        ({ n, app: app.name, title: await label(app, windows, win), has: text(has), place, ...win === front && { current: true } })))
      // Other apps count along only while this one keeps the shared numbers.
      if (numbered) shown.push(...describeWindows(last).filter(w => w.app !== app.name).map(w => ({ ...w, has: text(w.has) })))
      return { app: app.name, windows: shown.sort((a, b) => a.n - b.n).slice(0, 16) }
    },
    async find(name, which, last, running, only) {
      const shared = last.length > 1 && NUMBERS.test(which) && !only ? describeWindows(last).filter(w => numbersIn(which).includes(w.n)) : []
      const apps = [...new Set(shared.map(w => w.app))]
      // Numbers that reach into other apps. Each app keeps its own rules.
      if (shared.length === numbersIn(which).length && (apps.length > 1 || apps[0] && apps[0] !== (await allowed(name)).name)) {
        const found = []
        for (const app of apps) {
          const own = shared.filter(w => w.app === app)
          for (const one of await host.find(app, own.map(w => w.n).join(' '), last, running, true))
            found.push({ ...one, ...shared.length > 1 && { place: one.place ?? own[0]!.n } })
        }
        return found
      }
      const app = await allowed(name)
      const windows = await list(app)
      const found = []
      const chosen = await choose(windows, which, last, app.name, win => label(app, windows, win), running)
      for (const { win: { id, frame }, place } of chosen.slice(0, WATCH_MOST)) {
        const window: WatchedWindow = { app: app.name, pid: app.pid, id, title: '', frame, ...app.pictureOnly && { picture: true } }
        const look = await host.look(window)
        const which = place ? 'window ' + place : 'that window'
        if (look === 'gone') throw Error(which + ' just closed.')
        if (look === 'private') throw Error('I can’t watch a window with a password field.')
        if ('unread' in look) throw Error('I can’t read what ' + which + ' shows, so I couldn’t tell when it ends.')
        found.push({ window, look, place })
      }
      return found
    },
    async look(win) {
      const unread: Glance = { unread: true, title: win.title }
      const app = await access.lookup(String(win.pid))
      if (app?.name !== win.app) return 'gone'
      if (access.refusal(app)) return unread
      const windows = await list(app).catch(() => undefined)
      if (!windows) return unread
      let now = windows.find(w => w.id === win.id)
      // The helper forgets ids in a very long session. The same place and
      // title is the same window, as long as there is only one.
      const moved = now ? [] : windows.filter(w => w.title === win.title && isDeepStrictEqual(w.frame, win.frame))
      if (moved.length === 1) now = moved[0]
      if (!now) {
        // A window on another desktop leaves the list too, but still exists.
        if (win.number !== undefined) {
          const { gone } = await access.call<{ gone?: boolean }>('window', { window: win.number })
          return gone ? 'gone' : unread
        }
        win.missing = (win.missing ?? 0) + 1
        return win.missing > 1 ? 'gone' : unread
      }
      win.missing = 0
      const shared = windows.filter(w => w.title === now.title).length > 1
      // Two windows with one title: only the front one can be told apart.
      const query = shared ? undefined : now.title
      if (shared && now.order !== 0) return unread
      const read = await readWindow(app, now, query)
      if (!read) return unread
      if (hasPasswordField(read.text)) {
        win.title = ''
        win.seen = undefined
        return 'private'
      }
      Object.assign(win, { id: now.id, frame: now.frame, title: access.mask(now.title.slice(0, 100), app) })
      unread.title = win.title
      if (!win.picture) {
        const { clipped, ...look } = treeLook(win.title, access.mask(read.text, app))
        if (!clipped && (read.textAvailable ?? usable(read.text)) && look.lines.length) return look
        const picture = await photograph(win, app, query).catch(() => undefined)
        // Once it takes a picture to read it, the list is not worth asking for.
        if (picture) win.picture = true
        return picture ?? (look.lines.length && !clipped ? look : unread)
      }
      return await photograph(win, app, query).catch(() => undefined) ?? unread
    }
  }
  return host
}

const minute = 60_000
export const WATCH_LIMIT = 20 * minute
export const WATCH_MOST = 8
const LOST = 5 * minute
const EVERY = 3000

export type Outcome = Pick<Ending, 'lines' | 'said'> & {
  state: 'finished' | 'failed' | 'stopped'
  by: Ending['by'] | 'title' | 'closed' | 'timeout' | 'lost' | 'private'
  /** The line on screen that shows it. */
  shows?: string
}

/** What one watch has seen. It outlives a dropped connection. */
export class Watch {
  readonly progress = new WindowProgress()
  readonly since = Date.now()
  next = 0
  private read = Date.now()
  private title?: string
  private renamed?: { title: string; at: number }
  constructor(readonly window: WatchedWindow, look: Look, /** What runs there, in a few words. */ readonly name: string) {
    this.take(look)
  }

  take(glance: Glance, now = Date.now()): Outcome | undefined {
    const { lines } = this.progress
    if (glance === 'gone') return { state: 'stopped', by: 'closed', said: false, lines }
    if (glance === 'private') return { state: 'stopped', by: 'private', said: false, lines: [] }
    let end: Ending | undefined
    if ('unread' in glance) {
      // It can't be told apart from its neighbours any more. A new title that
      // stays, shared with a window at rest, is still worth something.
      if (this.title === undefined || glance.title === this.title) this.renamed = undefined
      else if (this.renamed?.title !== glance.title) this.renamed = { title: glance.title, at: now }
      else if (now - this.renamed.at >= 4 * EVERY) return { state: 'finished', by: 'title', said: false, lines: [] }
    } else {
      this.read = now
      this.title = glance.title
      this.renamed = undefined
      end = this.progress.see(glance, now)
    }
    if (end) return { ...end, shows: outcomeLine(end.lines, end.state) }
    if (now - this.read >= LOST) return { state: 'stopped', by: 'lost', said: false, lines }
    if (now - this.since >= WATCH_LIMIT) return { state: 'stopped', by: 'timeout', said: false, lines }
  }
}

// One window at a time, seconds apart, and never while the user or Helm needs the
// Mac. The pause also grows with the cost of a look, so a watch can never use
// more than a fortieth of the time, however slow the app is to answer.
export class Watcher {
  private timer?: ReturnType<typeof setTimeout>
  private closed = false
  private running = false
  constructor(private readonly host: WatchHost, private readonly watches: () => Watch[],
    private readonly idle: () => boolean, private readonly ended: (watch: Watch, outcome: Outcome) => void) {}

  wake() {
    clearTimeout(this.timer)
    if (this.closed || this.running) return
    const list = this.watches()
    if (!list.length) return
    const due = Math.max(250, Math.min(...list.map(w => w.next)) - Date.now())
    this.timer = setTimeout(() => void this.poll(), due)
  }

  private async poll() {
    const watch = this.watches().sort((a, b) => a.next - b.next)[0]
    if (!watch || this.closed) return
    if (!this.idle() || !this.host.free(watch.window)) {
      watch.next = Date.now() + 500
      return this.wake()
    }
    this.running = true
    const start = performance.now()
    const glance = await this.host.look(watch.window).catch((): Glance => ({ unread: true, title: watch.window.title }))
    this.running = false
    const took = performance.now() - start
    // Older watches and pictures can wait a little longer.
    const age = Date.now() - watch.since
    const pace = EVERY * (watch.window.picture ? 1.6 : 1) * (age > 5 * minute ? 2 : 1)
    watch.next = Date.now() + Math.min(30_000, Math.max(pace, took * 40))
    if (this.closed) return
    if (this.watches().includes(watch)) {
      const outcome = watch.take(glance)
      if (outcome) this.ended(watch, outcome)
    }
    this.wake()
  }

  close() {
    this.closed = true
    clearTimeout(this.timer)
  }
}
