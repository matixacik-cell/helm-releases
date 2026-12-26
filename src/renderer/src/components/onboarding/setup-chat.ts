/**
 * "Set up with Tinihero": a real chat that sets the app up. With nothing connected its lines are ready-made and say so,
 * with buttons to answer; the first AI that connects answers from there. What that AI is told about the setup is a
 * hidden note in this one chat (Chat.pendingNote), so no other chat ever hears it.
 */
import { EDITION } from '@shared/edition'
import { detectApiKeyProvider } from '@shared/api-key-providers'
import { needsOwnPick, type BrainSetup } from '@shared/providers'
import { normalizeChoice, type ModelChoice } from '@shared/models'
import type { BrainId } from '@shared/engine'
import { explainBilling } from '../../lib/key-billing'
import { thisComputer } from '../../lib/platform'
import { newChat } from '../../state/store'
import type { Controller } from '../../state/controller'
import type { Chat, TimelineItem } from '../../types'
import { changeSetupChat, isSetupChat, type Answer, type SetupChatState, type WelcomeDraft } from './draft'
import { startChoices, startPicks, type StartChoice } from './model'
import { MAIN, MORE, connectedSources, keyMaker, namedIn, sourceLook, sourceOfModel, type SourceId } from './sources'

let n = 0
const id = (p: string) => `${p}_${Date.now().toString(36)}${(++n).toString(36)}`
export const line = (text: string): TimelineItem => ({ kind: 'text', id: id('ready'), text, done: true })
const said = (text: string): TimelineItem => ({ kind: 'user', id: id('user'), at: Date.now(), text })

export const nameOf = (s: SourceId): string => sourceLook(s).name
export const list = (names: string[]): string => names.length < 2 ? names[0] ?? '' : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
const are = (names: string[]): string => `${list(names)} ${names.length === 1 ? 'is' : 'are'} connected`
export const answerLabel = (a: Answer): string => a === 'else' ? 'Something else' : a === 'free' ? 'A free one' : a === 'done' ? 'That is all' : nameOf(a)

const FIRST: Answer[] = ['chatgpt', 'claude', 'gemini', 'kimi', 'else', 'free']
const hello = (you: string) => `Hi${you.trim() ? ` ${you.trim()}` : ''}.`

/** What a found key gets said about it: it is theirs to decide. */
const foundLine = (keys: SourceId[]): string => keys.length
  ? `\n\nI also found ${keys.length === 1 ? `a ${nameOf(keys[0]!).replace(/ key$/, '')} key` : `keys for ${list(keys.map((k) => nameOf(k).replace(/ key$/, '')))}`}. ${keys.length === 1 ? 'It costs' : 'They cost'} money per use, so you decide.`
  : ''

const choiceFor = (brains: BrainSetup | null, to: StartChoice): ModelChoice =>
  normalizeChoice(to.brain, { model: to.id, ...(needsOwnPick(brains, to.id) ? { keyModel: to.id } : {}) })

/** The AI of this chat is told once what it is here for; later changes are short additions. */
function setupNote(you: string, connected: SourceId[], keys: SourceId[], lines: string[]): string {
  return [
    `[Set-up chat] This is the first chat of a new person in ${EDITION.name}, a desktop app for working with AI models. Your job here: help them connect the AIs they want to use, then you are done.`,
    `Their name: ${you.trim() || 'not given'}. Computer: ${thisComputer().replace(/^This /, '')}. Connected now: ${list(connected.map(nameOf))}. ${keys.length ? `API keys found on this computer and not used yet: ${list(keys.map(nameOf))}.` : ''}`.trim(),
    `Already shown to them, ready-made by the app and not written by you:\n${lines.map((l) => l.replace(/\n+/g, ' ')).join('\n')}`,
    'How to help: ask what they want to do and what they already pay for, one short question at a time. Two or three short, plain sentences per answer.',
    `The app can connect: ${list([...MAIN, ...MORE, 'ollama' as const, 'lmstudio' as const].map(nameOf))}. When one of them fits, name it: the app shows its button right under your answer. You cannot press it or log in for them.`,
    'Costs: a login uses the plan they already pay for. An API key costs money per use. Ollama and LM Studio run on this computer and are free.',
    'Never ask for an API key, a password or a code: a key goes only into the key field of the app. Do not run commands and do not read or change files for this.',
    'When they have what they need, tell them to click "That is all".'
  ].join('\n')
}

const linesOf = (chat: Chat | undefined): string[] => chat?.timeline.flatMap((i) => i.kind === 'text' ? [i.text] : i.kind === 'user' ? [`(they answered) ${i.text}`] : []) ?? []

/** Opens the chat, or goes back to the one that is there. */
export function openSetupChat(ctl: Controller, draft: WelcomeDraft, found: SourceId[]): SetupChatState {
  const { state, brains, dispatch } = ctl
  ctl.setUi({ page: null, pageProject: null, inbox: false, sidebarMode: 'all', query: '' })
  if (draft.chat && state.chats[draft.chat.id]) {
    dispatch({ type: 'chat/select', id: draft.chat.id })
    return draft.chat
  }
  const connected = connectedSources(brains)
  const to = startPicks(startChoices(brains)).chat
  const keys = found.filter((k) => !connected.includes(k))
  const text = to
    ? `${hello(draft.you)} ${are(connected.map(nameOf))}.${foundLine(keys)}\n\nWhat else do you use?`
    : `${hello(draft.you)} No AI is connected yet, so these are ready-made questions.${foundLine(keys)}\n\nWhich one do you use?`
  const base = newChat(null, { brain: to?.brain ?? state.draft.brain, access: state.settings.general.defaultAccess }, `Set up ${EDITION.name}`, Date.now(), to && choiceFor(brains, to))
  const chat: Chat = { ...base, title: `Set up ${EDITION.name}`, timeline: [line(text)], ...(to ? { pendingNote: setupNote(draft.you, connected, keys, [text]) } : {}) }
  if (to) explainBilling(ctl, to.id)
  dispatch({ type: 'chat/create', chat })
  return { id: chat.id, known: to ? connected : [], rows: keys, answers: to ? ['done'] : FIRST }
}

/** A click on one of the ready-made answers (only while no AI can answer). */
export function answer(ctl: Controller, setup: SetupChatState, a: Answer): void {
  const put = (text: string, rows: SourceId[], answers: Answer[]) => {
    ctl.dispatch({ type: 'chat/ready-made', id: setup.id, items: [said(answerLabel(a)), line(text)] })
    changeSetupChat({ rows, answers, keyFor: undefined })
  }
  if (a === 'else') return put('Which one?', [], [...[...MAIN, ...MORE].filter((s) => !setup.rows.includes(s)), 'free'])
  if (a === 'free') return put(`Two can cost nothing. Ollama runs models on ${thisComputer().replace(/^This/, 'this')}. OpenRouter has free models too, with a key from its site.`, ['ollama', 'key:openrouter'], ['else'])
  if (a === 'done') return
  put(keyMaker(a) ? 'It needs a key from its site. A key costs money per use.' : a === 'gemini' ? 'Log in once with your Google account.' : 'Log in once. Your plan covers it.', [a], ['else', 'free'])
}

/** Something connected (or went away) since the chat last said so. The first one takes over the answers. */
export function tellConnected(ctl: Controller, draft: WelcomeDraft, setup: SetupChatState, chat: Chat, found: SourceId[]): void {
  const { brains } = ctl
  const now = connectedSources(brains)
  const fresh = now.filter((s) => !setup.known.includes(s))
  const to = startPicks(startChoices(brains)).chat
  // The models of a new login can come a moment after it.
  if (!to) {
    if (setup.known.length) changeSetupChat({ known: [], rows: [], answers: FIRST })
    return
  }
  const first = !setup.known.length
  const runs = sourceOfModel(chat.brain, chat.model ?? '')
  const lost = !first && !!runs && !now.includes(runs)
  if (!fresh.length && !lost) {
    if (now.length !== setup.known.length) changeSetupChat({ known: now })
    return
  }
  const name = sourceOfModel(to.brain, to.id)
  const text = first
    ? `${are(fresh.map(nameOf))}. ${name && fresh.length > 1 ? nameOf(name) : 'It'} answers from here.\n\nWhat else do you use, and what do you want to make?`
    : [fresh.length ? `${are(fresh.map(nameOf))}.` : '', lost && name ? `${nameOf(name)} answers from here.` : ''].filter(Boolean).join(' ')
  if (first || lost) explainBilling(ctl, to.id)
  ctl.dispatch({ type: 'chat/ready-made', id: chat.id, items: [line(text)], ...(first || lost ? { ai: { brain: to.brain as BrainId, choice: choiceFor(brains, to) } } : {}) })
  ctl.dispatch({ type: 'chat/add-note', id: chat.id, note: first
    ? setupNote(draft.you, now, found.filter((k) => !now.includes(k)), [...linesOf(chat), text])
    : `[Set-up chat] Connected now: ${list(now.map(nameOf))}.` })
  changeSetupChat({ known: now, rows: [], answers: ['done'], keyFor: undefined })
}

/** What fits under the AI's last answer: the makers named since the person last spoke, and what is offered already. */
export function offered(chat: Chat, setup: SetupChatState, connected: SourceId[], found: SourceId[]): SourceId[] {
  const last = chat.timeline.findLastIndex((i) => i.kind === 'user')
  const named = last < 0 ? [] : namedIn(chat.timeline.slice(last).map((i) => (i.kind === 'text' || i.kind === 'user' ? i.text : '')).join('\n'))
  return [...new Set([...named, ...(last < 0 ? setup.rows : []), ...found])].filter((s) => !connected.includes(s)).slice(0, 4)
}

/* ------------------------------------------------------------------ keys stay out of the chat */

const KEYISH = /(?:sk|pk|rk|gsk|fw|xai|pplx|csk|key|api|ghp|github_pat)[-_][\w-]{12,}|AIza[\w-]{20,}/i
/** A word that can only be a key: a known beginning, or long and mixed with nothing a sentence or a link has. */
function keyIn(text: string): string | undefined {
  return text.split(/[\s"'`,;]+/).find((w) => (w.length >= 16 && !!detectApiKeyProvider(w)) || KEYISH.test(w) ||
    (/^[\w.-]{28,}$/.test(w) && /\d/.test(w) && /[a-z]/i.test(w) && !/[a-z]{12,}/.test(w)))
}

/** True = the text held a key, so it was neither sent nor kept; the chat says so and opens the key field. */
export function keptKeyOut(ctl: Controller, chatId: string | null, text: string): boolean {
  if (!isSetupChat(chatId)) return false
  const key = keyIn(text)
  if (!key) {
    changeSetupChat({ keyFor: undefined })
    return false
  }
  const maker = detectApiKeyProvider(key)
  ctl.dispatch({ type: 'chat/ready-made', id: chatId!, items: [line('That looks like a key, so I did not send or save it. Keys only go in this field.')] })
  changeSetupChat({ keyFor: maker ? `key:${maker}` : 'any' })
  return true
}

