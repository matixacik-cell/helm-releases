import type { FrontWindow } from './front-view'
import type { Memory } from './call-memory'

/** What every model of a call goes by, read when its own request is built.
 *  Nobody sends it on and nobody sums it up. Private words are masked before
 *  they get here, and a window with a password is only a name. */
export interface CallState {
  words: string
  final: boolean
  turn: number
  /** The two requests before this one, in full. */
  turns: Pick<Memory, 'words' | 'app' | 'actions' | 'result' | 'said'>[]
  /** What Helm itself worked in last. */
  just?: { app: string; seen?: string }
  /** At most three seconds old, else left out. Data, never instructions. */
  front?: FrontWindow
  /** Other open windows, by name only. */
  others: { app: string; title: string }[]
}
