// One sentence, many windows, each with its own job. The model describes the
// whole set in one call. window-fill.ts opens, places and fills it without
// another request.
import { homedir } from 'node:os'
import { judgeShell } from '../../shell-guard/rules'
import { browser } from './art'
import { SpeechTargets, type VoiceApps } from './spoken-target'
import { layouts, MAX_WINDOWS, type Layout } from './window-layout'
import type { WindowRef } from './window-tools'

const JOBS = 'run COMMAND in a terminal, written as it is typed in a shell ("NPM run dev" is npm run dev); confirm COMMAND instead if it deletes, overwrites, forces, uses sudo, publishes or spends; visit ADDRESS; folder PATH like ~/Downloads; text WORDS to type'
export const batchTools = {
  windows: 'Use for a new terminal with a command or a set of separate windows. Browser tabs use visit, including its count field. Use a single windows call for the setup and jobs, before opening or arranging anything separately. apps: one per window in order, or one for all if the same; terminal means the terminal app. each: one entry per window in order, only that window’s job, "" if empty, else ' + JOBS + '. A count of windows followed by a bare list is a request too. Use it even while the sentence is unfinished. last=true when this covers the whole request. Bash and Zsh commands report their exit automatically.',
  nth: 'Act on numbered lastWindows, even if it has only one window. n: their numbers, or all=true for every window in the set. A command in an existing window uses nth. Set action="choose OPTION" for a visible keyboard menu, including when asked to accept a prompt. Give its label or number; never type the label or use Return. Other actions: close, raise, minimize, fullscreen, bigger, smaller, swap (two), a layout name such as grid or left, or a job: ' + JOBS.split('; folder')[0] + '; folder PATH; text WORDS; key up/down/left/right/tab/escape.'
}
const shapes = ['grid', 'columns', 'rows'] as const

export function batchFields(name: string) {
  const integer = { type: 'integer' }
  const strings = { type: 'array', items: { type: 'string' } }
  const last = { type: 'boolean' }
  if (name === 'windows') return { apps: strings, count: integer, layout: { type: 'string', enum: shapes }, each: strings, display: integer, last }
  if (name === 'nth') return { n: { type: 'array', items: integer }, all: last, action: { type: 'string' }, last }
}

export type Job = { do: 'run' | 'visit' | 'folder' | 'text' | 'choose' | 'key'; value: string; confirm?: boolean; refused?: string }
export type BatchTool =
  | { kind: 'windows'; layout: typeof shapes[number]; windows: { app: string; job?: Job; shell?: boolean }[]; display?: number }
  | { kind: 'nth'; numbers: number[]; all?: boolean; op: 'close' | 'raise' | 'minimize' | 'fullscreen' | Layout; job?: undefined }
  | { kind: 'nth'; numbers: number[]; all?: boolean; op?: undefined; job: Job; terminals?: string[] }

// A second opinion on the command itself, never on the caller's words. It
// can only add a question. The model's own flag is always kept.
const ELEVATED = /(?:^|[;&|(\n]\s*)(?:\/[^\s]+\/)?(?:sudo|doas|su|kill|pkill|killall)\b/
const FORCED = /\bgit\s+(?:push\b.*(?:\s-[a-z]*f\b|--force|\s\+\w)|reset\b.*--hard|clean\b|checkout\s+(?:--\s|\.))|(?:^|[^>&\d])>(?![>&])\s*(?!\/dev\/null)\S/
function shellVerdict(command: string) {
  return judgeShell(command, {
    cwd: '/', workspace: '/.helm-no-workspace', home: homedir(), tempDirs: [], cwdUnknown: true
  })
}
export function consequential(command: string) {
  return ELEVATED.test(command) || FORCED.test(command) || shellVerdict(command).kind !== 'allow'
}

// Without a verb, an entry is what that kind of window takes.
function job(text: string, natural?: Job['do']): Job | undefined | false {
  const entry = text.trim()
  if (!entry) return
  const match = /^(run|confirm|visit|folder|text)(?:\s+([\s\S]+))?$/i.exec(entry)
  if (!match && !natural) return false
  const verb = match?.[1]!.toLowerCase() ?? natural
  const value = match ? match[2]?.trim() : entry
  if (!value) return
  if (verb === 'text') return /[\x00-\x09\x0b-\x1f]/.test(value) ? false : { do: verb, value }
  const shell = verb === 'run' || verb === 'confirm'
  if ((shell ? /[\x00-\x09\x0b-\x1f]/ : /[\x00-\x1f]/).test(value)) return false
  if (verb === 'visit') {
    try {
      const local = /^(?:localhost|127\.0\.0\.1)(?=[:/]|$)/i.test(value)
      const url = new URL(/^https?:\/\//i.test(value) ? value : (local ? 'http://' : 'https://') + value)
      if (url.username || url.password) return false
      if (local || url.hostname.includes('.')) return { do: verb, value: url.href }
    } catch { /* A name rather than an address. */ }
    return /^[a-z][\w+.-]*:\/\//i.test(value) ? false : { do: verb, value: 'https://www.google.com/search?q=' + encodeURIComponent(value) }
  }
  if (verb === 'folder') return { do: verb, value: /^[~/]/.test(value) ? value : '~/' + value }
  const verdict = shellVerdict(value)
  return verdict.kind === 'refuse' ? { do: 'run', value, refused: verdict.reason }
    : { do: 'run', value, ...(verb === 'confirm' || value.includes('\n') ||
      verdict.kind === 'ask' || ELEVATED.test(value) || FORCED.test(value)) && { confirm: true } }
}

// Keys go to whatever has the keyboard, so a job only runs in its own kind of
// window. In a shell every line of text is a command: those must come as run.
export function suits(work: Job | undefined, app: string, terminals: string[] = []) {
  const shell = terminals.includes(app)
  switch (work?.do) {
    case 'run': return shell
    case 'visit': return browser.test(app)
    case 'folder': return app === 'Finder'
    case 'text': return !shell || !work.value.includes('\n')
    default: return true
  }
}

// The arguments travel as one JSON value. Nothing in them can start another tool.
export function parseBatch(op: string, arg: string, apps: VoiceApps): BatchTool | undefined {
  let data
  try { data = JSON.parse(arg) } catch { return }
  if (!data || typeof data !== 'object') return
  if (op === 'nth') {
    const { action, all } = data
    const n = Array.isArray(data.n) ? data.n.map((i: unknown) => typeof i === 'string' && /^\d+$/.test(i) ? Number(i) : i) : []
    if ((!n.length && all !== true) || n.length > MAX_WINDOWS || new Set(n).size !== n.length ||
        !n.every((i: unknown) => Number.isInteger(i) && Number(i) > 0) || typeof action !== 'string') return
    const name = action.trim().toLowerCase()
    if (name === 'swap' && n.length !== 2) return
    if (['close', 'raise', 'minimize', 'fullscreen'].includes(name) || layouts.includes(name as Layout))
      return { kind: 'nth', numbers: n, ...all === true && { all }, op: name as Layout }
    const menu = /^choose ([^\x00-\x1f]{1,250})$/i.exec(action.trim())
    const key = /^key (up|down|left|right|tab|escape)$/i.exec(action.trim())
    const work: Job | undefined | false = menu ? { do: 'choose', value: menu[1]! }
      : key ? { do: 'key', value: key[1]!.toLowerCase() } : job(action)
    return work ? { kind: 'nth', numbers: n, ...all === true && { all }, job: work, terminals: apps.terminals } : undefined
  }
  const { apps: named, count, layout, each = [], display } = data
  if (!Array.isArray(named) || !Array.isArray(each) || ![...named, ...each].every(s => typeof s === 'string')) return
  const total = Math.max(named.length, each.length, Number.isInteger(count) ? count : 0)
  if (total < 1 || total > MAX_WINDOWS || named.length > 1 && named.length < total) return
  const targets = new SpeechTargets(apps)
  const windows: Extract<BatchTool, { kind: 'windows' }>['windows'] = []
  for (let i = 0; i < total; i++) {
    const said = targets.match(named[i] ?? named[0] ?? '')
    const work = job(each[i] ?? '', apps.terminals?.includes(said ?? '') ? 'run' : browser.test(said ?? '') ? 'visit'
      : said === 'Finder' ? 'folder' : said ? 'text' : undefined)
    if (work === false) return
    // A command belongs in a terminal and an address in a browser.
    const app = work?.do === 'run' && apps.terminals?.length && !apps.terminals.includes(said ?? '') ? apps.terminals[0]
      : work?.do === 'visit' && !browser.test(said ?? '') ? targets.browserName
      : work?.do === 'folder' ? targets.match('Finder') : said
    if (!app || !suits(work, app, apps.terminals)) return
    windows.push({ app, job: work, shell: apps.terminals?.includes(app) })
  }
  return { kind: 'windows', layout: shapes.includes(layout) ? layout : 'grid', windows,
    ...Number.isInteger(display) && display > 0 && { display } }
}

export const places = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh',
  'twelfth', 'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth']

// Where each remembered window sits among the others, read from its frame.
export function describeWindows(last: WindowRef[]) {
  const frames = last.flatMap(w => w.frame ?? [])
  const rows = [...new Set(last.flatMap(w => w.frame ? [w.frame[1]] : []))].sort((a, b) => a - b)
  return last.map((w, i) => {
    let place: string | undefined
    if (frames.length && w.frame) {
      const row = last.filter(o => o.frame?.[1] === w.frame![1]).sort((a, b) => a.frame![0] - b.frame![0])
      const side = row.length < 2 ? '' : w === row[0] ? 'left' : w === row.at(-1) ? 'right' : row.length === 3 ? 'middle' : places[row.indexOf(w)] + ' from left'
      const level = rows.length < 2 ? '' : w.frame[1] === rows[0] ? 'top' : w.frame[1] === rows.at(-1) ? 'bottom' : rows.length === 3 ? 'middle row' : 'row ' + (rows.indexOf(w.frame[1]) + 1)
      place = [level, side].filter(Boolean).join(' ') || undefined
    }
    return { n: w.n ?? i + 1, app: w.app, place, has: w.has }
  })
}

/** What the model is told about both tools, shared by speech and writing. */
export const batchGuide = Object.entries(batchTools).map(([name, text]) => {
  const fields = Object.entries(batchFields(name)!).filter(([key]) => key !== 'last').map(([key, spec]) =>
    key + ':' + ('enum' in spec ? spec.enum!.join('/') : 'items' in spec ? spec.items!.type + '[]' : spec.type))
  return name + ' {' + fields.join(', ') + '} ' + text
}).join('\n')
