import { describeSchedule } from './automations'
import { watchWords, type DotInitiative, type DotInitiativeAction } from './dots'
import { DOT_NAME } from './edition'

export interface InitiativeView {
  id: string
  title: string
  text: string
  detail?: string
  action?: DotInitiativeAction
  label?: string
  dot?: string
}

export function initiativeView(card: DotInitiative, primary: boolean, linked: boolean): InitiativeView | undefined {
  if (card.dismissed) return undefined
  const { id } = card
  switch (card.kind) {
    case 'routine': {
      const { card: routine } = card
      return {
        id, title: 'Suggested routine', text: routine.task,
        detail: card.added ? 'Added' : routine.kind === 'schedule' ? describeSchedule(routine.schedule) : watchWords({ kind: routine.watch, target: routine.target }),
        ...(primary && !card.added ? { action: 'accept', label: 'Add' } : {})
      }
    }
    case 'app':
      return { id, title: 'App signed out', text: `Sign in to ${card.app} again so your ${DOT_NAME.Dots} can use it.`, detail: card.problem, action: 'reconnect', label: 'Reconnect' }
    case 'offer':
      return { id, title: 'I can help with this', text: card.text, ...(card.accepted ? { detail: 'Accepted' } : primary ? { action: 'accept', label: 'Do it' } : {}) }
    case 'attention':
      return { id, title: 'Needs your attention', text: card.text, dot: card.dot, label: `Open ${DOT_NAME.Dot}` }
    case 'moved':
      return { id, title: 'Routine moved to an event', text: card.task, detail: linked ? card.trigger : 'Timer restored or event removed', ...(linked ? { action: 'restore', label: 'Move back to timer' } : {}) }
    case 'report':
      return { id, title: 'Routine report', text: card.text }
  }
}
