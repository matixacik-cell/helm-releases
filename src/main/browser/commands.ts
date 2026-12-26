/**
 * The commands the AI can send to the browser, and strict checking of their
 * arguments. Anything that does not match is rejected with a clear message
 * before it ever touches the page.
 */

export const COMMAND_NAMES = [
  'navigate',
  'snapshot',
  'page_text',
  'click',
  'type',
  'press',
  'scroll',
  'screenshot',
  'back',
  'forward',
  'reload',
  'console',
  'network_errors',
  'wait_for',
  'status'
] as const

export type CommandName = (typeof COMMAND_NAMES)[number]

/** Something on the page: a ref from the last snapshot ("e5") or its visible text ("Sign in"). */
export type Target = { ref: string } | { text: string }

export type ScrollDirection = 'up' | 'down' | 'left' | 'right' | 'top' | 'bottom'

export type Command =
  | { name: 'navigate'; url: string }
  | { name: 'snapshot' }
  /** The whole page's text in one step; a very long page continues `from` a character offset. */
  | { name: 'page_text'; from?: number }
  | { name: 'click'; target: Target }
  | { name: 'type'; target: Target; text: string; submit: boolean }
  | { name: 'press'; key: string }
  /** screenshot: also a picture of the new view (one step instead of two). */
  | { name: 'scroll'; direction?: ScrollDirection; target?: Target; amount?: number; screenshot?: boolean }
  /** phone: a fresh copy of the page at a true phone size (390x844), the panel untouched. */
  | { name: 'screenshot'; phone?: boolean }
  | { name: 'back' }
  | { name: 'forward' }
  | { name: 'reload' }
  | { name: 'console'; limit?: number }
  | { name: 'network_errors'; limit?: number }
  | { name: 'wait_for'; text?: string; selector?: string; timeoutMs: number }
  | { name: 'status' }

export class BadCommandError extends Error {}

export const REF_PATTERN = /^e\d{1,6}$/
export const DEFAULT_WAIT_MS = 5_000
export const MAX_WAIT_MS = 30_000
const MAX_TEXT = 10_000
const DIRECTIONS: ScrollDirection[] = ['up', 'down', 'left', 'right', 'top', 'bottom']

type Args = Record<string, unknown>

function str(args: Args, key: string, required: true): string
function str(args: Args, key: string, required?: false): string | undefined
function str(args: Args, key: string, required = false): string | undefined {
  const v = args[key]
  if (v === undefined || v === null || v === '') {
    if (required) throw new BadCommandError(`"${key}" is required`)
    return undefined
  }
  if (typeof v !== 'string') throw new BadCommandError(`"${key}" must be text`)
  if (v.length > MAX_TEXT) throw new BadCommandError(`"${key}" is too long (max ${MAX_TEXT} characters)`)
  return v
}

function num(args: Args, key: string, min: number, max: number): number | undefined {
  const v = args[key]
  if (v === undefined || v === null) return undefined
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new BadCommandError(`"${key}" must be a number`)
  if (n < min || n > max) throw new BadCommandError(`"${key}" must be between ${min} and ${max}`)
  return n
}

function bool(args: Args, key: string): boolean {
  const v = args[key]
  if (v === undefined || v === null) return false
  if (typeof v === 'boolean') return v
  if (v === 'true') return true
  if (v === 'false') return false
  throw new BadCommandError(`"${key}" must be true or false`)
}

function target(args: Args, required: true): Target
function target(args: Args, required: false): Target | undefined
function target(args: Args, required: boolean): Target | undefined {
  const ref = str(args, 'ref')
  const text = str(args, 'element')
  if (ref) {
    if (!REF_PATTERN.test(ref)) throw new BadCommandError(`"ref" looks like "e5" (from the last snapshot), got "${ref}"`)
    return { ref }
  }
  if (text) return { text }
  if (required) throw new BadCommandError('Say which element: "ref" (like "e5" from a snapshot) or "element" (its visible text)')
  return undefined
}

/** Validates a raw command from the control API. Throws BadCommandError. */
export function parseCommand(name: unknown, rawArgs: unknown): Command {
  if (typeof name !== 'string' || !(COMMAND_NAMES as readonly string[]).includes(name)) {
    throw new BadCommandError(`Unknown command "${String(name)}". Known: ${COMMAND_NAMES.join(', ')}`)
  }
  if (rawArgs !== undefined && rawArgs !== null && (typeof rawArgs !== 'object' || Array.isArray(rawArgs))) {
    throw new BadCommandError('"args" must be an object')
  }
  const args = (rawArgs ?? {}) as Args
  const cmd = name as CommandName
  switch (cmd) {
    case 'navigate':
      return { name: 'navigate', url: str(args, 'url', true) }
    case 'click':
      return { name: 'click', target: target(args, true) }
    case 'type': {
      const text = args.text
      if (typeof text !== 'string') throw new BadCommandError('"text" is required (use "" to clear the field)')
      if (text.length > MAX_TEXT) throw new BadCommandError(`"text" is too long (max ${MAX_TEXT} characters)`)
      return { name: 'type', target: target(args, true), text, submit: bool(args, 'submit') }
    }
    case 'press': {
      const key = str(args, 'key', true)
      if (key.length > 40) throw new BadCommandError('"key" is too long')
      return { name: 'press', key }
    }
    case 'scroll': {
      const direction = str(args, 'direction')
      if (direction !== undefined && !DIRECTIONS.includes(direction as ScrollDirection)) {
        throw new BadCommandError(`"direction" must be one of ${DIRECTIONS.join(', ')}`)
      }
      const t = target(args, false)
      if (!direction && !t) throw new BadCommandError('Give a "direction" (up, down, top, bottom...) or an element "ref" to scroll to')
      return {
        name: 'scroll',
        ...(direction ? { direction: direction as ScrollDirection } : {}),
        ...(t ? { target: t } : {}),
        ...(args.amount !== undefined ? { amount: num(args, 'amount', 1, 100_000) } : {}),
        ...(bool(args, 'screenshot') ? { screenshot: true } : {})
      }
    }
    case 'console':
    case 'network_errors': {
      const limit = num(args, 'limit', 1, 500)
      return limit === undefined ? { name: cmd } : { name: cmd, limit }
    }
    case 'wait_for': {
      const text = str(args, 'text')
      const selector = str(args, 'selector')
      if (!text && !selector) throw new BadCommandError('Give "text" or "selector" to wait for')
      const timeoutMs = num(args, 'timeout_ms', 100, MAX_WAIT_MS) ?? DEFAULT_WAIT_MS
      return { name: 'wait_for', timeoutMs, ...(text ? { text } : {}), ...(selector ? { selector } : {}) }
    }
    case 'screenshot':
      return bool(args, 'phone') ? { name: 'screenshot', phone: true } : { name: 'screenshot' }
    case 'page_text': {
      const from = num(args, 'from', 0, 100_000_000)
      return from ? { name: 'page_text', from: Math.floor(from) } : { name: 'page_text' }
    }
    case 'snapshot':
    case 'back':
    case 'forward':
    case 'reload':
    case 'status':
      return { name: cmd }
  }
}
