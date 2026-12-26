/*
 * Helm for Chrome: the service worker. It keeps one connection to Helm on this computer (a
 * WebSocket on 127.0.0.1, the port and secret Helm wrote into config.js) and does what Helm's AI
 * asks in the user's own Chrome: tabs in a "Helm" group, page reads and clicks through Helm's page
 * agent (page-agent.js, the same one the built-in browser uses), typing, keys, small JPEG
 * screenshots, JavaScript, the console. A tab Helm controls shows "Helm is controlling this tab"
 * with a Stop button; Stop (there, in the popup or in Helm) stops every action until Resume.
 *
 * Protocol (JSON text frames): we send {type:'hello', secret, version}; Helm sends
 * {type:'cmd', id, op, args} and we answer {type:'reply', id, ok, result|error}; either side
 * sends {type:'stop'|'resume'}; we ping every 20 s (an open, busy socket keeps this worker alive).
 */
import { HELM } from './config.js'

const VERSION = chrome.runtime.getManifest().version
const GROUP_TITLE = 'Tinihero'
/** Its name before the rename: a group still open from then is taken over. */
const OLD_GROUP_TITLE = 'Helm'
const LOAD_TIMEOUT_MS = 30_000
let socket = null
let pinger = null
let connecting = false

/* ------------------------------------------------------------------ state */

async function isStopped() {
  return (await chrome.storage.session.get('stopped')).stopped === true
}

async function controlled() {
  return new Set((await chrome.storage.session.get('tabs')).tabs ?? [])
}

async function setControlled(set) {
  await chrome.storage.session.set({ tabs: [...set] })
}

async function setStopped(stopped, tell) {
  await chrome.storage.session.set({ stopped })
  for (const tabId of await controlled()) await indicator(tabId, !stopped).catch(() => undefined)
  await badge()
  if (tell) send({ type: stopped ? 'stop' : 'resume' })
}

async function badge() {
  const on = socket?.readyState === WebSocket.OPEN
  const stopped = await isStopped()
  await chrome.action.setBadgeBackgroundColor({ color: stopped ? '#6b7280' : '#2563eb' })
  await chrome.action.setBadgeText({ text: on ? (stopped ? 'OFF' : 'ON') : '' })
}

/* ------------------------------------------------------------------ connection */

function send(message) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message))
}

function connect() {
  if (!HELM.port || !HELM.secret || connecting || socket?.readyState === WebSocket.OPEN) return
  connecting = true
  const ws = new WebSocket(`ws://127.0.0.1:${HELM.port}/chrome`)
  ws.onopen = () => {
    connecting = false
    socket = ws
    send({ type: 'hello', secret: HELM.secret, version: VERSION })
    clearInterval(pinger)
    pinger = setInterval(() => send({ type: 'ping' }), 20_000)
    void badge()
  }
  ws.onmessage = (e) => void onMessage(e.data)
  ws.onclose = () => {
    connecting = false
    if (socket === ws) socket = null
    clearInterval(pinger)
    void badge()
    setTimeout(connect, 2_000)
  }
  ws.onerror = () => undefined
}

async function onMessage(data) {
  let m
  try {
    m = JSON.parse(String(data))
  } catch {
    return
  }
  if (m.type === 'stop') return setStopped(true, false)
  if (m.type === 'resume') return setStopped(false, false)
  if (m.type !== 'cmd') return
  try {
    if ((await isStopped()) && !['tabs', 'info'].includes(m.op)) {
      throw new Error('The user pressed Stop in Chrome, so Tinihero may not act there now. Ask them to press Resume (the Tinihero extension, or Settings > Browser in Tinihero).')
    }
    send({ type: 'reply', id: m.id, ok: true, result: await run(m.op, m.args ?? {}) })
  } catch (err) {
    send({ type: 'reply', id: m.id, ok: false, error: err instanceof Error ? err.message : String(err) })
  }
}

chrome.runtime.onStartup.addListener(connect)
chrome.runtime.onInstalled.addListener(connect)
chrome.alarms.create('helm-keepalive', { periodInMinutes: 0.5 })
chrome.alarms.onAlarm.addListener(connect)
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.helm === 'stop') void setStopped(true, true).then(() => reply({ ok: true }))
  else if (msg?.helm === 'resume') void setStopped(false, true).then(() => reply({ ok: true }))
  else if (msg?.helm === 'status') void isStopped().then((stopped) => reply({ connected: socket?.readyState === WebSocket.OPEN, stopped, configured: !!HELM.port }))
  else return false
  return true
})
// A tab Helm controls keeps its console from the first line of every new page (before the page's own scripts).
chrome.webNavigation.onCommitted.addListener(({ tabId, frameId }) => {
  if (frameId !== 0) return
  void controlled().then((set) => {
    if (set.has(tabId)) void chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', injectImmediately: true, func: hookConsole }).catch(() => undefined)
  })
})
// Every new page in a controlled tab shows the indicator again (a link or a form submit loads one too).
chrome.webNavigation.onDOMContentLoaded.addListener(({ tabId, frameId }) => {
  if (frameId !== 0) return
  void Promise.all([controlled(), isStopped()]).then(([set, stopped]) => {
    if (set.has(tabId) && !stopped) void indicator(tabId, true).catch(() => undefined)
  })
})
chrome.tabs.onRemoved.addListener((tabId) => void controlled().then((set) => set.delete(tabId) && setControlled(set)))
connect()

/* ------------------------------------------------------------------ tabs */

async function helmGroup(windowId) {
  const [group] = await chrome.tabGroups.query({ title: GROUP_TITLE, windowId })
  if (group) return group.id
  const [old] = await chrome.tabGroups.query({ title: OLD_GROUP_TITLE, windowId })
  if (old) await chrome.tabGroups.update(old.id, { title: GROUP_TITLE })
  return old?.id
}

/** A tab Helm works in: in the "Helm" group, its indicator on, its console kept. */
async function take(tabId) {
  const tab = await chrome.tabs.get(tabId)
  const existing = await helmGroup(tab.windowId)
  if (tab.groupId !== existing || existing === undefined) {
    const groupId = await chrome.tabs.group({ tabIds: [tabId], ...(existing !== undefined ? { groupId: existing } : {}) })
    await chrome.tabGroups.update(groupId, { title: GROUP_TITLE, color: 'blue' })
  }
  const set = await controlled()
  set.add(tabId)
  await setControlled(set)
  await prepare(tabId)
}

/** After every load: the indicator and the console hook (both go with the old document). */
async function prepare(tabId) {
  await indicator(tabId, true).catch(() => undefined)
  await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: hookConsole }).catch(() => undefined)
}

async function loaded(tabId) {
  const started = Date.now()
  await new Promise((r) => setTimeout(r, 60))
  for (;;) {
    const tab = await chrome.tabs.get(tabId)
    if (tab.status === 'complete' || Date.now() - started > LOAD_TIMEOUT_MS) return tab
    await new Promise((r) => setTimeout(r, 100))
  }
}

const page = (tab) => ({ tabId: tab.id, url: tab.url ?? '', title: tab.title ?? '', loading: tab.status !== 'complete' })

/** page-agent.js's VERSION: a tab that still has an older one gets the new one. */
const AGENT_VERSION = 3

/** Helm's page agent in this tab's document (the extension's own isolated world), once per document. */
async function ensureAgent(tabId) {
  const [{ result } = {}] = await chrome.scripting.executeScript({ target: { tabId }, func: () => globalThis.__helmAgent?.version ?? 0 })
  if (!(result >= AGENT_VERSION)) await chrome.scripting.executeScript({ target: { tabId }, files: ['page-agent.js'] })
}

async function agent(tabId, call, args = []) {
  await ensureAgent(tabId)
  const [{ result } = {}] = await chrome.scripting.executeScript({ target: { tabId }, func: (c, a) => globalThis.__helmAgent[c](...a), args: [call, args] })
  return result
}

/* ------------------------------------------------------------------ operations */

async function run(op, a) {
  switch (op) {
    case 'tabs': {
      const set = await controlled()
      return (await chrome.tabs.query({})).map((t) => ({ ...page(t), active: t.active, helm: set.has(t.id) }))
    }
    case 'info':
      return page(await chrome.tabs.get(a.tabId))
    case 'open': {
      const tab = await chrome.tabs.create({ url: a.url, active: true })
      await take(tab.id)
      const done = await loaded(tab.id)
      await prepare(tab.id)
      return page(done)
    }
    case 'attach': {
      await chrome.tabs.update(a.tabId, { active: true })
      await take(a.tabId)
      return page(await chrome.tabs.get(a.tabId))
    }
    case 'navigate': {
      await chrome.tabs.update(a.tabId, { url: a.url })
      const done = await loaded(a.tabId)
      await prepare(a.tabId)
      return page(done)
    }
    case 'history': {
      if (a.action === 'back') await chrome.tabs.goBack(a.tabId)
      else if (a.action === 'forward') await chrome.tabs.goForward(a.tabId)
      else await chrome.tabs.reload(a.tabId)
      const done = await loaded(a.tabId)
      await prepare(a.tabId)
      return page(done)
    }
    case 'agent':
      return agent(a.tabId, a.call, a.args ?? [])
    case 'insert': {
      await ensureAgent(a.tabId)
      const [{ result } = {}] = await chrome.scripting.executeScript({ target: { tabId: a.tabId }, func: insertText, args: [a.ref, a.text] })
      return result
    }
    case 'key': {
      const [{ result } = {}] = await chrome.scripting.executeScript({ target: { tabId: a.tabId }, func: pressKey, args: [a.key] })
      await new Promise((r) => setTimeout(r, 120))
      return { ...result, ...page(await loaded(a.tabId)) }
    }
    case 'shot':
      return screenshot(a.tabId, a.maxWidth ?? 1280)
    case 'eval': {
      const [{ result } = {}] = await chrome.scripting.executeScript({ target: { tabId: a.tabId }, world: 'MAIN', func: evaluate, args: [a.code] })
      return result
    }
    case 'console': {
      const [{ result } = {}] = await chrome.scripting.executeScript({ target: { tabId: a.tabId }, world: 'MAIN', func: (n) => (globalThis.__helmConsole ?? []).slice(-n), args: [a.limit ?? 50] })
      return { entries: result ?? [] }
    }
    default:
      throw new Error(`Tinihero for Chrome does not know "${op}". Update the extension (Settings > Browser in Tinihero).`)
  }
}

/** A small JPEG of what the tab shows (the indicator hidden for the picture). */
async function screenshot(tabId, maxWidth) {
  const tab = await chrome.tabs.update(tabId, { active: true })
  await chrome.scripting.executeScript({ target: { tabId }, func: (show) => { const h = document.getElementById('helm-control-indicator'); if (h) h.style.display = show ? '' : 'none' }, args: [false] }).catch(() => undefined)
  await new Promise((r) => setTimeout(r, 50))
  let url
  try {
    url = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 70 })
  } finally {
    await chrome.scripting.executeScript({ target: { tabId }, func: (show) => { const h = document.getElementById('helm-control-indicator'); if (h) h.style.display = show ? '' : 'none' }, args: [true] }).catch(() => undefined)
  }
  const bitmap = await createImageBitmap(await (await fetch(url)).blob())
  const scale = Math.min(1, maxWidth / bitmap.width)
  const width = Math.round(bitmap.width * scale)
  const height = Math.round(bitmap.height * scale)
  const canvas = new OffscreenCanvas(width, height)
  canvas.getContext('2d').drawImage(bitmap, 0, 0, width, height)
  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.6 })).arrayBuffer())
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return { imageBase64: btoa(binary), mimeType: 'image/jpeg', width, height, url: tab.url ?? '' }
}

/* ------------------------------------------------------------------ injected into pages */

/** The visible sign on a tab Helm controls: a blue frame and "Helm is controlling this tab · Stop". */
async function indicator(tabId, on) {
  await chrome.scripting.executeScript({
    target: { tabId },
    args: [on],
    func: (show) => {
      const id = 'helm-control-indicator'
      const old = document.getElementById(id)
      if (!show) return void old?.remove()
      if (old) return
      const host = document.createElement('div')
      host.id = id
      host.style.cssText = 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647'
      const root = host.attachShadow({ mode: 'closed' })
      root.innerHTML = `<style>
        .edge{position:fixed;inset:0;border:3px solid #2563eb;box-sizing:border-box;pointer-events:none}
        .pill{position:fixed;top:10px;left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:10px;
          padding:5px 6px 5px 12px;border-radius:999px;background:#1d4ed8;color:#fff;pointer-events:auto;
          font:500 13px/18px -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif}
        button{all:unset;cursor:pointer;padding:2px 10px;border-radius:999px;background:#fff;color:#1d4ed8;font-weight:600}
      </style><div class="edge"></div><div class="pill" role="status">Tinihero is controlling this tab<button type="button">Stop</button></div>`
      root.querySelector('button').addEventListener('click', () => chrome.runtime.sendMessage({ helm: 'stop' }))
      document.documentElement.appendChild(host)
    }
  })
}

/** Page's own world: keep the last console lines (only while Helm controls the tab). */
function hookConsole() {
  if (globalThis.__helmConsole) return
  const buf = (globalThis.__helmConsole = [])
  const keep = (level, parts) => {
    const text = parts.map((x) => { try { return typeof x === 'string' ? x : JSON.stringify(x) } catch { return String(x) } }).join(' ')
    buf.push({ level, text: text.slice(0, 500), at: Date.now() })
    if (buf.length > 200) buf.shift()
  }
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
    const orig = console[level]
    console[level] = function (...parts) {
      try { keep(level, parts) } catch {}
      return orig.apply(this, parts)
    }
  }
  addEventListener('error', (e) => keep('error', [e.message]))
  addEventListener('unhandledrejection', (e) => keep('error', [`Unhandled rejection: ${e.reason}`]))
}

/** Replace a field's text the way typing does (input events fire; React and Vue see it). */
function insertText(ref, text) {
  const f = globalThis.__helmAgent.focusField(ref, text)
  if (!f.ok || f.done) return f
  const el = document.activeElement
  if (el && 'value' in el && typeof el.select === 'function') el.select()
  else if (el) getSelection().selectAllChildren(el)
  const done = text ? document.execCommand('insertText', false, text) : document.execCommand('delete')
  if (!done && el && 'value' in el) {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set
    if (setter) setter.call(el, text)
    else el.value = text
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }
  return { ok: true }
}

/** A key on the focused element: Enter submits its form, Tab moves on, "Meta+A" style combos. */
function pressKey(spec) {
  const parts = String(spec).split('+')
  const key = parts.pop() || spec
  const mods = new Set(parts.map((p) => p.toLowerCase()))
  const el = document.activeElement || document.body
  const init = { key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, bubbles: true, cancelable: true, metaKey: mods.has('meta') || mods.has('cmd'), ctrlKey: mods.has('control') || mods.has('ctrl'), altKey: mods.has('alt'), shiftKey: mods.has('shift') }
  const go = el.dispatchEvent(new KeyboardEvent('keydown', init))
  el.dispatchEvent(new KeyboardEvent('keyup', init))
  if (!go) return { ok: true, pressed: spec }
  if (key === 'Enter' && el.form && el.tagName === 'INPUT') el.form.requestSubmit ? el.form.requestSubmit() : el.form.submit()
  else if (key === 'Tab') {
    const all = [...document.querySelectorAll('a[href],button,input,select,textarea,[tabindex]:not([tabindex="-1"])')].filter((n) => !n.disabled)
    const next = all[(all.indexOf(el) + (init.shiftKey ? -1 : 1) + all.length) % all.length]
    next?.focus()
  } else if ((init.metaKey || init.ctrlKey) && key.toLowerCase() === 'a') document.execCommand('selectAll')
  return { ok: true, pressed: spec }
}

/** The page's own world: run the AI's JavaScript (awaited), a short readable result. */
async function evaluate(code) {
  try {
    let value = (0, eval)(code)
    if (value && typeof value.then === 'function') value = await value
    let text
    try { text = typeof value === 'string' ? value : JSON.stringify(value) } catch { text = String(value) }
    return { ok: true, value: text === undefined ? 'undefined' : String(text).slice(0, 20_000) }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return { ok: false, error: /unsafe-eval|Content Security Policy/i.test(msg) ? `This page does not allow running JavaScript (its Content Security Policy). Use snapshot, click and type instead. (${msg})` : msg }
  }
}
