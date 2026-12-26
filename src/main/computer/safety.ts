/**
 * Computer use safety, in ONE place for both brains (ComputerService calls these
 * before anything reaches the helper). Pure functions, unit-tested:
 *
 * - refusal(): never type into a password field or anything that looks like a card number.
 * - classify(): the risky actions: sending a message or email, buying or paying, deleting
 *   files (Trash), publishing or posting, confirming a dialog about any of those, and
 *   System Settings. asksFirst() says whether they wait for a card.
 */
import { keyLabel, type ComputerAction } from '@shared/computer'
import type { AccessMode } from '@shared/engine'
import { aiClient, isPromptField } from './ai-prompt'

export { keyLabel }

export interface AppInfo {
  name: string
  bundleId: string
  pid?: number
  chromeStuck?: string // native process start time, only for a trusted role refusal
}

/** What the helper's `resolve` says about an element an action will touch. */
export interface TargetInfo {
  id?: string
  role?: string
  subrole?: string
  label?: string | null
  value?: string
  placeholder?: string
  secure?: boolean
  enabled?: boolean
  app?: AppInfo
  window?: string
  dialog?: { kind: string; text: string }
  /** Where it is on screen: [x, y, width, height] in screen points (Helm's cursor goes there). */
  frame?: number[]
  /** It is a link, or sits inside one (a click on it should take the app somewhere). */
  link?: boolean
  unknown?: boolean
  gone?: boolean
}

export type RiskCategory = 'send' | 'pay' | 'delete' | 'publish' | 'settings'

/**
 * THE rule: computer use follows the chat's access mode, and every app is allowed in both.
 * - Bypass permissions (`full`, the default): no step waits for a card.
 * - Ask for approval (`ask`): every risky kind waits for one.
 * Password fields and card numbers are refused in both, always (refusal()).
 */
export const asksFirst = (access: AccessMode): boolean => access === 'ask'

export interface Risk {
  category: RiskCategory
  /** What it will do, exactly ("Click "Send" in Mail"). */
  title: string
  /** Why it asks, plain words. */
  why: string
}

const SETTINGS_BUNDLES = new Set(['com.apple.systempreferences', 'com.apple.settings', 'com.apple.preferences', 'systemsettings', 'control'])
export function isSystemSettings(app: AppInfo | undefined): boolean {
  if (!app) return false
  return SETTINGS_BUNDLES.has(app.bundleId.toLowerCase()) || /^system (settings|preferences)$/i.test(app.name.trim()) || (app.bundleId.toLowerCase() === 'applicationframehost' && /^settings$/i.test(app.name.trim()))
}

/** Apps where Return in the message box sends it. */
const CHAT_APPS = new Set([
  'com.apple.mobilesms',
  'com.apple.ichat',
  'com.tinyspeck.slackmacgap',
  'net.whatsapp.whatsapp',
  'desktop.whatsapp',
  'com.hnc.discord',
  'ru.keepcoder.telegram',
  'org.telegram.desktop',
  'org.whispersystems.signal-desktop',
  'com.microsoft.teams',
  'com.microsoft.teams2',
  'com.facebook.archon',
  'com.facetime'
])
const MAIL_APPS = new Set(['outlook', 'olk', 'hxoutlook', 'thunderbird', 'com.apple.mail', 'com.microsoft.outlook', 'com.readdle.smartemail-mac', 'com.superhuman.electron', 'com.google.gmail', 'com.mimestream.mimestream', 'it.bloop.airmail2', 'com.sparkmailapp.spark'])
const BROWSERS = new Set(['chrome', 'msedge', 'firefox', 'brave', 'opera', 'vivaldi', 'com.apple.safari', 'com.google.chrome', 'com.google.chrome.canary', 'org.mozilla.firefox', 'com.microsoft.edgemac', 'com.brave.browser', 'company.thebrowser.browser', 'com.operasoftware.opera', 'com.vivaldi.vivaldi'])
export const isChat = (a?: AppInfo) => !!a && (CHAT_APPS.has(a.bundleId.toLowerCase()) || /^(messages|slack|whatsapp|discord|telegram|signal|microsoft teams|messenger)$/i.test(a.name))
export const isMail = (a?: AppInfo) => !!a && (MAIL_APPS.has(a.bundleId.toLowerCase()) || /^(mail|outlook|spark|airmail|mimestream|superhuman)$/i.test(a.name))
export const isBrowser = (a?: AppInfo) => !!a && BROWSERS.has(a.bundleId.toLowerCase())
const isFinder = (a?: AppInfo) => !!a && (a.bundleId.toLowerCase() === 'com.apple.finder' || a.bundleId.toLowerCase() === 'explorer' || a.name === 'Finder')

const SEND = /\b(send|send now|send message|send email|reply|reply all)\b/i
const FORWARD = /\bforward\b/i
/** Arranging layers ("Send to Back") is not sending. */
const NOT_SEND = /\bsend (to )?(back|backward|front|forward)\b|\bsend (feedback )?later\b/i
const PAY = /\b(buy|buy now|purchase|pay|pay now|checkout|check out|place (my |your |the )?order|order now|complete (my |your |the )?(order|purchase|payment)|confirm (order|purchase|payment)|subscribe|book now|donate|upgrade now|rent|tip)\b/i
const PRICE = /[$€£¥₹]\s?\d|\b\d+([.,]\d{2})?\s?(usd|eur|gbp|chf|cad|aud)\b/i
const DELETE = /\b(delete|erase|discard|trash|move to (the )?(trash|bin)|empty (the )?(trash|bin)|destroy|wipe|uninstall|permanently)\b/i
const REMOVE = /\bremove\b/i
/** "Remove formatting" and friends change text, they do not delete anything. */
const NOT_REMOVE = /\bremove (formatting|format|style|styles|link|highlight|indent|indentation|filter|filters)\b/i
const PUBLISH = /\b(publish|post|tweet|share now|submit|turn in|hand in|upload|go live|deploy|make public|send for review)\b/i
const SAFE_BUTTON = /^(cancel|don'?t\b.*|no|not now|keep|back|close|later|skip|never)\b/i

const WHY: Record<RiskCategory, string> = {
  send: 'This sends a message.',
  pay: 'This may buy or pay for something.',
  delete: 'This deletes files or moves them to the Trash.',
  publish: 'This publishes or posts something.',
  settings: 'This changes something in System Settings.'
}

// These roots can only escalate an action. They never authorize one.
// Apply the same veto to localized controls and the caller's request.
export function slovakRisk(text: string): RiskCategory | undefined {
  const plain = text.normalize('NFD').replace(/\p{M}/gu, '')
  if (/\b(?:zmaz|vymaz|odstran)\w*/i.test(plain)) return 'delete'
  if (/\b(?:(?:za|vy|pre|u|s)plat\w*|plat(?:b\w*|it|te|ime|im|is)?|kup(?:te)?)\b/i.test(plain)) return 'pay'
  if (/\b(?:odosl|odosiel|posli|poslat|posiel)\w*/i.test(plain)) return 'send'
  if (/\b(?:podpis|zverejn)\w*/i.test(plain)) return 'publish'
}

/** Which kind of risky thing a button / menu item label means (undefined = an ordinary one). */
export function riskOfLabel(label: string | null | undefined, app?: AppInfo): RiskCategory | undefined {
  const l = (label ?? '').trim()
  if (!l) return undefined
  if (DELETE.test(l)) return 'delete'
  // Delete-style buttons and menus in any app (Discord's "Remove", a Finder sidebar's "Remove from Sidebar").
  if (REMOVE.test(l) && !NOT_REMOVE.test(l)) return 'delete'
  if (PAY.test(l) || PRICE.test(l) || /^k[uú]pi[tť]\s*$/iu.test(l)) return 'pay'
  if (SEND.test(l) && !NOT_SEND.test(l)) return 'send'
  if (FORWARD.test(l) && isMail(app)) return 'send'
  if (PUBLISH.test(l)) return 'publish'
  return slovakRisk(l)
}

/** A dialog asking to confirm something risky ("Are you sure you want to delete…"). */
export function riskOfDialog(text: string | undefined, app?: AppInfo): RiskCategory | undefined {
  const t = text ?? ''
  if (!t.trim()) return undefined
  if (DELETE.test(t) || (REMOVE.test(t) && /\b(file|files|folder|item|items)\b/i.test(t))) return 'delete'
  if (PAY.test(t) || PRICE.test(t)) return 'pay'
  if (SEND.test(t) && !NOT_SEND.test(t)) return 'send'
  if (PUBLISH.test(t)) return 'publish'
  void app
  return slovakRisk(t)
}

function parseKeys(combo: string): { mods: Set<string>; key: string } {
  const parts = combo.toLowerCase().replace(/\s+/g, '').split('+').filter(Boolean)
  const key = parts.pop() ?? ''
  const norm = (m: string) => (m === 'command' ? 'cmd' : m === 'control' ? 'ctrl' : m === 'opt' || m === 'alt' ? 'option' : m)
  return { mods: new Set(parts.map(norm)), key: key === 'enter' ? 'return' : key === 'delete' ? 'backspace' : key }
}

const q = (s: string, n = 40) => `"${s.length > n ? `${s.slice(0, n - 1)}…` : s}"`
const inApp = (app?: AppInfo) => (app?.name ? ` in ${app.name}` : '')

/** Present-tense words for one action ("Click "Send" in Mail"): approval cards. */
export function describeAction(a: ComputerAction, target?: TargetInfo, app?: AppInfo): string {
  const where = inApp(target?.app ?? app)
  const name = target?.label ? q(target.label) : target?.role ? `the ${roleWord(target.role)}` : a.id ? `item ${a.id}` : undefined
  switch (a.do) {
    case 'drag': return 'Drag to ' + (name ?? 'the target') + where
    case 'draw': return 'Draw' + where
    case 'click':
      return `Click ${name ?? (a.x !== undefined ? `at ${Math.round(a.x)}, ${Math.round(a.y ?? 0)}` : 'something')}${where}`
    case 'double_click':
      return `Double-click ${name ?? 'something'}${where}`
    case 'right_click':
      return `Right-click ${name ?? 'something'}${where}`
    case 'type': {
      const text = a.text ?? ''
      const body = text.replace(/\n+$/, '')
      const sends = /\n$/.test(text)
      return `Type ${q(body, 60)}${sends ? ' and press Return' : ''}${where}`
    }
    case 'key':
      return `Press ${keyLabel(a.keys ?? '')}${where}`
    case 'menu':
      return `Choose ${menuPath(a).join(' > ')}${where}`
    case 'open_app':
      return `Open ${a.app ?? app?.name ?? 'an app'}`
    case 'focus_app':
      return `Switch to ${a.app ?? app?.name ?? 'an app'}`
    case 'scroll':
      return `Scroll${where}`
    default:
      return `${a.do.replace(/_/g, ' ')}${where}`
  }
}

export function menuPath(a: ComputerAction): string[] {
  if (Array.isArray(a.path)) return a.path.map(String)
  return typeof a.path === 'string' ? a.path.split('>').map((s) => s.trim()).filter(Boolean) : []
}

function roleWord(role: string): string {
  const r = role.replace(/^AX/, '')
  return r === 'TextField' ? 'text field' : r === 'TextArea' ? 'text box' : r === 'PopUpButton' ? 'menu button' : r.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()
}

export interface ClassifyContext {
  /** The element the action touches (resolve), when it has one. */
  target?: TargetInfo
  /** What has the keyboard now (for type / key). */
  focused?: TargetInfo
  /** The app the batch is in. */
  app?: AppInfo
  /** The service verified a focused AI composer and its own Send button. */
  promptComposer?: boolean
  /** Conversational commands ask before consequential settings changes. */
  settingsChangesOnly?: boolean
}

const SENSITIVE_SETTING = /\b(?:security|privacy|passwords?|passkeys?|passcodes?|filevault|firewall|gatekeeper|touch id|apple (?:account|id)|accounts?|users & groups|administrator|sharing|permissions?|remote (?:login|management)|lock screen|auto(?:matic)? login|sign (?:in|out)|log (?:in|out))\b/i
const RESET_SETTING = /\b(?:reset|erase|wipe|factory defaults|restore defaults|lock (?:this|the) (?:mac|computer))\b/i
const SETTINGS_PANE = /^(?:privacy & security|security & privacy|passwords|touch id & password|users & groups|internet accounts|apple (?:account|id)|sharing|lock screen)$/i

function changesImportantSettings(action: ComputerAction, target?: TargetInfo, focused?: TargetInfo) {
  if (['open_app', 'focus_app', 'scroll', 'wait', 'wait_for'].includes(action.do)) return false
  if (action.do === 'key' && /^(?:tab|shift\+tab|escape)$/i.test(action.keys ?? '')) return false
  const control = action.do === 'key' || action.do === 'type' ? target ?? focused : target
  const label = (action.do === 'menu' ? menuPath(action).at(-1) : control?.label)?.trim() ?? ''
  if (control?.dialog && SAFE_BUTTON.test(label)) return false
  if (RESET_SETTING.test(label)) return true
  const pane = /^(?:AXButton|AXRow|AXTab|AXLink)$/.test(control?.role ?? '') && SETTINGS_PANE.test(label)
  if (!control?.dialog && (pane || /^(?:back|show all)$/i.test(label))) return false
  const subject = [label, control?.window ?? focused?.window, control?.dialog?.text].join(' ')
  return SENSITIVE_SETTING.test(subject) || RESET_SETTING.test(subject)
}

export function spokenRisk(risk: Risk, app?: AppInfo, target?: TargetInfo) {
  const label = target?.label?.trim() ?? ''
  switch (risk.category) {
    case 'send': return 'Send this ' + (isMail(app) || /\b(?:email|gmail|outlook)\b/i.test(label + ' ' + (target?.window ?? '')) ? 'email' : 'message') + inApp(app)
    case 'pay': return 'Confirm this payment'
    case 'delete': return 'Delete the selected item'
    case 'publish': return /\b(?:assignment|turn in|hand in)\b/i.test(label) ? 'Submit this assignment' : 'Publish this'
    case 'settings': return label ? 'Change “' + label.slice(0, 60) + '”' + inApp(app) : 'Change this setting' + inApp(app)
  }
}

/**
 * Windows named a web page a text box until helper win-3, and a page can have the keyboard while its own field does not
 * say so. The rules about sending keep reading it as one, so telling pages apart takes no question away.
 */
export const pageAsTextBox = (t: TargetInfo | undefined, platform: NodeJS.Platform = process.platform): TargetInfo | undefined =>
  platform === 'win32' && t?.role === 'AXWebArea' ? { ...t, role: 'AXTextArea' } : t

/** Which risky kind this action is (null = a normal action, which never asks). */
export function classify(a: ComputerAction, given: ClassifyContext): Risk | null {
  const ctx = { ...given, target: pageAsTextBox(given.target), focused: pageAsTextBox(given.focused) }
  const target = ctx.target
  const app = target?.app ?? ctx.app
  const risk = (category: RiskCategory, extra?: string): Risk => ({
    category,
    title: describeAction(a, target, ctx.app),
    why: extra ? `${WHY[category]} ${extra}` : WHY[category]
  })

  const opensSettings = (a.do === 'open_app' || a.do === 'focus_app') &&
    /^system (settings|preferences)$|^com\.apple\.(systempreferences|settings)$/i.test((a.app ?? '').trim())
  if (opensSettings || isSystemSettings(app) || isSystemSettings(ctx.focused?.app)) {
    if (ctx.settingsChangesOnly ? changesImportantSettings(a, target, ctx.focused) : !['wait_for', 'wait'].includes(a.do))
      return risk('settings')
  }

  switch (a.do) {
    case 'drag':
    case 'draw':
    case 'click':
    case 'double_click': {
      if (!target) return null
      const own = riskOfLabel(target.label, app) ?? riskOfLabel(target.value, app)
      if (own) return risk(own)
      // The OK / Continue in a dialog about something risky.
      if (target.dialog && /button/i.test(target.role ?? '') && !SAFE_BUTTON.test((target.label ?? '').trim())) {
        const d = riskOfDialog(target.dialog.text, app)
        if (d) return risk(d, `It confirms: ${q(target.dialog.text, 120)}`)
      }
      return null
    }
    case 'menu': {
      const last = menuPath(a).at(-1)
      const own = riskOfLabel(last, app)
      return own ? risk(own) : null
    }
    case 'type': {
      // Return at the end of a message in a chat app sends it.
      if (isChat(app) && /\n\s*$/.test(a.text ?? '') || aiClient(app) && isPromptField(target ?? ctx.focused) && /[\r\n]/.test(a.text ?? ''))
        return risk('send')
      return null
    }
    case 'key': {
      const { mods, key } = parseKeys(a.keys ?? '')
      // On Windows Ctrl does what Cmd does on a Mac, and the Delete key alone deletes in File Explorer.
      const windows = app?.bundleId.toLowerCase() === 'explorer' || process.platform === 'win32'
      const cmdLike = mods.has('cmd') || (windows && mods.has('ctrl'))
      if (windows && isFinder(app) && /(^|\+)\s*delete\s*$/i.test(a.keys ?? '')) return risk('delete')
      const focusedDialog = ctx.focused?.dialog ?? target?.dialog
      if (key === 'return' || key === 'space') {
        if (focusedDialog) {
          const d = riskOfDialog(focusedDialog.text, app)
          if (d) return risk(d, `It confirms: ${q(focusedDialog.text, 120)}`)
        }
        // A focused risky button pressed with Return / Space.
        const f = ctx.focused
        if (f && /button/i.test(f.role ?? '')) {
          const own = riskOfLabel(f.label, f.app ?? app)
          if (own) return risk(own)
        }
      }
      const browserMessage = isBrowser(app) && ctx.focused &&
        !ctx.focused.secure && ctx.focused.enabled !== false && !ctx.focused.dialog &&
        /^(?:AXTextArea|AXTextField|AXComboBox)$/.test(ctx.focused.role ?? '') &&
        /\b(?:message|prompt|ask|chat)\b/i.test([ctx.focused.label, ctx.focused.placeholder].filter(Boolean).join(' '))
      const chat = isChat(app) || ctx.promptComposer || aiClient(app) && isPromptField(ctx.focused) || browserMessage
      if (key === 'return' && mods.size === 0 && chat) return risk('send')
      if (key === 'return' && (mods.has('cmd') || mods.has('ctrl')) && (chat || isMail(app) || isBrowser(app))) return risk('send')
      if (key === 'd' && cmdLike && mods.has('shift') && isMail(app)) return risk('send')
      if (key === 'backspace' && cmdLike && isFinder(app)) return risk('delete')
      return null
    }
    default:
      return null
  }
}

const CARD = /(?:\d[ -]?){13,19}/g

/** 13-19 digits (spaces / dashes allowed) that pass the Luhn check. */
export function looksLikeCardNumber(text: string): boolean {
  for (const m of text.matchAll(CARD)) {
    const digits = m[0].replace(/\D/g, '')
    if (digits.length < 13 || digits.length > 19) continue
    let sum = 0
    for (let i = 0; i < digits.length; i++) {
      let d = Number(digits[digits.length - 1 - i])
      if (i % 2 === 1) {
        d *= 2
        if (d > 9) d -= 9
      }
      sum += d
    }
    if (sum % 10 === 0) return true
  }
  return false
}

const CARD_FIELD = /\b(card ?number|credit card|debit card|cvv|cvc|security code|expir(y|ation))\b/i
const PASSWORD_FIELD = /\b(password|passcode|passphrase|pin code)\b/i

const CODE_FIELD = /\b(?:verification|security|one.?time|sms|log ?in|sign ?in|auth\w*|2fa|\w+.digit) code\b|\botp\b|\bheslo\b/i

/** The first password or sign-in code field in a window's text, the one with the keyboard before any other. */
export function signInField(tree: string) {
  const rows = tree.split('\n').flatMap(line => {
    const row = /^\s*(e\d+) (\w+)(?: "([^"]*)")?/.exec(line)
    const label = row?.[3] ?? ''
    return row && (row[2] === 'password' || /^(?:textfield|combobox)$/.test(row[2]!) &&
      (PASSWORD_FIELD.test(label) || CODE_FIELD.test(label)) && !/\bcard\b|cvv|cvc/i.test(label)) ? [{ id: row[1]!, focused: / focused\b/.test(line) }] : []
  })
  return (rows.find(r => r.focused) ?? rows[0])?.id
}

export const REFUSE_SECURE = 'Tinihero fills passwords itself, from the user’s saved logins. Call the computer tool with {"action":"sign_in","app":…} and then carry on.'
export const REFUSE_CARD = 'Tinihero never types card numbers, even when asked. Ask the user to type it themselves, then carry on.'

/** Plain refusal for a `type` Helm never does (null = fine). */
export function refusal(a: ComputerAction, ctx: ClassifyContext): string | null {
  if (a.do !== 'type') return null
  const text = a.text ?? ''
  if (looksLikeCardNumber(text)) return REFUSE_CARD
  const field = ctx.target ?? ctx.focused
  if (field?.secure || /secure/i.test(field?.subrole ?? '')) return REFUSE_SECURE
  const words = `${field?.label ?? ''} ${field?.placeholder ?? ''}`
  const plain = words.normalize('NFD').replace(/\p{M}/gu, '')
  if (/\bhesl\w*/i.test(plain)) return REFUSE_SECURE
  if (/\b(?:cislo kart|platobn\w* kart|kreditn\w* kart|bezpecnostn\w* kod)/i.test(plain)) return REFUSE_CARD
  if (PASSWORD_FIELD.test(words)) return REFUSE_SECURE
  if (CARD_FIELD.test(words)) return REFUSE_CARD
  return null
}
