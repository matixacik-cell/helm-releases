/**
 * What one pane of split view tells the components inside it. Outside split view
 * (tests, a component rendered alone) there is no pane: `usePane()` is null.
 */
import { createContext, useContext } from 'react'

export interface PaneInfo {
  id: string
  /** This pane has the keyboard (outside requests like "focus the message box" come here). */
  focused: boolean
  /** Narrow pane: the composer's chips live in its "+" menu. */
  compact: boolean
  /** Several panes on screen: panes open instantly, no entrance fade. */
  multi: boolean
}

export const PaneContext = createContext<PaneInfo | null>(null)

export const usePane = (): PaneInfo | null => useContext(PaneContext)
