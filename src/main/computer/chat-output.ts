import { ANSWERED_BY_MESSAGE, DENIED_MESSAGE, type EngineEvent } from '@shared/engine'
import { FAST_DOWN } from '@shared/typed-handover'
import { PICTURE_CHANGED } from './click-check'
import { QUESTION } from './live/session'
import { ASK } from './looks'
import { REFUSE_CARD, REFUSE_SECURE } from './safety'
import {
  ANSWER_NOW, CLICK_HOVERED, CLICK_IGNORED, CLICK_STILL_IGNORED, MSG_BUSY, MSG_MISSING, MSG_NO_AX, MSG_NO_SCREEN,
  MSG_OFF, MSG_PLAN, MSG_SELF, MSG_STOPPED, MSG_WIN_BLOCKED, MSG_WIN_CHECKING, MSG_WIN_MISSING, MSG_WINDOWS, SHOT_AIM
} from './service'
import { MSG_SHOT_GONE, MSG_SHOT_RESIZED } from './shot-map'

// Tool results are written for a model. Only their user-facing status belongs in a chat.
const visible = new Map([
  [MSG_BUSY, 'Waiting for the other task'],
  [MSG_MISSING, 'Tinihero’s computer helper is missing.'],
  [MSG_NO_AX, 'Use the Set up card to allow Accessibility.'],
  [MSG_NO_SCREEN, 'Use the Set up card to allow Screen Recording.'],
  [MSG_OFF, 'Computer use is off in Settings.'],
  [MSG_PLAN, 'Computer changes are paused until you approve the plan.'],
  [MSG_SELF, 'Tinihero can’t control its own window.'],
  [MSG_STOPPED, 'Computer use stopped.'],
  [MSG_WIN_BLOCKED, 'Windows Security blocked Tinihero’s computer helper.'],
  [MSG_WIN_CHECKING, 'Tinihero’s computer helper is starting.'],
  [MSG_WIN_MISSING, 'Tinihero’s computer helper is missing.'],
  [MSG_WINDOWS, 'Computer use is unavailable on this device.'],
  [MSG_SHOT_GONE, 'That window closed.'],
  [MSG_SHOT_RESIZED, 'That window changed size.'],
  [PICTURE_CHANGED, 'The window changed before I clicked.'],
  [REFUSE_CARD, 'Enter the card number yourself to continue.'],
  [REFUSE_SECURE, 'I can sign in with a saved login.'],
  [ANSWERED_BY_MESSAGE, ''],
  [DENIED_MESSAGE, 'You declined the action.'],
  [FAST_DOWN, 'The fast model isn’t available right now.'],
  [CLICK_HOVERED, 'The click didn’t register.'],
  [CLICK_IGNORED, 'Nothing changed after the click.'],
  [CLICK_STILL_IGNORED, 'The click didn’t register.'],
  [ANSWER_NOW, ''],
  [SHOT_AIM, ''],
  [ASK, '']
])
const instruction = /^(?:(?:tell|ask) (?:the user|them)|use (?:tree|act|shot|find|apps|action "tree"|update|a named window picture|the text view|this window picture)\b|(?:reply|respond|output) with (?:only|one line)|read (?:the app|the window) (?:again|before|with tree|and copy)|check (?:the current view|(?:it|what changed) before continuing)|take a new screenshot|send (?:shot|no do)\b|do not (?:delegate|repeat)\b|focus (?:it|the pictured app) and read|continue only if this is the action the user requested|open it with act)\b/i

export function userFacingComputerText(text: string): string {
  const cleaned = text.split('\n').flatMap(line => {
    let result = line
    for (const [internal, userText] of visible) {
      if (result === internal) return userText ? [userText] : []
      if (result.includes(internal)) result = result.replaceAll(internal, userText)
    }
    if (result.startsWith(QUESTION)) result = result.slice(QUESTION.length)
    const sentences = result.split(/(?<=[.!?])\s+(?=[A-Z])/)
    const remaining = sentences.filter(sentence => !instruction.test(sentence.trim()))
    if (remaining.length === sentences.length) return [result]
    return remaining.length ? [remaining.join(' ')] : []
  }).join('\n')
  return cleaned === text ? text : cleaned.trim()
}

/** Only tool summaries paired with a computer tool start came from this path. */
export function computerStepSummaries(): (event: EngineEvent) => EngineEvent {
  const steps = new Map<string, Set<string>>()
  return event => {
    if (event.type === 'tool-start' && event.kind === 'computer') {
      const ids = steps.get(event.chatId) ?? new Set<string>()
      ids.add(event.id)
      steps.set(event.chatId, ids)
    } else if (event.type === 'tool-end' && steps.get(event.chatId)?.delete(event.id)) {
      if (!steps.get(event.chatId)?.size) steps.delete(event.chatId)
      if (event.summary) return { ...event, summary: userFacingComputerText(event.summary) || undefined }
    } else if (event.type === 'turn-done') {
      steps.delete(event.chatId)
    }
    return event
  }
}
