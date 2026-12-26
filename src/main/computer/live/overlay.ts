import type { LiveState } from './session'
import { plain, type Item, type Target } from '../overlay/items'
import { placeWord, regions, upText, type Handle, type Placement } from '../overlay/handles'
import { asksForInput, cannotAnswer } from './ending'

// Typed jobs only. Keep gestures on an actual drawing canvas and dictated content out of the
// overlay path. The caller can also point back to the current window.
export function screenRequest(goal: string) {
  const request = goal.split(/\b(?:type|dictate|search for|look up)\b/i, 1)[0]!
  if (/\b(?:canvas|drawing (?:app|site|tool|software)|sketchpad|paintbrush|not|never|don['’]t)\b/i.test(request)) return false
  if (/\b(?:graph|chart|table|list|steps?|picture)\b/i.test(request) && !/\b(?:circle|highlight)\b/i.test(request)) return false
  const command = request.replace(/["“][^"”]*["”]/g, '')
  const gesture = /^(?:circle |highlight |point (?:to|at) |draw (?:an? )?(?:arrow|circle|box) (?:to|at|around|from|over) |label (?:the|this|that|these|it)\b)/i
  const lead = /^(?:(?:please|like|yeah|and|or|then|just|maybe|actually|now|also|uh+|um+|can you|could you|would you)\s+)+/i
  return screenNote(command) || command.split(/[,!?;.]|\b(?:and|then|or)\b/i)
    .some(part => gesture.test(part.trim().replace(lead, '')))
}

export function screenNote(goal: string) {
  return /\b(?:write|put|display|show|draw|place|overlay)\b.*\b(?:on|over|onto) (?:my |the |this )?(?:screen|window|app|display)\b/i.test(goal)
}

export const overlayGuide = `
For requested screen annotations, navigate to the correct app, location and day first. Then finish with ONE overlay line, no done. These draw on top without editing the app:
highlight e12 optional label | circle e15 optional label
arrow e2 e3 (from to), label e4 plain text (near e4), note plain text (write on screen), clear
Use | to combine up to eight marks on one line. Only use IDs in this view. For important metrics choose 2 to 4 distinct values and label each, e.g. highlight e12 Temperature | highlight e13 High / low | highlight e14 Precipitation | highlight e15 Wind. Never substitute today's values for tomorrow. No markup, links or private details. Never type a screen note into an app or use canvas tools for overlays.`


// found: the ID of what a search brought into view. A normal, shorter read may not list it.
export type Annotation = { items: Item[]; title: string; name?: string; replace?: boolean; drop?: string[]; place?: Placement; found?: string }

export const overlayRetry = 'Invalid mark. Retry overlay with the listed syntax and current IDs.'
export const hereRetry = 'That opens a page, and it belongs on their own screen. Use show for words or a sum you can work out, clarify if they left out which one, handoff for a picture.'
export const answerRetry = 'Never ask what they mean: it is your last answer in this conversation. Put that on their screen now with show, its working or its facts as short lines. handoff only if it takes a real picture.'
export const showRetry = 'Not on screen yet. Retry show with 1 to 12 short plain lines, no links or markup.'
export const missingCardRetry = 'Nothing was shown. Use show only with the requested content and its actual source. If an essential input is missing, use clarify to ask one short question aloud.'

// This grammar is for tool output only. No transcript is parsed here.
export const markCommand = /^(?:@[\w-]{1,32} |clear\b|place @|(?:highlight|circle|label|note|arrow|box|underline|spotlight|badges|list|steps|table|banner|timer)\s)/

export function screenOnly({ items }: Annotation) {
  return items.every(i => 'region' in i.target)
}

/** What a card says, for the chat: it outlives the card and later turns can point back to it. */
export function shownText(items: Item[]) {
  return items.flatMap(i => {
    if (i.type === 'caption') return [i.text]
    if (i.type !== 'card') return []
    const rows = 'lines' in i.body ? i.body.lines : i.body.kind === 'table' ? [i.body.columns, ...i.body.rows].map(row => row.join(', ')) : []
    const numbered = i.body.kind === 'steps'
    return ['**' + i.title + '**\n\n' + rows.map((row, n) => (numbered ? n + 1 + '. ' : '- ') + row).join('\n')]
  }).join('\n\n')
}

export function markText(items: Item[]) {
  return items.flatMap(i => i.type === 'caption' ? [i.text] :
    i.type !== 'card' ? [] : 'lines' in i.body ? [i.title, ...i.body.lines] :
    i.body.kind === 'table' ? [i.title, ...[i.body.columns, ...i.body.rows].map(row => row.join(', '))] : [i.title])
}

export const showStyles = ['note', 'list', 'steps', 'table', 'banner'] as const
export const cardSources = ['said', 'chat', 'window', 'lookup', 'idea'] as const
export const cardContentGuide = 'Set source to said for facts the caller supplied, chat for facts from an earlier answer, window for facts visible now, lookup for facts already retrieved, or idea for newly generated content. “My list”, “my plan”, “who owes me” and similar requests ask for existing personal facts. The name of the thing, an unrelated window or a guess is not a source. If the obvious place has the answer, read it first. Otherwise, when essential facts for a personal item, total or comparison are missing, ask one short question before making a card. Never show a placeholder, a guessed zero or a note about missing data as the answer. Create ideas, examples, blank cards and templates when asked. Summarize naturally and format times, dates and numbers for reading.'

const how = /\bhow (?:(?:do|does|did|can|could|should|would) (?:i|you|we|they|one|people|somebody|someone)|to)\b(?: \w+(?: (?:up|down))?)?|\bsteps (?:to|for)\b|\b(?:recipe|instructions) (?:for|to)\b/gi
const seeing = /\b(?:see|show\w*|screen|display|view|look|visual\w*|draw\w*|sketch\w*|writ(?:e|ten|ing)|put|pop|stick|throw|place|pin|overlay|card|note|banner|up)\b/i

/** The action verb inside a how-to does not request a card. */
export function plainHowTo(words: string) {
  const rest = words.replace(how, ' ')
  return rest !== words && !seeing.test(rest)
}

type CardWords = { style?: unknown; title?: unknown; lines?: unknown; source?: unknown }
type CardSource = typeof cardSources[number]
export type CardEvidence = Partial<Record<Exclude<CardSource, 'idea'>, boolean>>

/** Existing personal information needs an available source. */
export function missingPersonalCardSource({ source }: CardWords, words: string, evidence: CardEvidence) {
  const request = words.replace(/["“][^"”]*["”]/g, '')
    .replace(/\b(?:on|over|onto|across|to) (?:my|our) (?:screen|display|desktop|window|monitor)\b/gi, '')
  const personal = /\b(?:my|our)\s+\w|\b(?:what|when|where) (?:i|we) (?:have|need|owe|spent|paid|said|wrote|planned|booked|am due|are due)\b|\bwho (?:owes? (?:me|us)|(?:i|we) owe)\b/i
  const creative = [
    /\b(?:suggest|brainstorm|come up with|what should (?:i|we)|how (?:to|(?:do|can|should) (?:i|we)))\b/i,
    /\b(?:make|create|draft|invent|write) (?:me |us )?(?:a |an |some |new )(?!card\b|table\b|summary\b|copy\b)/i,
    /\b(?:give|show|put|list|want|need) (?:me |us )?(?:(?:a few|some|new|one|two|three|four|five|\d+) )?(?:ideas|suggestions)\b/i,
    /\b(?:sample|example|blank|starter) (?:list|plan|agenda|schedule|card|checklist|template)\b/i
  ]
  if (!personal.test(request) || creative.some(pattern => pattern.test(request))) return false
  if (source === 'said') return !evidence.said && !/(?:["“][^"”]+["”]|:\s*\S|\b(?:is|are|includes?|contains?|list of)\s+\S+)/i.test(words)
  if (source === 'chat' || source === 'window' || source === 'lookup') return !evidence[source]
  return true
}

const placeholder = /^(?:[\s\-–—.…?]*|n\/?a|tb[acd]|\[[^\]]*\])$/i
const comparison = /\b(?:compare|comparison|side[ -]by[ -]side|versus)\b/i
const absentStatus = /^(?:(?:still|currently|not yet)\s+)?(?:missing|unknown|unavailable|undetermined|unspecified|pending|not (?:yet )?(?:known|available|visible|provided|given|specified|set)(?: yet)?)[.!?]*$/i
const absentInput = /\b(?:nobody\s+|no (?:[\w-]+\s+){1,8})(?:(?:has|have|was|were|been)\s+)*(?:yet|provided|given|supplied|entered|specified|shared)\b|\b(?:not|never) (?:yet )?(?:provided|given|supplied|entered|specified|shared)\b/i
const absentStatement = /\b(?:is|are|remain|still) (?:currently )?(?:missing|unknown|unavailable|undetermined|unspecified|pending)\b|^(?:awaiting|waiting for|needs?|(?:there is )?not enough|nothing to|unable to)\b|\b(?:cannot|can['’]t|could not|couldn['’]t) (?:be )?(?:shown|made|determined|calculated|completed|compare|calculate|show|determine)\b/i

function missingValue(text: string) {
  return placeholder.test(text) || absentStatus.test(text) || absentInput.test(text) || absentStatement.test(text) || cannotAnswer(text)
}

/** An explicit missing value can leave one side of a comparison blank. */
function missingComparisonSide(rows: string[][]) {
  const [header, ...body] = rows
  if (!header) return true
  const listed = body.filter(row => row.slice(1).some(value => !missingValue(value))).length
  const across = header.slice(1).filter((_, index) => body.some(row => !missingValue(row[index + 1] ?? ''))).length
  const first = header[0] ?? ''
  if (header.length === 2 || /\b(?:option|item|fare|product|candidate|choice)\b/i.test(first)) return listed < 2
  if (/\b(?:feature|attribute|aspect|criterion|criteria|metric|detail|category)\b/i.test(first)) return across < 2
  return listed < 2 && across < 2
}

/** Reject placeholder-only cards and Helm's own requests for missing input. */
export function missingCardContent(data: CardWords, request: string) {
  const raw = typeof data.lines === 'string' ? data.lines.split('\n') : data.lines
  if (!Array.isArray(raw) || !raw.every(line => typeof line === 'string')) return false
  const lines = raw.map(line => line.trim()).filter(line => line && !/^[\s|:-]+$/.test(line))
  const title = typeof data.title === 'string' ? data.title.trim() : ''
  const named = (value: string) => !!value && request.toLowerCase().includes(value.toLowerCase())
  if ([title, ...lines].some(line => !named(line) && asksForInput(line))) return true
  if (/\b(?:empty|blank|template|example|sample)\b/i.test(request)) return false
  if (!lines.length) {
    const literal = [...request.matchAll(/"([^"]+)"|“([^”]+)”/g)]
      .some(match => (match[1] ?? match[2])?.trim().toLowerCase() === title.toLowerCase())
    return !literal && (!title || missingValue(title) || named(title) && !/\b(?:write|saying|says|the words)\b/i.test(request))
  }
  if (lines.every(line => !named(line) && missingValue(line))) return true
  const rows = lines.map(line => line.replace(/^\||\|$/g, '').split('|').map(cell => cell.trim()))
  const table = data.style === 'table' && rows.length > 1 && rows[0]!.length > 1
  const cells = table ? rows.slice(1).flatMap(row => row.slice(1)) : rows.flat()
  const values = cells.map(cell => /:\s*([^:]*)$/.exec(cell)?.[1] ?? cell)
  const names = table ? rows.slice(1).map(row => row[0]!) : cells.map(cell => cell.split(':', 1)[0]!.trim())
  if (values.every(value => placeholder.test(value)) && !names.every(named)) return true
  if (values.some(value => !placeholder.test(value)) && values.every(value => !named(value) && missingValue(value))) return true
  if (comparison.test(request) && values.some(missingValue) &&
      (table ? missingComparisonSide(rows) : values.filter(value => !missingValue(value)).length < 2)) return true
  const labels = rows.flat().flatMap(cell => cell.split(/,\s*/)).filter(cell => !placeholder.test(cell))
  return labels.length > 1 && labels.every((label, index) => !named(label) &&
    new RegExp(`^(?:option|item|choice) (?:${index + 1}|${String.fromCharCode(97 + index)})$`, 'i').test(label))
}

// Words the caller wants to see, as one line of the grammar below. The model
// gives the words and never the syntax, so a semicolon or a bar inside them
// can't turn into another line or another mark.
export function showLine(data: CardWords): string | undefined {
  const raw = typeof data.lines === 'string' ? data.lines.split('\n') : data.lines
  if (!Array.isArray(raw) || !raw.every(l => typeof l === 'string')) return
  const clean = (text: string) => text.replace(/\*\*|`/g, '').replace(/-+>/g, '→').replace(/</g, ' less than ')
    .replace(/>/g, ' more than ').replace(/[{}]/g, '').replace(/\s+/g, ' ').trim()
  const title = typeof data.title === 'string' ? clean(data.title).replace(/[[\]|]/g, '').slice(0, 64).trim() : ''
  const rows = raw.map(line => clean(line).replaceAll(';', ',')).filter(Boolean)
  const cells = (row: string) => row.split('|').map(c => c.trim())
  const style = showStyles.find(s => s === data.style) ?? 'note'
  const head = title && '[' + title + '] '
  // The same subject again replaces its card instead of stacking a second one.
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24)
  const card = slug && '@show-' + slug + ' '
  if (style === 'table') {
    const table = rows.filter(row => !/^[\s|:-]+$/.test(row)).map(cells)
    // Bars around every row are its frame. One before the header alone is an empty corner.
    if (table.every(row => !row[0])) table.forEach(row => row.shift())
    if (table.every(row => !row.at(-1))) table.forEach(row => row.pop())
    const width = table[0]?.length ?? 0
    if (table.length > 1 && table.length < 10 && width > 1 && width < 7 && table.every(row => row.length === width && row.every(c => c.length <= 48)))
      return card + 'table ' + head + table.map(row => row.map(c => c || '–').join(' ¦ ')).join('; ')
  }
  const lines = rows.map(row => cells(row).filter(Boolean).join(', ')).filter(Boolean)
  if (!lines.length && title) return 'note ' + title
  // One sentence needs no card. Several lines don't fit a note.
  if (style === 'banner' && lines.length === 1) return 'banner ' + lines[0]
  if (style === 'note' && lines.length === 1) return 'note ' + (title ? title + ': ' : '') + lines[0]
  return lines.length ? card + (style === 'steps' ? 'steps ' : 'list ') + head + lines.join('; ') : undefined
}

function target(raw: string, point = false): Target {
  if (/^e\d{1,10}$/.test(raw)) return { id: raw }
  const parts = raw.split(',')
  if (!parts.every(n => /^\d{1,4}$/.test(n))) throw Error()
  const [x = 0, y = 0, w = 0, h = 0] = parts.map(Number)
  if (x + w > 1000 || y + h > 1000 || !(point && parts.length === 2 || parts.length === 4 && w && h)) throw Error()
  return { percent: parts.map(n => Number(n) / 10) }
}

/** The box around what `find` brought into view. A line of an editor is found by its words: its id is the whole editor. */
export function foundMark({ found }: { found?: { id: string; kind: string; label: string } }) {
  const mark = found && parseOverlay('box ' + found.id)
  const [box] = mark?.items ?? []
  if (found?.kind === 'line' && box && 'target' in box) box.target = { text: found.label.trim() }
  return mark && { ...mark, found: found!.id }
}

/** Goes along only while something is up. One thing can be changed without touching the rest. */
export const upGuide = (up: Handle[]) => (up.length === 1 ? 'One mark is' : up.length + ' marks are') +
  ' on their screen, put there by you: ' + upText(up) + '. ' +
  'To take some away: clear @name, several as clear @name @name. To move or resize one: place @name REGION, place @name big, place @name REGION big, ' +
  'with REGION ' + regions.join(', ') + ' and size big or small. Never put up a second one to change the first, and never clear one they keep. ' +
  'Plain clear takes everything: only when they want all of it gone.'

// Where a drawing can go besides their own screen: a program or site by name, a web address, "in that", "on the page".
const otherPlace = new RegExp([
  /\b(?:open|launch|go to|search|google|look(?:ing)? (?:it )?up|safari|chrome|firefox|web ?site|web ?page|photoshop|figma|krita|freeform|sketchpad|(?:ms |js ?)?paint(?:brush)?|illustrator|procreate|excalidraw)\b/,
  /\b[\w-]+\.(?:com|net|org|io|app|dev)\b/,
  /\b(?:in|on|into|onto|at|using|with) (?:that|this|it|there|here)\b(?! (?:screen|one)\b)|\b(?:there|here)\W*$/,
  /\b(?:in|on|into|onto|using|at|to) (?:(?:the|my|an?|this|that|our|your|some|any)\s+)?(?:[\w-]+\s+){0,2}(?:tab|app|page|window|canvas|site|program|software|tool|file|document|notes?|project|folder|code|chat|browser|whiteboard)\b/,
  // Work on something they are building is never a picture for the screen.
  /\b(?:ascii|svg|png|mermaid|html|css|react|component|function|class|button|logo|icon|favicon|canvas|(?:login|home|settings|start|splash) screen)\b/
].map(r => r.source).join('|'), 'i')
const namesPlace = (text: string) => otherPlace.test(text) || /\b(?:in|into|with|using) (?!I\b)[A-Z][\w.]+/.test(text)
const fluent = (words: string) => words.replace(/,?\s*\b(?:uh+|um+|er+|you know)\b,?/gi, '').replace(/\s+/g, ' ').trim()

/** Nothing but their own screen was named, or nothing at all: the drawing goes up there. No page or app is opened for it. */
export function drawsHere(words: string) {
  const text = fluent(words)
  if (namesPlace(text)) return false
  return /\b(?:draw|sketch|write|jot|doodle|calculat\w+)\b.*\b(?:on|onto|over|across) (?:my |the |this )?screen\b/i.test(text) ||
    /^\W*(?:(?:please|now|and|then|so|okay|ok|hey|just|can you|could you|would you|will you|i want you to)\b[, ]*)*(?:draw|sketch|doodle)\s+(?:me\s+)?(?:an?|the|some|two|three|four|five|my|his|her|your)\s+(?!(?:line|circle|box|arrow|frame)\b)\w/i.test(text) ||
    /\bdraw (?:it|that|this) yourself\b/i.test(text)
}

const back = '(?:it|that|this|them|those|these)\\b'
/** "Could you draw it for me on screen": the thing itself is named nowhere in the words, only in what was said before. */
export function pointsBack(words: string) {
  const text = fluent(words)
  return !namesPlace(text) && (new RegExp('\\b(?:draw|sketch|doodle) (?:me |us )?' + back, 'i').test(text) ||
    new RegExp('\\b(?:show|put|write|display|jot|place|throw|get)\\b(?: [\\w\u2019\']+){0,3}? ' + back + '.*\\b(?:my|the|this|on) screen\\b', 'i').test(text))
}

// Validate the whole proposal before clearing or painting anything.
export function parseOverlay(line: string): Annotation | null {
  const clear = /^clear((?: @[\w-]{1,32}){0,8})$/.exec(line)
  if (clear) return { items: [], drop: [...clear[1]!.matchAll(/@([\w-]+)/g)].map(m => m[1]!), title: 'Cleared the overlay.' }
  if (/^place @/i.test(line)) {
    const parts = line.split('|').map(command => /^place @([\w-]{1,32})((?: (?:[a-z-]+|\d{1,3}%)){1,3})$/i.exec(command.trim()))
    const name = parts[0]?.[1]
    if (!name || parts.length > 3 || parts.some(part => part?.[1] !== name)) return null
    const words = parts.flatMap(part => part![2]!.trim().toLowerCase().split(' '))
    const region = words.map(placeWord).find(Boolean), size = words.find(w => w === 'big' || w === 'small') as Placement['size']
    const solid = words.find(w => w.endsWith('%')), opacity = solid ? parseInt(solid) / 100 : undefined
    if (words.length !== Number(!!region) + Number(!!size) + Number(!!solid) || opacity !== undefined && (opacity < .1 || opacity > 1)) return null
    return { items: [], name, place: { region, size, ...opacity !== undefined && { opacity } }, title: 'Changed the overlay.' }
  }
  const replace = /^clear\s*\|\s*/.exec(line)
  if (replace) line = line.slice(replace[0].length)
  const named = /^@([\w-]{1,32})\s+/.exec(line)
  if (named) line = line.slice(named[0].length)
  const commands = line.split('|')
  if (commands.length > 8) return null
  const items: Item[] = []
  const corner = { region: 'top-right' }
  try {
    for (const [i, command] of commands.entries()) {
      const match = /^(\w+)\s+(\S+)(?:\s+(.+))?$/.exec(command.trim())
      if (!match) return null
      const [, op, first, rest] = match
      const key = String(i)
      const text = command.trim().slice(op!.length).trim()
      if (op === 'note' || op === 'banner') {
        plain(text, op === 'note' ? 1024 : 160)
        items.push({ type: 'caption', key, text, target: corner, style: op })
      } else if (op === 'list' || op === 'steps' || op === 'table') {
        const [, named, content] = /^(?:\[([^\]]+)\]\s*)?(.+)$/.exec(text)!
        const lines = content!.split(';').map(s => s.trim())
        const title = named ?? (op === 'list' ? 'List' : op === 'steps' ? 'Steps' : 'Overview')
        plain(title, 64)
        if (op === 'table') {
          const [columns, ...rows] = lines.map(line => line.split('¦').map(s => s.trim()))
          if (!rows.length || rows.length > 8 || columns!.length > 6 || rows.some(row => row.length !== columns!.length)) return null
          for (const cell of [...columns!, ...rows.flat()]) plain(cell, 48)
          items.push({ type: 'card', key, target: corner, title, body: { kind: op, columns: columns!, rows } })
          continue
        }
        if (lines.length > 12) return null
        lines.forEach(s => plain(s, 240))
        items.push({ type: 'card', key, target: corner, title, body: { kind: op, lines } })
      } else if (op === 'timer') {
        if (!/^\d{1,5}$/.test(text) || Number(text) < 1 || Number(text) > 86400) return null
        items.push({ type: 'caption', key, text, target: corner, style: 'timer', until: Date.now() + Number(text) * 1000 })
      } else if (op === 'badges') {
        const ids = text.split(/\s+/)
        if (ids.length > 8 || new Set(ids).size !== ids.length) return null
        ids.forEach((id, n) => items.push({ type: 'caption', key: key + '-' + n,
          text: String(n + 1), target: target(id), style: 'badge' }))
      } else if (op === 'arrow') {
        if (!rest || first === rest) return null
        items.push({ type: 'anchor', key: 'a' + key, target: target(first!, true) },
          { type: 'arrow', key, from: 'a' + key, target: target(rest, true) })
      } else {
        const near = target(first!)
        if (op === 'highlight' || op === 'circle' || op === 'box' || op === 'underline' || op === 'spotlight')
          items.push({ type: 'mark', shape: op, key, target: near })
        else if (op !== 'label') return null
        if (op === 'label' || rest) {
          plain(rest, 96)
          items.push({ type: 'caption', key: 'l' + key, text: rest, target: near, style: 'label' })
        }
      }
      if (items.length > 16) return null
    }
    const title = commands.length > 1 ? 'Marked the items on screen.'
      : line.startsWith('circle') ? 'Circled it.' : line.startsWith('highlight') ? 'Highlighted it.'
      : line.startsWith('arrow') ? 'Drew the arrow.' : line.startsWith('label') ? 'Added the label.'
      : line.startsWith('note') ? 'Put the note on screen.' : 'Added the ' + line.split(' ')[0] + '.'
    return { items, title, name: named?.[1], replace: !!replace }
  } catch { return null }
}

export function overlayCorrection(goal: string, items: Item[]) {
  if (!items.length) return 'Use a visible annotation to finish the request.'
  if (!/\b(?:metrics|key figures|important (?:numbers|stats|values))\b/i.test(goal)) return

  const targets = (type: Item['type']) => new Set(items.filter(i => i.type === type).map(i => JSON.stringify(i.target)))
  const marks = targets('mark'), labels = targets('caption')
  if (marks.size < 2 || marks.size > 4 || ![...marks].every(t => labels.has(t)))
    return 'Mark 2 to 4 distinct metrics, each with a short label on the same line.'
}

// Retry an exact role and label once when an app rebuilds its controls.
// Never reuse a displaced ID for a different control or pick among twins.
export function retryMark(original: Annotation, before: LiveState, fresh: LiveState) {
  const rows = (state: LiveState) => new Map(state.tree.split('\n').flatMap(row => {
    const m = /^\s*(e\d+) (\w+)(?: "([^"]*)")?/.exec(row)
    return m ? [[m[1]!, { role: m[2], label: m[3] }] as const] : []
  }))
  const old = rows(before), next = rows(fresh)
  const names = new Set<string>()
  let safe = before.pid === fresh.pid && before.app === fresh.app && !fresh.closed
  const items = original.items.map(item => {
    if (!('id' in item.target)) return item
    const id = item.target.id
    const row = old.get(id)
    names.add(row?.label || id)
    if (!row) { safe = false; return item }
    const matches = [...next].filter(([, r]) => r.role === row.role && r.label === row.label)
    if (matches.some(([key]) => key === id)) return item
    if (matches.length !== 1 || !row.label) { safe = false; return item }
    return { ...item, target: { id: matches[0]![0] } }
  })
  return { mark: safe ? { ...original, items } : undefined,
    names: [...names].join(' and ') || before.app || 'the requested area' }
}
