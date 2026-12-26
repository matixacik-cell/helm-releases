import { workspace } from './workspace.mjs'
import { readFileSync } from 'node:fs'

/** The same numbers for the same seed, so a failed replay can be run again. */
function random(seed) {
  let n = seed >>> 0
  return () => (n = (Math.imul(n, 1664525) + 1013904223) >>> 0) / 2 ** 32
}

export const names = readFileSync(new URL('./apps.txt', import.meta.url), 'utf8')
  .trim()
  .split('\n')

function destination(text) {
  if (/\s/.test(text)) return
  try {
    const url = new URL(/^https?:\/\//i.test(text) ? text : 'https://' + text)
    if (!url.username && !url.password && /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(url.hostname)) return url
  } catch {
    // Invalid addresses are search terms.
  }
}

// World state is a function of desktop inputs only. No transcript or label access.
export function desktop(ReplayMac, seed, record, launch, installed = names) {
  const rand = random(7708 + seed * 3911)
  const mac = new ReplayMac('normal')
  mac.apps = mac.apps.filter((a) => installed.includes(a.name))
  let pid = 5000
  const el = (label, role = 'AXButton') => ({ id: 'e' + ++pid, label, role })
  for (const name of installed) {
    if (!mac.get(name))
      mac.apps.push({
        name,
        pid: ++pid,
        bundleId: 'fixture.' + pid,
        window: name,
        menus: {},
        root: { ...el(name, 'AXWindow'), children: [] }
      })
    if (!['Google Chrome', 'Mail', 'Notes'].includes(name)) mac.closed.add(name.toLowerCase())
  }
  mac.front = mac.get('Google Chrome')
  const chrome = mac.front
  // Alternate a restored browser and a cold startup with the same saved tabs.
  if (seed % 2) {
    mac.closed.add('google chrome')
    mac.front = mac.get('Notes')
  }
  const tabs = ['Inbox', 'Analytics', 'New Tab'].map((t) => el(t, 'AXTab'))
  tabs[2].selected = true
  chrome.root.children[0].children.push(...tabs)
  const tabsFor = (app) => app.root.children[0].children.filter((item) => item.role === 'AXTab')
  const weather = mac.get('Weather')
  weather.root.children = [
    el('Search', 'AXTextField'),
    el('New York', 'AXRow'),
    el('Chicago', 'AXRow'),
    el('Temperature 42°F', 'AXStaticText'),
    el('High 44°F Low 35°F', 'AXStaticText'),
    el('Tomorrow sunny 45°F', 'AXStaticText')
  ]
  for (const name of ['Claude', 'ChatGPT', 'Grok Bot'])
    mac.get(name).root.children = [
      el('Close Settings'),
      el('New chat'),
      el('Weekly plan'),
      el('Message', 'AXTextArea'),
      el('Send')
    ]
  // The fake helper normally omits link destinations. Live's browser
  // verification requires a document URL and a watch link, not just labels.
  const urls = new Map()
  const lines = mac.lines.bind(mac)
  mac.lines = (app) =>
    lines(app).map((line) => {
      const url = urls.get(line.trim().split(' ')[0])
      return url ? line + ' url ' + JSON.stringify(url) : line
    })
  // Keep the committed destination separate from address-bar edits and links
  // offered by a page. An in-page section keeps its parent document.
  const pages = new Map()
  const tabOf = (app) => app.root.children[0]?.children?.find((e) => e.role === 'AXTab' && e.selected) ?? app
  // The simulator owns one Live call. Keep its visible sets separate from
  // the event history so a later clear cannot erase a previously graded turn.
  const marks = new Map()
  mac.overlays = {
    clear() { marks.clear() },
    clearLive(_chat, name) {
      if (name) marks.delete(name)
      else marks.clear()
    },
    end() {},
    list: () => [...marks].flatMap(([name, what]) => typeof name === 'string' ? [{ name, what: what.join(', '), where: 'top right' }] : []),
    remove: (_chat, name) => marks.delete(name),
    arrange: async (_chat, name) => marks.has(name),
    live(_chat, app, _frame, items, valid, { name, replace } = {}) {
      if (!valid()) return false
      const visible = []
      for (const item of items) {
        if (item.type === 'anchor') continue
        const label = item.target?.id && mac.find(item.target.id)?.e?.label
        const kind = item.shape || item.style || item.body?.kind || item.type
        const text = [kind, label, item.text, item.body?.lines?.join('; ')].filter(Boolean).join(' ')
        visible.push(text)
        record('overlay', text, { app: app.name, name })
      }
      if (replace) marks.clear()
      marks.set(name ?? 'mark' + (marks.size + 1), visible)
      return true
    }
  }
  mac.endState = (overlays = [...marks.values()].flat()) => {
    const app = mac.front
    const tab = tabOf(app)
    const page = pages.get(tab)
    const field = mac.focused(app)
    return [
      app.name,
      app.address ? (page?.title ?? tab.label ?? app.window) : undefined,
      page?.url,
      field && !field.secure && ['AXTextArea', 'AXTextField'].includes(field.role) ? field.value : undefined,
      ...overlays.map((text) => 'overlay ' + text)
    ].filter(Boolean)
  }
  if (launch) mac.prepareLaunch(launch.app, launch.state)
  const operate = workspace(mac, el)
  let mapDestination
  const cold = new Set(mac.closed)
  // This one is open already: no start to wait for.
  mac.warm = name => cold.delete(name.toLowerCase())
  const original = mac.one.bind(mac)
  mac.one = async (action, given, gen, target) => {
    const hit = action.id && mac.find(action.id)
    const app = hit?.app || mac.get(action.app) || given || (action.window && mac.ownerOf(action.window)) || mac.front
    const name = action.app || app.name
    const label = hit?.e.label
    const detail = [action.do, name, label, action.keys, action.text, action.path].filter(Boolean).join(' ')
    const started = Date.now()
    const event = record('action', detail, { app: name, op: action.do })
    try {
      if (action.do === 'open_app' && cold.delete(name.toLowerCase())) {
        const ms = 1000 + Math.floor(rand() * 3001)
        record('launch', name, { ms })
        await mac.sleep(ms, gen)
      }
      const before = mac.log.length
      const title = app.window
      const siteField = app.address && mac.focused(app)
      const result = await operate(action, app, gen, event, () => original(action, given, gen, target), target)
      event.completedAt = event.at + (Date.now() - started)
      event.ok = true
      if (launch && action.do === 'open_app' && app === mac.front && app.window)
        record('effect', 'visible window ' + name, { ms: event.completedAt - event.at })
      if (action.keys === 'cmd+n' && app.name === 'Notes')
        mac.setFocus(
          app,
          app.root.children.find((e) => e.label === 'Note')
        )
      if (label === 'New chat')
        mac.setFocus(
          app,
          app.root.children.find((e) => e.label === 'Message')
        )
      if (action.keys === 'return' && app === weather) {
        const input = weather.root.children[0]
        if (input.value) {
          weather.window = input.value
          input.preselected = true
        }
      }
      if (app.name === 'Maps' && action.keys === 'cmd+r') {
        mapDestination ??= { ...el('Destination', 'AXTextField'), value: '' }
        const fields = app.root.children
        if (fields.includes(mapDestination)) fields.splice(fields.indexOf(mapDestination), 1)
        else {
          fields.push(mapDestination)
          mac.setFocus(app, mapDestination)
        }
      }
      if (siteField?.label === 'Search this site' && ['return', 'enter'].includes(action.keys)) {
        const query = siteField.value?.trim()
        if (query) {
          const tab = tabOf(app)
          const url = pages.get(tab)?.url
          const web = app.root.children[1]
          record('effect', 'site search ' + url + ' ' + query, { url, query })
          const arrival = () => {
            if (tabOf(app) !== tab || pages.get(tab)?.url !== url || app.root.children[1] !== web) return
            app.window = query + ' - Results'
            web.children = [siteField, el(query + ' results', 'AXHeading')]
            if (mac.siteResults) web.children.push(el('First match for ' + query, 'AXLink'))
          }
          if (!mac.siteResults) arrival()
          else if (mac.siteResults.delay !== null) setTimeout(arrival, mac.siteResults.delay).unref()
          mac.setFocus(app, null)
        }
      }
      if (action.keys === 'cmd+t' && app.address) {
        const tab = el('New Tab', 'AXTab')
        for (const item of tabsFor(app)) item.selected = false
        tab.selected = true
        app.root.children[0].children.push(tab)
        mac.refreshFrames(app)
      }
      if (label && hit.e.role === 'AXTab') {
        for (const item of tabsFor(app)) item.selected = item === hit.e
        app.window = label
      }
      for (const log of mac.log.slice(before)) {
        if (log.visit) {
          record('effect', 'visit ' + log.visit)
          const web = app.root.children[1]
          if (/ · Video · /.test(log.visit)) {
            urls.set(web.id, 'https://www.youtube.com/watch')
            web.children.push(el('Pause video'))
          }
          if (/official/i.test(log.visit))
            web.children.push({ ...el('Pricing', 'AXLink'), press: 'visit', section: true })
          if (!hit?.e.section)
            pages.set(tabOf(app), { title: app.window, url: urls.get(web.id) ?? urls.get(action.id) })
        }
        if (!log.query) continue
        const url = destination(log.query)
        if (url) {
          const web = app.root.children[1]
          // FakeComputer already supplies the canvas on drawing sites.
          if (web.label === 'Search results') {
            app.window = web.label = url.hostname
            web.children = [el(app.window, 'AXHeading'), el('Search this site', 'AXTextField')]
          }
          app.address.value = url.href
          const tab = tabOf(app)
          if (tab !== app) tab.label = app.window
          urls.set(web.id, url.href)
          pages.set(tab, { title: app.window, url: url.href })
          mac.windowOf(app).url = url.href
          record('effect', 'visit ' + url.href)
        } else {
          pages.set(tabOf(app), { title: app.window })
          mac.windowOf(app).url = log.query
        }
        let query = log.query
        try {
          query = decodeURIComponent(query.replaceAll('+', ' '))
        } catch {}
        if (!url) record('effect', 'search ' + query)
        const search = url ? url.searchParams.get('q') : query
        const results = search && mac.webResults?.find(set => new RegExp(set.query, 'i').test(search))?.links
        if (results) {
          app.root.children[1].children = results.map(({ label, url }) => {
            const link = { ...el(label, 'AXLink'), press: 'visit' }
            urls.set(link.id, url)
            return link
          })
        } else if (/official/i.test(query)) {
          app.root.children[1].children = [{ ...el('Harbour Museum · Official site', 'AXLink'), press: 'visit' }]
        } else if (/youtube|latest video/i.test(query)) {
          const web = app.root.children[1]
          const creator = 'Studio'
          const title = creator + ' · Video · A Day at the Fair'
          web.children = [
            el('Latest'),
            { ...el(title, 'AXLink'), press: 'visit' },
            { ...el(creator + ' · Video · Yesterday', 'AXLink'), press: 'visit' }
          ]
          if (query.startsWith('https://www.youtube.com/')) {
            urls.set(web.children[1].id, 'https://www.youtube.com/watch')
            if (query.includes('/results?')) {
              const channel = { ...el(creator, 'AXLink'), press: 'visit' }
              urls.set(channel.id, 'https://www.youtube.com/@' + creator.replaceAll(' ', ''))
              web.children.push(channel)
            }
          }
        }
      }
      if (action.do === 'click') mac.late?.(label)
      if (app.window !== title) mac.refreshTitle(app)
      if (event.frame) event.text += ' window ' + event.window + ' [' + event.frame.join(', ') + ']'
      return result
    } catch (error) {
      event.ok = false
      // Only the helper's abort command advances its generation. A desktop
      // error in the same tick is still an Error, not its abort sentinel.
      if (gen !== mac.abortGen && typeof error === 'symbol') event.cancelled = true
      throw error
    }
  }
  // Put a window in front as it was when the call began. Items are "heading X",
  // "tab X" (one of the page itself), "link X", "button X", "field X", "password X" or plain text.
  // `late`: pressing `press` brings `items` after `after` ms. Until then the old ones stay, or with `clears` go at once.
  mac.show = ({ app: name, title, url, items, late }) => {
    const app = mac.get(name)
    mac.closed.delete(name.toLowerCase())
    cold.delete(name.toLowerCase())
    mac.front = app
    app.window = title
    // Without a window of its own Helm rightly refuses every click in it.
    mac.windowOf(app)
    const roles = { heading: 'AXHeading', link: 'AXLink', button: 'AXButton', tab: 'AXLink', field: 'AXTextField', password: 'AXTextField' }
    const rows = list => list.map((item) => {
      const [, kind, label] = /^(?:(heading|link|button|tab|field|password) )?(.+)$/.exec(item)
      return { ...el(label, roles[kind] ?? 'AXStaticText'), ...(kind === 'field' && { value: '' }), ...(kind === 'password' && { secure: true }), ...(kind === 'link' && { press: 'visit' }) }
    })
    const shown = rows(items)
    if (!url) app.root.children = shown
    else {
      const web = { ...el(title, 'AXWebArea'), children: shown }
      app.root.children = [app.root.children[0], web]
      app.address.value = url
      urls.set(web.id, url)
      const tab = tabOf(app)
      if (tab !== app) tab.label = title
      pages.set(tab, { title, url })
    }
    mac.refreshTitle(app)
    const holder = url ? app.root.children[1] : app.root
    const tabs = holder.children.slice(0, items.filter(i => i.startsWith('tab ')).length)
    for (const t of tabs) t.selected = !!late && t.label === late.from
    mac.late = late && (label => {
      if (label !== late.press) return
      mac.late = undefined
      for (const t of tabs) t.selected = t.label === label
      const arrive = () => {
        holder.children = [...tabs, ...rows(late.items)]
        if (late.focus) mac.setFocus(app, holder.children.find(row => row.label === late.focus))
      }
      if (!late.after) return arrive()
      if (late.clears) holder.children = [...tabs]
      setTimeout(arrive, late.after).unref()
    })
  }
  // The fake helper acknowledges abort immediately. An in-flight launch
  // may still be unwinding when Live closes and the runner saves the trace.
  const pending = new Set()
  mac.settleActions = () => Promise.allSettled(pending)
  const handle = mac.handle.bind(mac)
  mac.handle = async (req, gen) => {
    if (['tree', 'shot'].includes(req.cmd)) {
      let app
      try {
        app = mac.findApp(req.app)
      } catch {}
      if (app)
        record('read', app.name + ' ' + app.window, { app: app.name, visible: mac.lines(app).join(' ').slice(0, 600) })
    }
    const result = handle(req, gen)
    if (req.cmd !== 'act') return result
    pending.add(result)
    try {
      return await result
    } finally {
      pending.delete(result)
    }
  }
  return mac
}
