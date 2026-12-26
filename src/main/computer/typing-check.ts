/** What the AI is told when the helper would not type, or when the app changed what was typed (native/place.swift). */

const clip = (t: string, n = 120): string => (t.length > n ? `${t.slice(0, n - 1)}…` : t).replace(/\s+/g, ' ').trim()

const NAME_IT = 'To replace exactly that, give type "replaces" with those words. To write behind it, give type "after" with them. Otherwise aim at the empty place: by its id, or by "after" with the words right before it.'

/** Null when the failure is about something else. `there` = what is written where the keys would have gone. */
export function typingStopped(error: string, there?: string): string | null {
  const words = there ? ` “${clip(there)}”` : ' text'
  switch (error) {
    case 'TEXT_SELECTED':
      return `Nothing was typed:${words} is selected there and would be gone. ${NAME_IT}`
    case 'TEXT_ON_LINE':
      return `Nothing was typed: that place is not empty, it holds${words}. ${NAME_IT}`
    case 'TEXT_DRAWN':
      return 'Nothing was typed: something is written at that spot already and this app does not say what. Look at a picture. If it should be typed over, give type "replaces" with the words you see there.'
    case 'NOT_THERE':
      return `Nothing was typed: the words you named are not there once and for sure.${there ? ` The place holds${words}.` : ''} Read the window and copy them exactly.`
    case 'CANNOT_SELECT':
      return 'Nothing was typed: this app does not let Tinihero select those words. Select them yourself first, then give type "replaces" with them.'
    case 'PLACE_MOVED':
      return 'The page moved or changed and that place could not be found again, so nothing was clicked or typed there. Read the window and go on from there, by id where there is one.'
    default:
      return null
  }
}

/** The app corrected a word by itself and Helm could not put it right. */
export const APP_CHANGED = 'The app changed what was typed'
export const typedChanged = (reads?: string): string =>
  `${APP_CHANGED}${reads ? `, it now reads “${clip(reads, 200)}”` : ''}. Put it right with type {"replaces": the wrong words, "text": the right ones}, or say so.`
