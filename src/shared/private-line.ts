// Decides in code, before any model, whether a line the caller typed or said is
// a password, PIN or sign-in code. It judges the line and the turns around it.
// Nothing here ever keeps or logs a line.

/** What stands in the chat, its title, the history and the record instead. */
export const HIDDEN = '[Private input]'
/** Said once before what Helm does about the sign-in. */
export const KEPT_OUT = 'I keep passwords out of the chat. '

export type Talk = 'word' | 'code'
export interface Around {
  talk?: Talk
  /** The window in front has a password or code field. */
  field?: boolean
  /** A Live call is open, so a credential on its own counts too. */
  call?: boolean
  /** She had just asked something, so a product code may be the answer. */
  asked?: boolean
}

const secret = '(?:pass ?(?:word|code|phrase)|pwd|heslo|pin(?: (?:code|number))?(?! (?:on|in|to|at)\\b)|' +
  '(?:verification|security|sms|log ?in|sign ?in|auth(?:entication|enticator)?|one.?time|2fa|two.factor|\\w+.digit) code|otp)'
const whose = '(?:my|the|our|a|that|this|your)(?: [\\w-]+)?'
// "I sent you my password", "I'll type the code for you", "use the password I sent".
const gave = 'sent|send|sending|typed?|typing|gave|given?|giving|texted|text|texting|pasted?|pasting|wrote|written|write|writing|put|entered|enter|shared?|sharing|tell|told|telling'
const passes = (what: string) => new RegExp(
  '\\b(?:i|let me)\\b[^.?!]{0,28}?\\b(?:' + gave + ')\\b (?:(?:you|in|it|here|down) )*(?:' + whose + ' )?' + what + '\\b(?! (?:manager|field|page|reset|rules?))' +
  '|\\b(?:here(?:.?s| is| comes)|this is|that(?:.?s| was| is)|it(?:.?s| was| is)) ' + whose + ' ' + what + '\\b(?! (?:manager|field|page|reset|rules?))' +
  '|\\b' + what + ' (?:that )?i(?:.?ve)?(?: just)? (?:sent|typed|gave|texted|pasted|wrote|put|given)\\b' +
  '|\\b(?:(?:poslal|napisal|dal)\\w* som|posielam|pisem|davam)(?: ti)?(?: \\w+)? ' + what + '\\b', 'i')
const passesWord = passes(secret)
const passesCode = passes('code')
const later = /\b(?:will|.ll|going to|gonna|let me|in a (?:second|minute|moment)|about to|here(?:.?s| is| comes))\b/i
const signsIn = /\b(?:sign|log)(?: me)? ?in (?:with|using) (?:it|that|this)\b/i
// What follows "my password is" when it is not the password.
const about = '(?:not|no|wrong|right|correct|incorrect|too|very|so|expired|missing|required|needed|invalid|blocked|locked|saved|stored|in|on|at|under|the|a|an|my|for|what|where|there|gone|old|new|weak|strong|ready|being|never|only|still|already|and|or|if|when|that|to|because|different)\\b'
const named = new RegExp('\\b(?:pass ?(?:word|code|phrase)|heslo|api[ _-]?key|token|secret|' + secret + ')\\s*(?:(?:is|equals|je)\\s+(?!' + about + ')\\S|[:=]\\s*\\S)|\\b(?:sk-|ghp_|github_pat_)[\\w-]{12,}', 'i')
const done = /^(?:(?:ok(?:ay)?|yes|yeah|yep|great|alright|right|so)\b[ ,.!]*)*(?:i.?m (?:in|logged in|signed in|done)|(?:i )?(?:logged|signed|got|typed it) in|done|it worked|that worked|all set|finished|som (?:dnu|prihlaseny))\b/i

// Words people use to talk to Helm. One of them makes a line a request, an
// answer or small talk, never a bare password.
const ordinary = new Set(('a about after again all also am an and any anything app are as ask at away back bad be because before bro but by bye call can cancel card change chat check cheers click close come continue cool copy could ' +
  'delete did different do does done dont down drag email enter find fine first for forget found from full get give go good got great had has have hello help here hey hi hide hold how i if im in into is isnt it its just keep know last later leave ' +
  'let like listen log look lets make many maybe me mean mind minute moment more move much music mute my name need never new next nice no none nope not nothing now of off oh ok okay old on once one open or other ' +
  'out over page pause perfect play please press put quit ready really record refresh remove repeat restart right same save say scroll search second see seems select send should show sign skip slow so some something sorry start stay stop submit sure ' +
  'switch tab take talk tell text thank thanks that thats the them then there these they thing think this those time to told too translate try turn two type under understood undo up use very wait want was watch we well were what whats when where ' +
  'which who why will window with work worked worse would write wrong yeah yep yes yet you your ano nie dobre dakujem otvor ').trim().split(' '))
const answers = /^(?:fixed|looks|works|correct|exactly|absolutely|definitely)\b(?: \S+)?$/i
const lead = /^(?:(?:ok(?:ay)?|so|um+|uh+|yes|yeah|right|well)[ ,.]+)*(?:(?:it|this|that)(?:.?s| is| was)|here(?:.?s| it is| is)|it.?ll be|je to)[ :,]+/i
const address = /^(?:https?:\/\/\S+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+|(?:[\w-]+\.)+[a-z]{2,}(?:\/\S*)?)$/i
// A measure, date, time, version or file keeps its letters and digits.
const measured = /^(?:[v~$€£+-]?\d[\d.,:/x×-]*[a-z%°€$£]{0,4}|v?\d+(?:\.\d+)+\S*|[\w-]+\.[a-z]\w{1,4})$/i

const flat = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').replace(/[’‘`]/g, '\'').replace(/\s+/g, ' ').trim()
const bare = (text: string) => flat(text).replace(lead, '').replace(/[.,]+$/, '').trim()
const digits = (text: string) => /^\d(?:[ -]?\d){3,9}$/.test(text)

function credential(token: string) {
  if (/\s/.test(token) || address.test(token) || measured.test(token)) return false
  return token.length >= 6 && /\p{L}/u.test(token) && /\d/.test(token)
}

/** Up to five words that ask for nothing, say nothing and answer nothing. */
function loose(text: string) {
  if (text === HIDDEN || /\?\s*$/.test(text)) return
  const line = bare(text)
  if (!line || line.length > 80 || address.test(line)) return
  const words = line.split(' ')
  if (words.length > 5 || answers.test(line) || words.some(w => ordinary.has(w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')))) return
  return line
}

/** Could be a secret. Whether it is depends on the turns and the window around it. */
export const couldBeSecret = (text: string) => loose(text) !== undefined
/** "Sign in with it": only a password the user already gave makes this one. */
export const signsInWithIt = (text: string) => signsIn.test(flat(text))
export const saysDone = (text: string) => done.test(flat(text))

/** Takes a bare word that turned out to be a password out of what was said around it. */
export function without(text: string, word: string) {
  const part = bare(word)
  return part.length < 3 ? text : text.replaceAll(word, HIDDEN).replaceAll(part, HIDDEN)
}

/** The line itself names the secret and says it. */
export function namesSecret(text: string) {
  const line = flat(text)
  return named.test(line) || passesWord.test(line) && line.split(/[\s,;]+/).some(w => credential(w.replace(/[.!?]+$/, '')))
}

/** The user says that the user gave, or is about to give, a password ('word') or just "the code". */
export function givesSecret(text: string): Talk | undefined {
  if (text === HIDDEN) return 'word'
  const line = flat(text)
  return passesWord.test(line) ? 'word' : passesCode.test(line) ? 'code' : undefined
}

/** What the turns before a line were about. Newest last; fillers are looked through. */
export function talkAround(before: string[], reply?: string): Talk | undefined {
  if (reply && (reply.startsWith(KEPT_OUT.trim()) || /\?\s*$/.test(reply) && new RegExp('\\b' + secret + '\\b', 'i').test(flat(reply)))) return 'word'
  for (const text of before.slice(-2).reverse()) {
    const line = flat(text)
    if (done.test(line)) return
    const talk = givesSecret(text)
    if (talk) return talk
    if (!signsIn.test(line) && !/^(?:wait|hold on|one (?:second|moment|sec)|just a|give me a|okay|ok|so|um+|uh+)\b.{0,24}$/i.test(line)) return
  }
}

export function isPrivateLine(text: string, { talk, field, call, asked }: Around) {
  if (namesSecret(text)) return true
  const line = loose(text)
  if (!line) return false
  if (talk === 'word' || field) return true
  if (talk === 'code') return digits(line) || credential(line)
  return !!call && !asked && credential(line)
}

/** "That's my password" after a bare word: the word before was the password. */
export function hidesBefore(previous: string, now: string) {
  const talk = givesSecret(now)
  const line = loose(previous)
  if (!talk || !line || later.test(flat(now))) return false
  return talk === 'word' || digits(line) || credential(line)
}

/** The user hands a password over and asks for nothing else, so code can answer. */
export function handsOver(text: string) {
  const line = flat(text)
  if (!passesWord.test(line) || /\?\s*$/.test(line)) return false
  return line.replace(passesWord, ' , ').split(/[,.;!]+|\b(?:and|then|so)\b/i).every(part => {
    const rest = part.replace(/\b(?:(?:sign|log)(?: me)? ?in(?: (?:with|using|there))?|login|it|that|this|the|my|use|please|now|just|for you|for me|to you|okay|ok|there|here|you|can|hey|helm|tin[iy] ?hero|i|have|ve|already)\b|[^\p{L}\p{N}]/giu, '')
    return !rest
  })
}
