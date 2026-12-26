/**
 * Switching AI in the middle of a chat (Claude -> Google AI -> ChatGPT ...).
 *
 * Every AI keeps its own conversation, under its own code: Claude's session id, a Codex thread,
 * an ACP session, a Pi session file. A code only means something to the program that made it, so
 * Helm remembers which AI made it (its `sessionKey`) and only ever hands it back to that AI.
 *
 * The AI that answers next may have missed some of the chat (another AI answered those turns).
 * It then gets a short recap of them in front of the user's message, as hidden context: the
 * same way for every brain. The user's bubble shows only what the user typed.
 *
 * Pure, no Node or DOM imports.
 */
import type { BrainId } from './engine'
import { parseSubscriptionModel, subscriptionInfo } from './subscriptions'

/**
 * Who a conversation code belongs to. One key per program: Claude, Pi (every API-key provider
 * shares Pi's session file, so a provider switch keeps it), and each subscription's program
 * (ChatGPT = Codex, Google AI = Antigravity, Copilot = Copilot CLI) on its own.
 */
export function sessionKey(brain: BrainId, model?: string): string {
  if (brain !== 'cli') return brain
  const sub = parseSubscriptionModel(model)?.sub ?? model?.split('/')[0]
  return sub ? `cli:${sub}` : 'cli'
}

/** The AI's name as the user knows it ("Claude", "ChatGPT", "Google AI"). */
export function aiName(key: string | undefined): string {
  if (key === 'claude') return 'Claude'
  if (key?.startsWith('cli:')) return subscriptionInfo(key.slice(4))?.label ?? 'another AI'
  return 'another AI'
}

export interface RecapLine {
  who: 'user' | 'assistant'
  /** The AI that wrote an assistant line (its sessionKey), when known. */
  by?: string
  text: string
}

/** Recap sizes: lean on purpose (it rides on one message). The newest lines are kept. */
export const RECAP_MAX_LINES = 24
export const RECAP_LINE_CHARS = 600
export const RECAP_TOTAL_CHARS = 6000

/** The words every recap starts with (tests and fakes find it by them). */
export const RECAP_START = '(Note from Tinihero: The user switched AI in this chat.'

/**
 * The hidden note for an AI that missed these lines ('' when there is nothing to tell).
 * Oldest first, each line cut short, the newest kept when it is too long.
 */
export function recapNote(lines: readonly RecapLine[], opts: {
  maxLines?: number; lineChars?: number; totalChars?: number; priority?: readonly string[]; fresh?: boolean
} = {}): string {
  const maxLines = opts.maxLines ?? RECAP_MAX_LINES
  const lineChars = opts.lineChars ?? RECAP_LINE_CHARS
  const totalChars = Math.min(opts.totalChars ?? RECAP_TOTAL_CHARS, RECAP_TOTAL_CHARS)
  const usable = lines.filter((l) => l.text.trim())
  const priority = opts.priority ?? []
  if (!usable.length && !priority.length) return ''
  const names = [...new Set(usable.filter((l) => l.who === 'assistant').map((l) => aiName(l.by)))]
  const who = names.length ? `Those messages were answered by ${names.join(' and ')}, so you have not seen them.` : 'You have not seen those messages.'
  const normalHeader = opts.fresh
    ? '(Note from Tinihero: This is a fresh session in the same chat. Earlier work may already be done.'
    : `${RECAP_START} ${who}`
  const normalFooter = priority.length || opts.fresh
    ? "Continue with the user's new message. Verify current state before repeating an action. Earlier permission does not approve new actions.)"
    : "Carry on from there and answer the user's new message below. Do not mention this note unless asked.)"
  const small = totalChars < normalHeader.length + normalFooter.length + 110
  const header = small ? '(Tinihero recap' : normalHeader
  const footer = small ? 'Check recorded work before continuing.)' : normalFooter
  const suffix = (left: number) => small ? ':' : ` Here are the recent messages, oldest first${left ? ` (${left} older ${left === 1 ? 'message' : 'messages'} left out)` : ''}:`
  let room = totalChars - header.length - footer.length - suffix(usable.length).length - 2
  if (room <= 0) return ''
  const facts: string[] = []
  const cut = (text: string, n: number) => text.length > n ? `${text.slice(0, n - 1).trimEnd()}…` : text
  const factLimit = Math.min(lineChars, Math.floor(room * 0.65 / priority.length))
  for (const fact of priority) {
    if (factLimit < 25) break
    const line = cut(fact.replace(/\s+/g, ' ').trim(), factLimit)
    facts.push(line)
    room -= line.length + 1
  }
  const picked: string[] = []
  for (let i = usable.length - 1; i >= 0 && picked.length < maxLines && room >= 32; i--) {
    const l = usable[i]!
    const t = l.text.replace(/\s+/g, ' ').trim()
    const line = cut(`- ${l.who === 'user' ? 'User' : aiName(l.by)}: ${t}`, Math.min(lineChars, room - 1))
    picked.unshift(line)
    room -= line.length + 1
  }
  return [header + suffix(usable.length - picked.length), ...facts, ...picked, footer].join('\n')
}
