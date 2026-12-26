// How a request may end: done, passed on, a question only the caller can
// answer, or one of Helm's own refusals. The fast model sometimes ends on
// something else: it couldn't, it found nothing yet, it offers to go on, or
// it asks the caller to do the work. These tests recognise that in its own
// line, never in the caller's words, so the request can be passed on instead.

const not = "(?:n't| not)"
const when = '(?: (?:yet|currently|actually|really|even|fully|reliably|responsibly|honestly))*'

// "I can't", "I couldn't", "I don't have", "I'm not able to".
const unable = new RegExp(`\\bI (?:can(?:not|'t| not)|could${not}|(?:do|did|have|had)${not}${when} ` +
  `(?:have|had|see|seen|find|found|know|get|got|give|given|include|read|manage|managed|been able)|was${not} able|am (?:not able|unable)|was unable)\\b|\\bI'm (?:not able|unable)\\b`, 'i')

// The caller is told to bring what the work itself should have found.
const chore = /\b(?:please|could you|can you|you (?:need|have) to|you'll (?:need|have) to) (?:\w+ ){0,2}?(?:paste|copy|share|provide|send|upload|check|look|open|read|visit|try)\b|\b(?:paste|upload) (?:it|the|your|that|them|me)\b|\btell me .{3,60}\b(?:and|then|so) I(?:'ll| will| can)\b/i

// A view that has not got there: "doesn't show a price", "only shows links".
const missing = new RegExp(`(?:do|does|did|has|have|is|are|was|were)${not}${when} (?:been )?(?:show\\w*|includ\\w*|list\\w*|load\\w*|go through|gone through|` +
  'open\\w*|appear\\w*|visible|confirm\\w*|read|arrive\\w*|display\\w*|contain\\w*|mention\\w*|reach\\w*|complete\\w*|finish\\w*)\\b|' +
  '\\b(?:only|just) (?:shows?|lists?|see|seen|has|have|includes?)\\b|\\b(?:shows?|see|are|is) only\\b|' +
  `\\b(?:no|not|nothing|${'\\w+'}n't)\\b[^.!?;]*\\byet\\b|\\bno (?:[\\w-]+ ){1,5}(?:visible|shown|listed|came up|is open|are open)\\b|\\bnothing (?:came up|is shown|shows)\\b|` +
  '\\b(?:page|screen|window|view|results?|tab)\\b[^.!?;,]* (?:blank|empty)\\b|\\bstill (?:shows?|contains?|on the)\\b', 'i')

// More work is promised, and nothing would do it.
const promise = /\b(?:next|then),? I(?:'ll| will| can| could)\b|\bI(?:'ll| will) (?:\w+ )?(?:look|check|search|scroll|open|read|compare|find|go)\b/i

// The same as an offer. Fine in small talk, not as the end of a job.
const offer = /\b(?:want|like) me to\b|\bif you(?:'d| would)? (?:like|want|prefer)\b|\byou (?:can|could|should|may want to) (?:\w+ )?(?:check|look|open|read|visit|try|share|ask)\b|\bI can (?:\w+ )?(?:look|check|search|scroll|open|read|compare|try|find)\b|\btry(?:ing)? (?:\w+ ){0,3}again\b/i

// The work is offered on a condition: "I can compare them, but I need the day".
const condition = /\bI can (?:\w+ )?(?:look|check|search|scroll|open|read|compare|try|find|get|book|plan|work)\b[^.!?]*\bbut\b[^.!?]*\b(?:I(?:'d| would|'ll| will)? need|which|what|when|where|who|tell me|should I|do you)\b/i

// How far work that is still out has got. True, and all there is to say.
const progress = /\b(?:still|currently) (?:\w+ )?(?:running|working|going|looking|searching|checking|comparing|waiting|on it)\b|\bin progress\b|\bunder ?way\b|\b(?:results?|news|anything|answers?)\b[^.!?]* yet\b/i

const plain = (line: string) => line.replace(/[\u2018\u2019]/g, "'")

export const revisedSearch = 'When the caller corrects a search, keep its site, browser and unchanged details, replace the old subject with the new one, and submit the revised query there. A homepage is only a step toward those results. Use the site’s search field or its search results URL with the revised query.'

export const beforeAsking = 'Start with the request, conversation and front window. For reversible work, use a sensible default or search first. Search for local places in the named city or near the user, and use the matching result. Look up a site’s domain when it is unknown. Use the current app or system default when it fits. Say what you chose when the choice mattered. Ask one short question only if no useful step can resolve an essential missing fact, or choosing wrong could send, delete, spend or make a change that is hard to undo. Never choose between ambiguous recipients for a send.'

/** A request for missing input that belongs in the conversation. */
export function asksForInput(line: string) {
  return /^(?:(?:please )?(?:tell|give) me (?:what|which|who|how|when|where|your|the)|(?:could|can|would) you (?:tell|give|provide|share|specify|clarify)|(?:what|which|who|where|when)\b.*\b(?:should|shall) I\b|I (?:still )?need\b)/i.test(plain(line.trim()))
}

/** An answer given without any step. A plain "no" is an answer, "I can't tell" is not.
 *  While work is out, how far it got is an answer too. */
export function cannotAnswer(line: string, working = false) {
  let text = plain(line)
  if (working) text = text.split(/(?<=[.!?])\s+/).filter(sentence => !progress.test(sentence)).join(' ')
  return unable.test(text) || condition.test(text) || chore.test(text) || promise.test(text)
}

/** A report after steps: is something the caller wanted still missing? */
export function fallsShort(line: string) {
  const text = plain(line)
  return cannotAnswer(text) || missing.test(text) || offer.test(text)
}

/** A question that asks the caller to do the work rather than to decide. */
export function asksForWork(line: string) { return chore.test(plain(line)) }

const places = '(?:apps?|applications?|web ?sites?|sites?|web ?pages?|programs?|services?|platforms?)'
const where = new RegExp(`\\b(?:which|what)(?: [\\w'-]+){0,2}? ${places}\\b`, 'i')
const unnamed = new RegExp(`\\b${places}\\b`, 'i')

/** A question for the app or site, although the caller has one in front of
 *  the user. Words that speak of an app or site and leave its name out earn it. */
export function asksWhere(line: string, words: string) {
  const text = plain(line)
  return text.includes('?') && where.test(text) && !unnamed.test(words)
}

/** The caller talks to one assistant and never hears how it is put together. */
export function namesParts(line: string) {
  return /\b(?:chat|fast|other|bigger|larger|main|picked|language|voice) model\b|\bthe model\b|\bhand(?:ed|ing)? (?:\w+ ){0,3}(?:off|over) to\b/i.test(plain(line))
}

const filler = /^(?:please|ok|okay|hey|so|now|just|can|could|would|will|you|me|for|to|on|in|up|and|the|that|this|a|an|one|open|click|press|tap|hit|push|select|choose|pick|follow|check|tick|go|show|launch|start|bring|switch)$/
const kinds: Record<string, RegExp> = {
  link: /^links?$/, button: /^buttons?$/, tab: /^tabs?$/, radio: /^(?:options?|tabs?)$/, radiobutton: /^options?$/, checkbox: /^(?:box|checkbox)$/,
  menuitem: /^(?:item|option)$/, row: /^(?:row|item|entry)$/, app: /^(?:app|application|program)$/
}

/** "Open the link": the words name a kind of thing and nothing about which. */
export function onlyKind(words: string, kind: string) {
  const left = plain(words).toLowerCase().split(/[^\p{L}\p{N}']+/u).filter(word => word && !filler.test(word))
  return left.length === 1 && !!kinds[kind]?.test(left[0]!)
}
