import { shellTokens } from '@shared/step-titles'
import type { Frame } from '../shot-map'
import { places } from './window-batch'

export class WindowPlanError extends Error {
  constructor(message: string, readonly question = 'Which window should I use for that command?') { super(message) }
}

type Place = number | 'left' | 'right' | 'top left' | 'top right' | 'bottom left' | 'bottom right' | 'last'
const ordinals = new Map(places.map((name, i) => [name, i + 1]))
const counts = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight',
  'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen']
export function spokenCount(words: string, count: number) {
  const tokens = words.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
  return Number.isInteger(count) && count >= 2 && count < counts.length &&
    tokens.some(token => token === String(count) || token === counts[count])
}
const ordinal = places.join('|')
const side = /\b(?:(top|bottom)[ -]+)?(left|right)(?=\s+(?:one|terminal|window|pane)\b|\s*[:.,;]|\s*$)/gi
const numbered = new RegExp('\\b(?:the |in |into |on |for )(' + ordinal + '|last|\\d+(?:st|nd|rd|th))\\b|\\b(?:terminal|window|pane) (?:number )?(' + ordinal + '|' + counts.join('|') + '|\\d+)\\b', 'gi')
export const namesWindowSet = new RegExp('\\b(?:[2-9]|1[0-6]|' + counts.slice(2).join('|') + ') (?:terminals|terminal windows|shell windows|windows)\\b', 'i')
export function namesNewShellWindow(words: string, terminals: string[]) {
  const names = ['terminal', ...terminals].map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return new RegExp('\\b(?:a|an|new) (?:new )?(?:' + names.join('|') + ')(?=\\W|$)', 'i').test(words)
}
const clauses = (text: string) => text.toLowerCase().split(/[,;:]|\b(?:and|then)\b/u)
const tokens = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu))

function positions(text: string): Place[] {
  const found: Place[] = [...text.matchAll(side)].map(m => [m[1], m[2]].filter(Boolean).join(' ') as Place)
  for (const match of text.matchAll(numbered)) {
    const word = match[1] ?? match[2]!
    const number = ordinals.get(word) ?? (counts.includes(word) ? counts.indexOf(word) : Number.parseInt(word, 10))
    if (word === 'last') found.push(word)
    else if (number > 0) found.push(number)
  }
  return [...new Set(found)]
}

export const placeName = (place: Place) => typeof place === 'number' ? (places[place - 1] ?? 'number ' + place) : place

// Verify the link between the command and its position using the caller's
// words. Model arguments can propose a shell command but cannot supply proof.
function namedPlace(command: string, words: string): Place | undefined {
  const parts = clauses(words).map(text => ({ positions: positions(text), words: tokens(text) }))
  const used = [...tokens(command)]
  const counts = parts.map(part => used.filter(word => part.words.has(word)).length)
  const high = Math.max(0, ...counts)
  const matched = high ? parts.filter((_, i) => counts[i] === high) : parts
  const names = new Set(matched.flatMap(part => part.positions))
  if (names.size === 1 && (high ? matched.every(part => part.positions.length) : parts.length === 1)) return [...names][0]
  if (parts.some(part => part.positions.length))
    throw new WindowPlanError('The command could not be tied to a single position in the final words.')
}

export interface PositionedWindow { number: number; frame: Frame }

// A row or column may have several windows. A side alone never authorizes
// one of them until its actual on-screen bounds leave a unique match.
function at(position: Place, windows: PositionedWindow[]): number | undefined {
  if (typeof position === 'number') return windows.find(w => w.number === position)?.number
  if (position === 'last') return Math.max(...windows.map(w => w.number))
  const center = (w: PositionedWindow, axis: number) => w.frame[axis]! + w.frame[axis + 2]! / 2
  const edge = (items: PositionedWindow[], axis: number, maximum: boolean) => {
    const coordinate = (maximum ? Math.max : Math.min)(...items.map(w => center(w, axis)))
    return items.filter(w => Math.abs(center(w, axis) - coordinate) <= 5)
  }
  const [vertical, horizontal] = position.includes(' ') ? position.split(' ') : [undefined, position]
  const row = vertical ? edge(windows, 1, vertical === 'bottom') : windows
  const side = edge(row, 0, horizontal === 'right')
  if (windows.length > 1 && side.length === 1) return side[0]!.number
}

export function verifyPosition(command: string, words: string, windows: PositionedWindow[], number: number) {
  const position = namedPlace(command, words)
  if (position === undefined) {
    if (windows.length > 1 && !namesAllWindows(words))
      throw new WindowPlanError('A command like this must name its destination in a set of windows.')
    return undefined
  }
  const name = placeName(position)
  if (at(position, windows) !== number) throw new WindowPlanError(
    'The final words place ' + JSON.stringify(command) + ' in the ' + name + ' window. No command was sent in the proposed window.',
    'Should I use the ' + name + ' window for ' + command + '?')
  return name
}

// Treat alternative flags on the same invocation as a repeat across a set
// when the caller supplied no separate command for each destination.
export function commandKey(command: string) {
  return JSON.stringify(shellTokens(command).filter(t => !('word' in t && t.word.startsWith('-'))))
}

export function sharedCommand(words: string) {
  return namesAllWindows(words) || /\b(?:the )?same command\b/i.test(words)
}

export function namesAllWindows(words: string) {
  return /\b(?:each|every|all|both)\s+(?:(?:of\s+)?the\s+)?(?:terminals?|windows?|panes?|ones?|folders?|of them|[2-9]|two|three|four|five|six|seven|eight|nine|ten)\b/i.test(words) ||
    /\bthem (?:all|both)\b/i.test(words) ||
    /\b(?:each|all|both)(?:,? please)?[.!?]*$/i.test(words.trim())
}
