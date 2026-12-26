import { computerCommand } from './computer'

export type FormField = 'email' | 'phone' | 'address' | 'name'
/** `guessed`: a model read the words as a send, but they do not say so outright. */
export type FormIntent = { kind: 'form'; send: boolean; guessed?: true; field?: FormField; label?: string; only?: boolean }
export type FillIntent = { kind: 'login'; name: string; label?: string } | FormIntent
export type PrivateRequest = { intent: FillIntent | { kind: 'infer' } | { kind: 'resume' }; open?: string }
export type Decided = { intent: FillIntent | { kind: 'resume' }; open?: string; inferred?: boolean; /** One saved login, chosen already: after Helm's box or a code. */ id?: string }

// This is an authorization boundary. Instructions quoted, reported, negated
// or discussed by the owner must not get a second chance via the classifier.
const discussion = /\b(?:how|what|why|where|when|who|whether|if|unless|should|could i|can i|do i|did|is|was|were|failed|attempt|unable|maybe|pretend|broken|fails?|issue|error|looks?|fix|debug|build|design|implement|test|review|example|explain|help|tell|show|read|repeat|reveal|copy|paste|share|print|say|says|said|asks|asked|tells|told|text|quote|translate|write|search|draw|paint|sketch|drag|circle|highlight|overlay|button|page|screen|prompt|instructions?|reset|change|forgot|generate|save|remove|delete|logout|sign out|log out|sign up|register|new password)\b/i
const negative = /\b(?:not|never|no|dont|cant|cannot|wont|instead|stop|cancel|avoid|without|later|nein|nicht|kein|pas|nunca|nie|neprihlas|nevypln)\b/i
const sensitive = /\b(?:credit|debit|cards?|cvv|cvc|bank|security code|passport|ssn|pin|otp|verification code|password is|password equals)\b|(?:\d[ -]*){5}/i
const possible = /\b(?:log ?in|login|logon|sign ?in|signon|(?:sign|log) (?:me )?in(?:to)?|password|passcode|credentials?|authenticate|my account|forms?|fill|autofill|populate|my (?:[\w-]+ )?(?:details|info(?:rmation)?|email|name|phone|address))\b/i
// Include unaccented dictation as well as non-English scripts.
const foreign = /\b(?:prihlas\w*|vypln\w*|heslo|conect\w*|inicia\w*|sesion|rellen\w*|formulario|accedi|compila|connexion|connecte|remplis|formulaire|anmelden|melde|ausfullen|passwort|zaloguj|wypelnij|entrar|preencha|logga|inloggen)\b/iu
// "Yeah, sign in": the yes to an offer is not a site named "yeah".
const yes = /^(?:(?:yeah|yes|yep|yup|ya|sure(?: thing)?|alright|all right|right|fine|cool|great|perfect|go ahead|do it|well|so|then|and|ano|áno|jasné|jasne|hej) )+(?=\S)/
const mail = /(?<![\w.+-])[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g
const destination = /^[\p{L}\d][\p{L}\d._-]*(?: [\p{L}\d._-]+){0,3}$/u

// Correct action vocabulary only. Never fuzzy-match a host, app or account.
function oneEdit(word: string, verb: string) {
  if (Math.abs(word.length - verb.length) > 1) return false
  let i = 0
  while (i < word.length && word[i] === verb[i]) i++
  if (word.length !== verb.length)
    return word.slice(i + Number(word.length > verb.length)) === verb.slice(i + Number(verb.length > word.length))
  return word.slice(i + 1) === verb.slice(i + 1) ||
    (word[i] === verb[i + 1] && word[i + 1] === verb[i] && word.slice(i + 2) === verb.slice(i + 2))
}

function action(words: string) {
  const [word = '', ...args] = words.split(' ')
  const rest = args.join(' ')
  if (/^(?:signin|signinto|loginto)$/.test(word)) return 'login ' + rest
  if (/^(?:fillin|fillout|autofill)$/.test(word)) return 'fill ' + rest
  // Only repair a verb with a matching object. Never change a name or
  // promote a short, unrelated word like "logic" into a standalone login.
  if (/^(?:me )?in(?:to)?\b/.test(rest)) {
    if (word.startsWith('s') && oneEdit(word, 'sign')) return 'sign ' + rest
    if (word.startsWith('l') && oneEdit(word, 'log')) return 'log ' + rest
  }
  if (/^l/.test(word) && /(?:[ng]|ni)$/.test(word) && oneEdit(word, 'login')) return ('login ' + rest).trim()
  if (/^(?:in |out |this |the |my |it |that |form)/.test(rest)) {
    for (const verb of ['fill', 'complete', 'enter']) {
      if (word[0] === verb[0] && oneEdit(word, verb) && !/^(?:full|file|fall)$/.test(word)) return verb + ' ' + rest
    }
  }
  return words
}

function clean(text: string) {
  return text.toLowerCase().replace(/[,!?]+|\.(?=\s|$)/g, ' ')
    .replace(/\b(?:hey helm|helm|(?:hey )?tin[iy] ?hero|please|pls|plz|thanks|thank you|right now|now|quickly|real quick|just|for me|here|uh+|um+|er+|okay|ok|hey)\b/g, ' ')
    .replace(/\s+/g, ' ').trim().replace(yes, '').replace(/^(?:(?:can|could|would|will) you |i (?:want|need) you to )/, '')
    .replace(/ (?:then|again)$/, '')
}

function login(words: string): FillIntent | undefined {
  // "with my work account, sign me in", "use my work login for Atlas", "with the old school one"
  const word = '(?:(?!(?:with|using|as|my|the|our|for|on|in|to|into) )[\\p{L}\\d_-]+ )'
  const account = new RegExp('(?:^| )(?:(?:with|using|as) (?:my |the |our )?|my )(' + word + '{0,2}[\\p{L}\\d_-]+) (account|login|password|one|email)\\b', 'u').exec(words)
  // "as jo", "with jo@school.example". Never "with Google": that is another site's button.
  const person = account ? null : / (?:as (?:my |the )?([\p{L}\d_-]+)|(?:with|using) (thataddress))$/u.exec(words)
  const label = person ? person[1] ?? person[2] : account?.[1] === 'my' ? undefined : account?.[1]
  const rest = person ? words.replace(person[0], '')
    : account ? words.replace(account[0], /^(?:account|one|email)$/.test(account[2]!) ? ' ' : ' my ' + account[2]).replace(/ +/g, ' ').trim() : words
  const verb = /\b(?:log|sign) (?:me )?(?:into|in|on)(?: to)?\b|^login\b/
  let name: string
  if (verb.test(rest)) {
    const [before, after] = rest.split(verb)
    if (before?.trim() && after?.trim() && !/^(?:login|password|with my account)$/.test(after.trim())) return
    name = (before?.trim() || after?.trim() || '').replace(/^(?:with |using )?(?:my |the )?(?:account|password|login)(?: (?:on|for|at))?\b/, '').trim()
  } else {
    const use = /^(?:(?:enter|put|use|fill) (?:in )?(?:(?:my|the|saved) )*(?:password|login|credentials)(?: in)?|(?:my )?(?:password|login) (?:put in|enter|use))(?: (?:for|on|at|to) (.+))?$/.exec(rest.trim())
    if (!use) return
    name = use[1] ?? ''
  }
  name = name.replace(/^(?:(?:to|on|at|for|into|the|my) )+/, '').replace(/ (?:with|using) (?:my )?(?:login|password|account)$/, '')
  if (name && (!destination.test(name) || /\b(?:and|or|then|with|using|account|login|password|use|in)\b/.test(name))) return
  return { kind: 'login', name, label }
}

function form(words: string): FormIntent | undefined {
  const task = words.replace(/ (?:and |then |and then )(?:send|submit)(?: it| the form| this)?$/, '')
  if (/^(?:complete|fill) (?:it|this|that)$/.test(task)) return
  const send = task !== words
  const detail = /(?:^| )my (?:([\p{L}\d_-]+) )?(email|phone|address|name)\b/u.exec(task)
  const field = detail?.[2] as FormField | undefined
  const label = detail?.[1]
  const cleanTask = task.replace(/\bmy (?:[\p{L}\d_-]+ )?(email|phone|address|name)\b/u, 'my detail')
    .replace(/\b(?:details|info|information|personal details|personal information)\b/g, 'detail')
  const whole = /^(?:fill|complete) (?:in |out )?(?:(?:this|the|my|that) form|this|it|that|form)(?: in| out)?(?: (?:with|using) my detail)?(?: (?:but |and )?use my detail)?$/.test(cleanTask)
    || /^(?:this|the|that) form (?:fill (?:it )?(?:in|out)|complete)$/.test(cleanTask)
  if (!whole && !/^(?:(?:fill|put|enter|use|complete) (?:in |out )?my detail(?: in| out)?|my detail (?:put in|fill in|enter|use))$/.test(cleanTask)) return
  return { kind: 'form', send, label, field, only: !!field && !whole }
}

// Only ever called on the owner's sentence. Navigation is split off here,
// before a model sees anything. A classifier cannot invent navigation.
export function privateCommand(text: string, desktop = false): PrivateRequest | undefined {
  // One address names the account. It is taken out here and never goes further than this Mac.
  const named = text && text.length <= 300 ? text.match(mail) : null
  if (named) {
    if (named.length > 1) return
    const request = privateCommand(text.replace(mail, ' thataddress '), desktop)
    if (request?.intent.kind !== 'login' || request.intent.label !== 'thataddress') return
    return { ...request, intent: { ...request.intent, label: named[0].toLowerCase() } }
  }
  text = text?.replace(/\b(?:on|to|into) (?:this|the) (?:page|site|website)\b/i, 'here')
  if (!text || text.length > 300 || /[\r\n"'`„“”‘’«»<>@=:/\\{}]/.test(text) || discussion.test(text) || negative.test(text) || sensitive.test(text)) return
  const plain = text.normalize('NFD').replace(/\p{M}/gu, '')
  if (negative.test(plain) || /\b(?:neprihlas\w*|nevypln\w*|nikdy|kartu?|kart\w+|kod\w*|heslo je|ako|preco|strank\w*|obrazovk\w*|hovori|pise|ukaz\w*|prezrad\w*)\b/i.test(plain)) return
  let words = clean(text)
  const navigation = /^(?:open|launch|go to|navigate to|visit) (?:the )?(.+?) (?:and then|and|then) (.+)$/
  const nav = navigation.exec(words)
  const open = nav?.[1]
  if (open && (!destination.test(open) || /\b(?:and|then|or)\b/.test(open))) return
  words = action(nav?.[2] ?? words).trim()
    .replace(/\b(?:pasword|passwrod|passowrd)\b/g, 'password').replace(/\b(?:detials|deatils)\b/g, 'details')
    .replace(/\b(?:e-mail|e mail)\b/g, 'email').replace(/\bphone number\b/g, 'phone')
  const intent = login(words) ?? form(words)
  if (intent) {
    if (open && intent.kind === 'login') {
      if (intent.name && intent.name !== open) return
      intent.name = open
    }
    return { intent, open }
  }
  // An accented argument of a desktop command does not imply a login.
  // A separate, unrecognised clause after navigation can still be a private
  // instruction in another language. Never send that clause to the pilot.
  const clause = open ? words : navigation.exec(words.replace(/^use computer use (?:(?:to|and) )?/, ''))?.[2]
  const nonAsciiLetter = /(?=[^\x00-\x7f])\p{L}/u
  const checkLanguage = desktop
    ? clause && nonAsciiLetter.test(clause) && !computerCommand(clause)
    : nonAsciiLetter.test(words)
  if (possible.test(words) || foreign.test(words.normalize('NFD').replace(/\p{M}/gu, '')) || checkLanguage)
    return { intent: { kind: 'infer' }, open }
}
