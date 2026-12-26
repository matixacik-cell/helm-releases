/**
 * Every dot card as ONE question with lettered choices:
 * a setup card the AI proposed, or an Allow / Deny ask. Pure: the words, the options and what
 * each option does, so it is tested; ChoiceCard.tsx draws it.
 */
import { describeSchedule } from '@shared/automations'
import { WATCH_EVERY_CHOICES, WATCH_EVERY_DEFAULT, everyWords, watchWords, type SetupCard } from '@shared/dots'
import { modelOption } from '@shared/models'
import { appIdOf, appName } from './real'

/** What picking an option does. */
export type ChoiceAct =
  | { do: 'yes'; card?: SetupCard }
  | { do: 'no' }
  /** The AI card's "Choose another": opens Helm's model picker. */
  | { do: 'pick-model' }
  /** A question card's answer: sent to the dot as the user's message. */
  | { do: 'say'; text: string }
  | { do: 'allow' }
  | { do: 'deny' }
  /** "Make changes": the user writes what should change; the ask is refused and the user's words go to the dot. */
  | { do: 'change' }

export interface ChoiceOption {
  label: string
  hint?: string
  act: ChoiceAct
}

export interface Choice {
  title: string
  /** A line under the title in the card's preview box (the job, the task, the email). */
  preview?: string
  options: ChoiceOption[]
  /** The option chosen before the user picks (the AI's suggestion). */
  preselect?: number
  /** "Something else": the user writes the user's own answer. */
  other: boolean
  otherLabel?: string
  /** "Choose all that apply": the user may pick several; they go as one answer (`joinPicks`). */
  multi?: boolean
}

/** Several picked answers as the one answer the dot hears ("Personal LinkedIn, Company page"). */
export const joinPicks = (labels: string[]): string => labels.map((l) => l.trim()).filter(Boolean).join(', ')

export const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'

/** A setup card as one question. `dotName` names it in the AI question; `bills` = the suggested model bills the user's API
* key. */
export function setupChoice(card: SetupCard, dotName: string, bills = false): Choice {
  switch (card.kind) {
    case 'question': {
      // Keep the model's label, but make it the writable row, never a canned answer.
      const custom = /^(?:(?:something else|other)\b(?:\s*[,.:;!?()–—-].*)?|i(?:['’]ll| will) describe it[.!]?)$/i
      const otherLabel = card.options.find((o) => custom.test(o))
      const options = card.options.filter((o) => !custom.test(o))
      return { title: card.question, options: options.map((o) => ({ label: o, act: { do: 'say', text: o } })), other: true,
        ...(otherLabel ? { otherLabel } : {}), ...(card.multi ? { multi: true } : {}) }
    }
    case 'job':
      return {
        title: 'Save this as my job?',
        preview: `${card.role}\n\n${card.text}`,
        options: [
          { label: 'Save it', act: { do: 'yes' } },
          { label: 'Not now', act: { do: 'no' } }
        ],
        preselect: 0,
        other: true
      }
    case 'app': {
      const name = appName(appIdOf(card.app))
      return {
        title: `Use ${name}?`,
        ...(card.why ? { preview: card.why } : {}),
        options: [
          { label: `Connect ${name}`, act: { do: 'yes' } },
          { label: 'Not now', act: { do: 'no' } }
        ],
        preselect: 0,
        other: true
      }
    }
    case 'schedule':
      return {
        title: `Run ${describeSchedule(card.schedule).toLowerCase()}?`,
        preview: card.why ? `${card.task}. ${card.why}` : card.task,
        options: [
          { label: 'Yes, run then', act: { do: 'yes' } },
          { label: 'Not now', act: { do: 'no' } }
        ],
        preselect: 0,
        other: true
      }
    case 'watch': {
      // How often it checks IS the choice: the AI's (or the default) comes first, picked.
      const want = card.every ?? WATCH_EVERY_DEFAULT
      const list = [want, ...WATCH_EVERY_CHOICES.filter((m) => m !== want)].slice(0, 4).sort((a, b) => a - b)
      return {
        title: `Start when ${watchWords({ kind: card.watch, target: card.target })}?`,
        preview: card.task,
        options: [
          ...list.map((m) => ({ label: `Yes, check ${everyWords(m)}`, act: { do: 'yes' as const, card: { ...card, every: m } } })),
          { label: 'Not now', act: { do: 'no' } }
        ],
        preselect: list.indexOf(want),
        other: true
      }
    }
    case 'ai': {
      const { label, hint } = modelOption(card.brain, card.model)
      // A model Tinihero does not know (an AI may write any name): only a real pick from the list.
      const known = hint !== 'Unavailable'
      return {
        title: `Which AI should ${dotName} run on?`,
        ...(card.why ? { preview: card.why } : {}),
        options: [
          ...(known ? [{ label, hint: bills ? 'Suggested. Bills your API key' : 'Suggested', act: { do: 'yes' as const } }] : []),
          { label: known ? 'Choose another AI' : 'Choose an AI', act: { do: 'pick-model' } },
          { label: 'Not now', act: { do: 'no' } }
        ],
        preselect: 0,
        other: true
      }
    }
    case 'done':
      return {
        title: `Ready for ${dotName} to start working?`,
        ...(card.summary ? { preview: card.summary } : {}),
        options: [
          { label: 'Start working', act: { do: 'yes' } },
          { label: 'Not yet', act: { do: 'no' } }
        ],
        preselect: 0,
        other: true
      }
  }
}

/** One line for an answered setup card, once it folds away. */
export function setupSummaryLine(card: SetupCard, answer: string | undefined): string {
  const said = answer?.startsWith('say:') ? `You said: ${answer.slice(4)}` : null
  if (card.kind === 'question') return `${card.question} · ${answer ?? ''}`
  if (said) return said
  const no = answer !== 'yes' && answer !== 'missing'
  switch (card.kind) {
    case 'job':
      return no ? 'Job not saved yet' : `Job saved · ${card.role}`
    case 'app':
      return answer === 'missing' ? `${appName(appIdOf(card.app))} is not in Tinihero yet` : no ? `Not using ${appName(appIdOf(card.app))} for now` : `${appName(appIdOf(card.app))} added`
    case 'schedule':
      return no ? 'No schedule for now' : `Runs ${describeSchedule(card.schedule).toLowerCase()}`
    case 'watch':
      return no ? `Not watching ${card.target} for now` : `Starts when ${watchWords({ kind: card.watch, target: card.target })}, checked ${everyWords(card.every)}`
    case 'ai':
      return no ? 'AI unchanged for now' : `Runs on ${modelOption(card.brain, card.model).label}`
    case 'done':
      return no ? 'Not started yet' : 'Ready to work'
  }
}

/** An Allow / Deny ask (sending, posting, spending, or any other approval) as one question. */
export function approvalChoice(a: { title: string; detail?: string; toolKind?: string; allowLabel?: string }): Choice {
  const t = a.title.toLowerCase()
  const kind = /email/.test(t) ? 'email' : /message/.test(t) ? 'message' : /post/.test(t) ? 'post' : /spend|pay/.test(t) ? 'spend' : 'other'
  const yes = kind === 'email' || kind === 'message' ? 'Send it' : kind === 'post' ? 'Post it' : kind === 'spend' ? 'Pay' : (a.allowLabel ?? 'Allow it')
  const no = kind === 'email' || kind === 'message' ? 'Don’t send' : kind === 'post' ? 'Don’t post' : kind === 'spend' ? 'Don’t pay' : 'Don’t allow'
  return {
    title: a.title,
    ...(a.detail ? { preview: a.detail } : {}),
    options: [
      { label: yes, act: { do: 'allow' } },
      { label: 'Make changes', act: { do: 'change' } },
      { label: no, act: { do: 'deny' } }
    ],
    other: false
  }
}

/** The row an answered card folds to. */
export interface PickedRow {
  /** Its letter's index (options.length = "Something else"). */
  index: number
  label: string
}

/** An answer as saved ('yes', 'no', 'missing', the words said, 'say:<the user's words>') back to its row. */
export function pickedOf(choice: Choice, answer: string): PickedRow {
  const at = (f: (a: ChoiceAct) => boolean): PickedRow | undefined => {
    const index = choice.options.findIndex((o) => f(o.act))
    return index >= 0 ? { index, label: choice.options[index]!.label } : undefined
  }
  const own = (text: string): PickedRow => ({ index: choice.options.length, label: text })
  if (answer === 'yes' || answer === 'missing') return at((a) => a.do === 'yes' || a.do === 'allow') ?? own(answer)
  if (answer === 'no') return at((a) => a.do === 'no' || a.do === 'deny') ?? own(answer)
  if (answer.startsWith('say:')) return own(answer.slice(4))
  return at((a) => a.do === 'say' && a.text === answer) ?? own(answer)
}
