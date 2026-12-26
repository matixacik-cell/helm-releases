/**
 * The watchers: code checks, the AI only wakes on a hit. Each check gets the
 * watch and what it remembered last time, and returns the new memory plus a hit (or none).
 * Network, `gh` and the email connector come in as functions, so tests use fakes.
 *
 * - site: an HTTP GET. Two failures in a row = down (one blip never wakes the AI); it fires
 *   once per outage and says so again only after the site came back.
 * - github: `gh api` lists the newest issues and pull requests; the first check only sets the
 *   baseline (old ones never wake it), later ones fire for numbers above it.
 * - email: the dot's mail connector searches for mail from the senders; the first check sets
 *   the baseline, later ones fire for message ids not seen before.
 */
import { DOT_TRIGGER_OPEN } from '@shared/dot-words'
import type { DotWatch, DotWatchState } from '@shared/dots'
import { DotConnectorSignedOut } from './mcp-call'

export interface WatchHit {
  /** The divider's words in the dot's chat. */
  label: string
  /** What the AI is told (the facts the code found + the task). */
  text: string
}

export interface WatchResult {
  state: DotWatchState
  hit?: WatchHit
  signedOut?: string
}

export interface WatchDeps {
  /** GET a URL: the status, or null when it did not answer (timeout, DNS, refused). */
  get(url: string, timeoutMs: number): Promise<number | null>
  /** Run `gh` with these arguments: stdout, or throw with a short sentence. */
  gh(args: string[]): Promise<string>
  /** Search the dot's mail connector: the raw text of the search tool's answer. Throws a sentence. */
  searchMail(dotConnectors: string[], query: string, readOnly?: true): Promise<string>
  now(): number
}

const trigger = (what: string, task: string, facts: string) =>
  `${DOT_TRIGGER_OPEN} ${what}. Do the task and briefly report what you did. The usual approvals still apply.)\n\n${facts}\n\nYour task: ${task}`

export function siteUrl(target: string): string {
  const t = target.trim()
  return /^https?:\/\//i.test(t) ? t : `https://${t}`
}

const hostOf = (target: string) => siteUrl(target).replace(/^https?:\/\//i, '').replace(/\/$/, '')

export async function checkSite(w: DotWatch, s: DotWatchState, d: WatchDeps): Promise<WatchResult> {
  const now = d.now()
  let status: number | null = null
  try {
    status = await d.get(siteUrl(w.target), 15_000)
  } catch {
    status = null
  }
  const ok = status !== null && status < 500
  if (ok) {
    const { problem: _p, ...rest } = s
    return { state: { ...rest, fails: 0, down: false, lastCheck: now } }
  }
  const fails = (s.fails ?? 0) + 1
  const problem = status === null ? 'It did not answer.' : `It answered with error ${status}.`
  const state: DotWatchState = { ...s, fails, lastCheck: now, problem }
  if (fails < 2 || s.down) return { state }
  const host = hostOf(w.target)
  return {
    state: { ...state, down: true, lastHit: now },
    hit: { label: `${host} stopped answering`, text: trigger(`${host} is down`, w.task, `${siteUrl(w.target)} failed twice in a row, about 5 minutes apart. Last check: ${problem}`) }
  }
}

interface GhItem {
  number: number
  title: string
  url: string
  pr: boolean
  author: string
}

export function parseGhIssues(json: string): GhItem[] {
  let raw: unknown
  try {
    raw = JSON.parse(json)
  } catch {
    throw new Error('GitHub answered with something Tinihero could not read.')
  }
  if (!Array.isArray(raw)) throw new Error('GitHub answered with something Tinihero could not read.')
  return raw
    .filter((x): x is Record<string, unknown> => typeof x === 'object' && x !== null && typeof (x as { number?: unknown }).number === 'number')
    .map((x) => ({
      number: x.number as number,
      title: typeof x.title === 'string' ? x.title : '',
      url: typeof x.html_url === 'string' ? x.html_url : '',
      pr: typeof x.pull_request === 'object' && x.pull_request !== null,
      author: typeof (x.user as { login?: unknown } | undefined)?.login === 'string' ? ((x.user as { login: string }).login) : ''
    }))
}

export async function checkGithub(w: DotWatch, s: DotWatchState, d: WatchDeps): Promise<WatchResult> {
  const now = d.now()
  let items: GhItem[]
  try {
    items = parseGhIssues(await d.gh(['api', `repos/${w.target}/issues?state=open&sort=created&direction=desc&per_page=30`]))
  } catch (err) {
    return { state: { ...s, lastCheck: now, problem: err instanceof Error ? err.message : 'GitHub could not be reached.' } }
  }
  const top = items.reduce((m, i) => Math.max(m, i.number), 0)
  const { problem: _p, ...rest } = s
  if (s.seen === undefined) return { state: { ...rest, seen: top, lastCheck: now } }
  const want = w.github ?? { issues: true, prs: true }
  const fresh = items.filter((i) => i.number > s.seen! && (i.pr ? want.prs : want.issues)).sort((a, b) => a.number - b.number)
  const state: DotWatchState = { ...rest, seen: Math.max(s.seen, top), lastCheck: now }
  if (!fresh.length) return { state }
  const first = fresh[0]!
  const word = (i: GhItem) => (i.pr ? 'pull request' : 'issue')
  const label = fresh.length === 1 ? `New ${word(first)} #${first.number} in ${w.target}: ${first.title}` : `${fresh.length} new issues and pull requests in ${w.target}`
  const facts = fresh.map((i) => `- ${word(i)} #${i.number} "${i.title}"${i.author ? ` by ${i.author}` : ''} ${i.url}`).join('\n')
  return { state: { ...state, lastHit: now }, hit: { label, text: trigger(`new on GitHub in ${w.target}`, w.task, `New since the last check:\n${facts}`) } }
}

/** The senders as a Gmail search: `from:(a OR @b.com)` limited to the last two days. */
export function mailQuery(target: string): string {
  const senders = target
    .split(/[,\s]+/)
    .map((x) => x.trim())
    .filter(Boolean)
  return `from:(${senders.join(' OR ')}) newer_than:2d`
}

interface Mail {
  id: string
  from: string
  subject: string
}

/** Message ids (+ sender and subject when given) from a mail search's answer, whatever its exact shape. */
export function parseMail(text: string): Mail[] {
  const out = new Map<string, Mail>()
  const visit = (v: unknown): void => {
    if (Array.isArray(v)) return v.forEach(visit)
    if (typeof v !== 'object' || v === null) return
    const o = v as Record<string, unknown>
    const id = typeof o.id === 'string' ? o.id : typeof o.messageId === 'string' ? o.messageId : typeof o.threadId === 'string' ? o.threadId : ''
    const from = typeof o.from === 'string' ? o.from : typeof o.sender === 'string' ? o.sender : ''
    const subject = typeof o.subject === 'string' ? o.subject : typeof o.snippet === 'string' ? o.snippet : ''
    if (id && (from || subject)) out.set(id, { id, from, subject })
    for (const x of Object.values(o)) if (typeof x === 'object') visit(x)
  }
  try {
    visit(JSON.parse(text))
  } catch {
    for (const m of text.matchAll(/\b(?:id|messageId|threadId)["']?\s*[:=]\s*["']?([A-Za-z0-9_-]{6,})/g)) out.set(m[1]!, { id: m[1]!, from: '', subject: '' })
  }
  return [...out.values()]
}

export async function checkEmail(w: DotWatch, s: DotWatchState, d: WatchDeps, connectors: string[]): Promise<WatchResult> {
  const now = d.now()
  let mail: Mail[]
  try {
    const query = mailQuery(w.target)
    mail = parseMail(await (w.timerId ? d.searchMail(connectors, query, true) : d.searchMail(connectors, query)))
  } catch (err) {
    return {
      state: { ...s, lastCheck: now, problem: err instanceof Error ? err.message : 'The mail connector could not be reached.' },
      ...(err instanceof DotConnectorSignedOut ? { signedOut: err.app } : {})
    }
  }
  const { problem: _p, ...rest } = s
  const ids = mail.map((m) => m.id)
  if (s.seenIds === undefined) return { state: { ...rest, seenIds: ids.slice(0, 200), lastCheck: now } }
  const known = new Set(s.seenIds)
  const fresh = mail.filter((m) => !known.has(m.id))
  const state: DotWatchState = { ...rest, seenIds: [...new Set([...ids, ...s.seenIds])].slice(0, 200), lastCheck: now }
  if (!fresh.length) return { state }
  const first = fresh[0]!
  const who = first.from.replace(/<.*>/, '').trim() || first.from
  const label = fresh.length === 1 ? `New email${who ? ` from ${who}` : ''}${first.subject ? `: ${first.subject}` : ''}` : `${fresh.length} new emails from ${w.target}`
  const facts = fresh.map((m) => `- ${m.from || 'unknown sender'}: "${m.subject}" (message id ${m.id})`).join('\n')
  return { state: { ...state, lastHit: now }, hit: { label, text: trigger(`new email from ${w.target}`, w.task, `New mail (read it with your mail connector):\n${facts}`) } }
}

export function checkWatch(w: DotWatch, s: DotWatchState, d: WatchDeps, connectors: string[]): Promise<WatchResult> {
  if (w.kind === 'site') return checkSite(w, s, d)
  if (w.kind === 'github') return checkGithub(w, s, d)
  return checkEmail(w, s, d, connectors)
}
