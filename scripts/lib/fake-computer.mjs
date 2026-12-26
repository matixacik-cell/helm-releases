#!/usr/bin/env node
// @ts-check
/**
 * FakeComputer: the same JSON-lines protocol as the native helper (Tinihero Computer.app,
 * src/main/computer/native), with scripted apps, so tests never touch the user's Mac.
 *
 *   in process:  const fake = new FakeComputer(); await fake.handle({ id: 1, cmd: 'tree', app: 'Mail' })
 *   as a helper: HELM_COMPUTER_HELPER=scripts/lib/fake-computer.mjs (Helm runs it on its Electron as Node)
 *
 * Apps: Finder (Downloads: report.pdf, notes.txt; File > Move to Trash), TextEdit (Untitled),
 * Mail (New Message: To, Subject, body, Send), Safari (Sign in: Email, Password (secure), Sign in),
 * System Settings (Wi-Fi switch), the Dock, Notes. Actions change the scripted state (typing fills the
 * focused field, Send empties the message, Move to Trash removes the row, ⌘S in TextEdit opens
 * a Save sheet). `wait_for` on a label that never comes waits (Esc / abort ends it).
 *
 * Browser is a real Chrome window in small: the same window (1536x1006 at 169,33,
 * photographed as 1280x838), the same three links where they were, and the same fault: a click sent to the app only
 * makes it show the hover (the link's address in the preview bubble, a tooltip); a real click follows the link.
 * `fake.browser().mode` picks the fault: 'real' (only a real click works), 'key' (a click works once the window has
 * the keyboard; set `.key = false` and the first click only hands it over), 'late' (it works, but the page answers
 * only at the next call), 'never' (not even a real click) or 'fine'. `.ticking = true`: its tab's memory figure moves with every call. `fake.noWarp = true`: the last resort is switched off, as in the native tests.
 *
 * Env: HELM_COMPUTER_FAKE_PERMS=none|ax|all (default all), HELM_COMPUTER_FAKE_STATE=<json file>
 * ({perms, settings, closed}: read on every call, so a test can flip permissions, close System Settings
 * or say which apps are not running),
 * `desk` = the everyday apps of fake-desk.mjs instead, from the next `reset` on,
 * HELM_COMPUTER_FAKE_LOG=<file>
 * (every executed action, one JSON line each), HELM_COMPUTER_FAKE_SLOW_MS (delay per action),
 * HELM_COMPUTER_FAKE_CLOSED=Notes,Mail (apps that are not running until open_app starts them).
 *
 * Like the real helper, a batch with no `app` has NO target app until an action gives it one
 * (open_app, focus_app, an id): `menu` then fails with "menu needs the app", keys and typing go to
 * the app in front. Sketchpad's "Caption" field never takes typed text (an app that ignores typing).
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { pathToFileURL } from 'node:url'
import { EventEmitter } from 'node:events'
import { DESK_WINDOW, deskPicture, editKey, insert, layout, makeDesk } from './fake-desk.mjs'

const features = { version: '5', capabilities: { grab: true, whole: true, pixels: true, typing: true, user_input: true, settle: 'events', time: true, watch: true } }
const timed = (obj) => ({ ...obj, time_ms: performance.now() })

/** @typedef {{ id: string, role: string, label?: string, value?: string, secure?: boolean, focused?: boolean, selected?: boolean, children?: El[], dialogText?: string, press?: string, frame?: number[], href?: string, tip?: string }} El */

/** A real Chrome window window, and the picture Helm took of it. */
export const BROWSER_WINDOW = { frame: [169, 33, 1536, 1006], width: 1280, height: 838 }
/** A spot in that picture -> the screen (what the helper is told to click). */
const onScreen = (x, y, w, h) => [169 + x * 1.2, 33 + y * 1.2, w * 1.2, h * 1.2].map((n) => Math.round(n * 10) / 10)

/** A field's value as the helper reports it: a web address loses its sign-in, query and fragment (forms.swift pageAddress). */
const shown = (value) => /^https?:\/\/[^/?#\s]/i.test(value) ? value.replace(/^(https?:\/\/)[^/?#]*@/i, '$1').replace(/[?#].*$/s, '') : value

let nextId = 1
/** @param {string} role @param {string} [label] @param {Partial<El>} [extra] @returns {El} */
const el = (role, label, extra = {}) => ({ id: `e${nextId++}`, role, ...(label !== undefined ? { label } : {}), ...extra })

/**
 * HELM_COMPUTER_FAKE_BIG=1 (scripts/bench-computer.mjs): Notes and TextEdit get a realistic amount of
 * interface (a toolbar, a sidebar of rows), so a tree is as long as a real app's (~50 lines).
 * @param {{ name: string, root: El }[]} apps
 */
function bigger(apps) {
  if (!process.env.HELM_COMPUTER_FAKE_BIG) return apps
  for (const a of apps) {
    if (a.name !== 'Notes' && a.name !== 'TextEdit') continue
    const tools = ['Bold', 'Italic', 'Underline', 'Font', 'Align Left', 'Center', 'Align Right', 'Bullets', 'Table', 'Share', 'Search', 'Lock'].map((l) => el('AXButton', l))
    const rows = Array.from({ length: 34 }, (_, i) => el('AXRow', `${['Groceries', 'Meeting notes', 'Ideas', 'Trip plan'][i % 4]} ${i + 1} · ${(i % 27) + 1} Oct`))
    a.root.children = [el('AXToolbar', undefined, { children: tools }), el('AXOutline', 'Items', { children: rows }), ...(a.root.children ?? [])]
  }
  return apps
}

// An opt-in desktop for spoken requests. Keep the existing Safari password
// fixture and Browser click tests unchanged on the ordinary test desktop.
function drawingSurface() {
  return [el('AXButton', 'Pencil', { press: 'pen' }),
    el('AXCanvas', undefined, { frame: [410, 220, 560, 300] })]
}

/** What an address shows when pages take their time: a video site, a drawing page, or search results. */
function sitePage(address) {
  if (/youtu|vimeo|video/i.test(address)) return { title: 'YouTube', children: [
    el('AXTextField', 'Search', { value: '' }), ...['Home', 'Shorts', 'Subscriptions', 'You', 'History'].map((n) => el('AXLink', n)),
    ...Array.from({ length: 36 }, (_, i) => [el('AXLink', `A video about lamps, part ${i + 1}, 12 minutes`), el('AXLink', `Channel ${i + 1}`), el('AXStaticText', `${i + 3}K views · ${i + 1} days ago`)]).flat()] }
  if (/paint|sketch|draw|kleki|canvas|whiteboard|aggie/i.test(address)) return { title: 'Untitled - Paint', children: drawingSurface() }
  return { title: address + ' - Search', children: [el('AXLink', address + ' · More results')] }
}

function addLiveApps(apps) {
  apps.find(a => a.name === 'Sketchpad').root.children.push(...drawingSurface(),
    el('AXSlider', 'Width', { frame: [400, 180, 60, 20], value: '0' }),
    el('AXButton', 'File', { frame: [500, 180, 60, 20] }),
    el('AXButton', 'Folder', { frame: [700, 180, 60, 20] }))
  const notes = apps.find(a => a.name === 'Notes')
  notes.root.children.push(el('AXOutline', 'Notes', { children:
    ['Weekend · Saturday', 'Weekend · Sunday', 'Budget · January', 'Budget · March'].map(name => el('AXRow', name)) }))
  for (const [name, bundleId, pid] of [['Google Chrome', 'com.google.Chrome', 110], ['Spotify', 'com.spotify.client', 111], ['Discord', 'com.hnc.Discord', 112]]) {
    apps.push({ name, bundleId, pid, window: name, menus: {}, root: el('AXWindow', name, { children: [] }) })
  }
  for (const app of apps.filter(a => ['Google Chrome', 'Safari'].includes(a.name))) {
    app.window = 'New Tab'
    app.address = el('AXTextField', app.name === 'Safari' ? 'Smart Search Field' : 'Address and search bar', { value: '' })
    app.root = el('AXWindow', app.window, { children: [
      el('AXToolbar', undefined, { children: [app.address] }), el('AXWebArea', app.window)
    ] })
  }
}

function makeApps(live = false) {
  nextId = 1
  const apps = bigger([
    {
      name: 'Finder', bundleId: 'com.apple.finder', pid: 101,
      window: 'Downloads',
      menus: { File: ['New Folder', 'Move to Trash'], Finder: ['Empty Trash…'] },
      root: el('AXWindow', 'Downloads', { children: [
        el('AXToolbar', undefined, { children: [el('AXButton', 'Back'), el('AXButton', 'Forward')] }),
        el('AXOutline', 'Files', { children: [el('AXRow', 'report.pdf · 120 KB', { selected: true }), el('AXRow', 'notes.txt · 2 KB')] })
      ] })
    },
    {
      name: 'TextEdit', bundleId: 'com.apple.TextEdit', pid: 102,
      window: 'Untitled',
      menus: { File: ['New', 'Save…', 'Save As…', 'Close'] },
      root: el('AXWindow', 'Untitled', { children: [el('AXTextArea', 'Document', { value: '', focused: true })] })
    },
    {
      name: 'Mail', bundleId: 'com.apple.mail', pid: 103,
      window: 'New Message',
      menus: { Message: ['Send', 'Reply'] },
      root: el('AXWindow', 'New Message', { children: [
        el('AXTextField', 'To', { value: 'dad@example.com' }),
        el('AXTextField', 'Subject', { value: '' }),
        el('AXTextArea', 'Message', { value: '', focused: true }),
        el('AXButton', 'Send', { press: 'send' })
      ] })
    },
    {
      name: 'Safari', bundleId: 'com.apple.Safari', pid: 104,
      window: 'Sign in',
      menus: { File: ['New Window'] },
      root: el('AXWindow', 'Sign in', { children: [
        el('AXWebArea', 'Sign in', { children: [
          el('AXTextField', 'Email', { value: '' }),
          el('AXTextField', 'Password', { secure: true, value: '' }),
          el('AXButton', 'Sign in')
        ] })
      ] })
    },
    {
      name: 'System Settings', bundleId: 'com.apple.systempreferences', pid: 105,
      window: 'Wi-Fi',
      menus: {},
      root: el('AXWindow', 'Wi-Fi', { children: [el('AXCheckBox', 'Wi-Fi', { value: '1', press: 'toggle' })] })
    },
    {
      name: 'Dock', bundleId: 'com.apple.dock', pid: 107,
      window: '',
      menus: {},
      root: el('AXWindow', '', { children: [el('AXList', 'Dock', { children: [el('AXDockItem', 'Finder'), el('AXDockItem', 'Notes'), el('AXDockItem', 'Helm')] })] })
    },
    {
      name: 'Notes', bundleId: 'com.apple.Notes', pid: 106,
      window: 'Notes',
      menus: { File: ['New Note'] },
      root: el('AXWindow', 'Notes', { children: [el('AXButton', 'New Note', { press: 'new-note' }), el('AXTextArea', 'Note', { value: '' })] })
    },
    {
      // Links on a school page (their places are given in picture pixels).
      name: 'Browser', bundleId: 'com.example.browser', pid: 109,
      window: 'Domov - Učebňa',
      menus: {},
      mode: 'real',
      key: true,
      root: el('AXWindow', 'Domov - Učebňa', { children: [
        el('AXToolbar', undefined, { children: [el('AXButton', 'Reload'), el('AXTab', 'Domov - Učebňa - Memory usage - 158 MB')] }),
        el('AXWebArea', 'Domov - Učebňa', { children: [
          el('AXLink', 'Domov', { frame: onScreen(11, 165, 229, 40), href: 'https://classroom.google.com/u/6/h', page: 'Domov - Učebňa' }),
          el('AXLink', 'Kalendár', { frame: onScreen(11, 205, 229, 40), href: 'https://classroom.google.com/u/6/calendar/this-week/course/all', page: 'Kalendár - Učebňa' }),
          el('AXLink', 'Školská úloha Licencie Trieda INF 2', { frame: onScreen(277, 237, 976, 44), href: 'https://classroom.google.com/u/6/c/Q291cnNlMTIzNDU2/a/VGFzazEyMzQ1Njc4/details', tip: 'Licencie', page: 'Licencie - Učebňa' }),
          el('AXButton', 'Pomocník', { frame: onScreen(1236, 794, 24, 24), axless: true })
        ] })
      ] })
    },
    {
      // Follow-up 8: an app accessibility cannot press and that ignores events sent to its process.
      name: 'Sketchpad', bundleId: 'com.example.sketchpad', pid: 108,
      window: 'Drawing',
      menus: {},
      root: el('AXWindow', 'Drawing', { children: [el('AXButton', 'Canvas', { axless: true, value: 'empty' }), el('AXButton', 'Blank margin', { axless: true, inert: true, value: 'empty' }), el('AXTextField', 'Caption', { value: '', deaf: true })] })
    }
  ])
  if (live) addLiveApps(apps)
  return apps
}

const SHORT = { AXDockItem: 'dockitem', AXList: 'list', AXButton: 'button', AXTextField: 'textfield', AXTextArea: 'textarea', AXRow: 'row', AXOutline: 'outline', AXToolbar: 'toolbar', AXCheckBox: 'checkbox', AXWebArea: 'web', AXSheet: 'sheet', AXStaticText: 'text', AXTabGroup: 'tabs' }

/** The real helper's cut (tree.swift `clip`): a label keeps 80 characters, a value 120. */
const quote = (s, n) => JSON.stringify(s.length <= n ? s : s.slice(0, n - 1) + '…')

/** @param {El} e */
function line(e) {
  const role = e.secure ? 'password' : SHORT[/** @type {keyof typeof SHORT} */ (e.role)] ?? e.role.replace(/^AX/, '').toLowerCase()
  const parts = [`${e.id} ${role}`]
  if (role === 'canvas' && e.frame) parts.push(e.frame[2] + 'x' + e.frame[3])
  if (e.label) parts.push(quote(e.label, 80))
  if (e.secure) parts.push('(password field)')
  else if (e.role === 'AXCheckBox') parts.push(e.value === '1' ? 'on' : 'off')
  else if (e.value !== undefined) parts.push(`= ${quote(shown(e.value), e.whole ? Infinity : 120)}`)
  if (e.focused) parts.push('focused')
  if (e.selected) parts.push('selected')
  return parts.join(' ')
}

export class FakeComputer {
  /** @param {{ live?: boolean, sites?: { load?: number, read?: number }, perms?: string, logFile?: string, slowMs?: number, stateFile?: string, closed?: string[], desk?: string }} [opts] */
  constructor(opts = {}) {
    // The everyday desk can also look through a whole window, like the real helper.
    this.features = opts.desk || process.env.HELM_COMPUTER_FAKE_DESK ? { ...features, capabilities: { ...features.capabilities, find: true } } : features
    this.liveApps = opts.live ?? !!process.env.HELM_COMPUTER_FAKE_LIVE
    /**
     * Web pages that take their time (with `live`): a page is there `load` ms after Return, a whole read of a window
     * costs `read` ms (the real helper on a video site: 75 ms, 240 ms while the browser is busy).
     */
    this.sites = opts.sites ?? (process.env.HELM_COMPUTER_FAKE_SITES ? JSON.parse(process.env.HELM_COMPUTER_FAKE_SITES) : null)
    this.apps = makeApps(this.liveApps)
    // The job is in the browser, and most Macs have no sketch app to flee to.
    if (this.sites) this.apps = this.apps.filter(a => a.name !== 'Sketchpad')
    /** Apps that are not running yet (lower-case names): open_app starts them. */
    this.closed = new Set((opts.closed ?? []).map((n) => n.trim().toLowerCase()).filter(Boolean))
    /** false: screenshots do not say where they were taken (an older helper, Windows). */
    this.strokes = []
    this.dragResults = []
    this.pictureCount = 0
    this.pixels = { answer: 'changed' }
    this.moved = new Set()
    this.typing = null
    this.batches = 0
    /** Where the picture shows the paper, when the named canvas is something else. @type {number[] | null} */
    this.paper = null
    this.pen = true
    this.buttonDown = false
    this.frames = opts.frames ?? true
    /** Pictures held by name, and the user's clipboard. `takesPictures = false`: an app that ignores a pasted picture, `'read'`: only a clipboard manager looked at
* it. */
    this.shelf = new Map()
    this.clipboard = 'his own words'
    this.takesPictures = true
    /** Window id -> where it is now (null = closed). Tests move, resize and close windows here. */
    this.windowFrames = new Map()
    this.perms = opts.perms ?? 'all'
    this.stateFile = opts.stateFile
    this.settingsOpen = true
    this.logFile = opts.logFile
    this.slowMs = opts.slowMs ?? 0
    this.front = this.apps[0]
    /** @type {Record<string, unknown>[]} */
    this.log = []
    /** @type {Map<number, string[]>} */
    this.last = new Map()
    this.abortGen = 0
    this.pulses = new EventEmitter()
    /** @type {(e: object) => void} */
    this.onEvent = () => {}
    if (opts.desk) this.putDesk(opts.desk)
  }

  /** The everyday apps, all new (fake-desk.mjs). `n`: which fresh Mac this is. */
  putDesk(page, n = 1) {
    this.desk = makeDesk(el, page, n)
    this.apps = this.desk.apps
    this.closed = new Set(this.apps.filter((a) => a.closed).map((a) => a.name.toLowerCase()))
    this.clipboard = ''
    this.chosen = ''
    this.windowFrames.clear()
    this.front = this.wasFront = this.apps[0]
    this.before = null
    this.record({ fresh: n })
  }

  /** ⌘S / File > Save: the Save sheet, its name field focused and selected (once saved, it just saves). */
  saveCommand(app) {
    if (app.savedAs) {
      this.record({ saved: app.savedAs })
      return
    }
    if (app.root.children.some((c) => c.role === 'AXSheet')) return
    const name = el('AXTextField', 'Save As', { value: 'Untitled', preselected: true })
    app.root.children.push(el('AXSheet', 'Save', { dialogText: 'Save As: Untitled', children: [name, el('AXButton', 'Cancel'), el('AXButton', 'Save')] }))
    this.setFocus(app, name)
  }

  /** The Save button (or Return on the sheet): the file really is written (HELM_COMPUTER_FAKE_SAVE_DIR), the sheet closes. */
  saveDocument(app, sheet) {
    const field = sheet.children.find((c) => c.role === 'AXTextField')
    const name = String(field?.value || 'Untitled').replace(/[/\\]/g, '-')
    const file = /\.\w+$/.test(name) ? name : `${name}.rtf`
    const doc = app.root.children.find((c) => c.role === 'AXTextArea')
    app.root.children = app.root.children.filter((c) => c !== sheet)
    app.window = file
    app.savedAs = file
    if (doc) this.setFocus(app, doc)
    const dir = process.env.HELM_COMPUTER_FAKE_SAVE_DIR
    if (dir) {
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, file), String(doc?.value ?? ''))
    }
    this.record({ saved: file })
  }

  /** @param {string | undefined} q @param {boolean} [evenClosed] open_app also finds an app that is not running */
  findApp(q, evenClosed = false) {
    const s = (q ?? '').trim().toLowerCase()
    if (!s || s === 'frontmost') return this.front
    const a = this.apps.find((x) => x.bundleId.toLowerCase() === s || x.name.toLowerCase() === s || String(x.pid) === s) ?? this.apps.find((x) => x.name.toLowerCase().startsWith(s))
    if (!a || (!evenClosed && this.closed.has(a.name.toLowerCase()))) throw new Error(`"${q}" is not open. Use open_app to start it, or apps to see what is open.`)
    return a
  }

  /** @returns {{ e: El, app: any, parent: El | null } | null} */
  find(id) {
    for (const app of this.apps) {
      /** @param {El} e @param {El | null} parent @returns {any} */
      const walk = (e, parent) => {
        if (e.id === id) return { e, app, parent }
        for (const c of e.children ?? []) {
          const r = walk(c, e)
          if (r) return r
        }
        return null
      }
      const r = walk(app.root, null)
      if (r) return r
    }
    return null
  }

  appInfo(a) {
    return { name: a.name, bundleId: a.bundleId, pid: a.pid }
  }

  /** The Browser app (tests set `.mode` and `.key`). */
  browser() {
    return this.apps.find((a) => a.name === 'Browser')
  }

  /** Where that app's window is: a real Chrome window for Browser, a plain window for the rest. */
  windowOf(a) {
    const id = a.pid * 10
    if (!this.windowFrames.has(id)) this.windowFrames.set(id, a.name === 'Browser' ? [...BROWSER_WINDOW.frame] : this.desk ? [...DESK_WINDOW] : [360, 140, 640, 400])
    return { id, frame: this.windowFrames.get(id) }
  }

  /** What an app has at a screen point (only elements that say where they are). */
  at(app, x, y) {
    if (this.desk) layout(app)
    /** @param {El} e @param {El | null} parent @returns {any} */
    const walk = (e, parent) => {
      for (const c of e.children ?? []) {
        const r = walk(c, e)
        if (r) return r
      }
      const f = e.frame
      return f && x >= f[0] && y >= f[1] && x <= f[0] + f[2] && y <= f[1] + f[3] ? { e, app, parent } : null
    }
    return walk(app.root, null)
  }

  /** The pointer is over that link now: the preview bubble shows its address, the page its tooltip. */
  hover(app, e) {
    const web = app.root.children.find((c) => c.role === 'AXWebArea')
    const bubble = app.root.children.find((c) => c.preview)
    if (bubble) bubble.label = e.href
    else app.root.children.push(el('AXStaticText', e.href, { preview: true }))
    if (web) web.children = web.children.filter((c) => !c.tooltip)
    if (web && e.tip) web.children.push(el('AXStaticText', e.tip, { tooltip: true }))
  }

  /** The link was followed: a new page. */
  follow(app, e) {
    app.window = e.page ?? e.label
    app.root.label = app.window
    app.root.children = [app.root.children[0], el('AXWebArea', app.window, { children: [el('AXHeading', e.tip ?? e.label), el('AXLink', 'Príloha: Microsoft Word: Pracovny_list.docx', { frame: onScreen(270, 300, 247, 68), href: 'https://drive.google.com/file/d/1vB/view' })] })]
  }

  /** @returns {string[]} */
  lines(a) {
    const out = []
    /** @param {El} e @param {number} d */
    const walk = (e, d) => {
      out.push('  '.repeat(d) + line(e))
      for (const c of e.children ?? []) walk(c, d + 1)
    }
    for (const c of a.root.children ?? []) walk(c, 0)
    return out
  }

  render(a) {
    const focused = this.focused(a)
    return [`${a.name} · window ${JSON.stringify(a.window)}${focused ? ` · focused ${focused.id}` : ''}`, ...this.lines(a)].join('\n')
  }

  /** The words of the texts the list cuts, like native/whole.swift. */
  wholeTexts(e) {
    const area = e.role === 'AXTextArea'
    const text = area ? e.value : ['AXStaticText', 'AXHeading', 'AXGroup'].includes(e.role) ? e.label : undefined
    const own = text && !e.secure && text.length > (area ? 120 : 80) ? [{ id: e.id, text: text.slice(0, 4000), ...(text.length > 4000 ? { after: true } : {}) }] : []
    return [...own, ...(e.children ?? []).flatMap((c) => this.wholeTexts(c))]
  }

  focused(a) {
    /** @type {El | null} */
    let hit = null
    /** @param {El} e */
    const walk = (e) => {
      if (e.focused) hit = e
      for (const c of e.children ?? []) walk(c)
    }
    walk(a.root)
    return hit
  }

  setFocus(a, target) {
    /** @param {El} e */
    const walk = (e) => {
      e.focused = e === target
      for (const c of e.children ?? []) walk(c)
    }
    walk(a.root)
  }

  diff(a, before, state = a) {
    const after = this.lines(a).map((l) => l.trim())
    if (!before) return this.render(a)
    const id = (l) => l.split(' ')[0]
    const old = new Map(before.map((l) => [id(l), l]))
    const neu = new Map(after.map((l) => [id(l), l]))
    const out = []
    // Like the real helper: a new window title is reported first.
    if (state.reported !== undefined && state.reported !== a.window) out.push(`Now in ${a.name} · window ${JSON.stringify(a.window)}`)
    state.reported = a.window
    const added = after.filter((l) => !old.has(id(l)))
    const changed = after.filter((l) => old.has(id(l)) && old.get(id(l)) !== l)
    const gone = before.filter((l) => !neu.has(id(l)))
    // Cut like the real one (native/tree.swift `diff`), on the everyday desk only.
    const most = (list, n, more = '') => (this.desk && list.length > n ? [...list.slice(0, n), `  … ${list.length - n} more${more}`] : list)
    if (added.length) out.push(`New (${added.length}):`, ...most(added.map((l) => `  ${l}`), 25, ' (read the tree to see all)'))
    if (changed.length) out.push('Changed:', ...most(changed.map((l) => `  ${l}   (was: ${old.get(id(l))?.slice(id(l).length + 1)})`), 10))
    if (gone.length) out.push(`Gone (${gone.length}): ${this.desk && gone.length > 6 ? gone.slice(0, 6).join('; ') + '; …' : gone.join('; ')}`)
    const focus = after.find(l => l.endsWith(' focused'))
    if (focus && !before.some(l => id(l) === id(focus) && l.endsWith(' focused'))) out.push(`Focus: ${focus}`)
    return out.length ? out.join('\n') : 'Nothing changed on screen.'
  }

  record(entry) {
    if (this.desk) entry = { ...entry, at: Date.now(), desk: this.desk.state() }
    this.log.push(entry)
    if (this.logFile) {
      try {
        mkdirSync(dirname(this.logFile), { recursive: true })
        appendFileSync(this.logFile, `${JSON.stringify(entry)}\n`)
      } catch {}
    }
  }

  describe(e, app, parent) {
    const n = Number(e.id.slice(1)) || 0
    // A made-up place on screen (Helm's cursor glides there): a grid inside the app's window.
    const frame = [380 + (n % 5) * 130, 200 + (Math.floor(n / 5) % 6) * 64, 110, 28]
    const d = { id: e.id, role: e.role, subrole: e.secure ? 'AXSecureTextField' : '', label: e.label ?? null, secure: !!e.secure, enabled: true, app: this.appInfo(app), window: app.window, frame: e.frame ?? frame, ...(e.role === 'AXLink' ? { link: true } : {}) }
    if (!e.secure && e.value !== undefined) d.value = this.desk ? shown(e.value).slice(0, 200) : shown(e.value)
    if (parent?.role === 'AXSheet') d.dialog = { kind: 'sheet', text: parent.dialogText ?? '' }
    return d
  }

  // Test events bypass the command queue, just like input/AX callbacks during a real wait.
  pulse(app) {
    this.pulses.emit(String(app.pid))
    const watch = this.watch
    if (watch?.app !== app || watch.timer) return
    watch.timer = setTimeout(() => {
      watch.timer = null
      const delta = this.diff(app, watch.before, watch)
      if (delta === 'Nothing changed on screen.') return
      watch.before = this.lines(app).map(l => l.trim())
      const changes = Buffer.byteLength(delta) > 2048 ? Buffer.from(delta).subarray(0, 2000).toString() + '\n… more changes (read the tree)' : delta
      this.onEvent(timed({ event: 'changes', app: this.appInfo(app), changes, focused: this.focused(app)?.id ?? null }))
    }, 51)
  }

  async nextChange(app, ms, gen) {
    if (gen !== this.abortGen) throw ABORTED
    await new Promise(resolve => {
      const wake = () => {
        clearTimeout(timer)
        this.pulses.off(String(app.pid), wake)
        this.pulses.off('abort', wake)
        resolve()
      }
      const timer = setTimeout(wake, ms)
      this.pulses.once('abort', wake)
      this.pulses.once(String(app.pid), wake)
    })
    if (gen !== this.abortGen) throw ABORTED
  }

  async settle(app, cap, gen) {
    const end = performance.now() + cap
    while (performance.now() < end) {
      const start = performance.now()
      await this.nextChange(app, Math.min(30, end - start), gen)
      if (performance.now() - start >= 29) break
    }
  }

  /** One request -> one response object (the same shapes as the Swift helper). */
  async handle(req, gen = this.abortGen) {
    const id = req.id ?? null
    const t0 = performance.now()
    try {
      if (req.cmd === 'abort') {
        this.abortGen++
        this.pulses.emit('abort')
        return timed({ id, ok: true, result: { aborted: true } })
      }
      // An abort read after this request was read stops it (like the real helper).
      if (this.abortGen !== gen) throw ABORTED
      const result = await this.run(req, gen)
      return timed({ id, ok: true, result, ms: Math.round((performance.now() - t0) * 10) / 10 })
    } catch (err) {
      if (err === ABORTED) return timed({ id, ok: false, error: 'Stopped (Esc).', aborted: true })
      return timed({ id, ok: false, error: err instanceof Error ? err.message : String(err), ms: Math.round((performance.now() - t0) * 10) / 10 })
    }
  }

  /** HELM_COMPUTER_FAKE_STATE (a JSON file the e2e rewrites): {perms, settings} change while Helm runs. */
  live() {
    if (!this.stateFile) return
    try {
      const st = JSON.parse(readFileSync(this.stateFile, 'utf8'))
      // A new number = a fresh Mac: every app as it was at the start (scripts/bench-computer.mjs, between runs).
      if (st.reset !== undefined && st.reset !== this.resetSeen) {
        this.resetSeen = st.reset
        this.apps = makeApps(this.liveApps).filter((a) => !this.sites || a.name !== 'Sketchpad')
        this.strokes = []
        this.last.clear()
        this.front = this.apps[0]
        this.desk = null
        if (st.desk) this.putDesk(st.desk, this.resetSeen)
      }
      // A new list = these apps are not running from now on (open_app starts one again).
      if (Array.isArray(st.closed) && JSON.stringify(st.closed) !== this.closedSeen) {
        this.closedSeen = JSON.stringify(st.closed)
        this.closed = new Set(st.closed.map((n) => String(n).trim().toLowerCase()).filter(Boolean))
      }
      // What one window of an app shows from now on.
      for (const [name, lines] of Object.entries(st.lines ?? {})) {
        const app = this.apps.find((a) => a.name === name)
        if (app) app.wins = [{ id: 'w' + app.pid, title: app.window, frame: [0, 0, 780, 560],
          root: { id: 'r' + app.pid, role: 'AXWindow', children: lines.map((label, i) => ({ id: 'e' + (90000 + i), role: 'AXStaticText', label })) } }]
      }
      if (typeof st.perms === 'string') this.perms = st.perms
      if (typeof st.settings === 'boolean') this.settingsOpen = st.settings
    } catch {}
  }

  needAX() {
    this.live()
    if (this.perms === 'none') throw new Error('NO_ACCESSIBILITY')
  }

  async sleep(ms, gen) {
    const end = Date.now() + ms
    while (Date.now() < end) {
      if (this.abortGen !== gen) throw ABORTED
      await new Promise((r) => setTimeout(r, Math.min(10, end - Date.now())))
    }
    if (this.abortGen !== gen) throw ABORTED
  }

  async run(req, gen) {
    switch (req.cmd) {
      case 'control':
        this.controlled = req.on ? this.findApp(req.app) : null
        return { on: !!this.controlled }
      case 'test_input': {
        const app = this.findApp(req.app)
        if (this.controlled) this.onEvent(timed({ event: 'user_input', app: this.appInfo(app), kind: req.kind }))
        return {}
      }
      case 'test_change': {
        const app = this.findApp(req.app)
        app.root.children[0].value = String(req.value)
        app.root.children[0].whole = true // one uncut line stands in for a change of many lines
        this.pulse(app)
        return {}
      }
      case 'watch': {
        clearTimeout(this.watch?.timer)
        this.watch = null
        if (!req.on) return { on: false }
        this.needAX()
        const app = this.findApp(req.app)
        this.watch = { app, before: this.lines(app).map(l => l.trim()), reported: app.window }
        return { on: true, app: this.appInfo(app), observer: true }
      }
      case 'ping':
        return { pong: true, ...this.features }
      case 'perms':
        this.live()
        return { accessibility: this.perms !== 'none', screenRecording: this.perms === 'all', pid: process.pid, bundleId: 'com.matixacik.helm.tinihero.computer', responsible: 'self', ...this.features }
      case 'request':
        this.record({ cmd: 'request', what: req.what })
        return { [req.what === 'screen' ? 'screenRecording' : 'accessibility']: this.perms !== 'none' }
      case 'windows':
        this.live()
        if (/^\d+$/.test(req.app)) {
          const app = this.findApp(req.app)
          const [x, y, w, h] = this.windowOf(app).frame
          return { running: true, windows: app.window ? [{ x, y, w, h }] : [] }
        }
        return { running: this.settingsOpen, windows: this.settingsOpen ? [{ x: 360, y: 140, w: 780, h: 560 }] : [] }
      case 'apps':
        this.live()
        return { accessibility: this.perms !== 'none', apps: this.apps.filter((a) => !this.closed.has(a.name.toLowerCase())).map((a) => ({ ...this.appInfo(a), active: a === this.front, hidden: false, windows: [{ title: a.window }] })) }
      case 'app': {
        this.live()
        const a = this.findApp(req.app)
        return { ...this.appInfo(a), active: a === this.front }
      }
      case 'tree': {
        this.needAX()
        let a = this.findApp(req.app)
        if (a.wins) {
          const win = req.window ? a.wins.find((w) => w.title.toLowerCase() === req.window.toLowerCase()) : a.wins[0]
          if (!win) throw new Error(`${a.name} has no window called "${req.window}".`)
          a = { ...a, window: win.title, root: win.root }
        }
        await this.sleep(a.read ?? this.sites?.read ?? 0, gen)
        this.last.set(a.pid, this.lines(a).map((l) => l.trim()))
        const text = this.render(a)
        const whole = req.whole ? this.wholeTexts(a.root) : []
        return { app: this.appInfo(a), window: a.window, text, ...(whole.length ? { whole } : {}), count: text.split('\n').length - 1, elements: text.split('\n').length - 1, ...(this.desk && { textAvailable: true }), truncated: false, focused: this.focused(a)?.id ?? null }
      }
      // A whole window as names, out of view too, and one of them brought into view (native/find.swift).
      case 'outline': {
        this.needAX()
        const a = this.findApp(req.app)
        await this.sleep(a.read ?? 0, gen)
        const rows = [], items = []
        let heading = -1
        const walk = (e, shown) => {
          const label = String(e.label || (/Text(Field|Area)/.test(e.role) ? '' : e.value) || '').replace(/\s+/g, ' ').trim().slice(0, 160)
          if (label && !/Window|WebArea|Toolbar/.test(e.role)) {
            rows.push([line(e).split(' ')[1], label, heading, shown ? 1 : 0])
            items.push(e)
            if (e.role === 'AXHeading') heading = rows.length - 1
          }
          const inside = e.role === 'AXWebArea' && a.now ? a.now.rows : e.children ?? []
          for (const c of inside) walk(c, shown && (e.children ?? []).includes(c))
        }
        walk(a.root, true)
        this.outlined = { stamp: (this.outlined?.stamp ?? 0) + 1, items }
        return { app: this.appInfo(a), window: a.window, stamp: this.outlined.stamp, rows, elements: rows.length, cut: false, ms: 5, places: [] }
      }
      case 'reveal': {
        this.needAX()
        const a = this.findApp(req.app), item = this.outlined?.stamp === req.stamp && this.outlined.items[req.n]
        if (!item) throw new Error('The window was read again since. Find it again.')
        a.show?.(item)
        return { shown: true, id: item.id, ms: 5 }
      }
      case 'resolve': {
        this.needAX()
        const targets = (req.targets ?? []).map((t) => {
          if (t.id) {
            const hit = this.find(t.id)
            return hit ? this.describe(hit.e, hit.app, hit.parent) : { id: t.id, unknown: true }
          }
          if (t.focused) {
            const f = this.focused(this.front)
            if (!f) return { focused: true, unknown: true }
            const hit = this.find(f.id)
            return this.describe(f, this.front, hit?.parent ?? null)
          }
          if (typeof t.x === 'number' && typeof t.y === 'number') {
            // The desk's windows lie on top of each other, so a spot is the front app's. Only its window is seen there.
            for (const app of this.desk ? [this.front] : this.apps) {
              const hit = this.at(app, t.x, t.y)
              if (hit) return this.describe(hit.e, hit.app, hit.parent)
            }
            // A custom-drawn canvas has an owning window even without child controls.
            const frame = this.desk ? DESK_WINDOW : this.windowFrames.get(this.front.pid * 10)
            if (frame && t.x >= frame[0] && t.y >= frame[1] && t.x < frame[0] + frame[2] && t.y < frame[1] + frame[3])
              return { x: t.x, y: t.y, app: this.appInfo(this.front), role: 'AXWindow' }
            return { x: t.x, y: t.y, unknown: true }
          }
          return { unknown: true }
        })
        return { targets, frontmost: this.appInfo(this.front) }
      }
      case 'act':
        return this.act(req, gen)
      case 'shot': {
        if (this.perms !== 'all') throw new Error('NO_SCREEN_RECORDING')
        const a = req.screen ? null : this.findApp(req.app)
        const [left, top, wide, high] = this.sites && a ? this.windowOf(a).frame : [0, 0, 1, 1]
        const seen = this.desk && deskPicture(a ?? this.front)
        const png = seen ? pngOf(seen.raw, seen.width, seen.height) : fakeScreenshot(a?.name ?? 'Screen', this.sites && a?.address ? this.strokes.map(line => line.map(p => ({ x: (p.x - left) / wide, y: (p.y - top) / high }))) : [])
        mkdirSync(dirname(req.out), { recursive: true })
        writeFileSync(req.out, png)
        this.record({ cmd: 'shot', app: a?.name ?? 'screen', ...(req.screen ? { screen: true, exclude_windows: req.exclude_windows ?? [] } : {}) })
        // Like the real helper: where on screen the picture was taken (a window, or the 1728x1117 display at half size).
        const win = a ? this.windowOf(a) : null
        const size = seen ? { width: seen.width, height: seen.height } : a?.name === 'Browser' ? { width: BROWSER_WINDOW.width, height: BROWSER_WINDOW.height } : { width: 640, height: 400 }
        const where = !this.frames ? {} : win ? { frame: win.frame, window: win.id } : { frame: [0, 0, 1728, 1117] }
        // The real helper remembers what the model saw under this number.
        return { path: req.out, ...size, bytes: png.length, label: a ? `${a.name} · ${a.window}` : 'Screen', ...where, ...(win && { picture: ++this.pictureCount }), ...(a ? { app: this.appInfo(a) } : {}) }
      }
      case 'spots': return { batch: ++this.batches }
      case 'grab': {
        if (this.perms !== 'all') throw new Error('NO_SCREEN_RECORDING')
        const a = req.screen ? null : this.findApp(req.app)
        // Like the real one: a password field in the window, or for the whole screen in the app on top.
        const secret = (e) => e.secure || /\b[2-6]\d{3}[ -]?(?:\d{4}[ -]?){2}\d{4}\b/.test([e.label, e.value].join(' ')) || (e.children ?? []).some(secret)
        if (secret((a ?? this.front).root)) throw new Error('SECURE_IN_VIEW')
        const frame = a ? this.windowOf(a).frame : req.display ? [1728, 0, 1280, 800] : [0, 0, 1728, 1117]
        const [x, y, w, h] = req.rect ?? frame
        const width = Math.min(x + w, frame[0] + frame[2]) - Math.max(x, frame[0]), height = Math.min(y + h, frame[1] + frame[3]) - Math.max(y, frame[1])
        if (width < 4 || height < 4) throw new Error('That part is not in view.')
        const item = { app: a?.name ?? 'Screen', rect: [x, y, w, h], ...(req.display !== undefined ? { display: req.display } : {}), width: Math.round(width), height: Math.round(height) }
        this.shelf.delete(req.name)
        this.shelf.set(req.name, item)
        if (this.shelf.size > 8) this.shelf.delete([...this.shelf.keys()][0])
        this.record({ cmd: 'grab', name: req.name, ...item, ...(req.screen ? { exclude_windows: req.exclude_windows ?? [] } : {}) })
        return { name: req.name, width: item.width, height: item.height, pixels: [item.width * 2, item.height * 2], ms: 1 }
      }
      case 'around': {
        this.needAX()
        const chain = []
        for (let hit = this.find(req.element); hit; hit = hit.parent ? this.find(hit.parent.id) : null) {
          const { frame } = this.describe(hit.e, hit.app, hit.parent)
          if (frame && hit.e !== hit.app.root) chain.push({ role: hit.e.role, frame })
          if (!hit.parent) chain.push({ role: 'AXWindow', frame: this.windowOf(hit.app).frame })
        }
        if (!chain.length) throw new Error(`Unknown id ${req.element}: read the app again (tree) and use an id from that list.`)
        return { chain }
      }
      case 'held': {
        if (req.op === 'drop') {
          if (req.name) this.shelf.delete(req.name)
          else this.shelf.clear()
          return { left: this.shelf.size }
        }
        const item = this.shelf.get(req.name)
        if (!item) throw new Error('NOT_HELD')
        if (req.op === 'show') return { png: fakeScreenshot(req.name).toString('base64'), width: item.width, height: item.height }
        this.record({ cmd: 'held', op: req.op, name: req.name, ...(req.path ? { path: req.path } : {}) })
        if (req.op === 'copy') { this.clipboard = item; return { copied: true } }
        if (req.op === 'save') {
          if (this.files?.has(req.path)) throw new Error('That file exists already.')
          ;(this.files ??= new Set()).add(req.path)
          return { path: req.path }
        }
        const a = this.findApp(req.app), field = this.focused(a)
        if (!field || field.secure || !/Text(?:Area|Field)|ComboBox|WebArea/.test(field.role)) throw new Error('SECURE_FIELD')
        const inside = (e) => e === field || (e?.children ?? []).some(inside)
        if (req.field && !inside(this.find(req.field)?.e)) throw new Error('OTHER_FIELD')
        if (a !== this.front) throw new Error('NOT_IN_FRONT')
        // 'read': something read the clipboard, and no picture ever showed up.
        if (this.takesPictures === true) (field.pictures ??= []).push(item)
        return { pasted: !!this.takesPictures, seen: this.takesPictures === true, ms: 1 }
      }
      case 'paper': return { frame: this.paper ?? req.frame, moved: !!this.paper }
      // The same list the real helper gives, front window first. `app.wins` (test only) = several windows, each
      // { id, title, frame, root }; without it an app has its one window.
      case 'liveWindows': {
        this.needAX()
        const a = this.findApp(req.app)
        if (req.changes?.length) throw new Error('This fake only lists windows.')
        const wins = a.wins ?? (a.window ? [{ id: 'w' + a.pid, title: a.window, frame: [0, 0, 780, 560] }] : [])
        return { windows: wins.map((w, order) => ({ id: w.id, app: a.name, order, display: 1, title: w.title, minimized: !!w.minimized, fullscreen: false, frame: w.frame })) }
      }
      case 'window': {
        const f = this.windowFrames.get(Number(req.window))
        return f ? { frame: f } : { gone: true }
      }
      default:
        throw new Error(`Unknown command "${req.cmd}".`)
    }
  }

  async act(req, gen) {
    this.needAX()
    const actions = req.actions ?? []
    if (!actions.length) throw new Error('act needs actions')
    // Like the real helper: an app that is not running is no target at all (no error here).
    let target = null
    if (req.app) {
      try {
        target = this.findApp(req.app)
      } catch {}
    }
    const before = target ? (this.last.get(target.pid) ?? this.lines(target).map((l) => l.trim())) : null
    const now = target ?? this.front
    // Chrome's tab name carries the tab's memory use, which moves by itself (`fake.browser().ticking = true`).
    if (now.ticking) {
      const tab = now.root.children[0]?.children?.find((c) => c.role === 'AXTab')
      if (tab) tab.label = tab.label.replace(/\d+ MB/, (m) => `${Number.parseInt(m, 10) + 10} MB`)
    }
    // A page that answers late: the link clicked in the call before is followed now.
    if (now.pending) {
      this.follow(now, now.pending)
      now.pending = null
    }
    let done = 0
    let failed
    const notes = []
    this.clicks = []
    this.drag = undefined
    this.warpApps = req.warp_apps ?? []
    for (let i = 0; i < actions.length; i++) {
      if (this.abortGen !== gen) throw ABORTED
      const a = actions[i]
      try {
        if (this.slowMs) await this.sleep(this.slowMs, gen)
        // `fake.pixels` = what the window's pixels do after a click, `fake.moved` = numbers of pictures that are out of date.
        if (a.pixels && this.moved.has(a.seen)) throw new Error('PICTURE_CHANGED')
        const note = await this.one(a, target, gen, (t) => (target = t))
        if (a.pixels) {
          // A painted window has no elements: the click goes to the app all the same.
          if (!this.clicks.length) this.clicks.push({ method: 'pid', bundleId: target?.bundleId, app: target?.name })
          this.clicks.at(-1).pixels = this.pixels
        }
        if (note) notes.push(note)
        this.record({ cmd: 'act', app: (target ?? this.front).name, ...a, ...(req.warp_apps?.length ? { warp_apps: req.warp_apps } : {}) })
        done++
        this.pulse(target ?? this.front)
        if (i < actions.length - 1) await this.settle(target ?? this.front, req.gap_ms ?? 40, gen)
      } catch (err) {
        if (err === ABORTED) throw err
        failed = { index: i, error: err instanceof Error ? err.message : String(err), ...(err?.there !== undefined && { there: err.there }) }
        break
      }
    }
    // No target to the end: the answer names the app in front (the real helper does the same).
    const shown = target ?? this.front
    if (before && this.lines(shown).every((l,i) => l.trim() === before[i])) await this.settle(shown, req.settle_ms ?? 150, gen)
    if (req.snapshot !== 'none') await this.sleep(shown.read ?? this.sites?.read ?? 0, gen)
    const changes = this.diff(shown, before)
    this.last.set(shown.pid, this.lines(shown).map((l) => l.trim()))
    const focused = this.focused(shown)
    return { done, total: actions.length, drag: this.drag, changes, focused: focused?.id ?? null, app: this.appInfo(shown), ...(failed ? { failed } : {}), ...(this.clicks.length ? { clicks: this.clicks } : {}), ...(notes.length ? { notes } : {}) }
  }

  /** One step on the everyday desk (fake-desk.mjs). false = like on every other fake Mac. */
  async onDesk(a, given, app, hit, gen, setTarget) {
    if (this.wasFront !== this.front) [this.before, this.wasFront] = [this.wasFront, this.front]
    if (a.do === 'open_app') {
      const opened = this.findApp(a.app ?? given?.name, true)
      if (this.closed.has(opened.name.toLowerCase())) { await this.sleep(opened.launch ?? 0, gen); opened.opened?.(this) }
      return false
    }
    const own = hit?.app ?? app
    if (a.do === 'scroll') return own.scroll?.(this, Number(a.dy ?? 0)), true
    if (a.do === 'menu') {
      const path = Array.isArray(a.path) ? a.path : String(a.path ?? '').split('>').map((s) => s.trim())
      const want = String(path[1] ?? '').toLowerCase().replace('...', '…')
      const item = (own.menus[path[0]] ?? []).find((x) => x.toLowerCase().startsWith(want))
      if (!given || !item || /^save/i.test(item)) return false
      if (own.menu) own.menu(this, item)
      if (/^(copy|paste|cut|select all)$/i.test(item)) this.deskKey(own, 'cmd+' + { copy: 'c', paste: 'v', cut: 'x', 'select all': 'a' }[item.toLowerCase()])
      return true
    }
    if (a.do === 'click' || a.do === 'double_click') {
      if (!hit) return own.spot?.(a.x, a.y), true
      this.clicks.push({ method: 'ax', bundleId: own.bundleId, app: own.name })
      if (/Text(Field|Area)/.test(hit.e.role)) {
        this.setFocus(own, hit.e)
        if (/address/i.test(hit.e.label ?? '')) hit.e.preselected = true
      } else if (!own.click?.(this, hit.e)) {
        // Two quick clicks choose one word of a text, as everywhere on the Mac.
        this.chosen = a.do === 'double_click' ? String(hit.e.label ?? '').split(' ')[0] : ''
      }
      return true
    }
    if (a.do === 'key') {
      for (let i = 0; i < Math.max(1, Math.min(20, a.repeat ?? 1)); i++) if (!this.deskKey(own, String(a.keys ?? '').toLowerCase().replace('command', 'cmd'))) return false
      return true
    }
    if (a.do === 'type') {
      if (hit) {
        setTarget(own)
        if (/Text(Field|Area)/.test(hit.e.role)) this.setFocus(own, hit.e)
      }
      // The real helper sends characters: a line break is the Return key and a tab is the Tab key.
      for (const part of String(a.text ?? '').split(/([\n\t])/)) {
        if (part === '\n' || part === '\t') this.deskKey(own, part === '\n' ? 'return' : 'tab')
        else if (part) this.deskWrite(own, part)
      }
      return true
    }
    return false
  }

  deskWrite(app, text) {
    const at = this.focused(app)
    if (app.write && !/Text(Field|Area)/.test(at?.role)) return app.write(text)
    if (!at || !/Text(Field|Area)/.test(at.role)) return
    insert(at, text)
    app.typed?.(this, at)
  }

  /** A key in that app. false = nothing on the desk knows it. */
  deskKey(app, k) {
    const at = this.focused(app)
    const area = at?.role === 'AXTextArea'
    if (k === 'cmd+tab') { this.front = this.before ?? this.apps[1]; return true }
    if (app.key?.(this, k, at)) return true
    if (area && (k === 'return' || k === 'enter' || k === 'tab')) return this.deskWrite(app, k === 'tab' ? '\t' : '\n'), true
    if (at && /Text(Field|Area)/.test(at.role)) {
      if (k === 'space') return this.deskWrite(app, ' '), true
      if (!editKey(at, k, this)) return false
      app.typed?.(this, at)
      return true
    }
    if (k === 'cmd+a' && app.all) return this.chosen = app.all(), true
    if (k === 'cmd+c' && this.chosen) return this.clipboard = this.chosen, true
    return false
  }

  async one(a, given, gen, setTarget) {
    // No target app: keys and typing go to whatever is in front; a menu has nowhere to go.
    const target = given ?? this.front
    const hit = a.id ? this.find(a.id) : typeof a.x === 'number' && typeof a.y === 'number' ? this.at(target, a.x, a.y) : null
    // As the real helper says it (act.swift): a click with no place is no click.
    if (/click$/.test(a.do) && !a.id && (typeof a.x !== 'number' || typeof a.y !== 'number')) throw new Error(`${a.do} needs an id (from the tree) or x and y.`)
    if (a.id && !hit) throw new Error(`Unknown id ${a.id}: read the app again (tree) and use an id from that list.`)
    if (hit) {
      setTarget(hit.app)
      this.front = hit.app
    }
    // Like the real helper: typing, keys and menus bring the batch's app to the front first.
    else if (given && (a.do === 'type' || a.do === 'key' || a.do === 'menu')) this.front = given
    if (this.desk && await this.onDesk(a, given, target, hit, gen, setTarget)) return null
    switch (a.do) {
      case 'drag': {
        const start = performance.now()
        let done = 0
        const before = this.strokes.length
        const canvas = target.root.children?.find(e => e.role === 'AXCanvas')
        // A page takes ink only where it has paper: drawing on a new tab leaves nothing, as in a real browser.
        const paper = !this.sites || !target.address || !!canvas || !!target.root.children?.some(e => e.children?.some(c => c.role === 'AXCanvas'))
        const warp = !this.noWarp && (a.retry === true || !a.verify && this.warpApps.includes(target.bundleId))
        let touched = false
        // Both browsers can receive trusted moves with event.buttons === 0.
        const buttons = warp ? 1 : 0
        for (const stroke of a.strokes) {
          this.buttonDown = true
          try {
            await this.sleep((a.hold_ms ?? 0) + (a.ms ?? 60), gen)
            if (a.verify && paper && this.pen && (!canvas?.requiresHeldButton || buttons)) {
              const [x,y,w,h] = a.verify
              if (stroke.some(p => p.x < x || p.x >= x+w || p.y < y || p.y >= y+h)) throw new Error('Missed the canvas.')
              this.strokes.push(stroke)
            } else if (!a.verify) {
              const first = stroke[0], last = stroke.at(-1)
              const source = this.at(target, first.x, first.y)?.e
              const destination = this.at(target, last.x, last.y)?.e
              if (a.look && [source, destination].every(e => e?.role === 'AXCanvas')) {
                if (this.pen && (!source.requiresHeldButton || buttons)) this.strokes.push(stroke)
              } else if (source) touched = true
              if (source?.role === 'AXSlider') source.value = String(last.x)
              if (source?.label === 'File' && destination?.label === 'Folder' && a.hold_ms >= 120) destination.value = 'File'
            }
            done++
            // Like the real helper: without a line from the first stroke the rest is not sent.
            if (a.verify && this.strokes.length === before) break
          } finally { this.buttonDown = false }
        }
        this.drag = { done, delivery: warp ? 'warp' : 'pid', ...((a.verify || a.look) && { changed: touched || this.strokes.length > before }), ms: performance.now() - start }
        this.dragResults.push(this.drag)
        if (this.sites) this.record({ drawn: this.strokes.length - before, app: target.name, window: target.window })
        return null
      }
      case 'click':
      case 'double_click':
      case 'right_click': {
        if (!hit) return null
        const e = hit.e
        const how = { bundleId: hit.app.bundleId, app: hit.app.name }
        if (e.href) {
          // A link in the Browser: accessibility has no press for it (like a real Chrome window), so it is a mouse click.
          const app = hit.app
          const real = a.real_mouse === true || this.warpApps.includes(app.bundleId)
          if (real && this.noWarp) throw new Error('real_mouse is switched off here.')
          const had = app.key
          this.clicks.push({ method: real ? 'warp' : 'pid', ...how, key: had, ax: 'no AXPress action' })
          // A first click on a window without the keyboard only hands the keyboard over.
          app.key = true
          const works = app.mode !== 'never' && (app.mode === 'fine' || app.mode === 'late' || (app.mode === 'key' ? had : real && had))
          if (works && app.mode === 'late') {
            this.hover(app, e)
            app.pending = e
          } else if (works) this.follow(app, e)
          else this.hover(app, e)
          return null
        }
        if (e.axless) {
          // No accessibility action. An event sent to the app does nothing here; only a real click does.
          const real = a.real_mouse === true || this.warpApps.includes(hit.app.bundleId)
          this.clicks.push({ method: real ? 'warp' : 'pid', ...how })
          if (real && !e.inert) e.value = 'drawn on'
          return null
        }
        this.clicks.push({ method: 'ax', ...how })
        if (e.press === 'pen') {
          this.pen = true
          e.selected = true
        } else if (e.press === 'visit') {
          const app = hit.app
          this.record({ visit: e.label, app: app.name })
          app.window = e.label
          app.root.children[1] = el('AXWebArea', e.label, { children: [el('AXHeading', e.label)] })
        } else if (e.press === 'send') {
          const body = hit.app.root.children.find((c) => c.label === 'Message')
          this.record({ sent: { to: 'dad@example.com', body: body?.value ?? '' } })
          if (body) body.value = ''
          hit.app.window = 'Mail'
        } else if (e.press === 'toggle') {
          e.value = e.value === '1' ? '0' : '1'
        } else if (e.press === 'new-note') {
          const note = hit.app.root.children.find((c) => c.label === 'Note')
          this.setFocus(hit.app, note)
        } else if (e.role === 'AXTextField' || e.role === 'AXTextArea') {
          this.setFocus(hit.app, e)
        } else if (e.role === 'AXRow') {
          if (this.liveApps) this.record({ selected: e.label, app: hit.app.name })
          for (const r of hit.parent?.children ?? []) r.selected = r === e
        } else if (e.label === 'Save' && hit.parent?.role === 'AXSheet') {
          this.saveDocument(hit.app, hit.parent)
        } else if (e.label === 'Cancel' && hit.parent?.role === 'AXSheet') {
          hit.app.root.children = hit.app.root.children.filter((c) => c !== hit.parent)
        }
        return null
      }
      case 'type': {
        const field = hit ? hit.e : this.focused(target)
        if (!field) throw new Error('Nothing has the keyboard.')
        if (field.secure) throw new Error('SECURE_FIELD')
        if (/(?:\d[ -]?){13,19}/.test(a.text ?? '')) throw new Error('CARD_NUMBER')
        // `fake.typing` = why the next text is not typed ({ error, there }), like the real helper's look before the keys.
        if (this.typing) { const { error, there } = this.typing; this.typing = null; throw Object.assign(new Error(error), { there }) }
        if (hit) this.setFocus(hit.app, field)
        // An app that ignores typing, or the keyboard is on something that is no text field: nothing appears.
        if (field.deaf || (field.role !== 'AXTextField' && field.role !== 'AXTextArea')) {
          // A number: how many times it still ignores typing.
          if (typeof field.deaf === 'number') field.deaf--
          return null
        }
        // A field opened or Select All'd with its text selected: typing replaces it (as on a real Mac).
        field.value = (field.preselected ? '' : (field.value ?? '')) + String(a.text ?? '')
        field.preselected = false
        return null
      }
      case 'key': {
        const k = String(a.keys ?? '').toLowerCase()
        if (k === 'escape' || k === 'esc') this.onEvent(timed({ event: 'esc' }))
        if (target.name === 'TextEdit' && k === 'cmd+s') this.saveCommand(target)
        const field = this.focused(target)
        if (this.sites && target.address && k === 'cmd+t') {
          this.record({ newTab: target.name })
          target.window = 'New Tab'
          target.address.value = ''
          target.root.children[1] = el('AXWebArea', 'New Tab', { children: [el('AXTextField', 'Search Google or type a URL', { value: '' }), el('AXLink', 'Gmail'), el('AXLink', 'Images')] })
        }
        if (target.address && (k === 'cmd+l' || k === 'cmd+t')) {
          this.setFocus(target, target.address)
          target.address.preselected = true
        }
        if (target.address && field === target.address && ['enter', 'return'].includes(k)) {
          const query = field.value
          this.record({ query, app: target.name })
          if (this.sites) {
            this.setFocus(target, null)
            setTimeout(() => {
              const { title, children } = sitePage(query)
              // A page that just opened is blank.
              this.strokes = []
              target.window = title
              target.root.children[1] = el('AXWebArea', title, { children })
              this.pulse(target)
            }, this.sites.load ?? 0)
            return null
          }
          if (['https://jspaint.app/', 'https://sketch.io/sketchpad/'].includes(query)) {
            target.window = 'Untitled - Paint'
            target.root.children[1] = el('AXWebArea', target.window, { children: drawingSurface() })
            this.setFocus(target, null)
            return null
          }
          target.window = query + ' - Search'
          target.root.children[1] = el('AXWebArea', 'Search results', { children: [
            el('AXLink', query + ' · Video · YouTube', { press: 'visit' }),
            el('AXLink', query + ' · More results', { press: 'visit' })
          ] })
          this.setFocus(target, null)
        }
        if (field && k === 'cmd+a') field.preselected = true
        if (field && (k === 'backspace' || k === 'delete')) {
          field.value = field.preselected ? '' : String(field.value ?? '').slice(0, -1)
          field.preselected = false
        }
        const sheet = target.root.children.find((c) => c.role === 'AXSheet')
        if (sheet && (k === 'return' || k === 'enter')) this.saveDocument(target, sheet)
        return null
      }
      case 'menu': {
        const path = Array.isArray(a.path) ? a.path : String(a.path ?? '').split('>').map((s) => s.trim())
        if (!given) throw new Error('menu needs the app (set app on the batch)')
        const items = target.menus[path[0]] ?? []
        if (!items.some((x) => x.toLowerCase().startsWith(String(path[1] ?? '').toLowerCase()))) throw new Error(`No menu item "${path.at(-1)}".`)
        if (target.name === 'TextEdit' && /^save/i.test(path.at(-1) ?? '')) this.saveCommand(target)
        if (/move to trash/i.test(path.at(-1) ?? '')) {
          const list = target.root.children.find((c) => c.role === 'AXOutline')
          if (list) list.children = list.children.filter((r) => !r.selected)
        }
        return null
      }
      case 'focus_app':
      case 'open_app': {
        const app = this.findApp(a.app ?? given?.name, a.do === 'open_app')
        this.closed.delete(app.name.toLowerCase())
        setTarget(app)
        this.front = app
        return null
      }
      case 'scroll':
        return null
      case 'wait':
        await this.sleep(Math.min(10_000, Number(a.ms ?? 300)), gen)
        return null
      case 'wait_for': {
        const timeout = Math.min(15_000, Number(a.timeout_ms ?? 3000))
        const end = Date.now() + timeout
        while (Date.now() < end) {
          const found = this.lines(target).find((l) => a.label && l.toLowerCase().includes(String(a.label).toLowerCase()))
          if (found) return `found ${a.label}: ${found.trim().split(' ')[0]}`
          await this.nextChange(target, Math.min(50, end - Date.now()), gen)
        }
        throw new Error(`Waited ${timeout} ms: not there yet.`)
      }
      default:
        throw new Error(`Unknown action "${a.do}".`)
    }
  }
}

const ABORTED = Symbol('aborted')

// ---------------------------------------------------------------- a small PNG "screenshot"

const CRC = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()
function crc32(buf) {
  let c = 0xffffffff
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const td = Buffer.concat([Buffer.from(type), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(td))
  return Buffer.concat([len, td, crc])
}

/** A plain 640x400 "window": title bar, sidebar, three text lines (gray shapes, no text). */
/** `ink`: strokes in the window, 0..1 of its width and height, so a drawing can be seen in its picture. */
export function fakeScreenshot(seed = '', ink = []) {
  const w = 640
  const h = 400
  const raw = Buffer.alloc((w * 3 + 1) * h)
  const tint = [...seed].reduce((n, c) => n + c.charCodeAt(0), 0) % 40
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0
    for (let x = 0; x < w; x++) {
      let c = [246, 246, 244]
      if (y < 38) c = [232, 232, 229]
      else if (x < 150) c = [238, 238, 235]
      if (y < 38 && y > 13 && y < 25 && [20, 40, 60].some((cx) => (x - cx) ** 2 + (y - 19) ** 2 < 36)) c = [205, 205, 200]
      if (x >= 180 && y >= 70 && y < 82 && x < 520) c = [200, 200, 196]
      if (x >= 180 && y >= 96 && y < 106 && x < 460 - tint) c = [215, 215, 211]
      if (x >= 180 && y >= 118 && y < 128 && x < 490) c = [215, 215, 211]
      if (x >= 20 && x < 130 && (y - 60) % 28 < 10 && y >= 60 && y < 200) c = [218, 218, 214]
      const o = y * (w * 3 + 1) + 1 + x * 3
      raw[o] = c[0]
      raw[o + 1] = c[1]
      raw[o + 2] = c[2]
    }
  }
  for (const stroke of ink) for (let i = 1; i < stroke.length; i++) {
    const [a, b] = [stroke[i - 1], stroke[i]], n = Math.ceil(Math.max(Math.abs(b.x - a.x) * w, Math.abs(b.y - a.y) * h, 1))
    for (let k = 0; k <= n; k++) for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const x = Math.round((a.x + (b.x - a.x) * k / n) * w) + dx, y = Math.round((a.y + (b.y - a.y) * k / n) * h) + dy
      if (x >= 0 && x < w && y >= 0 && y < h) raw.fill(20, y * (w * 3 + 1) + 1 + x * 3, y * (w * 3 + 1) + 4 + x * 3)
    }
  }
  return pngOf(raw, w, h)
}

function pngOf(raw, w, h) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

// ---------------------------------------------------------------- stdio server (as Helm's helper)

export function serveStdio(fake = new FakeComputer({ perms: process.env.HELM_COMPUTER_FAKE_PERMS, logFile: process.env.HELM_COMPUTER_FAKE_LOG, slowMs: Number(process.env.HELM_COMPUTER_FAKE_SLOW_MS) || 0, stateFile: process.env.HELM_COMPUTER_FAKE_STATE, closed: (process.env.HELM_COMPUTER_FAKE_CLOSED ?? '').split(',') })) {
  const write = (o) => process.stdout.write(`${JSON.stringify(timed(o))}\n`)
  fake.onEvent = write
  let buf = ''
  let chain = Promise.resolve()
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (d) => {
    buf += d
    let nl
    while ((nl = buf.indexOf('\n')) >= 0) {
      const lineText = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (!lineText) continue
      let req
      try {
        req = JSON.parse(lineText)
      } catch {
        write({ id: null, ok: false, error: 'Bad request line (JSON object expected).' })
        continue
      }
      // Like the real helper: abort is handled at once, everything else one at a time.
      if (['abort', 'test_input', 'test_change'].includes(req.cmd)) void fake.handle(req).then(write)
      else {
        const gen = fake.abortGen
        chain = chain.then(() => fake.handle(req, gen).then(write))
      }
    }
  })
  process.stdin.on('end', () => void chain.then(() => process.exit(0)))
  write({ event: 'ready', pid: process.pid, ...fake.features })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) serveStdio()
