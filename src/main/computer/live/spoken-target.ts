// Targets and shortcuts for written computer jobs only.
import { artRequest, browser, drawingApps } from './art'
import { parseLine } from './grammar'
import { findsAndChanges } from './utterance'
import { distance } from '@shared/computer'
// A call gets a snapshot of launchable names without file paths.
/** terminals: apps that run a shell, the one the user uses first. */
export interface VoiceApps { names: string[]; browser?: string; terminals?: string[] }
export interface VoiceTarget { app?: string; open?: string; web?: boolean; choices?: string[]; exact?: boolean; appOnly?: boolean
  // Open the app, then leave everything else to the chat's own model.
  think?: boolean
  // A follow-up in full, as the router understood it. Arrives while the app opens.
  meant?: Promise<string | undefined> }

const key = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
const filler = /^(?:a|an|and|my|the|to|app|please|uh+|um+|er+|hmm+|me|this|that|it|your|our|helm|tin[iy] ?hero)$/i
const launch = /^[,.! ]*(?:(?:and|okay|ok|hi|hello|hey|please|can you|could you|would you|now|maybe|just|i want you to|uh+|um+)[,.! ]+)*(open(?: up)?|launch|switch to|focus)[,.! ]*(?:(?:uh+|um+|my|the)[,.! ]+)?/i
// "Note that down" is an order, "a note" is a place.
const paper = /\b(?:notes|(?:documents?|docs?|memos?|files?)|note(?! (?:that|this|it|down)\b)|(?:a|an|the|my|this|new|another|blank|empty) note)\b/i
const page = /\b(?:tabs?|pages?|(?:web)?sites?|web|internet|online|browser)\b/i
const politeTail = /(?:[ ,.?!]+(?:real quick|for me|please|right|now|okay|ok|desktop app|app|uh+|um+))*[ ,.?!]*$/i
const web = /\b(?:open (?:the )?latest youtube video by|searching (?:in )?a new tab|search (?:up|for|online|the (?:internet|web))|look up|google\b(?! chrome)|find (?:the )?(?:latest|newest) video)\b/i

// The hosted transcriber sees only plain application names, never paths.
// Reserve room for common spoken targets before a large Applications folder
// pushes the system apps past the vocabulary limit.
const frequent = new Set(['Notes', 'Weather', 'Safari', 'Chrome', 'Google Chrome', 'TextEdit', 'Finder', 'Spotify', 'YouTube'])
export function appKeyterms(names: string[]) {
  const terms: string[] = []
  let remaining = 480
  const priority = names.filter(name => frequent.has(name))
  if (priority.includes('Google Chrome')) priority.push('Chrome')
  for (const name of new Set([...priority, ...names])) {
    if (!/^[\p{L}\p{N}][\p{L}\p{N}. +&'-]{1,39}$/u.test(name) || /(?:uninstall|helper|installer|service|agent)\b/i.test(name)) continue
    const n = Buffer.byteLength(name) + 1
    if (n > remaining) continue
    terms.push(name)
    remaining -= n
    if (terms.length === 100) break
  }
  return terms
}

export class SpeechTargets {
  private readonly names = new Map<string, string>()
  private readonly browser?: string

  followUp?(goal: string): VoiceTarget | undefined

  constructor(apps: VoiceApps, readonly chat = '') {
    for (const name of apps.names) {
      if (!name || name.length > 100 || /[\r\n]/.test(name) || filler.test(key(name))) continue
      this.names.set(key(name), name)
    }
    const chrome = this.names.get('googlechrome')
    if (chrome && !this.names.has('chrome')) this.names.set('chrome', chrome)
    for (const name of [...this.names.values()]) {
      const words = name.split(/\s+/)
      if (words.length >= 3) {
        const alias = key(words.slice(0, -1).map(w => w[0]).join('') + words.at(-1))
        if (!this.names.has(alias)) this.names.set(alias, name)
      }
    }
    this.browser = this.match(apps.browser ?? '')
    // "A terminal" is the one the user uses. Apple's has the plain word as its
    // name, so it stays reachable under a fuller one.
    const terminal = apps.terminals?.[0]
    if (terminal && this.match(terminal) && terminal !== 'Terminal') {
      if (this.names.get('terminal') === 'Terminal') this.names.set('appleterminal', 'Terminal')
      this.names.set('terminal', terminal)
    }
  }

  get installedNames() {
    return [...new Set(this.names.values())].filter(name => this.match(name) === name)
  }

  // The lookup can only select a complete installed name. It has no
  // authority to inject an action or to fuzzy-match a model guess.
  pilotStart(line: string, names: readonly string[]): VoiceTarget | undefined {
    const think = line.startsWith('THINK ')
    const appOnly = think || line.startsWith('ONLY ')
    const cmd = parseLine(appOnly ? 'o ' + line.slice(line.indexOf(' ') + 1) : line)
    if (!cmd || !('action' in cmd) || cmd.action.do !== 'open_app' || !cmd.action.app) return
    const app = cmd.action.app
    if (names.includes(app)) return { app, open: 'o ' + app, web: app === this.browserName, appOnly, ...(think ? { think } : {}) }
  }

  get browserName() { return this.browser }

  match(name: string) { return this.names.get(key(name)) }

  /** A leading location can name the app without requesting a launch. */
  leadingLocation(words: string) {
    const place = /^\s*(?:in|on|at)\s+(?:the\s+)?(.+)/i.exec(words)?.[1]
    if (!place) return
    const terms = [...place.matchAll(/[^\s,;]+/g)].slice(0, 6)
    const named = terms.map((term, i) => ({
      app: this.match(terms.slice(0, i + 1).map(word => word[0]).join(' ')),
      end: term.index + term[0].length
    })).findLast(term => term.app)
    if (!named) return
    const rest = place.slice(named.end).replace(/^[\s,;]+/, '')
    const explicit = launch.test(rest) ? this.resolve(rest) : undefined
    return explicit?.exact && explicit.open && explicit.app === named.app ? undefined : named.app
  }

  /** Did these words name the app, in full, by a short form or by one of its own words? */
  named(app: string, words: string) {
    const said = words.split(/\s+/).map(key).filter(Boolean)
    const own = new Set(app.split(/\s+/).map(key).filter(part => part.length > 2))
    return said.some((word, i) => own.has(word) || [1, 2, 3].some(n => this.names.get(said.slice(i, i + n).join('')) === app)) ||
      app === this.browser && said.includes('browser')
  }

  /** Do half-heard words already say where this would be written? "Write that"
   *  can still end "on my screen", and a new note or tab would be in the way. */
  placed(tool: { kind: string; app?: string; value?: string }, words: string) {
    const starts = tool.kind === 'tab' && !tool.value ? page
      : tool.kind === 'blank' || tool.kind === 'open' && /^(?:Notes|TextEdit)$/.test(tool.app!) ? paper : undefined
    return !starts || starts.test(words) || this.named(tool.app!, words)
  }

  // Written names keep repeated letters. One swapped pair counts as one typo.
  written(name: string) {
    const term = key(name.replace(politeTail, ''))
    const exact = this.match(name) ?? this.names.get(term)
    if (exact) return [exact]
    if (term.length < 4 || term.length > 100 || filler.test(term) || /[/\\:]|\.\w+$/.test(name)) return []
    let best = term.length >= 6 ? 2 : 1
    const hits = new Set<string>()
    for (const [alias, app] of this.names) {
      if (Math.abs(term.length - alias.length) > best && !alias.startsWith(term)) continue
      const diff = term.length >= 5 && app.includes(' ') && key(app.split(' ')[0]!) === term ? 0 : distance(term, alias)
      if (diff > best) continue
      if (diff < best) hits.clear()
      best = diff
      hits.add(app)
    }
    return [...hits]
  }

  switchDestination(text: string) {
    const target = this.resolve(text)
    if (target.app && target.exact && target.appOnly && target.open === 'f ' + target.app) return target.app
    const name = /^go to (.+)$/i.exec(text.trim())?.[1]
    return name ? this.match(name) : undefined
  }

  resolve(text: string): VoiceTarget {
    // Don't take an app name from dictated text or from the query itself.
    const instruction = text.split(/\b(?:write|type|saying|enter|dictate)\b/i, 1)[0]!
    const correction = instruction.split(/\b(?:no[, ]+(?:i meant )?|i meant |actually[, ]+|scrap it[.! ]+|instead (?:use )?)/i).at(-1)!.trim()
    const art = artRequest(text)
    if (art) {
      for (const word of correction.split(/[,.\s]+/)) {
        const app = this.match(word)
        if (app && browser.test(app)) return { app, open: 'o ' + app, web: true }
      }
      if (art.choose && !/random one/i.test(text)) {
        const app = drawingApps.map(name => this.match(name)).find(Boolean) ?? this.browser
        if (app) return { app, open: 'o ' + app, web: browser.test(app) }
      }
    }
    const command = launch.exec(correction)
    const name = command && correction.slice(command[0].length).split(/[,;:!?]|\s+(?:and|then|please|to|search|check|find|read|click|press|make|create|save)\b/i, 1)[0]!
    const direct = name && (this.match(name) ? name : name.replace(politeTail, ''))
    const exact = direct && this.match(direct)
    const matches = !exact && direct ? this.written(direct) : []
    if (matches.length > 1) return { choices: matches }
    const open = exact || matches[0]
    const lookup = web.test(instruction) && !/\bsearch (?:my |the )?(?:notes|mail|files|messages)\b/i.test(instruction)
    if (open) {
      const rest = text.slice(text.indexOf(correction) + command![0].length + direct!.length).replace(politeTail, '')
      return { app: open, open: (/open|launch/i.test(command![1]!) ? 'o ' : 'f ') + open, web: lookup, exact: !!exact, appOnly: !rest }
    }
    const parts = correction.split(/\s+/)
    // Inside a query, "how to open Notes" is search text. A browser can
    // still be specified afterwards with "in Chrome" or "using Safari".
    const query = lookup ? correction.search(web) : -1
    const prefix = query < 0 ? parts.length : correction.slice(0, query).split(/\s+/).length
    for (let i = parts.length - 1; i >= 0; i--) {
      // In a chat "open the photos from there" may mean its subject. A plain
      // launch matched above, so leave the rest to the model.
      const preposition = i >= prefix ? /^(?:in|on|using|with)$/i
        : this.chat ? /^(?:in|on|using|use|to|my|with)$/i : /^(?:in|on|using|use|to|open|launch|my|the|with)$/i
      if (i && !preposition.test(parts[i - 1]!)) continue
      for (let n = Math.min(5, parts.length - i); n > 0; n--) {
        const name = this.match(parts.slice(i, i + n).join(' '))
        if (name) return { app: name, web: lookup }
      }
    }
    // A previous turn may have selected a different browser. Leave an
    // implicit destination to the pilot when it has chat context.
    return lookup && !this.chat && !findsAndChanges(text) ? { app: this.browser, web: true } : {}
  }
}
