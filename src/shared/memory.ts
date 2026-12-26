/** Personal Markdown notes. No chat transcript or provider credentials in this API. */
export interface MemoryNote {
  id: string
  title: string
  text: string
  created: number
  source?: string
  version: string
  /** How often a model asked for it with read_memory. */
  uses: number
  /** When its text last went to a chat. */
  lastUsed?: number
}
export interface MemoryDraft {
  title: string
  text: string
  source?: string
  id?: string
  version?: string
}
export interface MemoryRef { id: string; title: string; titleOnly: boolean }
export interface MemoryStatus {
  enabled: boolean
  folder: string
  skipped: number
  error?: string
}
export interface MemoryChat {
  global: boolean
  enabled: boolean
  given: MemoryRef[]
  proposal?: { text: string; why: string; key: string }
}
export type MemoryAction =
  | { kind: 'list' }
  | { kind: 'chat'; chat: string }
  | { kind: 'save'; note: MemoryDraft; proposalKey?: string }
  | { kind: 'remove'; id: string; version: string }
  | { kind: 'offer'; chat: string; text: string }
  | { kind: 'dismiss'; chat: string; key: string }
  /** A branch goes on with the same conversation, so it already holds the notes its first chat got. */
  | { kind: 'branch'; chat: string; from: string }
  | { kind: 'toggle'; enabled: boolean; chat?: string }
  | { kind: 'choose' | 'open' }

export interface MemoryApi {
  list(): Promise<MemoryStatus & { notes: MemoryNote[] }>
  chat(id: string): Promise<MemoryChat>
  act(action: Exclude<MemoryAction, { kind: 'list' | 'chat' }>): Promise<void>
  onChange(listener: (chat?: string) => void): () => void
}

export const MEMORY_SERVER = 'helm-memory'
/** What a step of the two memory tools is called in a chat, on every engine (Pi writes the server with `_`). */
export function memoryStepTitle(tool: string): string | undefined {
  const name = /^mcp__helm[-_]memory__(read|propose)_memory$/.exec(tool)?.[1]
  return name && (name === 'read' ? 'Read a memory note' : 'Suggested a memory note')
}

export const PRIVATE_MEMORY = 'Keep passwords, keys, codes and card numbers out of memory.'
export const MAX_NOTE_BYTES = 32 * 1024
// Each rule reads the whole text, so a secret in the middle of a long paste is found too.
const NAME = String.raw`(?:password|passwd|passphrase|passcode|heslo|secret|api[ _-]?key|private[ _-]?key|access[ _-]?key|token|authorization|\b(?:pin|cvc|cvv|otp|2fa|verification code|one.time code|account number|routing number|iban)\b)`
const SECRETS: readonly RegExp[] = [
  // "password: x", "API_KEY=x", "my pin is x"
  new RegExp(NAME + String.raw`["'\x60*\s]*(?:[:=]|(?:is|was|will be|should be)\b)`, 'i'),
  // "password hunter2" (a "password manager" is not a secret), "token a1b2", "pin 1234"
  /\b(?:password|passphrase|passcode|heslo)\s+(?!(?:managers?|fields?|forms?|resets?|pages?|box|inputs?|prompts?|protect(?:ed|ion)|and|or|in|on|for|to|from)\b)\S{3,}/i,
  /\b(?:key|token|pin|cvc|cvv|otp|code|kod|api[ _-]?key)\b["'`*\s]*(?:[:=]|is\b)?["'`*\s]*(?=[\w-]*\d)[\w-]{3,}/i,
  /-----BEGIN [^-]*PRIVATE KEY/i,
  // The formats services give their keys
  /\b(?:Bearer\s+|sk[-_]|rk_|pk_live_|whsec_|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|ASIA|AIza|glpat-|npm_|pypi-|hf_)[\w.-]{6,}/i,
  /\beyJ[\w-]{5,}\.[\w-]+\./,
  /[?&](?:code|password|token|key|secret|auth|session|signature)=|https?:\/\/[^/\s]+:[^/\s]+@/i,
  // A long run of letters and digits is a key, whatever is written around it
  /\b(?=[A-Za-z_]*\d)(?=[\d_]*[A-Za-z])[A-Za-z0-9_]{28,}\b/,
  // Card numbers, bank accounts
  /(?:^|\D)(?:\d[\s.-]?){12,18}\d(?!\d)/,
  /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}/
]
export function privateMemory(text: string): boolean {
  const clean = text.normalize('NFKC').replace(/[\u200b-\u200d\ufeff]/g, '')
  return SECRETS.some(rule => rule.test(clean))
}

/** A typed "remember that ...": one plain statement. A question or a longer request goes to the model as usual. */
export function rememberText(text: string): string | undefined {
  const said = /^\s*(?:please\s+)?remember\s+that\b[,:\s]+(.+?)\s*$/i.exec(text)?.[1]
  return said && said.length <= 600 && !said.includes('?') ? said : undefined
}

export function memoryTitle(text: string): string {
  return Array.from(text.trim().split(/\r?\n/)[0]!.replace(/^#+\s*/, '')).slice(0, 64).join('') || 'Note'
}
