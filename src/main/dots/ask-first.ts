/**
 * A dot asks first before it makes a dot or a group.
 *
 * dot_create needs a job its owner really gave: one word of it must come from what the user wrote in this request
 * (the user's last few messages, the user's answers to the dot's question cards included). A placeholder job never
 * passes. A new group needs the user to have asked for one. Pure, so it is tested.
 */

/** How far back "this request" reaches: the user's last few messages, recent ones only (never old words from the
* chat). */
import { DOT_NAME } from '@shared/edition'
export const ASK_WINDOW_MS = 30 * 60_000
export const ASK_MESSAGES = 4

export type OwnerLine = { text: string; at: number }

/** The user's words for the request now: the user's last few recent messages, oldest first. */
export function recentAsk(lines: readonly OwnerLine[], now: number): string {
  return lines.filter((l) => now - l.at <= ASK_WINDOW_MS).slice(-ASK_MESSAGES).map((l) => l.text).join('\n')
}

// Words that say "a bot" but never what it is for.
const EMPTY = new Set(
  ('hi hey hello yo sup hii heya can could would will you your youre u ur please pls plz make made create build set setup ' +
    'new bot bots dot dots hero heroes one another for me my mine the and that this with want need like just some thing something ' +
    'helper helpers assistant assistants agent agents a an i im to of up get give now thanks thank thx yeah yes ok okay sure also too ' +
    'it its is be do does did are was were there here what which who how why when lets let us we our general generic help helps ' +
    'anything everything stuff things whatever random quick little cool nice good great call called name named')
    .split(' ')
)

const stem = (word: string): string => {
  let w = word.length > 5 && word.endsWith('ing') ? word.slice(0, -3) : word.length > 4 && word.endsWith('ed') ? word.slice(0, -2) : word.length > 3 && word.endsWith('s') ? word.slice(0, -1) : word
  // "writer" meets "write", "finder" meets "find".
  if (w.length > 5 && w.endsWith('er')) w = w.slice(0, -2)
  if (w.length > 4 && w.endsWith('e')) w = w.slice(0, -1)
  return w
}

/** The words that carry meaning (any language), stemmed a little so "finds leads" meets "find a lead". */
export function meaningWords(text: string): Set<string> {
  const out = new Set<string>()
  for (const raw of text.toLowerCase().normalize('NFKC').split(/[^\p{L}\p{N}]+/u)) {
    if (raw.length < 3 || EMPTY.has(raw)) continue
    out.add(stem(raw))
  }
  return out
}

/** A job that is no job: a general helper, one that will ask for its job later, a placeholder. */
const PLACEHOLDER = /\b(general|generic|all[- ]?purpose|placeholder|default|misc(ellaneous)?)\b[^.\n]{0,40}\b(helper|assistant|bot|dot|hero|agent)\b|\b(ask|asks|find out|figure out|learn)\b[^.\n]{0,40}\b(its|their|his|her|my|the|what) (own )?(job|task|role|purpose)\b|\b(tbd|to be decided|to be determined|not decided|undecided)\b|\bhelps? with (anything|everything|whatever)\b/i

export function isPlaceholderJob(job: string): boolean {
  return PLACEHOLDER.test(job)
}

/** Why dot_create must wait (the words the model hears), or null when its owner gave a real job. */
export function createRefusal(ask: string, job: string): string | null {
  const said = meaningWords(ask)
  const asked = 'Create nothing yet. Ask in this chat with dot_setup, one question card at a time: first "What should the new bot do?" with 2-3 suggested jobs as options (they can tap one or type their own), then, if they gave no name, "What should we call it?" with 2-3 name ideas that fit the job. Create it when they answer.'
  if (!job.trim()) return `Give the new ${DOT_NAME.dot} its job in instructions. If your owner has not said what it is for: ${asked}`
  if (isPlaceholderJob(job)) return `A new ${DOT_NAME.dot} needs a real job from your owner, never a general or placeholder helper that asks for its job later. ${asked}`
  const overlap = [...meaningWords(job)].some((w) => said.has(w))
  if (!overlap) return `Your owner has not said what this new ${DOT_NAME.dot} should do. Never invent its job or reuse old words from the chat. ${asked} If they did say it, use their own words in instructions.`
  return null
}

/** The user asked for a group (or a team that works together) in this request. */
export function askedForGroup(ask: string): boolean {
  return /\b(group|groups|team|teams|crew|squad|together|group ?chat|all of (you|them)|chat with (them|both|all))\b/i.test(ask) || /\b(grup|grupa|grupę|zespół|zespol|equipo|grupo|équipe|gruppe|team)\b/iu.test(ask)
}

export const GROUP_REFUSAL = `Your owner did not ask for a group. Make a group only when they ask for one; for now tell them what you made, or message one ${DOT_NAME.dot} with dot_message.`
