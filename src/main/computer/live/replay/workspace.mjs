// Display coordinates are global logical points, positive down from the top left.
// Only desktop operations change this state. No expected layout is passed in.
const inside = ([x, y, w, h], p) => p.x >= x && p.y >= y && p.x < x + w && p.y < y + h
const validFrame = (f) => Array.isArray(f) && f.length === 4 && f.every(Number.isFinite) && f[2] > 0 && f[3] > 0

export function workspace(mac, el) {
  const screens = [[0, 0, 1728, 1117]]
  mac.addDisplay = () => screens.push([1728, 0, 1440, 900])
  const windows = []
  let next = 100000
  const created = new Set()
  const fixtures = new Map()
  function controls(names, kind, labels) {
    for (const name of names) {
      const app = mac.get(name)
      const items = labels.map((label, index) => {
        const role = kind === 'slider' ? 'AXSlider' : 'AXRow'
        return { ...el(label, role), value: kind === 'slider' ? '20' : undefined, index }
      })
      fixtures.set(app, { kind, items })
      app.root.children.push(...items)
    }
  }
  controls(['Music', 'Podcasts'], 'slider', ['Volume'])
  controls(['Preview', 'Photos'], 'slider', ['Zoom'])
  controls(['Freeform', 'Notion'], 'card', ['Invitation', 'Artwork', 'Backlog', 'Doing', 'Done'])
  controls(['Pages', 'Numbers'], 'file', ['Outline', 'Budget', 'Archive', 'Shared'])
  controls(['Reminders', 'Books'], 'list', ['Coffee', 'Groceries', 'Tickets', 'Laundry'])
  for (const name of ['Discord', 'Telegram', 'WhatsApp', 'Microsoft Teams']) {
    const app = mac.get(name)
    if (!app.root.children.some((item) => item.label === 'Latest DM thread'))
      app.root.children.push(el('Latest DM thread'), el('Latest message'), el('Older thread'))
  }
  function position(app, frame) {
    const [x, y, w, h] = frame
    const fixture = fixtures.get(app)
    if (fixture) {
      for (const [i, item] of fixture.items.entries()) {
        item.frame = fixture.kind === 'slider'
          ? [x + w / 4, y + h / 2, w / 2, 20]
          : [x + w / 8, y + h * (i + 1) / 7, w / 2, h / 10]
      }
    }
    if (app.address) {
      const tabs = app.root.children[0].children.filter((item) => item.role === 'AXTab')
      tabs.forEach((tab, i) => { tab.frame = [x + i * w / tabs.length, y, w / tabs.length, 32] })
    }
  }
  function create(app, title = app.window, frame = [360, 140, 640, 400]) {
    const id = created.has(app) ? ++next : app.pid * 10
    created.add(app)
    const win = { id, app: app.name, title, frame }
    windows.unshift(win)
    mac.windowFrames.set(id, frame)
    position(app, frame)
    return win
  }
  const visible = (app) => windows.filter((w) => w.app === app.name)
  const current = (app) => visible(app)[0]
  for (const app of mac.apps) if (app.window && !mac.closed.has(app.name.toLowerCase())) create(app)
  mac.windowOf = (app) => current(app) ?? create(app)
  mac.ownerOf = (id) => mac.get(windows.find((win) => win.id === id)?.app)
  mac.refreshFrames = (app) => position(app, current(app).frame)
  mac.refreshTitle = (app) => {
    if (current(app)) current(app).title = app.window
  }
  mac.layout = () => structuredClone({ screens, windows, front: current(mac.front)?.id })
  const run = mac.run.bind(mac)
  mac.run = async (req, gen) => {
    if (req.cmd === 'screens') return { screens: structuredClone(screens) }
    if (req.cmd === 'windows') {
      const app = mac.findApp(req.app, true)
      return { running: !mac.closed.has(app.name.toLowerCase()), active: mac.front === app, windows: visible(app).map(({ id, title, frame: [x, y, w, h] }) =>
        ({ id, title, x, y, w, h })) }
    }
    const result = await run(req, gen)
    if (req.cmd === 'apps') {
      for (const item of result.apps) item.windows = structuredClone(visible(item))
    }
    return result
  }

  function focus(app, win) {
    mac.front = app
    windows.splice(windows.indexOf(win), 1)
    windows.unshift(win)
    position(app, win.frame)
  }
  function change(app, action, event) {
    const op = action.do
    const win = action.window == null ? current(app) : visible(app).find((w) => w.id === action.window)
    // An app can run with every window closed, as Finder often does.
    if (!win && op !== 'new_window') throw Error('Window not found')
    if (op === 'new_window') {
      const added = create(app)
      focus(app, added)
      event.window = added.id
      event.frame = added.frame
      return
    }
    event.window = win.id
    if (op === 'raise_window') {
      focus(app, win)
      app.window = win.title
      return
    }
    if (op === 'close_window') {
      windows.splice(windows.indexOf(win), 1)
      mac.windowFrames.delete(win.id)
      if (!current(app)) mac.closed.add(app.name.toLowerCase())
      const remaining = current(app) ?? windows[0]
      if (remaining) focus(mac.get(remaining.app), remaining)
      return
    }
    const [x, y, w, h] = win.frame
    const frame = op === 'move_window' ? [action.x, action.y, w, h]
      : op === 'resize_window' ? [x, y, action.width, action.height] : action.frame
    if (!validFrame(frame)) throw Error('Invalid window frame')
    event.before = win.frame
    event.frame = win.frame = [...frame]
    mac.windowFrames.set(win.id, win.frame)
    focus(app, win)
  }

  function endpoint(app, p) {
    const hit = p?.id ? mac.find(p.id) : mac.at(app, p?.x, p?.y)
    if (p?.id && (hit?.app !== app || !hit.e.frame)) throw Error('Unknown drag element')
    const [x, y, w, h] = hit?.e.frame ?? []
    const point = p?.id ? { x: x + w / 2, y: y + h / 2 } : { x: p?.x, y: p?.y }
    if (![point.x, point.y].every(Number.isFinite) || !screens.some((screen) => inside(screen, point)))
      throw Error('Invalid drag point')
    return { ...point, element: hit?.e }
  }

  function drop(app, from, to) {
    const source = from.element
    const dest = to.element
    if (!source) return
    if (source.role === 'AXTab' && !inside(current(app).frame, to)) {
      const tabs = app.root.children[0].children
      tabs.splice(tabs.indexOf(source), 1)
      const screen = screens.find((s) => inside(s, to))
      const x = Math.max(screen[0], Math.min(to.x - 320, screen[0] + screen[2] - 640))
      const y = Math.max(screen[1], Math.min(to.y, screen[1] + screen[3] - 400))
      const win = create(app, source.label, [x, y, 640, 400])
      app.window = source.label
      return { kind: 'tab', source: source.label, window: win.id }
    }
    const fixture = fixtures.get(app)
    if (!fixture?.items.includes(source)) return
    const { kind, items } = fixture
    if (kind === 'slider' && dest === source) {
      const value = Math.round(100 * (to.x - source.frame[0]) / source.frame[2])
      source.value = String(value)
      return { kind, source: source.label, value }
    }
    if (!items.includes(dest) || dest === source) return
    if (kind === 'list') {
      const index = items.indexOf(dest)
      items.splice(items.indexOf(source), 1)
      items.splice(index, 0, source)
      app.root.children = [...items]
      position(app, current(app).frame)
      return { kind, source: source.label, target: dest.label, index: index + 1 }
    }
    if (source.index >= 2 || dest.index < 2) return
    source.value = dest.label
    return { kind, source: source.label, target: dest.label }
  }

  // What each window holds. A shell runs a line on Return, Finder opens a
  // path from its Go to Folder sheet, anything else keeps the typed text.
  const shells = new Set(['WezTerm', 'Terminal', 'iTerm'])
  const folders = new Set(['~', '/Applications', ...['Downloads', 'Documents', 'Desktop', 'Pictures', 'Movies', 'Music',
    'Projects', 'Documents/Invoices'].map((name) => '~/' + name)])
  function enter(app, win, text) {
    const parts = text.split(/[\r\n]/)
    for (const [i, part] of parts.entries()) {
      win.line = (win.line ?? '') + part
      if (i === parts.length - 1) break
      const line = win.line
      win.line = ''
      if (app.name !== 'Finder') {
        if (line) (win.ran ??= []).push(line)
        continue
      }
      win.asking = false
      const path = line.replace(/(.)\/$/, '$1').replace(/^\/Users\/[^/]+/, '~')
      if (!folders.has(path)) win.asking = true
      else {
        win.folder = path
        win.title = app.window = path === '~' ? 'home' : path.split('/').at(-1)
      }
    }
  }
  // The red button of a real window is an accessibility element at its top left.
  const closers = new Map()
  const answer = mac.run
  mac.run = async (req, gen) => {
    const result = await answer(req, gen)
    if (req.cmd !== 'resolve') return result
    for (const [i, t] of (req.targets ?? []).entries()) {
      const win = t.x !== undefined && windows.find((w) => inside(w.frame, t))
      if (!win || t.x > win.frame[0] + 26 || t.y > win.frame[1] + 26) continue
      const id = 'e' + (9000000 + win.id)
      closers.set(id, win)
      const app = mac.get(win.app)
      result.targets[i] = { id, role: 'AXButton', subrole: 'AXCloseButton', label: 'close button', enabled: true,
        app: { name: app.name, bundleId: app.bundleId, pid: app.pid }, window: win.title }
    }
    return result
  }
  const look = mac.find.bind(mac)
  mac.find = (id) => look(id) ?? (closers.has(id)
    ? { e: { id, role: 'AXButton', label: 'close button' }, app: mac.get(closers.get(id).app), parent: null } : null)
  // Milliseconds a real app takes per operation. Zero unless a replay sets it.
  mac.latency = { open: 0, window: 0 }
  mac.refuseWindow = () => false

  const ops = ['new_window', 'move_window', 'resize_window', 'set_window', 'raise_window', 'close_window']
  return async (action, app, gen, event, original, target) => {
    const op = action.do
    if (closers.has(action.id) && op === 'click') {
      const win = closers.get(action.id)
      if (windows.includes(win)) change(app, { do: 'close_window', window: win.id }, event)
      return null
    }
    if (ops.includes(op)) {
      await mac.sleep(op === 'new_window' ? mac.latency.open : mac.latency.window, gen)
      if (op === 'new_window' && mac.refuseWindow(app.name)) throw Error('I couldn’t confirm one new window in ' + app.name + '.')
      change(app, action, event)
      if (op === 'new_window' && app.name === 'TextEdit') app.root.children[0].value = ''
      target(app)
      return null
    }
    const typing = current(app)
    if (typing && (op === 'type' || op === 'key') && (shells.has(app.name) || app.name === 'Finder')) {
      const keys = String(action.keys ?? '').toLowerCase()
      if (app.name === 'Finder' && op === 'key' && ['cmd+shift+g', 'shift+cmd+g'].includes(keys)) typing.asking = true
      if (app.name !== 'Finder' || typing.asking) {
        const text = op === 'type' ? action.text : ['return', 'enter'].includes(keys) ? '\n' : ''
        if (keys === 'escape') typing.asking = false
        if (text) {
          focus(app, typing)
          enter(app, typing, text)
          event.window = typing.id
          event.text += ' window ' + typing.id
          target(app)
          return null
        }
      }
    } else if (typing && op === 'type') {
      const result = await original()
      event.window = typing.id
      if (!app.address) typing.text = (typing.text ?? '') + action.text
      return result
    }
    const first = action.strokes?.[0]?.[0]
    const tabDrag = app.address && first && mac.at(app, first.x, first.y)?.e.role === 'AXTab'
    if (op === 'drag' && !action.verify && (action.from || action.to || fixtures.has(app) || tabDrag)) {
      const stroke = action.strokes?.[0]
      const from = endpoint(app, action.from ?? stroke?.[0])
      const to = endpoint(app, action.to ?? stroke?.at(-1))
      if (!current(app)) throw Error('Drag requires an open window')
      focus(app, current(app))
      const ms = (action.ms ?? 60) + (action.hold_ms ?? 0)
      if (!Number.isFinite(ms) || ms < 0 || ms > 10000) throw Error('Invalid drag duration')
      const start = performance.now()
      await mac.sleep(ms, gen)
      event.durationMs = Math.round(performance.now() - start)
      event.from = { x: from.x, y: from.y, id: from.element?.id }
      event.to = { x: to.x, y: to.y, id: to.element?.id }
      event.drop = drop(app, from, to)
      if (event.drop) event.text += ' ' + JSON.stringify(event.drop)
      mac.drag = { done: 1, changed: !!event.drop, ms: event.durationMs }
      return null
    }
    const result = await original()
    if (op === 'open_app' || op === 'focus_app') {
      const opened = mac.front
      if (opened.window) focus(opened, current(opened) ?? create(opened))
    } else if (action.keys === 'cmd+n' && app.name !== 'Notes') change(app, { do: 'new_window' }, event)
    else if (action.keys === 'cmd+w') change(app, { do: 'close_window' }, event)
    else if (action.keys === 'cmd+ctrl+f' || action.keys === 'ctrl+cmd+f') {
      const [x, y] = current(app).frame
      change(app, { do: 'set_window', frame: screens.find((s) => inside(s, { x, y })) }, event)
    }
    if (action.id && /^(Latest DM thread|Latest message|Older thread)$/.test(mac.find(action.id)?.e.label))
      app.window = mac.find(action.id).e.label
    return result
  }
}
