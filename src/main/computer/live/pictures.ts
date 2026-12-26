import type { ComputerAction, ComputerResult } from '@shared/computer'
import { heldText, type Cut, type Held } from '../held'
import { placeWord, regions, type Placement } from '../overlay/handles'
import { LiveHalt } from './halt'
import type { LiveState } from './session'

// Grab, hold, place: one line of the grammar for both lanes. Parsed from model output only, never from a transcript.
export type PictureStep =
  | { do: 'grab'; what: Cut; words: string; app?: string }
  | { do: 'paste'; names: string[]; field?: string }
  | { do: 'pin'; names: string[]; app?: string; to: Placement }
  | { do: 'copy' | 'save'; names: string[]; folder?: string }
  | { do: 'open'; app: string }
  | { do: 'text'; text: string }

export const pictureCommand = /^(?:grab|paste|pin|copy|save) /
const refs = '((?:@[\\w-]{1,32} ?){1,8})'
const names = (raw: string) => [...raw.matchAll(/@([\w-]+)/g)].map(m => m[1]!)
const appName = /^[^|@%]{1,80}$/

function step(raw: string): PictureStep | undefined {
  // "grab window in Notes as notes" is the same line in another order.
  const part = raw.trim().replace(/^(grab (?:window|[a-z]+-[a-z]+)) in ([^|]{1,80}?) as (.{1,60})$/i, '$1 as $3 in $2')
  const grab = /^grab ((?:exact )?e\d{1,10}|window|screen|display \d|box(?: \d{1,3}){4}|[a-z]+(?:-[a-z]+)?)(?: as (.{1,60}?))?(?: in ([^|]{1,80}))?$/i.exec(part)
  if (grab) {
    const what = grab[1]!.toLowerCase(), app = grab[3]?.trim()
    const element = /^(exact )?(e\d+)$/.exec(what)
    const base = { do: 'grab' as const, words: grab[2]?.trim() || (element ? 'picture' : what), ...(app && { app }) }
    if (element) return { ...base, what: { kind: 'part', id: element[2]!, ...(element[1] && { exact: true }) } }
    if (what.startsWith('box ')) {
      const box = what.slice(4).split(' ').map(Number) as [number, number, number, number]
      return box[2] && box[3] && box[0] + box[2] <= 100 && box[1] + box[3] <= 100 ? { ...base, words: grab[2]?.trim() || 'part', what: { kind: 'part', box } } : undefined
    }
    if (what === 'window') return { ...base, what: { kind: 'window' } }
    if (what === 'screen') return { ...base, what: { kind: 'screen' } }
    if (what.startsWith('display ')) return { ...base, what: { kind: 'screen', display: Number(what.slice(8)) - 1 } }
    return regions.includes(what) ? { ...base, what: { kind: 'part', region: what } } : undefined
  }
  const paste = new RegExp('^paste ' + refs + '(?:into (e\\d{1,10}))?$', 'i').exec(part)
  if (paste) return { do: 'paste', names: names(paste[1]!), ...(paste[2] && { field: paste[2] }) }
  const copy = /^copy (@[\w-]{1,32})$/i.exec(part)
  if (copy) return { do: 'copy', names: names(copy[1]!) }
  const save = new RegExp('^save ' + refs + '(desktop|downloads|documents|pictures)$', 'i').exec(part)
  if (save) return { do: 'save', names: names(save[1]!), folder: save[2]!.toLowerCase() }
  const pin = /^pin (@[\w-]{1,32})((?: .+)?)$/i.exec(part)
  if (pin) {
    const words = pin[2]!.trim().split(/\s+/).filter(Boolean), to: Placement = {}
    // Options stand last, an app's name can hold any word.
    for (let w = words.at(-1)?.toLowerCase(); w; w = words.at(-1)?.toLowerCase()) {
      if (placeWord(w) && !to.region) to.region = placeWord(w)
      else if ((w === 'big' || w === 'small') && !to.size) to.size = w
      else if (/^\d{1,3}%$/.test(w) && to.opacity === undefined && parseInt(w) >= 10 && parseInt(w) <= 100) to.opacity = parseInt(w) / 100
      else break
      words.pop()
    }
    const app = words.join(' ').replace(/^over /i, '')
    if (words.length && (words[0]!.toLowerCase() !== 'over' || !appName.test(app))) return
    return { do: 'pin', names: names(pin[1]!), to, ...(app && { app }) }
  }
  const open = /^open (.+)$/i.exec(part)
  return open && appName.test(open[1]!) ? { do: 'open', app: open[1]!.trim() } : undefined
}

/** Null when any part is wrong, so half of a line never runs. */
export function parsePicture(line: string): PictureStep[] | null {
  if (!pictureCommand.test(line) || line.length > 4096) return null
  // The user's words stand last and may hold anything, a bar too.
  const said = /^(.*?) \| text (.+)$/s.exec(line)
  const steps = (said ? said[1]! : line).split(' | ').map(step)
  if (steps.length > 6 || steps.some(s => !s)) return null
  const all = steps as PictureStep[]
  if (said) {
    // Words go where the picture went, never into whatever app was opened last.
    if (all.at(-1)!.do !== 'paste') return null
    all.push({ do: 'text', text: said[2]!.replace(/\\([nrt\\])/g, (_, c: string) => c === 'n' ? '\n' : c === 'r' ? '\r' : c === 't' ? '\t' : '\\') })
  }
  // Opening another app ends the line: what is in it has to be read first.
  return all.some((s, i) => s.do === 'open' && i < all.length - 1) ? null : all
}

const thing = /\b(?:screen ?shots?|screen ?caps?|snapshots?|(?:picture|photo|image|shot|grab|capture|pic) of|snip|capture|grab|cut(?:ting)? out|see-through|transparent|pin|pinned|paste)\b/i
const puts = /\b(?:put|stick|drop|lay|place|paste|get|take|copy|add|attach|throw|stuff)\b.*\b(?:into|onto|on top of|over|in|on|to)\b.*\b(?:e-?mails?|mail|messages?|chat|draft|note|notes|document|doc|page|presentation|slides?|window|app|website|reply|letter)\b/i
const kept = /\bas an? (?:picture|image|photo|png)\b|\bkeep\b.*\bon top\b|\b(?:copy|clip|snap|save) (?:me )?(?:that|this|the) (?:\w+ )?(?:graph|chart|map|photo|picture|image|logo|diagram|table|card|cover|headline)\b/i
const over = /\b(?:put|lay|stick|drop|place|float|set|stack|keep|have|show)\b.*\b(?:over|on top of)\b/i
const corner = /\b(?:copy|save|take)\b.*\b(?:top|bottom|upper|lower)[ -](?:left|right)\b/i
const into = /,\s*(?:in)?to (?:a|an|the|my|that|this)\b/i
/** Does it cost a request a few more lines? Only a hint for which words come along, never a decision. */
export const pictureRequest = (words: string) => thing.test(words) || puts.test(words) || into.test(words) || corner.test(words) || over.test(words) || kept.test(words)
/** Clearly one while the user still speaks: look at the window now and start nothing, so no app covers what the user wants
* cut out. */
export const pictureAhead = (words: string) => /^(?:(?:please|can you|could you|and|then|now|just|uh+|um+),? )*(?:screen ?shot\b|screen ?cap\b|cut out\b|(?:take|get) (?:me )?(?:a )?(?:picture|photo|image|screen ?shot|snapshot|capture) of\b|(?:pin|grab|capture) (?:the|that|this|my|it)\b)/i.test(words.trim())

const goes = /\b(?:put|paste|pin|copy|save|send|mail|drop|lay|stick|place|add|attach|share|float|overlay|into|onto|over|on top|to (?:my|the|an?|his|her|their|our))\b/i
const toName = /\bto [A-Z]\w/
/** Cut out on this request and not put anywhere yet, though the words say where it goes. */
export function pictureLoose(words: string, steps: string[]) {
  const did = steps.flatMap(line => parsePicture(line) ?? []).map(s => s.do)
  const grab = did.lastIndexOf('grab')
  return grab >= 0 && (goes.test(words) || toName.test(words)) && !did.slice(grab).some(d => d === 'paste' || d === 'pin' || d === 'copy' || d === 'save')
}
const several = /\b(?:both|two|three|four|each|every|all|also|another|as well|pictures|images|shots|screen ?shots|windows|screens|displays)\b/i
/** The user asked for one and it is where it belongs: no second cut, and not the same one into the same place. */
export function pictureAgain(words: string, steps: string[], next: PictureStep[]) {
  const lines = steps.map(line => parsePicture(line) ?? [])
  if (next.some(s => s.do === 'grab')) return !several.test(words) && lines.some(l => l.some(s => ['paste', 'pin', 'copy', 'save'].includes(s.do)))
  const last = lines.findLastIndex(l => l.some(s => s.do === 'paste')), first = next[0]
  if (last < 0 || first?.do !== 'paste' || lines[last]!.at(-1)!.do === 'open' || steps.slice(last + 1).some(line => /^(?:open|c|k|selectTab) /.test(line))) return false
  const there = lines[last]!.flatMap(s => s.do === 'paste' ? s.names : [])
  return first.names.every(name => name === 'it' || there.includes(name) || there.includes('it'))
}
export const looseGuide = 'The picture is cut out and held, and it is NOT where words want it yet. Only that is left: copy @it, save @it desktop, pin @it over an app, ' +
  'or open the app it goes into, find the right message or document there, and paste @it into its text field. Paste first, their own text after it with | text. Never look the thing up, never grab it again.'
export const pictureFirst = 'Use picture with target starting with grab. Use an ID for a part, or grab window for the whole window. Capture before switching apps. For a private window, say why no picture was taken.'

export const pictureGuide = (held: Held[], layout?: boolean) =>
  (held.length ? 'Pictures you hold from this conversation, newest first: ' + heldText(held) + '. "It", "that screenshot", "the last two" mean these: never grab the same thing again. ' : '') +
  (layout ? 'First grab the part from the source window. Only then open the app receiving it. For an unlabeled block use its ID, or a text ID inside it. A caption just above a block identifies the next image, table or group: use that block’s ID, not the caption’s. For only a headline or a line, use grab exact e12. If no part fits, read the source again. Use window only if asked for the entire window. '
    : 'Use the ID for a named part of the window, including an image or a detail on a card. Use window for the entire window. ') +
  'Join steps with " | ". ' +
  'grab e12 as chart | grab window as notes in Notes | grab screen | grab display 2 | grab top-right as logo | grab box 50 0 50 100 as right half (left, top, width, height in percent of the window, only if no ID fits). ' +
  (layout === undefined ? 'Then, with @name or @it for the one just grabbed: ' : 'Use @it for the one just grabbed: ') +
  'paste @it into e45 (the body of the message or document, its app must be in front) | pin @it over Keynote bottom-left small 50% (on top of an app: ' + regions.join(', ') + ', big or small, 50% is half see-through) | copy @it | save @it desktop (or downloads, documents, pictures). ' +
  'Other app: end with open Mail, e.g. grab e12 as weather | open Mail. Then find or start the right message, and paste into its body: paste @weather into e45 | text their words. ' +
  'Change a pin that is up with overlay, not a new picture: place @name top-right, place @name small, place @name 30%, clear @name. ' +
  'It stays a draft: sending is a separate step they ask for. Two people or messages that fit: ask which one first. Nothing is grabbed for a quote, a story or a request they took back.'

export interface PictureHost {
  picture(step: Exclude<PictureStep, { do: 'open' | 'text' }>, state: LiveState): Promise<ComputerResult & { name?: string }>
  held(): Held[]
  refresh(app: string): Promise<LiveState>
  placementIssue(step: PictureStep, state: LiveState): string | undefined
  open(app: string): Promise<unknown>
  act(action: ComputerAction): Promise<unknown>
}

/** Runs the parts in order and stops at the first one that did not work. */
export async function runPicture(steps: PictureStep[], state: LiveState, host: PictureHost): Promise<string> {
  let last: string | undefined
  const did: string[] = []
  const named = (all: string[]) => all.map(n => {
    const name = n === 'it' ? last ?? host.held().at(-1)?.name : n
    if (!name || !host.held().some(h => h.name === name)) throw new LiveHalt([...did, 'No picture is held as @' + n + '. Grab it first.'].join(' '))
    return name
  })
  const check = (s: PictureStep, view: LiveState) => {
    const issue = host.placementIssue(s, view)
    if (issue) throw new LiveHalt([...did, issue].join(' '))
  }
  const run = async (s: Parameters<PictureHost['picture']>[0], view = state) => {
    const r = await host.picture(s, view)
    if (r.isError) throw new LiveHalt([...did, r.text].join(' '))
    return r
  }
  for (const s of steps) {
    if (s.do === 'open') {
      check(s, state)
      await host.open(s.app)
      did.push(s.app + ' is open. Nothing is in it yet.')
    } else if (s.do === 'text') {
      await host.act({ do: 'type', text: s.text })
      did.push('The words are typed.')
    } else if (s.do === 'grab') {
      last = (await run(s)).name
      did.push('Held as @' + last + '.')
    } else {
      const all = named(s.names)
      check(s, state)
      if (s.do === 'paste' && s.field) await host.act({ do: 'click', id: s.field })
      for (const name of all) {
        const view = s.do === 'paste' && state.app ? await host.refresh(state.app) : state
        if (view.pid !== state.pid) throw new LiveHalt([...did, 'The destination window changed before pasting.'].join(' '))
        check(s, view)
        did.push((await run({ ...s, names: [name] }, view)).text)
      }
    }
  }
  return did.join(' ')
}
