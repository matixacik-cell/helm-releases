// What the shape of the user's words says about whether the user is done. Only words that
// carry no meaning of their own are listed: articles, conjunctions,
// prepositions, fillers. They are a closed set in English, so a new topic,
// app or request can never be missing from it.
const filler = /^(?:u+h*m*|e+r+m*|h+m+|m+|a+h+|o+h+)$/
// Nothing in English ends on one of these.
const never = new Set('a an the and or but because if unless whether my your our its and/or'.split(' '))
// These end a sentence only now and then ("the one I was looking for."), and
// then Scribe closes it with a full stop.
const seldom = new Set(('to for of with from at about as than into onto like so is are was were am i we ' +
  'then well also maybe basically actually anyway i\'m i\'ll i\'d we\'re that\'s it\'s let\'s').split(' '))
// Around the others these add nothing, but alone they can be an answer.
const around = new Set(('okay ok right alright yeah now just please hey you can could would will want need wanna gonna ' +
  'going let me do have').split(' '))

const proceed = /^(?:(?:yes|yeah|sure|okay|ok|no)[, ]+)?(?:just )?(?:go(?: ahead)?|do it|continue|carry on)[.! ]*$|^(?:yes|yeah|sure|okay|ok)[.! ]*$/i
const choice = /^(?:go with |use |pick |choose )?(?:the )?(?:first|second|third|last|other|\w+ one)(?: one)?[.! ]*$/i

export function resumeQuestion(request: string | undefined, reply: string) {
  if (!request) return
  const answer = reply.trim()
  if (proceed.test(answer)) return request
  if (choice.test(answer)) return request + ' The answer to your question is: ' + answer
}

const list = (text: string) => [...text.toLowerCase().replace(/’/g, '\'').replace(/\bi mean\b/g, 'um').matchAll(/[\p{L}\p{N}]+(?:'[\p{L}]+)*/gu)].map(m => m[0])

/** The user stopped in the middle: "the calculation for, uh". */
export function unfinished(text: string) {
  const words = list(text)
  const last = words.at(-1)
  if (!last || /\?["'”’)\s]*$/.test(text) || yes.test(text)) return false
  // "What are you waiting for", without its question mark.
  if (/^(?:what|who|where|which)\b/i.test(text.trim()) && /^(?:for|from|with|like|about|at|of|to)$/.test(last)) return false
  return filler.test(last) || never.has(last) || seldom.has(last) && (words.length === 1 || !closed(text))
}

// Three dots are a voice trailing off, never a full stop.
const trails = /(?:\.\.|…)["'”’)\s]*$/
const closed = (text: string) => /[.!?]["'”’)\s]*$/.test(text) && !trails.test(text)
// "plan A" ends on a name, "open a" on an article.
const named = (text: string) => /\bA["'”’),.…\s]*$/.test(text)

/** Sure enough to leave it with nobody. A whole request lost in silence is worse than a half one passed on,
 *  so "plan the trip as well" and "what is this about" count as whole here. */
export function brokeOff(text: string) {
  const last = list(text).at(-1)
  if (asksNothing(text)) return true
  if (!last || closed(text) || named(text) || yes.test(text)) return false
  return filler.test(last) || never.has(last) || seldom.has(last) && trails.test(text)
}

/** The user is still naming a choice: "a drawing app or", "or like, a". What came before the "or" may not be it. */
export function choosing(text: string) {
  const words = list(text)
  if (closed(text) || named(text)) return false
  while (words.length && words.at(-1) !== 'or' && loose(words.at(-1)!)) words.pop()
  return words.at(-1) === 'or'
}

// "or so" and "or not" close a choice, so they are not here.
const loose = (word: string) => filler.test(word) || never.has(word) || /^(?:like|maybe|actually|basically|well|even|just|with|in|on|for|to)$/.test(word)

const yes = /\b(?:mm|uh|u|m)[-\s]?(?:hm+|huh)\b/i

/** Only a start or a breath: "so", "um", "okay so can you". It asks for nothing. */
export function asksNothing(text: string) {
  const words = list(text)
  const empty = (word: string) => filler.test(word) || never.has(word) || seldom.has(word)
  return words.length > 0 && !/\?["'”’)\s]*$/.test(text) && !yes.test(text) &&
    words.every(word => empty(word) || around.has(word)) &&
    (empty(words.at(-1)!) || words.at(-1) === 'you' || words.at(-1) === 'me') && words.some(empty)
}

/** Preserve coordinated clauses as evidence of work a click may have left.
 *  Quoted labels and dictated text can contain a conjunction of their own. */
export function joinedParts(text: string, commas = false) {
  const parts: string[] = []
  let from = 0
  for (const match of text.matchAll(/"[^"]*"|“[^”]*”|,|\b(?:and\s+then|and|then)\b/gi)) {
    if (/^["“]/.test(match[0]) || match[0] === ',' && !commas) continue
    const part = text.slice(from, match.index).trim()
    if (part || !commas) parts.push(part)
    from = match.index + match[0].length
  }
  if (from) parts.push(text.slice(from).trim())
  return parts
}

/** An explicit instruction to put supplied words into an editable place. */
export function dictatedWrite(text: string) {
  const direct = /(?:^|\b(?:and|then)\s+|,\s*)(?:(?:please|can you|could you|would you)\s+)*(?:type|dictate|(?:write|jot|note) down(?: that)?|write (?:that|the words))\s+(.+)/i.exec(text)?.[1]
  const named = /(?:^|\b(?:and|then)\s+|,\s*)(?:(?:please|can you|could you|would you)\s+)*(?:create|draft|compose|make|add|start|write)\b[^.!?]*?\b(?:saying|that says|titled|called|to say|with the words)\s+(.+)/i.exec(text)?.[1]
  const supplied = (direct ?? named)?.trim()
  if (!supplied) return
  const quoted = /^(?:"([^"]+)"|“([^”]+)”)/.exec(supplied)
  if (quoted) return quoted[1] ?? quoted[2]
  const destination = /\s+(?:in|into) (?:the|this|that) (?:(?:search|address|text|message|subject|title|body) )?(?:box|field|editor|note|document|draft)\b/i
  const next = /(?<=[.!?])\s+(?=(?:leave|keep|then)\b)|\s+(?:and(?: then)?|then)\s+(?=(?:send|save|close|press|leave|keep)\b)/i
  return supplied.split(destination, 1)[0]?.split(next, 1)[0]?.trim()
}

const reportLead = /^\p{L}[\p{L}'’-]*\s+(?:(?:already|just|had)\s+)?(?:told|asked|reminded|instructed)\b/iu
const reportedTo = /^(?:\s+[\p{L}'’-]+){1,4}\s+to\s+/iu
const addressedNow = /[.!?;]\s+\S|(?:,\s*|\b(?:and|but|so)\s+)(?:please\s+|now\s+you\s+|(?:can|could|will|would)\s+you\s+)/i

/** A report about an instruction does not authorize that instruction. */
export function reportsRequest(text: string, partial = false) {
  const words = text.trim()
  const lead = reportLead.exec(words)?.[0]
  return !!lead && !addressedNow.test(words) && (partial || reportedTo.test(words.slice(lead.length)))
}

const locateItem = /^(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:find|locate|look for|look up)\b/i
const changeItem = /\b(?:and(?:\s+then)?|then)\s+(?:please\s+)?(?:(?:pin|unpin|star|unstar|enable|disable|uncheck|toggle|archive)\s+(?:it|that one)|(?:switch|turn)\s+(?:it|that one)\s+(?:on|off)|take it out of (?:my|the) pins|remove its star|make sure (?:it is|it's|it’s) pinned)(?:\s+for me)?[.!?]?$/i

/** An explicit second instruction can survive the model choosing a location-only Find. */
export function findsAndChanges(text: string) {
  const words = text.replace(/"[^"]*"|“[^”]*”/g, ' ').trim()
  return locateItem.test(words) && changeItem.test(words)
}

export interface ItemStateGoal {
  control: 'pin' | 'star'
  on: boolean
  subject: string
  locate: boolean
}

/** Requested state of a single item, where finding it is part of the same job. */
export function itemStateGoal(text: string): ItemStateGoal | undefined {
  const words = text.trim().replace(/^(?:(?:can|could|would) you\s+)?(?:please\s+)?/i, '').replace(/(?:\s+for me)?[.!?]?$/i, '')
  const direct = /^(pin|unpin|star|unstar|put a star on|remove (?:the|its) star from)\s+(.+)$/i.exec(words)
  const find = /^(?:find|locate|look for|look up)\s+(.+?)\s+(?:and(?: then)?|then)\s+(?:please\s+)?((?:pin|unpin|star|unstar)\s+(?:it|that one)|take it out of (?:my|the) pins|remove its star|make sure (?:it is|it's|it’s) pinned)$/i.exec(words)
  const subject = direct?.[2] ?? find?.[1]
  const action = direct?.[1] ?? find?.[2]
  if (!subject || !action || /[.;,!?]|\b(?:and|or|then|when|while|unless|until)\b/i.test(subject.replace(/"[^"]*"|“[^”]*”/g, ''))) return
  return { control: /star/i.test(action) ? 'star' : 'pin', on: !/^(?:un|remove|take)/i.test(action), subject, locate: !!find }
}

export function findsForChange(text: string, remaining?: { next?: string; later: readonly string[] }) {
  if (findsAndChanges(text) || itemStateGoal(text)) return true
  // A requested launch may already be complete, leaving Find and its action next.
  const action = remaining?.later[0]
  return !!remaining?.next && !!action && findsAndChanges(remaining.next + ' then ' + action)
}

/** A named destination is a Find, even when the caller says to scroll or jump. */
export function namedJump(text: string) {
  const match = /^(?:please\s+)?(?:scroll(?:\s+(?:up|down|back))?|jump|go\s+(?:up|down|back))\s+to\b(.*)$/i.exec(text.trim())
  if (!match) return
  const target = match[1]!.trim().replace(/[.!?]+$/, '')
    .replace(/^where (?:we|I|you) (?:talked|spoke|wrote) about\s+/i, '').replace(/^the\s+/i, '')
  if (/^(?:(?:the\s+)?(?:top|bottom|end|start|beginning)(?:\s+of\b.*)?|(?:this|that|there|here))$/i.test(target) ||
      /[;,]|\b(?:and then|then|and (?:click|open|change|show|switch|read|select))\b/i.test(target)) return
  return { target: target.length >= 2 && target.length <= 300 && !/^(?:a|an|the|where)$/i.test(target) ? target : '' }
}

export function asksForLocation(text: string) {
  return /^(?:please\s+)?(?:(?:find\s+)?where\b|take me to\b)/i.test(text.trim()) &&
    !/\b(?:and|then)\b|[,;]/i.test(text)
}
