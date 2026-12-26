/**
 * The accent word: one key word or short phrase in a title drawn with the
 * palette's accent (a subtle two-stop text fill, `.accent-text` in styles.css).
 * `where` says which of the few allowed places this is; the design-rules test
 * only lets each file use the places listed for it, and only short text.
 */
import type { ReactNode } from 'react'

export type AccentPlace =
  /** A page title (Automations, Sites, Knowledge, Skills, Repo Wiki, home). */
  | 'title'
  /** An empty state's line ("Repo Wiki has not been generated"). */
  | 'empty'
  /** Profile: the user's name and the current-streak number. */
  | 'profile'
  /** The first-run setup's headline. */
  | 'onboarding'
  /** The Plan mode pill in the composer. */
  | 'plan'
  /** The active brain's name in the composer's model chip. */
  | 'brain'

export function Accent({ where, children }: { where: AccentPlace; children: ReactNode }) {
  return (
    <span className="accent-text" data-accent={where}>
      {children}
    </span>
  )
}
