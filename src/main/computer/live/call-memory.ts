import type { ComputerTurn, VoiceOwner } from '@shared/live-voice'
import type { ComputerService } from '../service'
import { HIDDEN, namesSecret } from '@shared/private-line'
import { looksLikeCardNumber } from '../safety'
import { markText } from './overlay'
import type { parseTool } from './tools'

type Prior = Omit<ComputerTurn, 'id'>

export function privateInput(text: string) {
  return looksLikeCardNumber(text) || namesSecret(text)
}

// Never send local IDs, saved values or screenshots across the prompt boundary.
// Bound escaped bytes too. Keep the original subject and the newest exchanges.
export function pilotHistory(history: VoiceOwner['history'], service: Pick<ComputerService, 'fill'>,
  inCall?: Set<string>): Prior[] {
  if (!Array.isArray(history)) return []
  const clean = (value: string, limit: number) => {
    const text = service.fill.mask(value).replace(/\p{Cc}/gu, ' ')
    return privateInput(text) ? HIDDEN : excerpt(text, limit)
  }
  const lines: Prior[] = []
  let size = 0
  for (const entry of history.slice(-24)) {
    const m = typeof entry === 'string' ? { words: entry, id: '' } : entry
    if (!m || typeof m.words !== 'string' || inCall?.has(m.id)) continue
    const turn: Prior = { words: clean(m.words, 384) }
    if (m.spoken) turn.spoken = true
    if (typeof m.question === 'string') {
      const request = clean(m.question, 600)
      if (request !== HIDDEN) turn.question = request
    }
    if (Array.isArray(m.steps)) turn.steps = m.steps.slice(-6).filter(s => typeof s === 'string').map(s => clean(s, 112))
    // A call hears the whole answer. The typed lane keeps its short one.
    if (typeof m.reply === 'string') turn.reply = inCall
      ? m.reply.slice(0, 1800).split('\n').map(line => clean(line, 1800)).join('\n') : clean(m.reply, 240)
    if (m.outcome === 'stopped' || m.outcome === 'failed' || m.outcome === 'working') turn.outcome = m.outcome
    const bytes = Buffer.byteLength(JSON.stringify(turn)) + 1
    while (lines.length && size + bytes > 5999) {
      const oldest = lines.splice(lines.length > 1 ? 1 : 0, 1)[0]!
      size -= Buffer.byteLength(JSON.stringify(oldest)) + 1
    }
    lines.push(turn)
    size += bytes
  }
  return lines
}

export interface Memory {
  id?: string
  number: number
  words: string
  actions: string[]
  said: string[]
  result?: string
  lastSeen?: string
  app?: string
  window?: string
  front?: string
  steps?: string[]
}

// Leave room for both the original subject and a late correction.
export function excerpt(text: string, limit = 384) {
  if (text.length <= limit) return text
  const head = Math.floor(limit * 0.6)
  return text.slice(0, head) + ' … ' + text.slice(head + 3 - limit)
}

// Describe a successful operation, not the intermediate keystrokes of
// a macro. Keep labels from the checked view, never IDs or field values.
export function actionRecord(tool: NonNullable<ReturnType<typeof parseTool>>, title: string,
  tree: string | undefined, words: string) {
  const label = (id: string) => {
    const row = tree?.split('\n').find(line => line.trimStart().startsWith(id + ' '))
    return /^\s*e\d+ \w+ "([^"]+)"/.exec(row ?? '')?.[1]
  }
  switch (tool.kind) {
    case 'find': return title.slice(0, 200)
    case 'tab': return 'New tab in ' + tool.app
    case 'blank': return 'New document in ' + tool.app
    case 'selectTab': return tool.app + ' tab: ' + tool.title
    case 'url': return tool.app + ' visited ' + tool.value
    case 'search': return tool.app + ' searched for ' + tool.value
    case 'site': return tool.app + ' searched ' + (tool.site || 'the open site') + ' for ' + tool.query
    case 'latest': return tool.app + ' checked latest upload by ' + tool.value
    case 'overlay': {
      const targets = tool.overlay.items.flatMap(i => 'id' in i.target ? label(i.target.id) ?? [] : [])
      return [tool.overlay.title, ...new Set([...targets, ...markText(tool.overlay.items)])].join(' ')
    }
    case 'pick': return title
    case 'act': {
      const { do: op, id, text } = tool.action
      if (op === 'type' && text && words.includes(text))
        return (tool.submit ? 'Typed and pressed Return: ' : title + ': ') + text
      const target = id && label(id)
      return target ? title + ': ' + target : title
    }
    default: return title
  }
}

// Keep the last two rich views for follow-ups. For the rest, spend the
// budget on the caller's words before actions and replies. The wire cap
// also bounds escaped text on a long call full of dictation.
export function earlierTurns(prior: Memory[]) {
  if (prior.length <= 2) return
  const lines = []
  let remaining = 6000
  for (let i = prior.length - 3; i >= 0; i--) {
    const m = prior[i]!
    const old = prior.length - i > 12
    const line = {
      words: old ? excerpt(m.words, 96) : m.words,
      app: m.app, window: m.window && excerpt(m.window, 64),
      outcome: m.result && excerpt(m.result, old ? 48 : 100),
      did: m.actions.length ? excerpt(m.actions.join(', '), old ? 56 : 160) : undefined,
      reply: m.said.length ? excerpt(m.said.join(' '), old ? 48 : 160) : undefined
    }
    remaining -= Buffer.byteLength(JSON.stringify(line)) + 1
    if (remaining < 0) break
    lines.push(line)
  }
  return lines.reverse()
}

export interface Running {
  id: string
  words: string
  app?: string
  doing?: string
  completed: string[]
  result?: string
  remaining?: string
  reply?: string
}

// One UTF-8 byte per token is a conservative upper bound for byte-level
// tokenization. Count escaped JSON on the wire, including non-Latin speech.
export const RECORD_TOKENS = 8192
export function callRecord(history: Prior[], prior: Memory[], running: Running[], apps?: string[]) {
  const recent = prior.slice(-2).map(({ words, app, window, front, actions, steps, result, said, lastSeen }) => ({
    words, app, window, front, actions, steps, result, said,
    lastSeen: app && apps?.includes(app) ? lastSeen : undefined
  }))
  const record = {
    history: history.length ? history.slice() : undefined,
    earlier: earlierTurns(prior), recent,
    ongoing: running.length ? running.map(m => ({ ...m })) : undefined
  }
  const fits = () => Buffer.byteLength(JSON.stringify(record)) <= RECORD_TOKENS
  if (fits()) return record
  // Prefer an active operation and the latest exchange over older chat
  // history. Only compress the copy. A later short turn may have more room.
  for (const lines of [record.history, record.earlier]) {
    while (lines?.length && !fits()) lines.shift()
  }
  for (const m of recent) {
    if (fits()) return record
    m.lastSeen = m.steps = undefined
    m.actions = m.actions.map(a => excerpt(a, 64)).slice(-6)
    m.said = [excerpt(m.said.join(' '), 240)].filter(Boolean)
  }
  for (const m of record.ongoing ?? []) {
    if (fits()) return record
    m.words = excerpt(m.words, 120)
    m.completed = m.completed.slice(-1)
    m.reply = m.remaining = m.result = undefined
  }
  while (recent.length && !fits()) recent.shift()
  while (record.ongoing?.length && !fits()) record.ongoing.shift()
  return record
}
