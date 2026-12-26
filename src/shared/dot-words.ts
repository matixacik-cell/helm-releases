/**
 * The app's own quiet messages to a Hero (never shown as the user's bubble). They are saved in its chat, so the ones
 * from before the rename ("(Dot trigger: ...") are read for ever, and so are those of a Heroes computer not updated yet.
 */
import { DOT_NAME } from './edition'

export const DOT_SETUP_OPEN = `(${DOT_NAME.Dot} setup:`
export const DOT_TRIGGER_OPEN = `(${DOT_NAME.Dot} trigger:`

export const isDotSetup = (text: string): boolean => /^\((?:Dot|Hero) setup:/.test(text)
/** A schedule or a watcher started this turn. */
export const isDotTrigger = (text: string): boolean => /^\((?:Dot|Hero) trigger:/.test(text)

/** A new Hero's first quiet message: hello, then its first question (the same from the Mac, a phone or the Heroes computer). */
export const SETUP_KICKOFF = `${DOT_SETUP_OPEN} the user just made you and gave you only your name. Say hello in one short line, then ask your first question with a question card: what should you do for them?)`
