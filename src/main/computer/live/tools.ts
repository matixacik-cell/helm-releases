import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { getDomain } from 'tldts'
import type { ComputerAction } from '@shared/computer'
import { computerTitle } from '@shared/step-titles'
import { REFUSE_SECURE } from '../safety'
import { browser } from './art'
import { frameAction } from './frames'
import { foundMark, parseOverlay, retryMark } from './overlay'
import { parseLine } from './grammar'
import { brought, itemSwitch, settle, type Press } from './arrival'
import type { ItemStateGoal } from './utterance'
import { runPicture, type PictureStep } from './pictures'
import { picturePlacementIssue, type PictureAuthority } from './picture-work'
import { describeFound, DOES, isNamed, saySearch, type FindFor, type PickRow } from '../find'
import { changed, LiveHalt, type ExpectedPrompt, type LiveHost, type LiveState, type Look } from './session'
import type { RunInTerminal } from './terminal-run'
import { namesAllWindows, WindowPlanError } from './window-authority'
import { newChats, parseChats, promptClient, type NewChats } from './new-chats'
import { hasKeyboardMenu, verifyKeyboardChange } from './keyboard-menu'
import type { VoiceApps } from './spoken-target'
import type { LiveTrace } from './timing'
import { targetChanged, usable } from './view'
import { newest, WebPilot } from './web'
import { emptyTab, readTabs, tabResult, type TabSnapshot } from './tabs'

import { adjust, chooseWindow, setUp, type BatchContext } from './window-fill'
import { WaitForWindowFinal, earlyWindowTool, manipulate, parseWindowTool, windowTool, type WindowTool, type WindowRef } from './window-tools'

export type Tool =
  | WindowTool
  | NewChats
  | { kind: 'open'; app: string }
  | { kind: 'blank'; app: string; count?: number }
  | { kind: 'read' | 'see'; app?: string }
  | { kind: 'find'; words: string; app?: string; then?: FindFor }
  | { kind: 'selectTab'; app: string; title: string; pid?: number }
  | { kind: 'tab' | 'url' | 'search' | 'latest'; app: string; value: string; current?: boolean; count?: number }
  | { kind: 'site'; app: string; site: string; query: string }
  | { kind: 'act'; action: ComputerAction; submit?: boolean }
  | { kind: 'overlay'; overlay: import('./overlay').Annotation }
  | { kind: 'pick'; what: string; beside?: string; show?: boolean }
  | { kind: 'picture'; steps: PictureStep[] }
  | { kind: 'cancel'; id: string }
  | { kind: 'watch'; app?: string; window: string; name: string; then?: string; own?: boolean }
  | { kind: 'stop' | 'handoff' | 'retract' }

export function creationCount(tool: Tool) {
  return tool.kind === 'tab' || tool.kind === 'url' || tool.kind === 'blank' ? tool.count : undefined
}

// Parse ONLY model output. In particular, never extract tools or arguments
// from the transcript, app text or a partial line in a broken stream.
export function parseTool(line: string, apps: VoiceApps, snapshot?: TabSnapshot): Tool | undefined {
  if (line.length > 4096 || /[\x00-\x1f]/.test(line)) return
  const name = (arg: string) => {
    const wanted = arg.trim().toLowerCase()
    // The plain word means the terminal the user uses, as it does in writing.
    if (wanted === 'terminal' && apps.terminals?.length) return apps.terminals[0]
    return apps.names.find(n => n.toLowerCase() === (wanted === 'apple terminal' ? 'terminal' : wanted))
  }
  const [op, ...rest] = line.split(' ')
  const arg = rest.join(' ').trim()
  if (op === 'newChats') {
    const batch = parseChats(arg)
    return batch && apps.names.includes(batch.app) ? batch : undefined
  }
  if (op === 'repeat') {
    const match = /^(\d+) ((?:blank|tab|urlNew)\b.*)$/.exec(arg)
    if (!match) return
    const count = Number(match[1])
    if (count < 2 || count > 16) return
    const tool = parseTool(match[2]!, apps, snapshot)
    if (tool && (tool.kind === 'blank' || tool.kind === 'tab' || tool.kind === 'url' && tool.current === false))
      return { ...tool, count }
    return
  }
  if (op === 'g' || op === 'drag' || op === 'window' || op === 'arrange' || op === 'windows' || op === 'nth' || op === 'choose') return parseWindowTool(op,arg,apps)
  if (op === 'find' || op === 'findToOpen' || op === 'findToChange')
    return arg && arg.length <= 300 ? { kind: 'find', words: arg, then: op === 'find' ? 'show' : op === 'findToOpen' ? 'open' : 'change' } : undefined
  if (op === 'cancel' && /^\d+(?:[ ,]+\d+)*$/.test(arg)) return { kind: 'cancel', id: arg }
  if (op === 'watch') {
    const [target, window = '', label = '', then, own, ...extra] = arg.split('|').map(v => v.trim())
    const app = target && name(target)
    if (app === undefined || extra.length || own !== undefined && own !== 'own') return
    return { kind: op, app: app || undefined, window: window.slice(0, 100), name: label.slice(0, 80), ...then && { then: then.slice(0, 120) }, ...own && { own: true } }
  }
  if (line === 'stop' || line === 'handoff' || line === 'retract') return { kind: line }
  if (op === 'open' || op === 'o' || op === 'f') {
    const app = name(arg)
    return app ? { kind: 'open', app } : undefined
  }
  if (op === 'blank') {
    const app = name(arg)
    return app && ['Notes', 'TextEdit'].includes(app) ? { kind: op, app } : undefined
  }
  if (line === 'readForOverlay') return { kind: 'read' }
  if (op === 'pick') {
    const part = /^(open|show)(?: (e\d{1,10}|"(?:[^"\\]|\\.){1,300}"))?\|(\S.{0,199})$/.exec(arg)
    return part ? { kind: op, what: part[3]!, beside: part[2]?.startsWith('"') ? JSON.parse(part[2]) as string : part[2], show: part[1] === 'show' } : undefined
  }
  if (op === 'read' || op === 'see') {
    const app = name(arg)
    return !arg || app ? { kind: op, app } : undefined
  }
  if (op === 'tabAt' && snapshot && /^\d+$/.test(arg)) {
    const app = name(snapshot.summary.app)
    const title = snapshot.titles[Number(arg) - 1]
    if (title && app && browser.test(app)) return { kind: 'selectTab', title, app, pid: snapshot.pid }
    return
  }
  if (op === 'selectTab') {
    const [title, browserName, extra] = arg.split('|')
    const app = name(browserName || apps.browser || '')
    if (app && browser.test(app) && title && !extra) return { kind: op, app, title }
    return
  }
  if (op === 'searchHere' || op === 'searchNew' || op === 'urlHere' || op === 'urlNew') {
    const tool = parseTool((op.startsWith('url') ? 'url ' : 'search ') + arg, apps)
    if (tool?.kind === 'search' || tool?.kind === 'url') return { ...tool, current: op.endsWith('Here') }
    return
  }
  if (op === 'tab' || op === 'search' || op === 'url' || op === 'latest') {
    const [value, override, extra] = arg.split('|').map(v => v.trim())
    const app = name((op === 'tab' ? arg : override) || apps.browser || '')
    if (!app || !browser.test(app) || extra !== undefined) return
    if (op === 'tab') return { kind: op, app, value: '' }
    if (!value || value.length > 512) return
    if (op === 'url') {
      try {
        const url = new URL(value.includes('://') ? value : 'https://' + value)
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !url.hostname.includes('.')) return
        return { kind: op, app, value: url.href }
      } catch { return }
    }
    return { kind: op, app, value }
  }
  if (op === 'site') {
    const [address, query, override, extra] = arg.split('|').map(v => v.trim())
    const app = name(override || apps.browser || '')
    if (!app || !browser.test(app) || !query || query.length > 256 || extra !== undefined) return
    const page = address ? parseTool('url ' + address + '|' + app, apps) : undefined
    if (address && page?.kind !== 'url') return
    return { kind: 'site', app, query, site: page?.kind === 'url' ? new URL(page.value).origin + '/' : '' }
  }
  const submit = line.startsWith('submit ')
  const cmd = parseLine(submit ? line.slice(7) : line)
  if (submit) {
    if (cmd && 'action' in cmd && cmd.action.do === 'type') return { kind: 'act', action: cmd.action, submit }
    return
  }
  if (cmd && 'picture' in cmd) {
    // Only names of installed apps, spelled their way.
    const steps = cmd.picture.map(s => 'app' in s && s.app ? { ...s, app: name(s.app) } : s)
    return steps.every((s, i) => !('app' in cmd.picture[i]! && cmd.picture[i].app) || 'app' in s && s.app) ? { kind: 'picture', steps: steps as PictureStep[] } : undefined
  }
  if (cmd && 'overlay' in cmd) return { kind: 'overlay', overlay: cmd.overlay }
  if (cmd && 'action' in cmd && !['wait', 'wait_for'].includes(cmd.action.do)) return { kind: 'act', action: cmd.action }
}

// The safety boundary is capability based. No model-selected text, key,
// click or menu command is ever executable from a partial transcript.
export function reversible(tool: Tool) {
  if (creationCount(tool)) return false
  if (windowTool(tool)) return earlyWindowTool(tool)
  switch (tool.kind) {
    case 'act': return tool.action.do === 'scroll'
    // A growing transcript cannot commit a fragment of dictated text.
    case 'overlay': return tool.overlay.items.every(i => i.type !== 'card' &&
      (i.type !== 'caption' || i.style === 'badge'))
    case 'handoff': case 'cancel': case 'stop': case 'retract': case 'site': case 'newChats': case 'picture': case 'pick': case 'watch': return false
    case 'url': return new URL(tool.value).pathname === '/' && !new URL(tool.value).search
    default: return true
  }
}

export function identity(tool: Tool, app?: string, previousLayout?: string[]) {
  // A second destination from the same source is not safe to try after
  // a completed drop. A new utterance gets its own set of identities.
  if (tool.kind === 'drag') return JSON.stringify(['drag',app,tool.from])
  if (tool.kind === 'arrange') {
    const targets = tool.targets.map(name => name === 'front' && app ? app : name)
    // A swap and the same explicit left/right placement are one action.
    // Use the order before this turn, even if a partial already moved both.
    if (tool.layout === 'swap' && previousLayout?.length === 2)
      return JSON.stringify(['arrange','halves',previousLayout.slice().reverse(),2,tool.display])
    const count = tool.count ?? targets.length
    const layout = tool.layout === 'grid' && count === 2 ? 'halves' : tool.layout
    return JSON.stringify(['arrange',layout,targets,count,tool.display])
  }
  if (tool.kind === 'blank') return JSON.stringify([tool.app, { do: 'key', keys: 'cmd+n' }, tool.count])
  if (tool.kind === 'act') return JSON.stringify([app, tool.action])
  if (tool.kind === 'overlay') {
    // A caption on a mark can change as the transcript grows. A label
    // requested on its own is still a separate annotation.
    const marks = new Set(tool.overlay.items.filter(i => i.type === 'mark').map(i => JSON.stringify(i.target)))
    const { drop, place } = tool.overlay
    if (drop || place) return JSON.stringify(['marks', drop, tool.overlay.name, place])
    return JSON.stringify([app, tool.overlay.name, tool.overlay.replace, tool.overlay.items.filter(i =>
      i.type !== 'caption' || i.style !== 'label' || !marks.has(JSON.stringify(i.target))).map(i =>
        i.type === 'caption' && i.style === 'timer' ? { ...i, until: undefined } : i)])
  }
  if (tool.kind === 'search' || tool.kind === 'latest') return JSON.stringify([tool.app, tool.kind, tool.current, tool.value.toLowerCase().replace(/^@/, '').replace(/\s+/g, '')])
  return JSON.stringify(tool)
}

// The page's own search box. Its role or label says so, or it is the only
// field there. Anything less certain is the model's choice.
export function searchBox(tree: string, namedOnly = false) {
  let page = -1
  const fields: string[] = []
  for (const row of tree.split('\n')) {
    const line = row.trimStart()
    if (!line) continue
    const depth = row.length - line.length
    if (depth <= page) page = -1
    if (/^e\d+ web(?:area)?\b/i.test(line)) page = depth
    else if (page >= 0 && /^e\d+ (?:textfield|combobox|searchfield)\b/i.test(line)) fields.push(line)
  }
  const own = fields.filter(f => /^e\d+ searchfield\b/i.test(f))
  const named = own.length ? own : fields.filter(f => /^e\d+ \w+ "[^"]*search/i.test(f))
  const [only, more] = named.length || namedOnly ? named : fields
  return only && !more ? only.split(' ', 1)[0] : undefined
}

function searchResultsArrived(before: string, after: string, query: string) {
  // Compare the document, excluding the address bar, tab strip and browser chrome.
  const document = (tree: string) => {
    let depth = -1
    return tree.split('\n').filter(row => {
      const line = row.trimStart()
      if (!line) return false
      const indent = row.length - line.length
      if (indent <= depth) depth = -1
      if (/^e\d+ web(?:area)?\b/i.test(line)) depth = indent
      return depth >= 0 && indent > depth
    }).join('\n')
  }
  const headings = (tree: string) => [...tree.matchAll(/^\s*e\d+ heading "([^"\n]+)"/gim)].map(match => match[1]!.toLowerCase())
  const earlier = document(before), current = document(after)
  const prior = new Set(headings(earlier))
  const text = query.trim().toLowerCase()
  return brought('\n' + earlier, '\n' + current) || headings(current).some(heading =>
    !prior.has(heading) && !/\b(?:loading|searching|please wait)\b/.test(heading) &&
    (/\b(?:no (?:results?|matches)|nothing found)\b/.test(heading) ||
      !!text && heading.includes(text) && /\bresults?\b/.test(heading)))
}

// Return submits an existing draft in these desktop AI clients. Only
// expose the shortcut on a focused, non-empty message field.
export function focusedPrompt(app: string | undefined, window: string) {
  if (!promptClient(app)) return false
  return window.split('\n').some(row => /^\s*e\d+ textarea .* = ".+".* focused$/.test(row))
}

export class MissingMark extends LiveHalt {}
export class FindViewOnly extends LiveHalt {}
export class WaitForWebFinal extends LiveHalt {}
export const uninstalledApp = 'The selected target is not an installed app. If the caller asked for an app, choose its name from Installed names or clarify if it is missing. For a website use visit, or searchWeb for an unknown domain.'

export class Desktop {
  private readonly windowBatch: import('./window-fill').VoiceBatch = { commands: new Map() }
  get terminalBatchStarted() { return this.windowBatch.commands.size > 0 }
  get keyboardChoiceStarted() { return !!this.windowBatch.choices?.size }
  state?: LiveState
  itemStateSatisfied = false
  urlVerified?: boolean
  promptState?: 'draft' | 'submitted'
  readonly capturedPictures: string[] = []
  private marked = new Set<string>()
  private opened = new Set<string>()
  private readonly earlyCreations = new Set<string>()
  private blankTab?: { app: string; pid?: number; tree: string }
  private after?: number
  private destination?: string

  private undo?: {
    app: string; pid: number; tab?: string
    prior?: { id: string; title: string }
    visit?: { kind: string; value: string; tree: string }
  }
  constructor(private host: LiveHost, private signal: AbortSignal, private trace: LiveTrace,
    private initialApps?: string[], private lastWindows: WindowRef[] = [], private pick?: PickRow,
    private runTerminal?: RunInTerminal) {}

  // A resumed turn keeps its own observation and action history. The
  // checked host still re-reads the target before using an element ID.
  resume(host: LiveHost, signal: AbortSignal, runTerminal?: RunInTerminal) {
    this.host = host
    this.signal = signal
    this.runTerminal = runTerminal
    return this
  }

  get reversibleStep() {
    if (this.undo) return (this.undo.tab ? 'New tab in ' : 'Launch of ') + this.undo.app
  }

  // A page that is still loading looks different each time. `loading` then
  // relies on the tab's identity alone, never on what the page shows.
  private async retract(loading = false) {
    const undo = this.undo
    this.undo = undefined
    const before = this.state
    if (!undo || !before?.tree || before.app !== undo.app) throw new LiveHalt('No reversible action.')
    const now = await this.observe(undo.app)
    const strip = readTabs(now.tree)
    const prior = undo.prior
    if (now.app !== undo.app || now.pid !== undo.pid || now.front !== undo.app || now.closed ||
        (!loading && undo.visit && undo.visit.tree !== now.tree) ||
        (prior && !strip.tabs.some(t => t.id === prior.id && t.title === prior.title)) ||
        (!loading && now.tree !== before.tree) || /\b(?:sheet|dialog|popover) "/.test(now.tree) ||
        (undo.tab && strip.active?.id !== undo.tab))
      throw new LiveHalt('The window changed. Left it alone.')
    // A cold launch can restore unsaved documents. Hide it instead of
    // quitting. Close only a tab whose new identity we observed ourselves.
    const result = await this.step({ do: 'key', keys: undo.tab ? 'cmd+w' : 'cmd+h' }, now)
    if (undo.tab) this.earlyCreations.clear()
    this.blankTab = undefined
    this.opened.delete(undo.app)
    this.destination = this.state = undefined
    return result
  }

  async observe(app = this.state?.app, picture = false) {
    this.signal.throwIfAborted()
    const state = await this.host.read(app, picture)
    this.signal.throwIfAborted()
    if (state.streamed && state.app && (picture || state.chromeStuck || !usable(state.tree))) {
      state.frame = await this.host.frame?.(state.app, this.after)
      this.signal.throwIfAborted()
      if (state.frame) this.trace.mark('frame_age_ms', 'pilot', Date.now(), Math.round(performance.now() - state.frame.at))
    }
    this.state = state
    return state
  }

  /** Check a draft's address book or conversation list without switching the observed source window. */
  async pictureRecipientView(app: string) {
    this.signal.throwIfAborted()
    const state = await this.host.read(app, false)
    this.signal.throwIfAborted()
    return state.app === app && !state.closed ? state.tree : ''
  }

  pictureImageId(state: LiveState) {
    return this.host.pictures?.imageId?.(state)
  }

  /** A click whose answer nobody has seen yet, and whether it came. */
  private press?: Press
  arrived = true

  /** The window after the last step. After a click: once what it brought is there. */
  async settled(patient = false) {
    const press = this.press
    if (!press || !this.state?.app) return this.observe()
    const { app, front } = this.state
    const { state, arrived } = await settle(press, () => this.observe(app), now => !!now.closed || now.app !== app || now.front !== front || changed({ ...now, tree: press.tree }, now),
      ms => sleep(ms, undefined, { signal: this.signal }), patient)
    this.trace.mark('content_wait_ms', 'pilot', Date.now(), Math.round(performance.now() - press.at))
    this.arrived = arrived
    if (arrived) this.press = undefined
    return state
  }

  /** Is there more in the window now than in `seen`? Waits for it if the click has not been answered yet. */
  async newer(seen: string) {
    return brought(seen, (await this.settled(true)).tree)
  }

  /** What to say once a many-window request has finished, or what was looked for is in view. */
  spoken?: string
  uneventful = false
  siteSearchResult: 'not-submitted' | 'unconfirmed' | 'visible' | 'interrupted' = 'not-submitted'
  /** What was found has another name than the user used, so a box alone does not tell the user what it is. */
  unnamed = false
  /** Found, and the user wants it opened, but it is not a plain way to somewhere: that press is a step of its own. */
  toPress = false
  /** The request was to find something. Until it ends only the way there is clicked. */
  private onlyLooking = false

  /** Tries the unnamed thing in the current window before searching elsewhere. */
  private async seen(words: string, open: boolean) {
    const look = await this.host.look!(words)
    this.signal.throwIfAborted()
    if ('why' in look) return
    const result = await this.useLook(words, look, !open)
    if (result) this.uneventful = true
    return result
  }

  private async useLook(what: string, look: Exclude<Look, { why: string }>, show: boolean) {
    const { box, state } = look
    try {
      // Anything Helm cannot be sure about is shown before it is asked about.
      const mark = show || !look.sure ? parseOverlay('box ' + box.join(',')) : null
      const shown = mark && await this.host.overlay?.(mark, state, () => !this.signal.aborted)
      if (show) {
        if (!shown) return
        this.trace.mark('action_sent')
        return 'Marked ' + what
      }
      const [x, y, w, h] = box
      const { width, height } = state.frame!
      await this.step({ do: 'click', x: (x + w / 2) * width / 1000, y: (y + h / 2) * height / 1000 }, state)
      this.state = { app: state.app, front: state.front, tree: '' }
      return 'Clicked ' + what
    } finally { look.release() }
  }

  private async step(action: ComputerAction, state: LiveState, quiet = false, expected?: ExpectedPrompt) {
    this.signal.throwIfAborted()
    this.press = undefined
    this.arrived = true
    const id = 'computer:' + randomUUID()
    const title = computerTitle({ action: 'act', app: action.app ?? state.app, actions: [action] })
    if (!quiet) this.host.event({ type: 'step-started', id, title })
    const timing: import('./session').LiveTiming['actions'][number] = { line: Date.now() }
    this.host.timing?.actions.push(timing)
    const end = this.trace.toolStart()
    let ok = false
    let reason: string | undefined
    try {
      const dispatch = () => {
        this.signal.throwIfAborted()
        timing.dispatch = Date.now()
        this.after = performance.now()
      }
      const result = await (expected ? this.host.act(action, state, dispatch, expected) : this.host.act(action, state, dispatch))
      this.signal.throwIfAborted()
      if (result.isError) {
        reason = result.text.split('\n')[0]
        throw new LiveHalt(reason)
      }
      ok = true
      // Canvas pixels do not appear in the accessibility tree. Keep the
      // helper's stroke verification so the model needn't infer a blank
      // canvas from an unchanged list of controls.
      return result.drawSummary ?? result.title
    } catch (error) {
      if (error instanceof LiveHalt) reason = error.message
      throw error
    } finally {
      timing.ok = ok
      timing.end = Date.now()
      end()
      if (!quiet) this.host.event({ type: 'step-finished', id, title, ok, reason })
    }
  }

  private async open(app: string) {
    const state = { app, front: app, tree: '' }
    if (this.opened.has(app)) return 'Already opened ' + app
    const title = await this.step({ do: 'open_app', app }, state)
    this.opened.add(app)
    this.state = state
    return title
  }

  // Start the browser immediately, even when replacing a nonempty page
  // or visiting a URL with a path must wait for final words.
  private async prepareWeb(tool: Extract<Tool, { value: string }>, unchanged: () => boolean) {
    if (this.state?.app !== tool.app || this.state.closed) await this.open(tool.app)
    if (!reversible(tool)) return false
    // A cold launch or a quick revision can outlive the proposed query.
    if (tool.kind === 'search') {
      if (!unchanged()) return false
      await sleep(80, undefined, { signal: this.signal })
      if (!unchanged()) return false
    }
    if (tool.current && this.blankTab?.app !== tool.app) {
      const current = await this.observe(tool.app)
      if (!emptyTab(current) || !unchanged()) return false
    }
    return true
  }

  private async navigate(tool: Extract<Tool, { value: string }>, final: boolean) {
    const { app, value, kind } = tool
    const undo = this.undo
    // A final correction to "here" may relocate this exact early visit.
    // Prove both the tab we created and the original selection before
    // closing anything. Never type into whichever tab happens to appear.
    if (final && tool.current && undo?.tab && undo.app === app &&
        undo.visit?.kind === kind && undo.visit.value === value) {
      if (!undo.prior) throw new LiveHalt('Original tab unconfirmed.')
      await this.retract()
      const restored = await this.observe(app)
      const active = readTabs(restored.tree).active
      if (restored.closed || restored.app !== app || restored.front !== app || restored.pid !== undo.pid ||
          active?.id !== undo.prior.id || active.title !== undo.prior.title)
        throw new LiveHalt('Original tab unconfirmed. Left it alone.')
    }
    if (this.blankTab?.app !== app) this.undo = undefined
    else if (tool.current !== undefined) {
      const now = await this.observe(app)
      if (now.closed || now.front !== app || now.pid !== this.blankTab.pid || now.tree !== this.blankTab.tree)
        throw new LiveHalt('New tab changed. No address entered.')
    }
    if (this.state?.app !== app || this.state.closed) await this.open(app)
    const state = { app, front: app, tree: '' }
    let created: LiveState | undefined
    if (!tool.current && this.blankTab?.app !== app) {
      const before = !final && await this.observe(app)
      if (before && tool.current !== undefined && (!before.pid || before.front !== app || before.closed))
        throw new WaitForWebFinal('Browser not ready. Destination not submitted yet.')
      await this.step({ do: 'key', keys: 'cmd+t' }, state)
      if (before && before.pid && before.front === app) {
        const { tabs: previous, active: prior } = readTabs(before.tree)
        created = await this.observe(app)
        const { tabs, active } = readTabs(created.tree)
        if (previous.length && created.pid === before.pid && created.front === app && created.app === app &&
            !created.closed && tabs.length === previous.length + 1 &&
            active && previous.every(t => t.id !== active.id && tabs.some(n => n.id === t.id)))
          this.undo = { app, pid: before.pid, tab: active.id, prior }
        else if (tool.current !== undefined) throw new LiveHalt('New tab unconfirmed. No address entered.')
      }
    }
    // Only an empty tab created by this request is reusable. The next
    // requested new site after a visit needs its own tab.
    if (kind === 'tab') {
      const blank = created ?? await this.observe(app)
      this.blankTab = { app, pid: blank.pid, tree: blank.tree }
      this.destination = undefined
      return 'New tab in ' + app + '. ' + tabResult(blank)
    }
    this.blankTab = undefined
    // Explicit tab choices use the browser's engine for plain queries.
    // Legacy search commands keep their encoded Google destination.
    // Never submit something it could treat as a protocol, URL or path.
    const route = kind === 'latest' ? newest(value) : undefined
    const plain = kind === 'search' && tool.current !== undefined && /^[a-zA-Z]+(?: [a-zA-Z0-9]+)+$/.test(value)
    const destination = route?.value ?? (kind === 'url' || plain ? value : 'https://www.google.com/search?q=' + encodeURIComponent(value))
    const submit = async (url: string) => {
      await this.step({ do: 'key', keys: 'cmd+l' }, state)
      await this.step({ do: 'type', text: url }, state)
      await this.step({ do: 'key', keys: 'return' }, state)
      this.state = state
      this.destination = url
    }
    if (!route || this.destination !== destination) await submit(destination)
    if (!route) {
      let fresh = await this.observe(app)
      // Return can precede the document commit. Do not claim a visit
      // based only on what was typed into the address bar.
      if (kind === 'url') {
        const host = new URL(destination).hostname.replace(/^www\./, '')
        let visible = false
        for (let attempt = 0; attempt < 2; attempt++) {
          const { active, site } = readTabs(fresh.tree)
          if (fresh.closed || fresh.front !== app) break
          visible = [site, active?.site, active?.title].some(value => value?.replace(/^www\./, '') === host)
          if (visible) break
          if (attempt === 1) break
          await sleep(80, undefined, { signal: this.signal })
          fresh = await this.observe(app)
        }
        this.urlVerified = visible
      }
      if (!final && this.undo?.tab && readTabs(fresh.tree).active?.id === this.undo.tab) {
        this.undo.visit = { kind, value, tree: fresh.tree }
        return 'Submitted ' + kind + ' in new tab. If corrected to here repeat with newTab=false. ' + tabResult(fresh)
      }
      return 'Submitted ' + kind + '. ' + tabResult(fresh)
    }
    // Use verified document URLs and current IDs only. A painted page,
    // a different site or an incomplete result goes back to the model.
    const video = new WebPilot(() => {})
    video.next(route, '')
    video.sent(route, 'k return')
    for (let i = 0; i < 12; i++) {
      const fresh = await this.observe(app)
      const next = video.next(route, fresh.tree)
      if (next.reply) return next.reply
      if (!next.action) {
        if (fresh.frame || next.error || fresh.chromeStuck) break
        await sleep(100, undefined, { signal: this.signal })
        continue
      }
      const cmd = parseLine(next.action)
      if (cmd && 'action' in cmd && cmd.action.do === 'click') {
        // During speech only navigate a verified watch link. Sorting,
        // playback controls and arbitrary clicks still require a final.
        if (!final && !video.followingUpload) return 'Channel ready. Check playback after final words.'
        await this.step(cmd.action, fresh)
        video.sent(route, next.action)
      } else {
        const url = /^k cmd\+l\nt (https:\/\/www\.youtube\.com\/[^\s]+)\nk return$/.exec(next.action)?.[1]
        if (!url) break
        await submit(url)
        video.sent(route, 'k return')
      }
    }
    return 'Check the current page for the newest upload. Playback unconfirmed.'
  }

  async waitForSearch(before: LiveState, query: string) {
    const prior = readTabs(before.tree)
    const started = performance.now()
    for (;;) {
      const page = await this.observe(before.app)
      const current = readTabs(page.tree)
      if (page.closed || page.app !== before.app || page.front !== before.app || page.pid !== before.pid ||
        changed(before, page) || (prior.active && current.active && prior.active.id !== current.active.id) ||
        (prior.site && current.site && (getDomain(prior.site) ?? prior.site) !== (getDomain(current.site) ?? current.site)))
        return 'interrupted'
      if (searchResultsArrived(before.tree, page.tree, query)) return 'visible'
      if (performance.now() - started >= 2200) return 'unconfirmed'
      await sleep(120, undefined, { signal: this.signal })
    }
  }

  private async searchSite({ app, site, query }: Extract<Tool, { kind: 'site' }>) {
    this.siteSearchResult = 'not-submitted'
    const host = site && new URL(site).hostname
    const there = (state: LiveState) => {
      const { active, site: shown } = readTabs(state.tree)
      const current = active?.site ?? shown
      return !site || current === host || !!current && getDomain(current) === getDomain(host)
    }
    if (this.state?.app !== app || this.state.closed) await this.open(app)
    let page = await this.observe(app)
    if (!there(page)) {
      await this.navigate({ kind: 'url', app, value: site, current: emptyTab(page) }, true)
      page = await this.observe(app)
    }
    // A page can show its address before its own controls.
    let box = there(page) && searchBox(page.tree)
    for (let i = 0; !box && i < 8; i++) {
      await sleep(150, undefined, { signal: this.signal })
      page = await this.observe(app)
      box = there(page) && searchBox(page.tree)
    }
    if (!there(page)) return 'Could not confirm ' + (host || 'the page') + ' opened. Nothing typed. ' + tabResult(page)
    if (!box) return 'The page is open. Nothing searched yet: pick its search field or button by ID, type ' + JSON.stringify(query) + ' and press Return.'
    if (page.tree.split('\n').some(row => row.trimStart().startsWith(box + ' ') && / = "[^"]/.test(row))) {
      // An earlier search is still in the box. Replace it whole.
      await this.step({ do: 'click', id: box }, page)
      await this.step({ do: 'key', keys: 'cmd+a' }, { app, front: app, tree: '' })
      await this.step({ do: 'type', text: query }, { app, front: app, tree: '' })
    } else await this.step({ do: 'type', id: box, text: query }, page)
    const typed = await this.observe(app)
    if (!there(typed) || typed.front !== app || typed.focused !== box || changed(page, typed)) {
      this.siteSearchResult = 'interrupted'
      return 'The page changed before the query was submitted. ' + tabResult(typed)
    }
    await this.step({ do: 'key', keys: 'return' }, typed)
    this.siteSearchResult = await this.waitForSearch(typed, query)
    const outcome = this.siteSearchResult === 'visible' ? 'Search results are visible' : 'Search results are unconfirmed'
    return outcome + ' on ' + (host || 'this site') + ' for ' + query + '. ' + tabResult(this.state!)
  }

  // One verification per prompt, including every prompt in a multi-chat job.
  private async submit(field: string, text: string, before: LiveState, expected?: ExpectedPrompt) {
    const fresh = await this.observe(before.app)
    if (fresh.front !== before.app || fresh.app !== before.app || fresh.pid !== before.pid ||
        fresh.focused !== field || !focusedPrompt(fresh.app, fresh.tree) || !fresh.tree.split('\n').some(line =>
          line.trimStart().startsWith(field + ' textarea ') && line.endsWith(' = ' + JSON.stringify(text) + ' focused')))
      throw new LiveHalt('Could not verify the draft. It was not sent.')
    await this.step({ do: 'key', keys: 'return' }, fresh, false, expected)
  }

  async execute(tool: Tool, final: boolean, unchanged = () => true,
    { goal, pictureAuthority, batchWords, terminals }: {
      goal?: ItemStateGoal; pictureAuthority?: PictureAuthority; batchWords?: string; terminals?: VoiceApps['terminals']
    } = {}) {
    this.itemStateSatisfied = false
    this.urlVerified = undefined
    this.signal.throwIfAborted()
    if (this.promptState) throw new LiveHalt('The AI prompt operation is complete.')
    if ('count' in tool && tool.count && (tool.kind === 'blank' || tool.kind === 'tab' || tool.kind === 'url')) {
      if (!final) throw new WaitForWebFinal('Wait for the final count.')
      const { count, ...one } = tool
      // One matching item may already exist from the earlier partial.
      let completed = Number(this.earlyCreations.delete(identity(one)))
      try {
        while (completed < count) {
          this.signal.throwIfAborted()
          this.blankTab = undefined
          await this.execute(one, final, unchanged, { goal, pictureAuthority, batchWords, terminals })
          completed++
        }
      } catch (error) {
        if (!completed) throw error
        throw new LiveHalt('I submitted ' + completed + ' of ' + count + ' requested items before the app stopped responding.')
      }
      return 'Done: ' + count + ' ' + (tool.kind === 'blank' ? 'new items' : 'new tabs') + ' in ' + tool.app + '.'
    }
    if (!final && 'value' in tool && tool.current !== undefined && !await this.prepareWeb(tool, unchanged))
      throw new WaitForWebFinal('Browser ready. Destination not submitted yet.')
    if (!final && !reversible(tool)) throw new LiveHalt('Wait for final words.')
    if (tool.kind === 'choose' && batchWords && namesAllWindows(batchWords) && this.lastWindows.length > 1) {
      const { app, choice } = tool
      if (!app || this.lastWindows.every(ref => ref.app === app))
        tool = { kind: 'nth', all: true, numbers: [], job: { do: 'choose', value: choice } }
    }
    if (batchWords && this.windowBatch.group && (tool.kind === 'arrange' || tool.kind === 'window' && tool.op !== 'list' && tool.op !== 'raise'))
      throw new WindowPlanError('The windows are already placed for this request. Keep their existing positions.')
    // A site opened while the user was still talking was the start of this set. Its
    // tab goes, unless the user has moved on from it.
    if (tool.kind === 'windows' && this.undo?.tab && tool.windows.some(w => w.app === this.undo!.app)) {
      await this.retract(true).catch(error => { if (!(error instanceof LiveHalt)) throw error })
    }
    if (!('value' in tool) && tool.kind !== 'retract' && tool.kind !== 'read' && tool.kind !== 'see' && tool.kind !== 'overlay')
      this.undo = undefined
    if (windowTool(tool)) {
      const host = this.host.windowHost
      if (!host) throw new LiveHalt('This helper doesn’t support window controls.')
      const id = 'computer:' + randomUUID()
      const title = tool.kind === 'drag' ? 'Drag in '+this.state?.app : tool.kind === 'choose' ? 'Choose '+tool.choice :
        tool.kind === 'windows' ? 'Set up '+tool.windows.length+' windows' : tool.kind === 'nth' ? (tool.all ? 'Change all numbered windows' : 'Change window '+tool.numbers.join(', ')) :
        tool.kind === 'arrange' ? 'Arrange '+tool.targets.join(', ')+' ('+tool.layout+')' : tool.op+' window in '+tool.app
      this.host.event({ type: 'step-started', id, title })
      try {
        let result: string
        let failed = false
        if (tool.kind === 'drag') {
          if (!this.state?.tree) throw new LiveHalt('Read the window before dragging.')
          this.state = await host.drag(tool,this.state)
          result = 'Drag completed and verified in '+this.state.app+'. Do not repeat it.'
        } else if (tool.kind === 'windows' || tool.kind === 'nth' || tool.kind === 'choose') {
          const ctx: BatchContext = {
            host, last: this.lastWindows, signal: this.signal,
            fresh: app => !!this.initialApps && !this.initialApps.includes(app),
            open: app => this.open(app),
            act: (app, action) => this.step(action, { app, front: app, tree: '' }, true),
            read: app => this.host.read(app),
            runTerminal: this.runTerminal,
            voice: final && batchWords ? { words: batchWords, batch: this.windowBatch } : undefined,
            progress: title => {
              const id = 'computer:' + randomUUID()
              this.host.event({ type: 'step-started', id, title })
              return (ok, reason) => this.host.event({ type: 'step-finished', id, title, ok, reason })
            }
          }
          if (tool.kind === 'choose') {
            const app = tool.app ?? (await host.apps()).front
            const win = (await host.windows(app)).find(w => w.order === 0 && !w.minimized)
            if (!win) throw new LiveHalt('I couldn’t find the window with the keyboard.')
            const ref = this.lastWindows.find(w => w.app === app && w.id === win.id) ?? { app, id: win.id }
            const previous = ref.choice
            const choice = await chooseWindow(ctx, ref, tool.choice)
            this.state = { app, front: app, tree: '' }
            this.spoken = ref.choice === previous ? choice + ' is already confirmed.' : 'Selected ' + choice + '.'
            this.uneventful = false
            result = this.spoken
          } else {
            const outcome = tool.kind === 'windows' ? await setUp(tool, ctx) : await adjust(tool, ctx)
            this.state = { app: outcome.app, front: outcome.app, tree: '' }
            this.spoken = outcome.say
            this.uneventful = !!outcome.uneventful
            result = outcome.result
            failed = !!outcome.failed
          }
        } else {
          const outcome = await manipulate(tool,host,this.lastWindows,app => this.open(app),final)
          this.state = { app: outcome.app, front: outcome.app, tree: outcome.result }
          result = outcome.result
        }
        this.signal.throwIfAborted()
        this.host.event({ type: 'step-finished', id, title, ok: !failed, ...(failed ? { reason: result } : {}) })
        return result
      } catch (error) {
        if (error instanceof WindowPlanError) {
          this.host.event({ type: 'step-finished', id, title, ok: false, reason: error.message })
          throw error
        }
        if (error instanceof WaitForWindowFinal) {
          this.host.event({ type: 'step-finished', id, title, ok: false, reason: 'Waiting for final words.' })
          throw error
        }
        const reason = error instanceof Error ? error.message : 'Accessibility failed.'
        this.host.event({ type: 'step-finished', id, title, ok: false, reason })
        throw new LiveHalt(reason === 'NO_ACCESSIBILITY' ? 'I couldn’t access the windows. Check Accessibility permission.' : reason)
      }
    }
    switch (tool.kind) {
      case 'newChats': return newChats(tool, batchWords, {
        signal: this.signal,
        read: () => this.observe(tool.app),
        act: (action, state) => this.step(action, state),
        submit: (field, state, prompt) => this.submit(field, prompt.text, state, prompt)
      })
      case 'retract': return this.retract()
      case 'stop': case 'cancel': case 'handoff': case 'watch': throw new LiveHalt('Not a desktop tool.')
      case 'open': {
        const title = await this.open(tool.app)
        if (!final && this.initialApps && this.initialApps.length < 64 && !this.initialApps.includes(tool.app)) {
          const state = await this.observe(tool.app)
          if (state.pid && state.front === tool.app && state.app === tool.app)
            this.undo = { app: tool.app, pid: state.pid }
        }
        return title
      }
      case 'blank': {
        if (this.state?.app !== tool.app || this.state.closed) await this.open(tool.app)
        const state = await this.observe(tool.app)
        if (state.closed || state.front !== tool.app) throw new LiveHalt('The editor is not ready.')
        const result = await this.step({ do: 'key', keys: 'cmd+n' }, state)
        if (!final) this.earlyCreations.add(identity(tool))
        this.state = { app: tool.app, front: tool.app, tree: '' }
        return result
      }
      case 'picture': {
        const host = this.host.pictures
        if (!host) throw new LiveHalt('This helper can’t take pictures.')
        if (tool.steps.some(s => s.do === 'open')) this.opened.clear()
        const state = this.state?.app ? this.state : await this.observe()
        const id = 'computer:' + randomUUID(), title = 'Take and place a picture'
        this.host.event({ type: 'step-started', id, title })
        try {
          const result = await runPicture(tool.steps, state, {
            picture: async (step, state) => {
              const result = await host.run(step, state)
              if (step.do === 'grab' && !result.isError && result.name) this.capturedPictures.push(result.name)
              return result
            },
            held: host.held,
            refresh: app => this.observe(app),
            placementIssue: (step, state) => picturePlacementIssue(pictureAuthority, step, state),
            open: app => this.open(app),
            // The click moved the caret, so the words need the window as it is now.
            act: async action => this.step(action, action.do === 'type' ? await this.observe(state.app) : state, true)
          })
          this.host.event({ type: 'step-finished', id, title, ok: true })
          return result
        } catch (error) {
          this.host.event({ type: 'step-finished', id, title, ok: false, reason: error instanceof Error ? error.message : undefined })
          throw error
        }
      }
      case 'read': case 'see': {
        const state = tool.kind === 'read' && (!tool.app || tool.app === this.state?.app) ? await this.settled(true) : await this.observe(tool.app, tool.kind === 'see')
        return state.closed ? state.tree : browser.test(state.app ?? '') ? tabResult(state) : 'Read ' + state.app
      }
      case 'find': {
        this.onlyLooking = !tool.then || tool.then === 'show'
        this.unnamed = this.toPress = this.uneventful = false
        if (!this.host.find || !this.pick) throw new LiveHalt('This window can’t be searched as a whole. Use its list.')
        if (tool.app && this.state?.front !== tool.app) await this.open(tool.app)
        const id = 'computer:' + randomUUID(), title = 'Looked for ' + tool.words
        this.host.event({ type: 'step-started', id, title })
        const end = this.trace.toolStart()
        let ok = false
        try {
          const sees = tool.then !== 'change' && !!this.host.look && !!this.host.sees?.()
          if (sees) this.host.guess?.(tool.words)
          let seen: string | undefined
          const hit = await this.host.find(tool.app ?? this.state?.app, tool.words, this.pick, tool.then,
            sees ? async () => !!(seen = await this.seen(tool.words, tool.then === 'open')) : undefined)
          this.signal.throwIfAborted()
          ok = true
          if (seen) return seen
          this.trace.mark('action_sent')
          const state = await this.observe(hit.app)
          const found = hit.found?.shown ? hit.found : undefined
          if ((found || hit.menu) && tool.then === 'change') {
            this.spoken = undefined
            return describeFound(hit, tool.then)
          }
          this.spoken = saySearch(hit, tool.words) ?? this.spoken
          if (found && tool.then === 'open') {
            const opened = hit.opened || (found.kind === 'link' || found.kind === 'tab') && !DOES.test(found.label) &&
              !!await this.step({ do: 'click', id: found.id }, state, true)
            this.toPress = !opened && (found.kind === 'row' || found.kind === 'button' || found.kind === 'link' || found.kind === 'tab')
            if (opened || this.toPress) {
              // The user sees it open. What still has to be pressed is not done yet.
              this.uneventful = opened
              this.spoken = undefined
              // The view from before the press is worth nothing now. What comes next waits for the new one.
              if (opened && !hit.opened) {
                this.press = { tree: state.tree, id: found.id, at: performance.now() }
                this.arrived = false
                this.state = { app: state.app, front: state.front, tree: '' }
              }
              return opened ? describeFound({ ...hit, opened: true }) : describeFound(hit) + ' It is not open yet.'
            }
          }
          if (found) {
            this.unnamed = !isNamed(tool.words, found.label)
            const mark = foundMark(hit)
            // It is in view either way. A box that cannot be drawn takes nothing back.
            // With the box on it there is nothing left to say on a call.
            this.uneventful = !!mark && !!this.host.overlay && await this.host.overlay(mark, state, () => !this.signal.aborted)
              .then(() => true, () => { this.signal.throwIfAborted(); return false })
          }
          return describeFound(hit)
        } finally {
          end()
          this.host.event({ type: 'step-finished', id, title, ok })
        }
      }
      case 'selectTab': {
        const state = await this.observe(tool.app)
        if (state.closed || state.front !== tool.app || state.app !== tool.app)
          throw new LiveHalt('Bring the browser forward first.')
        if (tool.pid !== undefined && tool.pid !== state.pid) throw new LiveHalt('Browser changed. Read the tabs again.')
        const strip = readTabs(state.tree)
        const matches = strip.tabs.filter(t => t.title === tool.title)
        if (matches.length !== 1) throw new LiveHalt('No unique tab with this title. Check current tabs.')
        const target = matches[0]!
        if (strip.active === target) return tabResult(state)
        this.blankTab = this.destination = undefined
        await this.step({ do: 'click', id: target.id }, state)
        for (let attempt = 0; attempt < 3; attempt++) {
          if (attempt) await sleep(80, undefined, { signal: this.signal })
          const fresh = await this.observe(tool.app)
          if (fresh.front !== tool.app || fresh.pid !== state.pid || fresh.closed) break
          const active = readTabs(fresh.tree).active
          if (active?.id === target.id && active.title === tool.title) return tabResult(fresh)
        }
        throw new LiveHalt('Switch unconfirmed. ' + tabResult(this.state!))
      }
      case 'tab': case 'search': case 'latest': case 'url': {
        const result = await this.navigate(tool, final)
        if (!final && !tool.current && (tool.kind === 'tab' || tool.kind === 'url'))
          this.earlyCreations.add(identity(tool))
        return result
      }
      case 'site': return this.searchSite(tool)
      case 'overlay': {
        const state = this.state?.tree ? this.state : await this.observe()
        if (!state.frame && tool.overlay.items.some(i => 'target' in i && 'percent' in i.target))
          throw new LiveHalt('Use current element IDs or get a picture first.')
        const paint = (mark: typeof tool.overlay, view: LiveState) =>
          this.host.overlay?.(mark, view, () => !this.signal.aborted)
        // A follow-up batch in this utterance may add labels or more
        // controls. Keep the existing strokes without painting them twice.
        const { name, replace } = tool.overlay
        const seen = new Set(replace ? [] : this.marked)
        const items = tool.overlay.items.filter(item => {
          if (name || item.type !== 'mark') return true
          const key = JSON.stringify([state.pid, state.app, item.target, item.shape])
          if (seen.has(key)) return false
          seen.add(key)
          return true
        })
        if (!items.length) return tool.overlay.title
        const batch = { ...tool.overlay, items }
        if (!await paint(batch, state)) {
          const fresh = await this.observe(state.app)
          const { mark, names } = retryMark(batch, state, fresh)
          if (!mark || !await paint(mark, fresh)) throw new MissingMark('I couldn’t find ' + names + ' on screen.')
        }
        this.marked = seen
        this.trace.mark('action_sent')
        return tool.overlay.title
      }
      case 'pick': {
        const look = await this.host.look?.(tool.what, tool.beside) ?? { why: 'Only what has a name in the window can be used right now.' }
        this.signal.throwIfAborted()
        if ('why' in look) throw new LiveHalt(look.why)
        // Looking for something is never a reason to press it.
        const result = await this.useLook(tool.what, look, tool.show || this.onlyLooking)
        if (!result) throw new LiveHalt('It is there, but it could not be marked.')
        return result
      }
      case 'act': {
        const before = this.state
        const current = await this.host.read(before?.app)
        const action = tool.action
        if (current.closed || !current.app) throw new LiveHalt('Open the app first.')
        if ((current.ocr || current.picture && terminals?.includes(current.app)) && (action.do === 'key' || action.do === 'type')) {
          if (!final) throw new WaitForWindowFinal()
          if (action.do === 'key' && /(?:^|\+)(?:return|enter)$/i.test(action.keys ?? '') ||
              action.do === 'type' && (hasKeyboardMenu(current) || /[\r\n]/.test(action.text ?? '')))
            throw new WindowPlanError('Use choose with the visible option label for a keyboard menu. Submit shell commands with the window job.')
          const perform = () => this.step(action, current)
          await verifyKeyboardChange({
            signal: this.signal,
            read: async () => {
              const next = await this.host.read(current.app)
              if (next.pid !== current.pid || next.front !== current.app) throw new LiveHalt('The window changed.')
              return this.state = next
            },
            key: (keys, repeat) => this.step({ do: 'key', keys, repeat }, current)
          }, perform, action.do === 'type' ? action.text : undefined, current)
          return 'Input verified on screen in ' + current.app + '.'
        }
        if (before?.tree && (changed(before, current) || targetChanged(before, current, action))) {
          this.state = current
          throw new LiveHalt('Target changed. Check the latest view.')
        }
        if (action.do === 'type' && action.id && current.tree.split('\n').some(row => row.trim().startsWith(action.id + ' password ')))
          throw new LiveHalt(REFUSE_SECURE)
        if (action.do === 'type' && action.id && !current.tree.split('\n').some(row =>
          row.trim().startsWith(action.id + ' ') && /^e\d+ (?:textfield|textarea|combobox|searchfield)\b/i.test(row.trim())))
          throw new LiveHalt('Choose a visible text field.')
        const point = action.x !== undefined || Array.isArray(action.from) || Array.isArray(action.to)
        if (point && !before?.frame) throw new LiveHalt('Get a picture before using coordinates.')
        const act = before?.frame ? frameAction(action, before.frame) : action
        if (!act) throw new LiveHalt('Invalid point.')
        const row = action.id && current.tree.split('\n').find(line => line.trimStart().startsWith(action.id + ' '))
        if (this.onlyLooking && ['click', 'double_click', 'drag', 'menu'].includes(action.do) && !/^\s*e\d+ (?:row|tab|link|cell)\b/i.test(row || ''))
          throw new FindViewOnly('The last Find only marked the location. Say where it is if that is what they asked. If they asked to see the contents instead, use find with then=open before pressing anything.')
        const inPrompt = focusedPrompt(current.app, current.tree)
        if (tool.submit && (!promptClient(current.app) || act.do !== 'type' || !act.text))
          throw new LiveHalt('No AI message field.')
        const toggle = final && goal && row && act.do === 'click' ? itemSwitch(row, goal.control) : undefined
        if (toggle && toggle.on === goal?.on) {
          this.state = current
          this.itemStateSatisfied = true
          return toggle.label + ' is already ' + (toggle.on ? 'on' : 'off') + '.'
        }
        const result = await this.step(act, { ...current, frame: before?.frame })
        // Each look at a window that only gives pictures is a picture. Those are read once, as before.
        this.press = action.id && !before?.frame && !current.spots && /click$/.test(action.do) ? { tree: current.tree, id: action.id, at: performance.now() } : undefined
        this.arrived = !this.press
        if (inPrompt && act.do === 'key' && act.keys === 'return') this.promptState = 'submitted'
        if (promptClient(current.app) && act.do === 'type') {
          const field = act.id ?? current.focused
          const row = current.tree.split('\n').find(line => line.trimStart().startsWith(field + ' textarea '))
          if (row) this.promptState = 'draft'
          if (tool.submit) {
            if (!field || !row || !act.text) throw new LiveHalt('No AI message field.')
            await this.submit(field, act.text, current)
            this.promptState = 'submitted'
          }
        }
        this.state = { app: current.app, front: current.front, tree: '' }
        if (toggle && goal) {
          const fresh = await this.settled()
          const updated = fresh.tree.split('\n').find(line => line.trimStart().startsWith(action.id + ' '))
          const state = updated && itemSwitch(updated, goal.control)
          this.itemStateSatisfied = !fresh.closed && fresh.app === current.app && fresh.pid === current.pid && fresh.front === current.front &&
            !!state && state.label === toggle.label && state.on === goal.on
        }
        return row ? result + ' (' + row.trim().slice(0, 100) + ')' : result
      }
    }
  }
}
