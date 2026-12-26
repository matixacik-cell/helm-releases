/**
 * Computer use (Mac first): the AI drives any app on the user's Mac through ONE tool,
 * `computer` (Claude: the helm-computer MCP server; Pi: the `helm-computer` CLI).
 * Main's ComputerService (src/main/computer) enforces every safety rule in one
 * place; the native helper (Tinihero Computer.app) reads apps as a compact
 * Accessibility list and runs batches of clicks / typing. Pure data here.
 */

/** How a chat's brain reaches main's computer API (like BrowserAccess). */
export interface ComputerAccess {
  /** http://127.0.0.1:<port> */
  url: string
  /** Random per launch (never logged). */
  token: string
  /** Folder with `helm-computer` (+ the MCP server). */
  binDir: string
  /** A Node runtime for the tools (Helm's own Electron as Node). */
  nodePath: string
}

export const COMPUTER_MCP_SERVER = 'helm-computer'
export const COMPUTER_TOOL_NAME = 'computer'
/** The name Claude Code uses for it. */
export const CLAUDE_COMPUTER_TOOL = `mcp__${COMPUTER_MCP_SERVER}__${COMPUTER_TOOL_NAME}`

export type ComputerVerb = 'apps' | 'find' | 'tree' | 'act' | 'shot' | 'do' | 'sign_in'

/** Private helper request. Never accepted on a model action. */
export type LoginExpectation = { host: string; bundle?: never } | { bundle: string; host?: never }
export type SecureTypeAction = { do: 'type'; secure: true; submit?: true; expect: LoginExpectation; text: string; id?: string }
export type SecureTypeResult = { typed: true; characters: number; submitted?: true }

/** One step of a batch (`act`). Ids come from the tree ("e12"). */
export interface ComputerAction {
  do: string
  from?: unknown
  to?: unknown
  via?: unknown[]
  hold_ms?: number
  modifiers?: string[]
  button?: 'left' | 'right'
  area?: unknown
  strokes?: unknown[]
  id?: string
  x?: number
  y?: number
  text?: string
  /** `type`: the words that stand there now and are to be typed over. Without it nothing is ever typed over. */
  replaces?: string
  /** `type`: write right behind these words. */
  after?: string
  keys?: string
  path?: string[] | string
  app?: string
  label?: string
  role?: string
  dy?: number
  dx?: number
  timeout_ms?: number
  ms?: number
  gone?: boolean
  repeat?: number
  /** Last resort, only straight after a click the app visibly ignored (see service.ts). */
  real_mouse?: boolean
}

/** What the tool receives (both brains). */
export interface ComputerInput {
  action: ComputerVerb
  strokes?: unknown[]
  goal?: string
  /** `find`: what the user looks for. */
  words?: string
  app?: string
  /** `sign_in`: which saved login, by its label or address. Never a password. */
  account?: string
  window?: string
  actions?: ComputerAction[]
  max_nodes?: number
  /** Screenshot long side in pixels. Ask for more detail when small text is hard to read. */
  max_pixels?: number
  /** `shot`: what the picture must show that text cannot. Without it a readable window answers with its text. */
  see?: string
  /** Legacy request flag. A readable app returns changes only. */
  shot?: boolean
  /** Set by main's parseInput when an action could not be read: the line the AI gets (nothing runs). */
  invalid?: string
}

/** What the tool answers. `image` = a screenshot file (Claude gets it as an image). */
export interface ComputerResult {
  text: string
  /** Plain step title ("Clicked in Finder"), also the first line of `text` when ok. */
  title: string
  isError: boolean
  image?: { path: string; mime: string }
  /** What an unfinished typed job left on screen, for the chat's model to continue from. */
  view?: { app: string; text: string }
}

export const COMPUTER_IPC = {
  /** invoke() -> ComputerStatus (refreshes the helper's permission check) */
  status: 'helm:computer:status',
  /** invoke() -> ComputerTest (reads the Dock, read-only) */
  test: 'helm:computer:test',
  /** invoke('accessibility' | 'screen') -> ComputerStatus: asks macOS, then opens that System Settings pane */
  request: 'helm:computer:request',
  /** invoke(shotId) -> data:image/jpeg URL | null */
  shotImage: 'helm:computer:shot-image',
  /** invoke() -> void: the same as Esc (stop the running actions) */
  stop: 'helm:computer:stop',
  restartChrome: 'helm:computer:restart-chrome',
  /** invoke() -> ComputerSetupState: start the guided permission setup */
  setup: 'helm:computer:setup',
  /** invoke() -> void: cancel it */
  setupCancel: 'helm:computer:setup-cancel',
  /** main -> renderer: ComputerSetupState on every change */
  setupState: 'helm:computer:setup-state',
  /** invoke() -> ComputerStatus: Windows' Try again (check helm-tools again, then the status) */
  retry: 'helm:computer:retry',
  /** main -> renderer: the helper's check changed (checking, ready, blocked): ask for the status again */
  changed: 'helm:computer:changed'
} as const

export interface ComputerStatus {
  /** false = not offered here (Windows, or the helper is missing). */
  available: boolean
  /** Plain words when not available. */
  reason?: string
  accessibility: boolean
  screenRecording: boolean
  /** The name macOS shows in its permission lists. */
  helperName: string
  /** Mac: the helper came with a new name, so macOS wants its permissions once more. */
  renamed?: boolean
  /** Windows: the helper (tinihero-tools.exe) did not start or is missing; Settings offers Try again. */
  retry?: boolean
  /** Windows: Helm is checking the helper right now. */
  checking?: boolean
}

export interface ComputerTest {
  ok: boolean
  /** How long the read took (ms). */
  ms: number
  items: number
  /** Plain line for the Settings page. */
  detail: string
}

export const HELPER_APP_NAME = 'Tinihero Computer'

export type SetupStep = 'accessibility' | 'screen'

/**
 * System Settings deep links to the Privacy & Security panes, newest name first: macOS 13+
 * calls the pane `com.apple.settings.PrivacySecurity.extension`; it still takes the old
 * `com.apple.preference.security` (its Info.plist lists it as legacyBundleIdentifier; checked
 * on macOS 27.0.1, both with the Privacy_Accessibility / Privacy_ScreenCapture anchors).
 */
export const PRIVACY_PANES_V2: Record<SetupStep, string[]> = {
  accessibility: [
    'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_Accessibility',
    'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'
  ],
  screen: [
    'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_ScreenCapture',
    'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'
  ]
}

// Ephemeral, shared by Settings and at most one chat. Never persisted with a turn.
export interface ComputerSetupState {
  phase: 'idle' | 'offered' | 'waiting' | 'done' | 'cancelled'
  /** The helper has a new name: the card says why macOS asks again. */
  renamed?: boolean
  step?: SetupStep
  chatId?: string
}

/** Settings > Computer use: what "Ask for approval" asks about (plain words). */
export const ALWAYS_ASKS: readonly { id: string; label: string; hint: string }[] = [
  { id: 'send', label: 'Sending a message or email', hint: 'Send buttons, Return in chat apps, ⌘Return in mail' },
  { id: 'pay', label: 'Buying or paying', hint: 'Buy, Pay, Checkout, Subscribe, anything with a price' },
  { id: 'delete', label: 'Deleting files', hint: 'Delete, Move to Trash, Empty Trash' },
  { id: 'publish', label: 'Publishing or posting', hint: 'Post, Publish, Submit, Upload' },
  { id: 'confirm', label: 'Confirming a dialog about any of these', hint: 'The OK in "Are you sure you want to delete…?"' },
  { id: 'settings', label: 'Changing important System Settings', hint: 'Security, passwords, accounts, sharing, resets' }
]

/** ...and what it never does, even when asked. */
export const NEVER_DOES: readonly { id: string; label: string; hint: string }[] = [
  { id: 'password', label: 'Letting the AI type passwords', hint: 'Say “sign in” and Tinihero fills your saved login itself, only on that exact site or app. The AI never sees it' },
  { id: 'card', label: 'Typing card numbers', hint: 'Anything that looks like a payment card' }
]

/** The chat's latest screenshot event -> its timeline card. */
export interface ComputerShot {
  id: string
  app: string
  label: string
  width: number
  height: number
  at: number
}

const KEY_GLYPH: Record<string, string> = {
  cmd: '⌘', command: '⌘', shift: '⇧', option: '⌥', opt: '⌥', alt: '⌥', ctrl: '⌃', control: '⌃', fn: 'fn ',
  return: '↩', enter: '↩', escape: 'Esc', esc: 'Esc', tab: '⇥', space: 'Space', backspace: '⌫', delete: '⌫',
  forwarddelete: '⌦', up: '↑', down: '↓', left: '←', right: '→', pageup: 'Page Up', pagedown: 'Page Down', home: 'Home', end: 'End'
}

/** The actions `act` knows. */
export const COMPUTER_DO = ['drag', 'draw', 'click', 'double_click', 'right_click', 'type', 'key', 'scroll', 'menu', 'open_app', 'focus_app', 'wait_for', 'wait'] as const

const DO_ALIAS: Record<string, string> = {
  open: 'open_app',
  launch: 'open_app',
  start: 'open_app',
  open_application: 'open_app',
  activate: 'focus_app',
  focus: 'focus_app',
  switch: 'focus_app',
  switch_to: 'focus_app',
  hotkey: 'key',
  shortcut: 'key',
  keypress: 'key',
  key_press: 'key',
  press_key: 'key',
  left_click: 'click',
  tap: 'click',
  doubleclick: 'double_click',
  rightclick: 'right_click',
  type_text: 'type',
  input: 'type',
  write: 'type',
  enter_text: 'type',
  sleep: 'wait',
  pause: 'wait',
  delay: 'wait',
  select_menu: 'menu',
  menu_select: 'menu',
  choose_menu: 'menu',
  wait_until: 'wait_for'
}
const READ_ALIAS: Record<string, 'apps' | 'find' | 'tree' | 'shot'> = {
  search: 'find',
  locate: 'find',
  find_in_app: 'find',
  list: 'apps',
  list_apps: 'apps',
  open_apps: 'apps',
  read: 'tree',
  look: 'tree',
  inspect: 'tree',
  describe: 'tree',
  snapshot: 'tree',
  get_tree: 'tree',
  screenshot: 'shot',
  capture: 'shot',
  screen: 'shot',
  screen_capture: 'shot'
}
const word = (v: unknown) => String(v ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_')

/** The real action for a name a model tends to use (a wrong guess would cost a whole turn). "press" is a click on an element, else a key. */
export function canonicalDo(name: unknown, a?: { id?: unknown; x?: unknown }): string {
  const d = word(name)
  if (d === 'press') return a?.id !== undefined || a?.x !== undefined ? 'click' : 'key'
  return DO_ALIAS[d] ?? d
}

/** The tool's input as the model meant it: `{action:"open",app:"Notes"}` is an act, `{action:"screenshot"}` is a shot. */
export function canonicalComputerInput<T>(raw: T): T | Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw
  const r = raw as Record<string, unknown>
  const action = word(r.action)
  if (action === 'apps' || action === 'find' || action === 'tree' || action === 'act' || action === 'shot' || action === 'do' || action === 'sign_in') return { ...r, action }
  if (/^(?:sign_?in|log_?in|fill_(?:login|password))$/.test(action)) return { ...r, action: 'sign_in' }
  if (READ_ALIAS[action]) return { ...r, action: READ_ALIAS[action] }
  const d = canonicalDo(action, r as { id?: unknown; x?: unknown })
  if (!(COMPUTER_DO as readonly string[]).includes(d)) return raw
  const { action: _a, ...fields } = r
  return { action: 'act', ...(typeof r.app === 'string' ? { app: r.app } : {}), actions: [{ ...fields, do: d }] }
}

/** "cmd+shift+s" -> "⇧⌘S" (Mac order: ⌃⌥⇧⌘). */
export function keyLabel(combo: string): string {
  const parts = combo.toLowerCase().replace(/\s+/g, '').split('+').filter(Boolean)
  const key = parts.pop() ?? ''
  const order = ['ctrl', 'control', 'option', 'opt', 'alt', 'shift', 'cmd', 'command']
  const mods = parts.sort((a, b) => order.indexOf(a) - order.indexOf(b)).map((m) => KEY_GLYPH[m] ?? m)
  const k = KEY_GLYPH[key] ?? (key.length === 1 ? key.toUpperCase() : key.charAt(0).toUpperCase() + key.slice(1))
  return [...new Set(mods)].join('') + k
}

export const resumesComputer = (text: string) => /^(?:go|continue|carry on)[.! ]*$/i.test(text.trim())

export function distance(a: string, b: string) {
  const d = Array.from({ length: b.length + 1 }, (_, i) => i)
  let older: number[] = []
  for (let i = 1; i <= a.length; i++) {
    const previous = d.slice()
    let diag = d[0]!
    d[0] = i
    for (let j = 1; j <= b.length; j++) {
      const prev = d[j]!
      d[j] = Math.min(d[j - 1]! + 1, prev + 1, diag + Number(a[i - 1] !== b[j - 1]))
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        d[j] = Math.min(d[j]!, older[j - 2]! + 1)
      diag = prev
    }
    older = previous
  }
  return d[b.length]!
}

const verbs = ['open', 'launch', 'click', 'type', 'search', 'go to', 'pull up', 'show', 'play', 'scroll',
  'switch to', 'focus', 'draw', 'sketch', 'paint', 'drag', 'move', 'select', 'highlight']

function matches(word: string, expected: string) {
  const limit = expected.length >= 7 ? 2 : 1
  return !!word && Math.abs(word.length - expected.length) <= limit && distance(word, expected) <= limit
}

// The draft can warm a process without sending a word or authorizing any action.
export function computerCommand(text: string) {
  if (resumesComputer(text)) return text.trim()
  // Skip dictation pauses only in the lead-in. Slice the original text so
  // a query, name or dictated message after the command stays verbatim.
  const polite = /^(?:(?:please|pls|and|(?:can|could|would) you|let['’]?s|uh+|um+|er+|hmm+)[,.: ]+)+/i
  const pause = /^(?:(?:uh+|um+|er+|hmm+)[,.: ]+)+/i
  function afterPrefix(tail: string) {
    for (const word of ['use', 'computer', 'use']) {
      const next = /^([^,.: ]+)[,.: ]+/.exec(tail)
      if (!next || !matches(next[1]!.toLowerCase(), word)) return
      tail = tail.slice(next[0].length).replace(pause, '')
    }
    const join = /^([^,.: ]+)[,.: ]+/.exec(tail)
    if (join && ['to', 'and'].some(w => matches(join[1]!.toLowerCase(), w))) tail = tail.slice(join[0].length)
    return tail.replace(polite, '')
  }
  const request = text.trim().replace(polite, '')
  const command = (afterPrefix(request) ?? request)
    .replace(/^([^,\s]+),+\s*/, '$1 ')
    .replace(/^(go|pull|switch|look)\s+(?:(?:uh+|um+|er+|hmm+)[,.: ]+)*(to|up),?\s+/i, '$1 $2 ')
  if (/^(?:(?:in |on )?(?:youtube|google maps) in (?:google )?(?:chrome|safari|firefox)|in (?:google )?(?:chrome|safari|firefox) on (?:youtube|google maps))[.! ]*$/i.test(command))
    return 'open ' + command
  const head = command.toLowerCase().split(/\s+/, 2)
  if (!head[1] || /^(how|why|what|when|who|where|can|could|would|should|does|is|do|write|code|plan|make|fix|explain)$/.test(head[0]!)) return
  // These general lookup verbs also have non-desktop uses. Only accept
  // their exact imperative forms. The pilot can return them to normal chat.
  if (/^(?:check|find|look up)\s+\S/i.test(command)) return command
  const candidates = verbs.filter(v => v.split(' ').every((word, i) => matches(head[i] ?? '', word)))
  const verb = candidates.find(v => command.toLowerCase().startsWith(v + ' ')) ?? candidates[0]
  if (!verb) return
  const rest = command.replace(verb.includes(' ') ? /^\S+\s+\S+\s*/ : /^\S+\s+/, '')
  if (rest) return verb + ' ' + rest
}
