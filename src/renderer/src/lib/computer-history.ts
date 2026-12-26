import { outline, type ComputerTurn } from '@shared/live-voice'
import type { Chat } from '../types'
import { visibleItems } from './chat-window'

// What a Live call knows of its chat, however each turn began. The newest real
// answer stays readable, because "the second one" or "her style" points there.
export function callHistory(chat?: Pick<Chat, 'timeline' | 'hiddenThrough' | 'running'>): ComputerTurn[] {
  const answers = new Map<string, string>()
  const turns = history(chat, answers)
  const latest = turns.findLast(t => (answers.get(t.id)?.length ?? 0) > 480)?.id
  for (const turn of turns) {
    const answer = answers.get(turn.id)
    if (answer) turn.reply = outline(answer, turn.id === latest ? 1800 : 480)
  }
  const last = turns.at(-1)
  if (chat?.running && last && !last.outcome && last.id === visibleItems(chat).findLast(i => i.kind === 'user')?.id)
    last.outcome = 'working'
  return turns
}

function history(chat: Pick<Chat, 'timeline' | 'hiddenThrough'> | undefined, answers: Map<string, string>): ComputerTurn[] {
  if (!chat) return []
  const items = visibleItems(chat)
  const turns: ComputerTurn[] = []
  let end = items.length
  let first: ComputerTurn | undefined
  for (let i = end - 1; i >= 0; i--) {
    const item = items[i]!
    if (item.kind !== 'user') continue
    const until = end
    end = i
    if (item.trigger || item.dotSource || item.from || item.goalTurn || item.steer === 'pending') continue
    // Retain the first subject even after the rolling window fills.
    if (turns.length === 24) {
      first = { id: item.id, words: item.text, spoken: item.liveSpeech }
      continue
    }
    const turn: ComputerTurn = { id: item.id, words: short(item.text, 384) }
    if (item.liveSpeech) turn.spoken = true
    let written: string[] = []
    let stepped = false
    for (let j = i + 1; j < until; j++) {
      const row = items[j]!
      // The answer is what was written after the last step.
      if (row.kind === 'text' && row.done && row.text.trim()) {
        if (stepped) written = []
        stepped = false
        written.push(row.text)
        if (row.computerQuestion) turn.question = row.computerQuestion
        else delete turn.question
      }
      if (row.kind === 'stopped') turn.outcome = 'stopped'
      if (row.kind === 'error') turn.outcome = 'failed'
      if (row.kind === 'tools') {
        stepped = true
        for (const step of row.steps) {
          if (step.kind !== 'computer') continue
          // Only visible titles. Never forward a summary, app text or field value.
          const steps = turn.steps ??= []
          steps.push(step.status + ': ' + short(step.title, 96))
          if (steps.length > 6) steps.splice(1, 1)
        }
      }
    }
    if (written.length) answers.set(item.id, written.join('\n'))
    turns.unshift(turn)
  }
  if (first) turns[0] = { ...first, words: short(first.words, 384) }
  return turns
}

function short(value: string, limit: number) {
  const head = Math.floor(limit * 0.6)
  return value.length <= limit ? value : value.slice(0, head) + ' … ' + value.slice(head + 3 - limit)
}
