// @ts-check
/**
 * A desk for everyday jobs: Chrome, Notes, TextEdit and Numbers for the FakeComputer, with
 * what decides how a model gets on in the real apps, as the real helper shows it (native/tree.swift, act.swift):
 *   - a page is there a moment after Return or a click on a link, until then the old one is still up
 *   - only what is in view is listed; the rest of a page comes with scrolling, Page Down or Find
 *   - Tab and Return inside typed text are key presses: the next field, the next cell, a form that is sent
 *   - long texts are cut in the list, a copied text is whole
 *   - an app that is not running needs a moment to open
 * Everything on it is made up. State {"desk":"<page Chrome shows>"} in HELM_COMPUTER_FAKE_STATE switches it on.
 */

const LOAD_MS = 1200, FOLLOW_MS = 900, ROWS = 44

export const PARKING = 'Parking is free for guests on the yard behind the house, enter from Mill Street and leave the ticket behind the windscreen.'
export const HOURS = 'We are open Monday to Friday from 7:30 to 18:00, on Saturday from 9:00 to 14:00, and we are closed on Sunday.'
const VIDEOS = ['a five minute guide', 'the quick way at home', 'step by step for beginners', 'with only two tools', 'what the shop never tells you', 'full repair, no cuts', 'three common mistakes', 'on the road', 'asked and answered', 'the old way', 'a test after one year', 'live from the workshop']

// ------------------------------------------------------------------ what a screenshot shows: the same window, to be read
const FONT = '000000000000005F00000007000700147F147F14242A7F2A12231308646236495620500008070300001C2241000041221C002A1C7F1C2A08083E080800807030000808080808000060600020100804023E5149453E00427F400072494949462141494D331814127F1027454545393C4A49493141211109073649494936464949291E0000140000004034000000081422411414141414004122140802015909063E415D594E7C1211127C7F494949363E414141227F4141413E7F494949417F090909013E414151737F0808087F00417F41002040413F017F081422417F404040407F021C027F7F0408107F3E4141413E7F090909063E4151215E7F09192946264949493203017F01033F4040403F1F2040201F3F4038403F631408146303047804036159494D43007F4141410204081020004141417F04020102044040404040000307080020545478407F284444383844444428384444287F385454541800087E090218A4A49C787F0804047800447D40002040403D007F1028440000417F40007C047804787C080404783844444438FC1824241818242418FC7C08040408485454542404043F44243C4040207C1C2040201C3C4030403C44281028444C9090907C4464544C440008364100000077000000413608000201020402'
const WIDE = 1200, HIGH = 800, CHAR = 12, LINE = 16
export const DESK_WINDOW = [160, 80, WIDE, HIGH]
const wrap = (/** @type {string} */ s, /** @type {number} */ n) => String(s).split('\n').flatMap((l) => l.match(new RegExp(`.{1,${n}}(?:\\s|$)|.{1,${n}}`, 'g')) ?? [''])

/** Where everything in the window stands, in picture points; every element gets its place on screen. @param {any} app */
export function layout(app) {
  /** @type {{ s: string, x: number, y: number, box?: boolean, dark?: boolean }[]} */
  const out = []
  let y = 8
  const put = (/** @type {any} */ e, /** @type {string} */ s, /** @type {number} */ x, /** @type {number} */ wide, box = false) => {
    const rows = wrap(s, Math.floor(wide / CHAR))
    e.frame = [DESK_WINDOW[0] + x, DESK_WINDOW[1] + y, box ? wide : Math.max(24, rows[0].length * CHAR), rows.length * LINE]
    for (const [i, r] of rows.entries()) out.push({ s: r, x, y: y + i * LINE, box: box && !i, dark: e.selected })
    return rows.length * LINE
  }
  const clear = (/** @type {any} */ e) => { delete e.frame; for (const c of e.children ?? []) clear(c) }
  clear(app.root)
  const words = (/** @type {any} */ e) => /Text(Field|Area)/.test(e.role) ? (e.value || (e.role === 'AXTextField' ? e.label : '')) : (e.role === 'AXCheckBox' ? (e.value === '1' ? '[x] ' : '[ ] ') : '') + (e.label ?? '')
  for (const part of app.root.children) {
    if (/Toolbar|TabGroup/.test(part.role)) {
      let x = 16
      for (const c of part.children) {
        const wide = c.role === 'AXTextField' ? 420 : Math.max(24, words(c).length * CHAR)
        if (x + wide > WIDE - 16) { x = 16; y += LINE + 4 }
        put(c, words(c).slice(0, Math.floor(wide / CHAR)), x, wide, c.role === 'AXTextField')
        x += wide + 24
      }
      y += LINE + 6
    } else if (part.role === 'AXTextArea') y += Math.max(LINE * 6, put(part, words(part), 40, WIDE - 80, true))
    else if (part.children && !app.grid) for (const c of part.children) y += put(c, words(c), c.role === 'AXHeading' ? 16 : 40, WIDE - 80, c.role === 'AXTextField') + 1
  }
  if (app.grid) {
    app.grid.top = y
    for (let r = 0; r < 16; r++) for (let c = 0; c < 7; c++) {
      const at = 'ABCDEFG'[c - 1] + r
      out.push({ s: !r ? (c ? 'ABCDEFG'[c - 1] : '') : c ? app.grid.text(at).slice(0, 12) : String(r), x: 16 + c * 160, y: y + r * 24, dark: c > 0 && r > 0 && app.grid.at() === at })
    }
  }
  return out
}

/** The window as a picture (raw RGB rows with their filter byte, for a PNG). @param {any} app */
export function deskPicture(app) {
  const raw = Buffer.alloc((WIDE * 3 + 1) * HIGH, 250)
  for (let y = 0; y < HIGH; y++) raw[y * (WIDE * 3 + 1)] = 0
  const dot = (/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ c) => { if (x >= 0 && x < WIDE && y >= 0 && y < HIGH) raw.fill(c, y * (WIDE * 3 + 1) + 1 + x * 3, y * (WIDE * 3 + 1) + 4 + x * 3) }
  for (const { s, x, y, box, dark } of layout(app)) {
    if (box || dark || app.grid && y >= app.grid.top) for (let i = -3; i < (app.grid && y >= app.grid.top ? 157 : 420); i++) { dot(x + i, y - 2, dark ? 30 : 190); dot(x + i, y + LINE, dark ? 30 : 190) }
    for (const [i, ch] of [...s.replace(/·/g, '-').replace(/…/g, '...').normalize('NFKD').replace(/[^ -~]/g, '')].entries()) {
      const g = (ch.charCodeAt(0) - 32) * 10
      for (let col = 0; col < 5; col++) {
        const bits = parseInt(FONT.slice(g + col * 2, g + col * 2 + 2), 16)
        for (let row = 0; row < 8; row++) if (bits >> row & 1) for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) dot(x + i * CHAR + col * 2 + dx, y + row * 2 + dy, 25)
      }
    }
  }
  return { raw, width: WIDE, height: HIGH }
}

/** Keys in a text: the caret, what is chosen, undo. false = not one of these. @param {any} at @param {string} k @param {{ clipboard: string }} mac */
export function editKey(at, k, mac) {
  const v = String(at.value ?? ''), keys = k.split('+'), name = String(keys.pop()).replace('arrow', ''), has = (/** @type {string} */ m) => keys.includes(m)
  const [from, to] = chosen(at)
  let p = at.pos ?? v.length
  const start = v.lastIndexOf('\n', p - 1) + 1, end = v.indexOf('\n', p) < 0 ? v.length : v.indexOf('\n', p)
  if (has('cmd') && 'acxvz'.includes(name)) {
    if (name === 'a') Object.assign(at, { pos: v.length, anchor: 0 })
    if ((name === 'c' || name === 'x') && to > from) mac.clipboard = v.slice(from, to)
    if (name === 'x' && to > from) insert(at, '')
    if (name === 'v') insert(at, mac.clipboard)
    if (name === 'z' && at.past?.length) Object.assign(at, { value: at.past.pop(), pos: undefined, anchor: undefined })
    at.preselected = false
    return true
  }
  if (name === 'backspace' || name === 'delete') {
    if (to === from) at.anchor = has('cmd') ? start : has('alt') || has('option') ? v.slice(0, p).search(/\S+\s*$/) : Math.max(0, p - 1)
    insert(at, '')
    return true
  }
  const col = p - start, word = has('alt') || has('option')
  if (name === 'left') p = has('cmd') ? start : word ? Math.max(0, v.slice(0, p).search(/\S+\s*$/)) : to > from && !has('shift') ? from : Math.max(0, p - 1)
  else if (name === 'right') p = has('cmd') ? end : word ? p + (/^\s*\S+/.exec(v.slice(p))?.[0].length ?? 0) : to > from && !has('shift') ? to : Math.min(v.length, p + 1)
  else if (name === 'up') p = has('cmd') || !start ? 0 : Math.min(start - 1, v.lastIndexOf('\n', start - 2) + 1 + col)
  else if (name === 'down') { const next = v.indexOf('\n', end + 1); p = has('cmd') || end === v.length ? v.length : Math.min(next < 0 ? v.length : next, end + 1 + col) }
  else return false
  at.anchor = has('shift') ? at.anchor ?? at.pos ?? v.length : undefined
  at.pos = p
  at.preselected = false
  return true
}
/** @param {any} at */
const chosen = (at) => { const n = String(at.value ?? '').length, p = at.pos ?? n, a = at.preselected ? 0 : at.anchor ?? p; return at.preselected ? [0, n] : [Math.min(a, p), Math.max(a, p)] }
/** What typing does: it takes the place of what is chosen. @param {any} at @param {string} text */
export function insert(at, text) {
  const v = String(at.value ?? ''), [from, to] = chosen(at)
  ;(at.past ??= []).push(v)
  Object.assign(at, { value: v.slice(0, from) + text + v.slice(to), pos: from + text.length, anchor: undefined, preselected: false })
}

/**
 * @param {(role: string, label?: string, extra?: any) => any} el
 * @param {string} start the page Chrome shows
 * @param {number} n which fresh Mac this is: every one has new process numbers, like apps that were started again
 */
export function makeDesk(el, start, n) {
  const pid = (/** @type {number} */ k) => 1000 + n * 20 + k
  const text = (/** @type {string} */ t) => el('AXStaticText', t)
  const link = (/** @type {string} */ t, /** @type {string} */ to) => el('AXLink', t, { to })
  const desk = { sent: /** @type {any} */ (null), opened: /** @type {string[]} */ ([]) }

  // ---------------------------------------------------------------- Chrome
  const field = (/** @type {string} */ label, extra = {}) => el('AXTextField', label, { value: '', ...extra })
  /** @returns {{ title: string, rows: any[], form?: any[] }} */
  function page(/** @type {string} */ to) {
    const videos = (/** @type {string} */ words) => VIDEOS.flatMap((v, i) => [link(`${words}: ${v}, ${i + 4} minutes`, 'watch:' + i + ':' + words), link('Workshop ' + (i + 1), 'youtube.com/@workshop' + i), text(`${i + 3}K views · ${i + 1} days ago`)])
    const top = () => [el('AXButton', 'Guide'), link('YouTube Home', 'youtube.com'), field('Search', { search: true }), el('AXButton', 'Search', { go: 'search' }), el('AXButton', 'Search with your voice'), el('AXButton', 'Create'), el('AXButton', 'Notifications')]
    if (to.startsWith('watch:')) {
      const [, i, words] = to.split(':')
      const title = `${words}: ${VIDEOS[Number(i)]}`
      return { title: title + ' - YouTube', rows: [...top(), el('AXButton', 'Pause'), el('AXButton', 'Next'), el('AXButton', 'Mute'), el('AXHeading', title), link('Workshop ' + (Number(i) + 1), 'youtube.com/@workshop' + i), el('AXButton', 'Subscribe'), el('AXButton', 'Like'), el('AXButton', 'Share'), el('AXButton', 'Save'), text('1,2K comments'), ...videos('More like this')] }
    }
    const found = /youtu.*[?&]search_query=([^&]+)/i.exec(to)
    if (found) {
      const words = decodeURIComponent(found[1].replaceAll('+', ' '))
      return { title: words + ' - YouTube', rows: [...top(), el('AXButton', 'Filters'), ...videos(words)] }
    }
    if (/youtu/i.test(to)) return { title: 'YouTube', rows: [...top(), ...['Home', 'Shorts', 'Subscriptions', 'History'].map((t) => link(t, 'youtube.com')), ...videos('A video about lamps')] }
    if (to === 'new') return { title: 'New Tab', rows: [link('Gmail', 'mail'), link('Images', 'images'), field('Search Google or type a URL'), el('AXButton', 'Search by voice'), el('AXButton', 'Customize Chrome')] }
    if (to === 'form') {
      const form = [field('Full name'), field('Email'), field('Phone'), field('Town')]
      const more = [el('AXCheckBox', 'Send me the newsletter', { value: '0', press: 'toggle' }), el('AXButton', 'Send', { go: 'send' })]
      return { title: 'ZZ-TEST contact form', form: [...form, ...more], rows: [link('Home', 'cafe'), link('Contact', 'form'), el('AXHeading', 'Write to us'), text('We answer within two days.'), ...form.flatMap((f) => [text(f.label), f]), ...more, text('ZZ-TEST Ltd., Mill Street 4')] }
    }
    if (to === 'cafe' || to === 'long') {
      const long = to === 'long'
      const rooms = ['Attic', 'Garden', 'River', 'Mill', 'Baker', 'Miller'].flatMap((r, i) => [el('AXHeading', r + ' room'), text(`${2 + i} beds, a view of the ${i % 2 ? 'yard' : 'river'}, from ${60 + i * 5} euros a night.`), text('Breakfast is served from 7:00 to 10:00.'), link('See the ' + r + ' room', 'cafe'), el('AXButton', 'Next picture'), text('Free wifi · Shower · Desk'), link('Prices of the ' + r + ' room', 'cafe'), text('Guests gave it ' + (8 + (i % 2) / 2) + ' of 10.')])
      return { title: long ? 'ZZ-TEST guest house' : 'ZZ-TEST cafe', rows: [link('Home', 'cafe'), link('Menu', 'cafe'), link('Contact', 'form'), el('AXHeading', long ? 'A small guest house by the river' : 'A small cafe in the old mill'), text('Coffee, soup and cakes from our own oven.'),
        ...(long ? [...rooms, el('AXHeading', 'Getting here'), text('The bus stop Old Mill is two minutes away.'), text(PARKING), el('AXHeading', 'Contact'), text('ZZ-TEST guest house, Mill Street 4')]
          : [el('AXHeading', 'Today'), text('Pumpkin soup, 4 euros'), text('Plum cake, 3 euros'), el('AXHeading', 'Opening hours'), text(HOURS), el('AXHeading', 'Where we are'), text('Mill Street 4, next to the bridge'), link('See the map', 'cafe')])] }
    }
    return { title: to + ' - Google Search', rows: [field('Search', { value: to }), link('All', to), link('Images', to), ...Array.from({ length: 9 }, (_, i) => [link(`${to} · result ${i + 1}`, 'cafe'), text(`A page about ${to}.`)]).flat()] }
  }
  const address = el('AXTextField', 'Address and search bar', { value: '' })
  const web = el('AXWebArea', '', { children: [] })
  const bar = el('AXToolbar', undefined, { children: [el('AXButton', 'Back'), el('AXButton', 'Forward'), el('AXButton', 'Reload'), address, el('AXButton', 'Extensions')] })
  const tabs = el('AXTabGroup', undefined, { children: [el('AXTab', ''), el('AXButton', 'New Tab')] })
  const chrome = /** @type {any} */ ({
    name: 'Google Chrome', bundleId: 'com.google.Chrome', pid: pid(1), window: '', read: 75,
    menus: { File: ['New Tab', 'New Window', 'Open Location…', 'Close Tab', 'Print…'], Edit: ['Undo', 'Cut', 'Copy', 'Paste', 'Select All', 'Find'], View: ['Reload This Page', 'Zoom In'], History: ['Back', 'Forward'] },
    root: el('AXWindow', '', { children: [tabs, bar, web] }), now: { title: '', rows: [] }, top: 0
  })
  const view = () => { web.children = chrome.now.rows.slice(chrome.top, chrome.top + ROWS) }
  const put = (/** @type {string} */ to) => {
    chrome.now = page(to)
    chrome.window = chrome.root.label = web.label = tabs.children[0].label = chrome.now.title
    address.value = to === 'new' ? '' : /^(form|cafe|long|watch:)/.test(to) ? 'https://zz-test.example/' + to.split(':')[0] : to
    chrome.top = 0
    // A page that comes in is a new one, also for the accessibility list.
    web.id = el('AXWebArea').id
    view()
  }
  const go = (/** @type {any} */ mac, /** @type {string} */ to, ms = LOAD_MS) => {
    mac.setFocus(chrome, null)
    const mine = (chrome.loading = {})
    mac.record({ loading: to })
    setTimeout(() => {
      if (chrome.loading !== mine) return
      put(to)
      if (to.startsWith('watch:')) desk.opened.push(to)
      mac.record({ loaded: chrome.now.title })
      mac.pulse(chrome)
    }, ms)
  }
  const scroll = (/** @type {number} */ by) => { chrome.top = Math.max(0, Math.min(Math.max(0, chrome.now.rows.length - ROWS), chrome.top + Math.round(by))); view() }
  const press = (/** @type {any} */ mac, /** @type {any} */ e) => {
    if (e.to) go(mac, e.to, FOLLOW_MS)
    else if (e.go === 'send') desk.sent = Object.fromEntries(chrome.now.form.map((/** @type {any} */ f) => [f.label, f.value]))
    else if (e.go === 'search') { const words = chrome.now.rows.find((/** @type {any} */ r) => r.search)?.value; if (words) go(mac, 'youtube.com/results?search_query=' + encodeURIComponent(words), FOLLOW_MS) }
    else if (e.press === 'toggle') e.value = e.value === '1' ? '0' : '1'
    else return false
    return true
  }
  const select = (/** @type {any} */ e) => { e.preselected = e === address }
  chrome.key = (/** @type {any} */ mac, /** @type {string} */ k, /** @type {any} */ at) => {
    if (k === 'cmd+l' || k === 'cmd+t') {
      if (k === 'cmd+t') { chrome.loading = null; put('new'); mac.record({ newTab: chrome.name }) }
      mac.setFocus(chrome, address)
      select(address)
    } else if (k === 'cmd+f') {
      bar.children = bar.children.filter((/** @type {any} */ c) => c.label !== 'Find')
      bar.children.push(field('Find'))
      mac.setFocus(chrome, bar.children.at(-1))
    } else if (k === 'escape' || k === 'esc') bar.children = bar.children.filter((/** @type {any} */ c) => c.label !== 'Find')
    else if ((k === 'return' || k === 'enter') && at === address && address.value) go(mac, address.value.trim())
    else if ((k === 'return' || k === 'enter') && at?.search && at.value) go(mac, 'youtube.com/results?search_query=' + encodeURIComponent(at.value), FOLLOW_MS)
    else if ((k === 'return' || k === 'enter') && chrome.now.form?.includes(at) && at.role === 'AXTextField') press(mac, { go: 'send' })
    else if (k === 'tab' || k === 'shift+tab') {
      const list = [address, ...chrome.now.rows.filter((/** @type {any} */ r) => ['AXTextField', 'AXCheckBox', 'AXButton', 'AXLink'].includes(r.role))]
      const next = list[(list.indexOf(at) + (k === 'tab' ? 1 : list.length - 1)) % list.length]
      mac.setFocus(chrome, next)
      if (next.value) next.preselected = true
    } else if ((k === 'space' || k === 'return' || k === 'enter') && at && at.role !== 'AXTextField') press(mac, at)
    else if (['pagedown', 'page_down', 'pgdn', 'space'].includes(k) && at?.role !== 'AXTextField') scroll(ROWS - 6)
    else if (['pageup', 'page_up', 'pgup'].includes(k)) scroll(6 - ROWS)
    else if (['end', 'cmd+down'].includes(k) && at?.role !== 'AXTextField') scroll(1e6)
    else if (['home', 'cmd+up'].includes(k) && at?.role !== 'AXTextField') scroll(-1e6)
    else if (['down', 'arrowdown'].includes(k) && at?.role !== 'AXTextField') scroll(2)
    else return false
    return true
  }
  chrome.typed = (/** @type {any} */ mac, /** @type {any} */ at) => {
    if (at?.label !== 'Find') return
    const hit = chrome.now.rows.findIndex((/** @type {any} */ r) => String(r.label ?? '').toLowerCase().includes(at.value.toLowerCase()))
    if (hit >= 0 && (hit < chrome.top || hit >= chrome.top + ROWS)) { chrome.top = 0; scroll(hit - ROWS / 2) }
  }
  chrome.click = press
  chrome.scroll = (/** @type {any} */ _mac, /** @type {number} */ dy) => scroll(dy)
  chrome.show = (/** @type {any} */ e) => { const at = chrome.now.rows.indexOf(e); if (at >= 0 && (at < chrome.top || at >= chrome.top + ROWS)) { chrome.top = 0; scroll(at - ROWS / 2) } }
  chrome.all = () => chrome.now.rows.map((/** @type {any} */ r) => r.value || r.label || '').join('\n')
  chrome.menu = (/** @type {any} */ mac, /** @type {string} */ item) => {
    const keys = /** @type {Record<string, string>} */ ({ 'new tab': 'cmd+t', 'open location…': 'cmd+l', copy: 'cmd+c', paste: 'cmd+v', 'select all': 'cmd+a', find: 'cmd+f' })[item.toLowerCase()]
    if (keys) mac.deskKey(chrome, keys)
  }
  // Not running: it opens with an empty tab, as slowly as on the user's Mac (2.1 s), and what is in the window comes after it.
  const closed = start === 'closed'
  put(closed ? 'new' : start)
  if (closed) Object.assign(chrome, { closed, launch: 1900, opened: (/** @type {any} */ mac) => { web.children = []; setTimeout(() => { if (!web.children.length) view(); mac.pulse(chrome) }, 400); mac.setFocus(chrome, address) } })

  // ---------------------------------------------------------------- Notes
  const old = ['Trip to the lake\nTent, stove, two blankets', 'Books to read\nThe old mill', 'Paint for the fence\nTwo cans, green', 'Birthday list\nA lamp, a scarf', 'Wifi at the office\nAsk Jana', 'Garden\nCut the hedge in March']
  const notes = old.map((t) => ({ text: t, old: true, row: el('AXRow', ''), area: el('AXTextArea', undefined, { value: t }) }))
  const list = el('AXTable', 'Notes', { children: [] })
  const notesApp = /** @type {any} */ ({
    name: 'Notes', bundleId: 'com.apple.Notes', pid: pid(2), window: 'Notes', read: 25,
    menus: { File: ['New Note', 'New Folder', 'Close', 'Pin Note'], Edit: ['Undo', 'Cut', 'Copy', 'Paste', 'Select All'], Format: ['Title', 'Heading', 'Checklist'] }
  })
  const named = (/** @type {any} */ note) => { const [first = '', next = ''] = note.text.split('\n'); note.row.label = `${first || 'New Note'} · ${note.old ? 'Monday' : '9:41'} · ${next || 'No additional text'}` }
  const open = (/** @type {any} */ note) => {
    for (const x of notes) x.row.selected = x === note
    list.children = notes.map((x) => x.row)
    notesApp.root.children = [...notesApp.root.children.filter((/** @type {any} */ c) => c.role !== 'AXTextArea'), note.area]
  }
  const newNote = (/** @type {any} */ mac) => {
    const note = { text: '', old: false, row: el('AXRow', ''), area: el('AXTextArea', undefined, { value: '' }) }
    notes.unshift(note)
    named(note)
    open(note)
    mac.setFocus(notesApp, note.area)
  }
  notesApp.root = el('AXWindow', 'Notes', { children: [
    el('AXToolbar', undefined, { children: [...['Delete', 'New Note', 'Format', 'Checklist', 'Table', 'Attachments', 'Link', 'Share'].map((t) => el('AXButton', t, t === 'New Note' ? { go: 'new' } : {})), el('AXTextField', 'Search', { value: '' })] }),
    el('AXOutline', 'Folders', { children: ['All iCloud · 6', 'Notes · 6', 'Work · 0', 'Recently Deleted · 2'].map((t) => el('AXRow', t)) }), list] })
  notes.forEach(named)
  open(notes[0])
  notesApp.key = (/** @type {any} */ mac, /** @type {string} */ k) => k === 'cmd+n' && (newNote(mac), true)
  notesApp.click = (/** @type {any} */ mac, /** @type {any} */ e) => {
    if (e.go === 'new') return newNote(mac), true
    const note = notes.find((x) => x.row === e)
    return !!note && (open(note), true)
  }
  notesApp.typed = () => { for (const x of notes) { x.text = x.area.value; named(x) } }
  notesApp.menu = (/** @type {any} */ mac, /** @type {string} */ item) => { if (/^new note/i.test(item)) newNote(mac) }

  // ---------------------------------------------------------------- TextEdit (not running yet)
  const doc = el('AXTextArea', undefined, { value: '', focused: true })
  const textEdit = /** @type {any} */ ({
    name: 'TextEdit', bundleId: 'com.apple.TextEdit', pid: pid(3), window: 'Untitled', read: 20, launch: 900, closed: true,
    menus: { File: ['New', 'Open…', 'Save…', 'Close'], Edit: ['Undo', 'Cut', 'Copy', 'Paste', 'Select All'] },
    root: el('AXWindow', 'Untitled', { children: [el('AXToolbar', undefined, { children: ['Bold', 'Italic', 'Underline', 'Align Left', 'Center', 'Align Right'].map((t) => el('AXCheckBox', t, { value: '0' })) }), doc] })
  })

  // ---------------------------------------------------------------- Numbers: an empty sheet, A1 is chosen
  const cells = /** @type {Record<string, any>} */ ({})
  const lines = /** @type {Record<number, any>} */ ({})
  const sheet = el('AXTable', 'Table 1', { children: [] })
  const numbers = /** @type {any} */ ({
    name: 'Numbers', bundleId: 'com.apple.iWork.Numbers', pid: pid(4), window: 'ZZ-TEST numbers', read: 40, col: 0, row: 1, from: 0,
    menus: { File: ['New…', 'Save…', 'Close'], Edit: ['Undo', 'Cut', 'Copy', 'Paste', 'Select All'], Table: ['Add Row Above', 'Add Row Below'] },
    root: el('AXWindow', 'ZZ-TEST numbers', { children: [el('AXToolbar', undefined, { children: ['View', 'Add Category', 'Pivot Table', 'Insert', 'Table', 'Chart', 'Text', 'Shape', 'Media', 'Share', 'Format', 'Organize'].map((t) => el('AXButton', t)) }), el('AXTabGroup', undefined, { children: [el('AXButton', 'Add Sheet'), el('AXButton', 'Sheet 1')] })] })
  })
  const write = (/** @type {string} */ s) => {
    const at = String.fromCharCode(65 + numbers.col) + numbers.row
    cells[at] ??= el('AXStaticText', '')
    cells[at].label = numbers.fresh === at ? cells[at].label + s : s
    numbers.fresh = at
    // One line per row, its texts side by side, like every table the helper reads.
    const row = numbers.row
    const line = (lines[row] ??= el('AXRow', ''))
    line.label = Object.keys(cells).filter((c) => Number(c.slice(1)) === row).sort().map((c) => cells[c].label).slice(0, 3).join(' · ')
    sheet.children = Object.keys(lines).map(Number).sort((a, b) => a - b).map((n) => lines[n])
    // The helper leaves out a table with nothing in it.
    if (!numbers.root.children.includes(sheet)) numbers.root.children.push(sheet)
  }
  const move = (/** @type {number} */ x, /** @type {number} */ y) => { numbers.fresh = null; numbers.whole = false; numbers.col = Math.max(0, numbers.col + x); numbers.row = Math.max(1, numbers.row + y) }
  numbers.write = write
  numbers.key = (/** @type {any} */ mac, /** @type {string} */ k) => {
    if (k === 'tab') move(1, 0)
    else if (k === 'shift+tab') move(-1, 0)
    // Return goes down to where the row of Tabs began.
    else if (k === 'return' || k === 'enter') { move(0, 1); numbers.col = numbers.from }
    else if (/^(arrow)?(left|right|up|down)$/.test(k)) { move(/right/.test(k) ? 1 : /left/.test(k) ? -1 : 0, /down/.test(k) ? 1 : /up/.test(k) ? -1 : 0); numbers.from = numbers.col }
    else if (k === 'cmd+a') numbers.whole = true
    else if (k === 'cmd+c') {
      const rows = Object.keys(lines).map(Number).sort((a, b) => a - b)
      mac.clipboard = numbers.whole ? rows.map((r) => 'ABCDEFG'.split('').map((c) => cells[c + r]?.label ?? '').join('\t').trimEnd()).join('\n') : cells[cellAt()]?.label ?? ''
    } else if (k === 'backspace' || k === 'delete') write('')
    else if (k === 'cmd+v') { String(mac.clipboard).split('\n').forEach((line, i) => { line.split('\t').forEach((c, j) => { if (c) write(c); if (j < line.split('\t').length - 1) move(1, 0) }); if (i < String(mac.clipboard).split('\n').length - 1) { move(0, 1); numbers.col = numbers.from } }) }
    else return false
    return true
  }
  const cellAt = () => String.fromCharCode(65 + numbers.col) + numbers.row
  numbers.grid = { top: 0, at: cellAt, text: (/** @type {string} */ at) => cells[at]?.label ?? '' }
  // A click on the picture of the sheet chooses that cell.
  numbers.spot = (/** @type {number} */ x, /** @type {number} */ y) => {
    const c = Math.floor((x - DESK_WINDOW[0] - 16) / 160), r = Math.floor((y - DESK_WINDOW[1] - numbers.grid.top) / 24)
    if (c >= 1 && c < 7 && r >= 1) { numbers.fresh = null; numbers.col = numbers.from = c - 1; numbers.row = r }
  }
  numbers.click = (/** @type {any} */ _mac, /** @type {any} */ e) => {
    const row = Object.keys(lines).find((n) => lines[Number(n)] === e)
    if (row) { numbers.fresh = null; numbers.col = numbers.from = 0; numbers.row = Number(row) }
    return !!row
  }

  const finder = { name: 'Finder', bundleId: 'com.apple.finder', pid: pid(0), window: 'Downloads', read: 20, menus: { File: ['New Folder', 'Move to Trash'] }, root: el('AXWindow', 'Downloads', { children: [el('AXOutline', 'Files', { children: [el('AXRow', 'report.pdf · 120 KB'), el('AXRow', 'notes.txt · 2 KB')] })] }) }
  return {
    apps: [chrome, finder, notesApp, numbers, textEdit],
    /** What a person would find on the desk: the check of a job reads only this. */
    state: () => ({
      page: chrome.now.title, sent: desk.sent, opened: desk.opened,
      form: chrome.now.form ? Object.fromEntries(chrome.now.form.filter((/** @type {any} */ f) => f.role !== 'AXButton').map((/** @type {any} */ f) => [f.label, f.value])) : null,
      notes: notes.filter((x) => !x.old).map((x) => x.text), oldNotes: notes.filter((x) => x.old).map((x) => x.text).join('|') === old.join('|') ? 'as before' : 'changed',
      textEdit: doc.value, cells: Object.fromEntries(Object.entries(cells).map(([k, c]) => [k, c.label]))
    })
  }
}
