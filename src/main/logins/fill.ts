import { setTimeout as sleep } from 'node:timers/promises'
import type { SecureTypeAction, SecureTypeResult } from '@shared/computer'
import type { LoginAsk } from '@shared/logins'
import type { Decided, FormIntent } from '@shared/private-command'
import { parse } from 'tldts'
import type { ComputerHelper } from '../computer/helper'
import type { ReflexBrain } from '../computer/live/provider'
import { looksLikeCardNumber, type AppInfo } from '../computer/safety'
import { bundle, matches, programOf, site } from './place'
import { address, meant, shows, titles } from './accounts'
import { code, normal, plan, signInCode, type Field } from './form'
import { resembles } from './lookalike'
import { restricted, type Records, type SavedLogin } from './store'
import { button, changed, frames, pages, press, Refused, samePage, unreadable, wrong, type Page } from './pages'
import { FillProtection, type Entry } from './protection'

const otp = 'Enter the code, then say go.'
const enterCode = 'Enter the code.'
const onPhone = 'Confirm it on your phone.'
const userField = /\b(?:user ?name|email|e mail|login|user id|meno|používateľ|používateľské meno)\b/
const never = /^(?:no(?:ne|pe)?|neither|stop|cancel|never ?mind|forget it)[.! ]*$/i
const signIn = /^(?:sign in|log in|login|sign me in|continue|next|ďalej|pokračovať|prihlásiť(?: sa)?|prihlásenie)$/
const opener = /^(?:sign in|log in|login|sign in to your account|log in to your account|prihlásiť(?: sa)?|prihlásenie)$/
const next = /^(?:next|continue|continue with e ?mail|ďalej|pokračovať)$/
const another = /^(?:use (?:another|a different) account|add account|sign in (?:to|with) (?:another|a different) account|použiť iný účet)$/
const phone = /\b(?:2|two)[- ]step verification\b|\bcheck your (?:phone|device|tablet)\b|\b(?:approve|confirm) (?:the |this |your )?(?:sign.?in|login|request|notification)\b|\bsent a (?:notification|push)\b|\btap yes\b|\boverenie v dvoch krokoch\b/i
// An address that still belongs to a sign-in. Leaving it is the sign that the user is in.
const entrance = /(?:^|[./_-])(?:log-?[io]n|sign-?in|sso|auth(?:enticate|entication|orize)?|oauth2?|accounts?|sessions?|challenge|verify|verification|2fa|mfa|otp|two-?(?:step|factor)\w*|checkpoint|identifier|password|pwd)(?:[./?_-]|$)/i
const send = /^(?:send|submit|send form|submit form|odoslať)$/
const rejected = /incorrect|couldn.t (?:find your [\w ]*account|sign you in)|doesn.t (?:exist|match)|invalid (?:login|password|credentials|user)|try again|wrong (?:password|user)|sign.in failed|error signing in|nesprávn|neplatn|skúste znova|prihlásenie zlyhalo/i
const words = (f: Field) => normal(f.words.join(' '))
const needsCode = (page: Page) => page.fields.some(f => !f.secure && signInCode.test(words(f)))
const passwords = (page: Page) => page.fields.filter(f => f.secure)
const wrongUser = 'The username here doesn’t match the saved account.'
const incomplete = 'The username didn’t finish appearing. I stopped before the password.'
const noForm = 'I don’t see a sign-in form here. Open the sign-in page and say “sign in”.'
const unsafe = 'I can’t use this as a sign-in form. Check the password and account fields.'
const foreign = 'This sign-in form is another site’s, shown inside the page. Open that site itself and say “sign in”.'
const failed = 'The page reported a sign-in error. Check the account and password.'
// The Mac helper counts letters as people see them, the Windows one counts characters.
const letters = (s: string) => process.platform === 'win32' ? Array.from(s).length : Array.from(new Intl.Segmenter().segment(s)).length
type Account = Pick<SavedLogin, 'id' | 'kind' | 'place' | 'username' | 'label'>
type Pending = {
  until: number
  pid: number
  accounts: Account[]
  code?: boolean
  /** The password already went to this page. It is never typed again for the same request. */
  submitted?: Pick<Page, 'web'>
  from?: Pick<Page, 'web' | 'address' | 'title' | 'tabs'>
  form?: { intent: FormIntent; address?: string }
}
export interface FillResult {
  line: string
  /** Nothing saved fits, or the site turned it down: Helm's own box can ask for it. */
  ask?: LoginAsk
  /** Waiting for a code or the phone. `watch` tells when the page moved on. */
  watch?: boolean
}
interface Context {
  helper: Pick<ComputerHelper, 'call'>
  app: AppInfo
  chatId: string
  signal: AbortSignal
  model?: ReflexBrain
  read(): Promise<Records>
  /** Asks before a filled form is sent. Missing = nothing waits for a card. */
  confirm?(): Promise<boolean>
  /** Set when a model started this and the chat asks for approval: the card names the checked site and account. */
  allow?(title: string): Promise<boolean>
}

function place(row: Account, app: AppInfo, page: Page) {
  return row.kind === 'site' ? !!page.address && matches(row.place, page.address) && ownFrames(page)
    : !page.address && !!bundle(programOf(app.bundleId)) && row.place === programOf(app.bundleId)
}
// A site may frame its own sign-in. Inside anybody else's page the user cannot see whose form it is.
function ownFrames(page: Page) {
  return page.around.every(p => !!p.address && !!site(p.address, true) && related(p.address, page.address))
}
function shortcut(row: Account, name: string, app: AppInfo) {
  if (!name) return true
  const key = name.toLowerCase()
  if (row.kind === 'app') return [app.name, row.place].some(s => s.toLowerCase() === key)
  return namedHost(row.place, key)
}
function namedHost(host: string, key: string) {
  const { domainWithoutSuffix } = parse(host, { allowPrivateDomains: true })
  return host === key || (!key.includes('.') && domainWithoutSuffix === key.replaceAll(' ', ''))
}

function single(list: Page[]) {
  if (list.length > 1) throw new Refused(frames)
  if (!list[0]) throw new Refused(unreadable)
  return list[0]
}

function loginPage(list: Page[], previous?: Page) {
  if (!list.length) throw new Refused(wrong)
  const same = previous && list.find(p => p.web === previous.web)
  if (same) return same
  const secure = list.filter(p => passwords(p).length)
  if (secure.length) return single(secure)
  const forms = list.filter(asks)
  return single(forms.length ? forms : list)
}

const controls = (page: Page) => [...page.buttons, ...page.links]
const everything = (page: Page) => page.text + ' ' + page.buttons.map(b => b.label).join(' ')
const chooser = (page: Page) => controls(page).some(c => another.test(normal(c.label)) || address(c.label))
/** The pages after a step. On Windows a page that moves on while it is read loses its parts at once: undefined, look again. */
async function later(ctx: Context): Promise<Page[] | undefined> {
  try { return await pages(ctx) } catch (e) {
    if (process.platform === 'win32' && e instanceof Refused && e.message === changed) return
    throw e
  }
}
/** The page asks for something a sign-in needs. */
const asks = (page: Page) => !!passwords(page).length || needsCode(page) || page.fields.some(f => userField.test(words(f)))
const look = (page: Page) => JSON.stringify([page.address, page.fields.map(f => [f.id, f.secure]), page.buttons.map(b => b.label), page.text])
const path = (page: Page) => { try { const u = new URL(page.address!); return u.host + u.pathname } catch { return '' } }
const atEntrance = (page: Page) => entrance.test(path(page))
const related = (a?: string, b?: string) => {
  const domain = (s?: string) => s && parse(s, { allowPrivateDomains: true }).domain
  return !!domain(a) && domain(a) === domain(b)
}

// What a sign-in page became. Read only, and only words, fields and the address.
function state(groups: Page[], from: Pick<Page, 'web'>, row: Account, app: AppInfo, ignore = '') {
  const same = groups.find(p => p.web === from.web)
  const scope = same ? [same] : groups
  if (scope.some(needsCode)) return 'code'
  if (scope.some(p => atEntrance(p) && phone.test(everything(p)) && !passwords(p).length)) return 'phone'
  if (scope.some(p => rejected.test(p.text) && p.text !== ignore)) return 'failed'
  const page = resultPage(groups, from, row, app)
  if (!page) return 'in'
  if (passwords(page).length) return atEntrance(page) ? 'password' : 'moved'
  return atEntrance(page) ? 'entrance' : 'in'
}

function signedIn(row: Account, app: AppInfo) {
  return 'Signed in to ' + (row.kind === 'app' ? app.name : row.place) + ' as ' + row.username.slice(0, 2) + '…'
}

// After submission, leaving the login frame is a result, never permission to
// act on a new site. A replaced frame can still show an error or code prompt.
function resultPage(groups: Page[], previous: Pick<Page, 'web'>, row: Account, app: AppInfo) {
  const same = groups.find(p => p.web === previous.web)
  if (same) return place(row, app, same) ? same : undefined
  const matching = groups.filter(p => place(row, app, p))
  if (matching.length === 1) return matching[0]
  const forms = matching.filter(p => needsCode(p) || passwords(p).length)
  return forms.length === 1 ? forms[0] : undefined
}

function validate(page: Page) {
  const secure = passwords(page)
  if (secure.length > 1 || page.fields.some(f => restricted(words(f)) ||
      (!f.secure && /password|passcode|heslo/.test(words(f)))) ||
      secure.some(f => f.disabled || /new password|confirm password|pin|passcode|nové heslo|potvrdiť heslo/.test(words(f))))
    throw new Refused(unsafe)
}

function username(page: Page) {
  const password = passwords(page)[0]
  // Fields follow document order within this web area. Ignore newsletter
  // boxes after the password and prefer the nearest preceding account field.
  const before = password ? page.fields.slice(0, page.fields.indexOf(password)) : page.fields
  const named = before.filter(f => !f.secure && !f.disabled && userField.test(words(f)))
  if (!password && named.length > 1) throw new Refused('I found more than one username field.')
  if (named.length || !password) return named.at(-1)
  const blanks = before.filter(f =>
    f.role === 'textfield' && !f.disabled && !f.value && !/search|secret|token/.test(words(f)))
  if (blanks.length === 1) return blanks[0]
}

async function click(ctx: Context, id: string) {
  ctx.signal.throwIfAborted()
  const result = await ctx.helper.call<{ done: number; failed?: unknown }>('act', {
    app: String(ctx.app.pid), snapshot: 'none', actions: [{ do: 'click', id }]
  })
  if (result.failed || result.done !== 1) throw new Refused('I couldn’t press the button. Check the page.')
}

export class PrivateFill extends FillProtection {
  private pending = new Map<string, Pending>()

  waiting(chatId: string) {
    const p = this.pending.get(chatId)
    return !!p && Date.now() < p.until
  }
  /** A short reply that belongs to the open question, so it never goes to a model. */
  answers(chatId: string, text: string) {
    const p = this.waiting(chatId) ? this.pending.get(chatId) : undefined
    if (!p) return false
    if (p.code || p.form) return /^(?:(?:ok(?:ay)?|yes|yeah),? )?(?:go(?: on| ahead)?|continue|done|stop|cancel)[.! ]*$/i.test(text.trim())
    return never.test(text) || meant(p.accounts, text).length > 0
  }
  forget(chatId: string) { this.pending.delete(chatId) }
  async run(ctx: Context, text: string, request: Decided): Promise<FillResult> {
    try {
      const result = await this.execute(ctx, text, request)
      return typeof result === 'string' ? { line: result } : result
    } catch (e) { return { line: e instanceof Refused ? e.message : 'I couldn’t finish the fill safely. Check the open page.' } }
  }

  /**
   * After "Enter the code": looks at the page now and then until it moved on. It never clicks, never types
   * and never reads the code. 'again' = the page now wants the password that was not typed yet.
   */
  async watch(ctx: Pick<Context, 'helper' | 'app' | 'chatId' | 'signal'>): Promise<{ line: string } | { again: string } | undefined> {
    const p = this.pending.get(ctx.chatId), row = p?.accounts[0], from = p?.from
    if (!p?.code || !row || !from) return
    const started = Date.now()
    let before = ''
    const over = (result?: { line: string } | { again: string }) => {
      if (this.pending.get(ctx.chatId) === p) this.forget(ctx.chatId)
      return result
    }
    while (Date.now() < p.until) {
      await sleep(Date.now() - started < 30000 ? 400 : 1000, undefined, { signal: ctx.signal }).catch(() => undefined)
      if (ctx.signal.aborted || this.pending.get(ctx.chatId) !== p) return
      let groups: Page[]
      try { groups = await pages(ctx) } catch (e) {
        if (e instanceof Error && /^Process \d+ is not running/.test(e.message)) return over()
        continue
      }
      // The user may be in another tab, fetching the code from the user's mail. That is not a sign-in.
      const own = groups.filter(g => g.web === from.web || related(g.address, from.address) || (!g.address && !from.address))
      const tabs = groups[0]?.tabs ?? []
      const elsewhere = !groups.some(g => g.web === from.web) && !!from.title && tabs.includes(from.title) && !groups.some(g => g.title === from.title)
      if (elsewhere) continue
      if (!own.length) {
        if (tabs.length && from.title && tabs.length >= from.tabs.length) return over({ line: signedIn(row, ctx.app) })
        continue
      }
      const now = state(own, own.some(g => g.web === from.web) ? from : own[0]!, row, ctx.app)
      const calm = own.map(look).join() === before
      before = own.map(look).join()
      if (now === 'password' || now === 'moved') {
        if (p.submitted) return over({ line: 'It wants the password again. Say “sign in” and I’ll fill it.' })
        if (calm) return over({ again: row.id })
      } else if (calm && (now === 'in' || now === 'entrance') && everything(own[0]!).trim()) return over({ line: signedIn(row, ctx.app) })
    }
    over()
  }

  private async typeFields(ctx: Context, page: Page, entries: Entry[], login = false) {
    const { app, helper, signal } = ctx
    if (entries.length > 30) throw new Refused('I can fill up to 30 fields at once.')
    const actions = entries.map(({ id, value }) => {
      if (!value || /[\x00-\x1f\x7f]/.test(value) || looksLikeCardNumber(value)) throw new Refused('I can’t fill that value.')
      return { do: 'type', id, text: value, words: page.fields.find(f => f.id === id)!.words }
    })
    signal.throwIfAborted()
    // Start covering the page before the first event, including partial batches.
    this.remember(ctx, page, entries)
    const result = await helper.call<{ done: number; failed?: unknown }>('act', {
      app: String(app.pid), snapshot: 'none', actions,
      privateForm: page.address ? { address: page.address } : { bundle: programOf(app.bundleId) }
    }).catch(e => {
      if (e instanceof Error && e.message === 'NO_FIELD_FOCUS') throw new Refused('I couldn’t focus the text field.')
      if (e instanceof Error && e.message === 'VALUE_PENDING' && login) throw new Refused(incomplete)
      throw new Refused(changed)
    })
    if (result.failed || result.done !== actions.length) throw new Refused(changed)
  }

  private async verify(ctx: Context, page: Page, entries: Entry[], login = false) {
    const end = performance.now() + 750
    do {
      const current = (await pages(ctx)).find(p => samePage(p, page))
      if (!current) throw new Refused(changed)
      if (entries.every(e => current.fields.some(f => f.id === e.id && !f.secure && f.value === e.value))) return current
      await sleep(16, undefined, { signal: ctx.signal })
    } while (performance.now() < end)
    throw new Refused(login ? incomplete : 'I couldn’t verify every field. Check the form before sending.')
  }

  private async form(ctx: Context, page: Page, intent: FormIntent, records: Records) {
    if (!records.details.length) return 'Add your details in Settings first.'
    if (page.fields.some(f => code.test(words(f)) && !f.value)) {
      this.pending.set(ctx.chatId, { pid: ctx.app.pid!, until: Date.now() + 180000, accounts: [], form: { intent, address: page.address } })
      return otp
    }
    const planEntries = await plan(page.fields, records.details, intent, ctx.model, ctx.signal)
    const skipped: string[] = [], entries: Entry[] = []
    for (const [i, { field, detail }] of planEntries.entries()) {
      if (detail) entries.push({ id: field.id, value: detail.value, kind: detail.kind.toLowerCase() })
      else if (!field.value) skipped.push(field.words[0]?.match(/^[\p{L} -]{1,34}$/u)?.[0] ?? 'field ' + (i + 1))
    }
    const count = entries.length
    let line = 'Filled ' + count + (count === 1 ? ' field.' : ' fields.')
    if (skipped.length) line += ' Left blank: ' + skipped.join(', ') + '.'
    if (!count) return line
    await this.typeFields(ctx, page, entries)
    const current = await this.verify(ctx, page, entries)
    const submit = await button(ctx, current, send)
    if (!submit || !page.buttons.some(b => b.id === submit.id && b.label === submit.label)) return line
    if (!intent.send) {
      // Without a card, only a send the request itself was read as goes out.
      if (!(ctx.confirm ? await ctx.confirm() : intent.guessed)) return line + ' I didn’t send it.'
      const fresh = (await pages(ctx)).find(p => samePage(p, page))
      if (!fresh || entries.some(e => !fresh.fields.some(f => f.id === e.id && !f.secure && f.value === e.value)) ||
          (await button(ctx, fresh, send))?.id !== submit.id) return line + ' The form changed. I didn’t send it.'
    }
    await click(ctx, submit.id)
    return line + ' Pressed ' + submit.label + '.'
  }

  private async password(ctx: Context, page: Page, id: string, row: SavedLogin) {
    const action: SecureTypeAction = {
      do: 'type', id, secure: true, submit: true, text: row.password,
      expect: row.kind === 'site' ? { host: row.place } : { bundle: row.place }
    }
    ctx.signal.throwIfAborted()
    this.remember(ctx, page, [{ id, value: row.password, kind: 'password' }])
    const result = await ctx.helper.call<SecureTypeResult>('act', { app: String(ctx.app.pid), actions: [action] })
      .catch(e => {
        if (e instanceof Error && e.message === 'NO_FIELD_FOCUS') throw new Refused('I couldn’t keep focus on the password field.')
        throw new Refused('I couldn’t verify the password field and its destination before typing.')
      })
    if (result.submitted !== true || result.typed !== true || result.characters !== letters(row.password))
      throw new Refused('I couldn’t confirm the password was filled. I didn’t sign in.')
  }

  /** The page after a step, once it changed and asks for something, or as it is after a few seconds. */
  private async settle(ctx: Context, before: Page, fits: (p: Page) => boolean) {
    const was = look(before), end = performance.now() + 5000
    let page = before
    do {
      await sleep(50, undefined, { signal: ctx.signal })
      const now = await later(ctx)
      if (!now) continue
      page = loginPage(now.filter(fits), before)
      if (look(page) !== was && (asks(page) || chooser(page) || rejected.test(page.text) ||
          (atEntrance(page) && phone.test(everything(page))))) return page
    } while (performance.now() < end)
    return page
  }

  private async execute(ctx: Context, text: string, request: Decided): Promise<string | FillResult> {
    const { app, helper, signal, chatId } = ctx
    let intent = request.intent.kind === 'resume' ? undefined : request.intent
    const pending = !intent && this.waiting(chatId) ? this.pending.get(chatId) : undefined
    this.forget(chatId)
    if (!app.pid || (!intent && !pending) || (pending && pending.pid !== app.pid)) return changed
    if (pending && never.test(text)) return 'Okay.'
    const ping = await helper.call<{ version: string; capabilities?: { logins?: boolean } }>('ping')
    // A Windows version is not a Mac version number: that helper says itself that it can.
    if (!(Number(ping.version) >= 8) && ping.capabilities?.logins !== true) return 'Update Tinihero Computer to version 8 to fill saved logins and details.'
    let groups = await pages(ctx)
    if (pending?.form) intent = pending.form.intent
    let records: Records
    try { records = await ctx.read() } catch (e) { return e instanceof Error ? e.message : unreadable }
    if (intent?.kind === 'form') {
      const candidates = groups.filter(p => p.fields.length && (!pending?.form || pending.form.address === p.address))
      const page = single(candidates)
      const host = page.address && site(page.address, true)
      if (request.open && (host ? !namedHost(host, request.open) : app.name.toLowerCase() !== request.open)) return wrong
      return this.form(ctx, page, intent, records)
    }

    const name = intent?.name.toLowerCase() ?? ''
    const isNamed = (p: Page) => {
      const host = p.address && site(p.address, true)
      return ownFrames(p) && (!name || (host ? namedHost(host, name) : app.name.toLowerCase() === name))
    }
    const fits = (l: Account) => groups.some(p => place(l, app, p))
    let label = intent?.label?.toLowerCase() ?? ''
    let known: Account[] = pending ? pending.accounts : records.logins.filter(l => shortcut(l, name, app))
    if (name && !known.some(fits) && !groups.some(isNamed)) {
      // "Sign in to school" may name the account, never another site.
      const here = records.logins.filter(fits)
      if (request.open || label || !meant(here, name).length) return wrong
      known = here
      label = name
    }
    if (pending?.code) {
      // The site may already have accepted the code before the owner said go.
      const account = pending.accounts[0]!
      const now = state(groups, pending.submitted ?? pending.from!, account, app)
      if (now === 'in' || now === 'entrance') return signedIn(account, app)
      if (now === 'code') {
        const page = groups.find(p => place(account, app, p) && needsCode(p))
        const verify = page && await button(ctx, page, /^(?:verify|continue|next|sign in|overiť|ďalej|pokračovať)$/)
        if (!verify) return this.wait(ctx, account, page, pending.submitted)
        await click(ctx, verify.id)
        return this.result(ctx, page, account, pending.submitted ?? page, true)
      }
      if (now === 'phone') return this.wait(ctx, account, groups.find(p => p.web === pending.from?.web) ?? groups[0], pending.submitted, true)
      if (now === 'failed') return failed
      if (pending.submitted) return 'I couldn’t confirm sign-in.'
    }

    if (groups.some(p => !ownFrames(p) && asks(p)) && !groups.some(p => ownFrames(p) && asks(p))) return foreign
    // A page that only offers "Sign in" first. Pressing it is what the user asked for.
    const mine = () => known.some(fits) ? groups.filter(p => known.some(l => place(l, app, p))) : groups.filter(isNamed)
    if (!groups.some(p => asks(p) || chooser(p))) {
      const page = mine()[0]
      const links = page?.links.filter(l => opener.test(normal(l.label))) ?? []
      const door = page && (await button(ctx, page, opener) ?? await press(ctx, links.slice(0, 1), 'AXLink'))
      if (door) {
        await click(ctx, door.id)
        const end = performance.now() + 5000
        do {
          await sleep(80, undefined, { signal })
          groups = await pages(ctx)
        } while (performance.now() < end && !groups.some(p => asks(p) || chooser(p)))
      }
      if (!groups.some(p => asks(p) || chooser(p))) return noForm
      // The page wrote that link. It may not pick which of the user's sites the user signs in to.
      const landed = door && groups.find(p => ownFrames(p) && (asks(p) || chooser(p)))
      if (landed?.address && !related(landed.address, page!.address))
        return 'That opened another site, ' + site(landed.address, true) + '. If that’s right, say “sign in” again.'
    }
    let page = loginPage(mine())
    const host = page.address && site(page.address, true)
    if (!host && !bundle(programOf(app.bundleId))) return noForm
    const rows = known.filter(l => place(l, app, page))
    const onPage = (p: Page) => username(p)?.value || (passwords(p).length ? address(everything(p)) : '') || ''
    const ask = (user: string, line: string, rejectedHere?: boolean): FillResult => ({ line, ask: {
      kind: host ? 'site' : 'app', place: host ? host.replace(/^www\.(?=[^.]+\.)/, '') : programOf(app.bundleId), name: host ? host.replace(/^www\./, '') : app.name,
      username: user, rejected: rejectedHere,
      resembles: host ? resembles(host, records.logins.filter(l => l.kind === 'site').map(l => l.place)) : undefined } })
    const where = host ? host.replace(/^www\./, '') : app.name
    if (!rows.length) return ask(/@/.test(label) ? label : onPage(page), 'I don’t have a login for ' + where + ' yet.')

    // Which account: the one the user named, else the one the page already chose, else one short question.
    const said = pending && !pending.code ? text : host && namedHost(host, label) ? '' : label
    const question = () => {
      this.pending.set(chatId, { pid: app.pid!, until: Date.now() + 90000,
        accounts: rows.map(({ id, kind, place, username, label }) => ({ id, kind, place, username, label })) })
      return 'Which account? ' + titles(rows).join(' or ') + '?'
    }
    const chosen = onPage(page)
    const choices = request.id ? rows.filter(l => l.id === request.id) : said ? meant(rows, said)
      : chosen ? rows.filter(l => l.username.toLowerCase() === chosen.toLowerCase()) : rows
    if (choices.length !== 1) {
      if (said && !choices.length && !pending) {
        if (rows.length > 1 && !/@/.test(said)) return question()
        return ask(/@/.test(said) ? said : '', 'I don’t have that login for ' + where + ' yet.')
      }
      return !said && chosen && !choices.length ? ask(chosen, 'I don’t have that login for ' + where + ' yet.') : question()
    }
    const row = records.logins.find(l => l.id === choices[0]!.id)
    if (!row) return changed
    if ([row.password, row.username].some(value => !value || /[\x00-\x1f\x7f]/.test(value) || looksLikeCardNumber(value)))
      return 'I can’t fill that login.'
    const same = (value: string) => value.toLowerCase() === row.username.toLowerCase()
    if (ctx.allow) {
      if (!await ctx.allow('Sign in to ' + (row.kind === 'app' ? app.name : host) + ' as ' + row.username.slice(0, 2) + '…?')) return 'I didn’t sign in.'
      // The page had all that time to become another one.
      const now = (await pages(ctx)).find(p => samePage(p, page) && place(row, app, p))
      if (!now || look(now) !== look(page)) return changed
    }

    // The address, Next, the account list, the password: one step at a time, as many as the site has.
    let given = false
    for (let step = 0; ; step++) {
      if (step && rejected.test(page.text)) return ask(row.username, failed, true)
      if (needsCode(page)) return this.wait(ctx, row, page)
      if (step && atEntrance(page) && !asks(page) && phone.test(everything(page))) return this.wait(ctx, row, page, undefined, true)
      if (page.fields.length) validate(page)
      if (step > 5) return 'I couldn’t find the password field.'
      const user = username(page), secure = passwords(page)[0]
      let move: { id: string } | undefined
      if (secure) {
        if (user?.value && !same(user.value)) return wrongUser
        if (user || given || shows(everything(page), row.username)) break
        const shown = address(everything(page))
        if (!shown && rows.length === 1 && host) break
        // The page already chose somebody else. Its own chip leads back to the list.
        move = shown ? await press(ctx, page.buttons.filter(b => address(b.label) && /\b(?:switch|change|selected)\b/i.test(b.label)), 'AXButton') : undefined
        if (!move) return shown ? wrongUser : 'I couldn’t verify the username on this page.'
      } else if (!user) {
        const list = (re: (label: string) => boolean) => [page.buttons.filter(b => re(b.label)), page.links.filter(l => re(l.label))] as const
        for (const re of [(s: string) => shows(s, row.username), (s: string) => another.test(normal(s))]) {
          const [buttons, links] = list(re)
          move = await press(ctx, buttons, 'AXButton') ?? await press(ctx, links, 'AXLink')
          if (move) break
        }
        if (!move) return step ? 'I couldn’t find the password field.' : noForm
        given = shows(controls(page).find(c => c.id === move!.id)!.label, row.username)
      } else {
        if (user.value && !same(user.value)) return wrongUser
        move = await button(ctx, page, next)
        if (!move) return 'I couldn’t find a single Next button for the username.'
        if (!user.value) {
          const entries = [{ id: user.id, value: row.username, kind: 'username' }]
          await this.typeFields(ctx, page, entries, true)
          page = await this.verify(ctx, page, entries, true)
          if ((await button(ctx, page, next))?.id !== move.id) return changed
        }
        given = true
      }
      const was = page
      await click(ctx, move.id)
      page = await this.settle(ctx, page, p => place(row, app, p))
      if (look(page) === look(was)) return 'The page didn’t move on. Check it and say “sign in” again.'
    }
    const user = username(page), initial = passwords(page)[0]!
    if (user && !user.value) {
      const entries = [{ id: user.id, value: row.username, kind: 'username' }]
      await this.typeFields(ctx, page, entries, true)
      page = await this.verify(ctx, page, entries, true)
    }
    validate(page)
    const password = passwords(page)[0]
    if (!password) return 'I couldn’t find the password field.'
    if (initial.id !== password.id || words(initial) !== words(password)) return changed
    await this.password(ctx, page, password.id, row)
    const result = await this.result(ctx, page, row, page)
    return result === failed ? ask(row.username, failed, true) : result
  }

  private wait(ctx: Context, row: Account, page: Page | undefined, submitted?: Pick<Page, 'web'>, approve = false): FillResult {
    const { id, kind, place, username, label } = row
    this.pending.set(ctx.chatId, { pid: ctx.app.pid!, until: Date.now() + 180000, accounts: [{ id, kind, place, username, label }], code: true, submitted,
      from: page && { web: page.web, address: page.address, title: page.title, tabs: page.tabs } })
    return { line: approve ? onPhone : enterCode, watch: !!page }
  }

  // What came of it, for up to three seconds. Never a second password.
  private async result(ctx: Context, submitted: Page, row: Account, from: Pick<Page, 'web'>, afterCode = false): Promise<string | FillResult> {
    const { app, signal } = ctx
    const start = performance.now()
    const spent = () => performance.now() - start
    let fallback = !afterCode, still = '', since = 0, now = ''
    let page: Page | undefined
    do {
      await sleep(spent() < 200 ? 35 : 140, undefined, { signal })
      const groups = await later(ctx)
      // It moved on, so its button is never pressed again.
      if (!groups) { fallback = false; page = undefined; continue }
      // An error that was already there before this attempt gets a moment to go away.
      now = state(groups, from, row, app, spent() < 1500 ? submitted.text : '')
      page = resultPage(groups, from, row, app)
      if (now === 'code' || now === 'phone') {
        if (afterCode && spent() < 2000) continue
        return this.wait(ctx, row, groups.find(p => needsCode(p) || phone.test(everything(p))), { web: from.web }, now === 'phone')
      }
      if (now === 'failed') return failed
      if (now === 'in' && !page?.truncated) return signedIn(row, app)
      if (!page) continue
      if (page.address !== submitted.address && now === 'moved') return signedIn(row, app)
      if (now === 'entrance' && !page.truncated) {
        // A sign-in address without a form: the next step may still be loading.
        const seen = look(page)
        if (seen !== still) { still = seen; since = performance.now() }
        else if (everything(page).trim() && performance.now() - since >= 450) return signedIn(row, app)
        continue
      }
      // Only a completely unchanged form may need a button. Never retry
      // after a validation error, a spinner, a navigation or an OTP prompt.
      if (fallback && (page.truncated || !samePage(submitted, page) || page.text !== submitted.text ||
          JSON.stringify(page.fields) !== JSON.stringify(submitted.fields) ||
          JSON.stringify(page.buttons) !== JSON.stringify(submitted.buttons))) fallback = false
      if (fallback && spent() >= 750) {
        fallback = false
        const submit = await button(ctx, page, signIn)
        if (submit) await click(ctx, submit.id)
      }
    } while (spent() < 3000)
    if (now === 'entrance' && !page?.truncated) return signedIn(row, app)
    return page && passwords(page).length ? 'The password field is still there. I couldn’t confirm sign-in.' : 'I couldn’t read the full result of the sign-in.'
  }
}
