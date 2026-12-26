import type { EngineEvent } from '@shared/engine'
import { outline } from '@shared/live-voice'
import { looksLikeCardNumber } from '../safety'
import { excerpt, privateInput } from './call-memory'
import type { LiveTrace } from './timing'
import type { Outcome, Watch } from './window-watch'
import type { WindowRef } from './window-tools'

type State = 'waiting' | 'running' | 'finished' | 'failed' | 'stopped' | 'cancelled'

export interface Job {
  id: string
  /** The number of the spoken turn. The fast model names a job by it. */
  number: number
  words: string
  trace: LiveTrace
  /** A window the user asked to be told about. Nothing the chat does touches it. */
  watch?: Watch
  terminal?: WindowRef
  outcome?: Outcome
  state: State
  since: number
  ended?: number
  result?: string
  files?: string[]
  reason?: string
  last?: string
  /** Last turn of the call that was over when this ended. */
  after?: number
  /** The line to say, and how many later exchanges it took into account. */
  line?: string
  basis?: number
  heard?: string
  tries: number
  /** What was reported. An empty string means the user didn't need to hear it. */
  told?: string
  /** The chat has answered with something. */
  begun?: boolean
}

const open = (job: Job) => job.state === 'waiting' || job.state === 'running'

// Everything known about spoken work in the chat. Only events from the chat's
// own model reach it, so a step or an outcome here is never a guess. Outlives
// a dropped connection, and the end of a call while the chat is still working.
export class Jobs {
  readonly list: Job[] = []
  /** Messages about a job that the running turn still has to receive. */
  private readonly notes = new Set<string>()
  /** The running turn began with a typed message. */
  typed = false
  private texts: string[] = []
  private files: string[] = []
  private step?: string
  private error?: string
  private approval?: { id: string; title: string }
  private quiet = false
  private readonly plan = new Map<string, boolean>()

  constructor(readonly chatId: string) {}

  get waiting() { return this.list.filter(j => j.state === 'waiting') }
  get running() { return this.list.filter(j => j.state === 'running' && !j.watch && !j.terminal) }
  get watches() { return this.list.filter(j => j.state === 'running' && j.watch) }
  get terminals() { return this.list.filter(j => j.state === 'running' && j.terminal) }
  get open() { return this.list.filter(j => open(j) && !j.terminal) }
  get untold() {
    return this.list.filter(j => (j.state === 'finished' || j.state === 'failed' || j.state === 'stopped') && j.told === undefined)
      .sort((a, b) => a.ended! - b.ended!)
  }

  owns(id: string) { return this.notes.has(id) || this.waiting.some(j => j.id === id) }

  add(id: string, number: number, words: string, trace: LiveTrace) {
    this.push({ id, number, words, trace, state: 'waiting', since: Date.now(), tries: 0 })
  }

  private push(job: Job) {
    this.list.push(job)
    if (this.list.length > 16) {
      const old = this.list.findIndex(j => !open(j))
      if (old >= 0) this.list.splice(old, 1)
    }
  }

  follow(id: string, number: number, words: string, trace: LiveTrace, watch: Watch) {
    this.push({ id, number, words, trace, watch, state: 'running', since: Date.now(), tries: 0 })
  }

  shell(id: string, number: number, words: string, trace: LiveTrace, window: WindowRef) {
    const job: Job = { id, number, words, trace, terminal: { ...window }, state: 'running', since: Date.now(), tries: 0 }
    this.push(job)
    return job
  }

  shellEnded(job: Job, code?: number) {
    job.state = code === 0 ? 'finished' : 'failed'
    job.ended = Date.now()
    job.reason = code === undefined ? 'Exit status unavailable.' : code === 0 ? undefined : 'Exit code ' + code + '.'
    const name = 'the command in terminal ' + (job.terminal?.n ?? 1)
    job.result = code === undefined ? 'I couldn’t confirm the result of ' + name + '.'
      : 'The command in terminal ' + (job.terminal?.n ?? 1) + (code === 0 ? ' finished successfully.' : ' failed with exit code ' + code + '.')
  }

  ended(job: Job, outcome: Outcome) {
    Object.assign(job, { state: outcome.state, outcome, ended: Date.now(), result: outcome.lines.join('\n') || undefined })
  }

  note(id: string) { this.notes.add(id) }

  start(id: string) {
    this.notes.delete(id)
    const job = this.waiting.find(j => j.id === id)
    if (!job) return
    if (!this.running.length) this.reset()
    job.state = 'running'
    job.trace.mark('chat_request', 'brain')
  }

  private reset() {
    this.texts = []
    this.files = []
    this.step = this.error = this.approval = undefined
    this.quiet = false
    this.plan.clear()
  }

  fail(id: string, reason: string) {
    this.notes.delete(id)
    const job = this.waiting.find(j => j.id === id)
    if (job) Object.assign(job, { state: 'failed', reason, ended: Date.now() })
    return job
  }

  cancel(job: Job) {
    if (open(job)) Object.assign(job, { state: 'cancelled', ended: Date.now(), told: '' })
  }

  /** The chat already holds whatever ended while nobody was on the call. */
  leave() {
    for (const job of this.watches) this.cancel(job)
    for (const job of this.terminals) job.told = ''
    for (const job of this.untold) job.told = ''
  }

  /** Follow the chat's own turn. Returns the jobs that just ended. */
  event(e: EngineEvent): Job[] {
    if (e.type === 'steered') this.start(e.steerId)
    const jobs = this.running
    if (e.type === 'turn-done') this.typed = false
    if (!jobs.length) return []
    if (e.type === 'waiting') this.quiet = !!e.wait
    // How long the way through the chat takes: its first sign of work and each
    // step. A picture it gets has a line of its own.
    for (const job of jobs) {
      if (!job.begun && (e.type === 'tool-start' || e.type === 'text-delta')) {
        job.begun = true
        job.trace.mark('chat_first_output', 'brain')
      }
      if (e.type === 'tool-start') job.trace.mark('chat_step', 'brain')
    }
    switch (e.type) {
      case 'message-done':
        if (e.text.trim()) this.texts.push(excerpt(e.text.trim(), 6000))
        if (this.texts.length > 12) this.texts.shift()
        break
      case 'plan':
        this.texts.push(excerpt(e.text.trim(), 6000))
        break
      case 'tool-start': this.step = e.title; break
      case 'tool-end': if (e.title) this.step = e.title; break
      case 'error': this.error = e.message; break
      case 'changes': this.files = e.files.slice(0, 8).map(f => f.name); break
      case 'approval-request': this.approval = { id: e.requestId, title: e.title }; break
      case 'approval-done': if (this.approval?.id === e.requestId) this.approval = undefined; break
      case 'todos':
        if (e.mode === 'replace') this.plan.clear()
        for (const item of e.items) {
          if (item.status === 'removed') this.plan.delete(item.id)
          else if (item.status || !this.plan.has(item.id)) this.plan.set(item.id, item.status === 'done')
        }
        break
      case 'turn-done': {
        // The last message carries the answer. Earlier ones only fill the space left.
        let result = ''
        for (const text of [...this.texts].reverse()) {
          if (result && result.length + text.length > 6000) break
          result = result ? text + '\n\n' + result : text
        }
        for (const job of jobs) {
          if (e.reason === 'cancelled') { this.cancel(job); continue }
          Object.assign(job, {
            state: e.reason === 'error' ? 'failed' : 'finished', ended: Date.now(),
            result: result || undefined, files: this.files.length ? this.files : undefined,
            reason: e.reason === 'error' ? this.error : undefined, last: this.step
          })
        }
        this.reset()
        return jobs.filter(j => j.state !== 'cancelled')
      }
    }
    return []
  }

  /** What the fast model may know. Nothing unless work was handed over in this chat. */
  view(mask: (text: string) => string, now = Date.now()) {
    const clean = (text: string | undefined, limit: number) => {
      if (!text) return
      const safe = excerpt(mask(text).replace(/\p{Cc}+/gu, ' '), limit)
      return privateInput(safe) ? '[Private]' : safe
    }
    const ago = (at: number) => {
      const seconds = Math.max(0, Math.round((now - at) / 1000))
      return seconds < 90 ? seconds + ' seconds' : Math.round(seconds / 60) + ' minutes'
    }
    const steps = [...this.plan.values()]
    const recent = this.list.findLast(j => j.result)
    return this.list.slice(-8).map(job => ({
      id: String(job.number), request: clean(job.words, 200), state: job.state,
      ...open(job) ? { for: ago(job.since) } : { ended: ago(job.ended ?? now) + ' ago' },
      ...job.watch && { watching: clean(watched(job.watch), 120), ...job.state === 'running' && { onScreen: clean(job.watch.progress.lines.slice(-3).join(' / '), 240) } },
      ...job.terminal && { terminal: job.terminal.n ?? 1, reportsAutomatically: true },
      ...job.state === 'stopped' && { stopped: stoppedWhy[job.outcome!.by as keyof typeof stoppedWhy] },
      ...job.state === 'running' && !job.watch && !job.terminal && {
        lastStep: clean(this.step, 160),
        ...steps.length && { plan: steps.filter(Boolean).length + ' of ' + steps.length + ' steps done' },
        ...this.approval && { waitingForCaller: clean(this.approval.title, 160) },
        ...this.quiet && { stalled: 'The service has been silent for over a minute.' }
      },
      result: job.result && clean(outline(job.result, job === recent ? 1800 : 300), 1800),
      ...job.files && { filesChanged: job.files },
      reason: clean(job.reason, 200),
      ...job.state !== 'cancelled' && !open(job) && { told: job.told === undefined ? 'not yet' : job.told ? clean(job.told, 300) : 'left in the chat' }
    }))
  }
}

const stoppedWhy = {
  closed: 'The window closed.', timeout: 'Still running when the watch reached its limit.', lost: 'The window could not be read any more.',
  private: 'A password field appeared.'
}
const watched = ({ name, window }: Watch) => (name ? name + ' in ' : '') + window.app
const called = (job: Job) => job.watch!.name ? '“' + excerpt(job.watch!.name, 60) + '” in ' + job.watch!.window.app : 'the ' + job.watch!.window.app + ' window'

// A line of output read out: no tick marks, paths or addresses in full.
const aloud = (line: string) => excerpt(line.replace(/https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0):(\d+)\S*/g, 'localhost port $2')
  .replace(/https?:\/\/([^\s/]+)\S*/g, '$1').replace(/[^\p{L}\p{N}\s.,:;%()'’"“”+&@/-]/gu, ' ').replace(/\s+/g, ' ').trim(), 160)

function plainWatch(job: Job) {
  const { by, shows, state, said } = job.outcome!
  const about = called(job)
  if (by === 'closed') return 'The window with ' + about + ' closed, so I stopped watching it.'
  if (by === 'private') return 'I stopped watching ' + about + ' because a password field appeared.'
  if (by === 'lost') return 'I can’t see ' + about + ' any more, so I stopped watching it.'
  if (by === 'timeout') return 'Still running after ' + Math.round((job.ended! - job.since) / 60_000) + ' minutes: ' + about + '. I’ll stop watching.'
  const line = shows && aloud(shows)
  const how = state === 'failed' ? ' failed' : said ? ' finished' : by === 'quiet' ? ' has gone quiet' : ' ended'
  return about[0]!.toUpperCase() + about.slice(1) + how + (line ? '. It says: ' + line.replace(/[.\s]+$/, '') + '.' : ', but I couldn’t read how it went.')
}

const named = (job: Job) => 'On “' + excerpt(job.words.replace(/[.?!\s]+$/, ''), 60) + '”'

// Said when the fast model can't write the line. Still the chat's own words.
export function plainReport(job: Job) {
  if (job.watch) return plainWatch(job)
  if (job.state === 'failed')
    return named(job) + ', it didn’t work. ' + (job.reason ? excerpt(job.reason, 160) : 'The chat gave no reason.')
  const text = job.result?.replace(/```[\s\S]*?(?:```|$)/g, ' ').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '').replace(/^[ \t]*#.*$/gm, '')
    .replace(/^[ \t]*(?:[-*>]|\d+\.)[ \t]+/gm, '').replace(/[*_`|]/g, '').replace(/\s+/g, ' ').trim()
  if (text) return named(job) + ': ' + spokenLine(/^(?:.+?[.!?](?=\s|$)\s*){1,2}/.exec(text)?.[0] ?? text)
  if (job.files) return named(job) + ', it changed ' + job.files.slice(0, 3).join(', ') + '.'
  return named(job) + ', it ended without a written answer.'
}

/** Bound a report at a sentence, or failing that at a word. */
export function spokenLine(text: string, limit = 420) {
  const line = text.replace(/\s+/g, ' ').trim()
  if (line.length <= limit) return line
  const cut = line.slice(0, limit)
  return /^.*[.!?](?=\s)/.exec(cut)?.[0] ?? cut.slice(0, cut.lastIndexOf(' ')) + '.'
}

export function speakable(line: string, mask: (text: string) => string) {
  return !looksLikeCardNumber(line) && !privateInput(line) && mask(line) === line
}
