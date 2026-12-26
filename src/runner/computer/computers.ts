/**
 * Every dot's computer on the dots computer (computer.ts), and the hand-off: a dot that reaches a
 * sign-in, a password, a captcha, a 2FA code or a payment to confirm never does it itself. It calls
 * `browser_needs_you` ("Log in to Gmail"): a "<Dot> needs you" card with Take control shows in its
 * chat (on the user's Mac and the user's phone); the user does it in the dot's own browser (screen.ts), presses Done,
 * and the dot carries on from where it paused. Cancel: it stops that step and asks the user.
 *
 * Each dot's computer is made when the dot is made (and for every dot at start): on Linux its own
 * user (`hd-<id>`, home 0700 under /var/lib/helm-dots/computers) and its own virtual screen number,
 * so no dot ever sees another's logins or cookies. The browser starts on first use and stops when
 * idle; its profile stays, so logins survive restarts.
 *
 * The dot's AI reaches it through Helm's browser control API (browser/control-server.ts): the
 * panel's commands, plus `needs_you` / `needs_you_wait` (a short poll, never one long request).
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { dotIdOfChat } from '@shared/dots'
import { HANDOFF_THANKS, TAKEN_SAY, handoffHeading, type ScreenComputer } from '@shared/dot-screen'
import { BadCommandError, type Command } from '../../main/browser/commands'
import type { BrowserCommandRunner } from '../../main/browser/control-server'
import { DotComputer } from './computer'
import { addRecent, type StartLook, type StartSite } from './start-page'
import { provisionTerminal, runDotTerminal } from './terminal'
import { DOT_NAME } from '@shared/edition'

export interface ComputersOptions {
  /** state/: computers.json, and the profiles when dots share one user. */
  dataDir: string
  /** The Chromium program (null: not installed yet). */
  chromium(): string | null
  /** Linux: each dot gets its own virtual screen (Xvfb). Off: headless (a Mac running tests). */
  screens: boolean
  desktop?: boolean
  displayStart?: number
  /** Linux: each dot gets its own user (needs sudo without a password). */
  users: boolean
  dot(dotId: string): { name: string; look?: StartLook } | undefined
  asks: {
    ask?(chatId: string, card: { title: string; detail: string }, gone?: AbortSignal): Promise<boolean | string>
    handoff(chatId: string, card: { title: string; heading: string }): { id: string; done: Promise<boolean | string> }
    respond(requestId: string, allow: boolean, reason?: string): boolean
  }
  log(line: string): void
  /** A browser nobody used this long stops (its profile stays). Default 5 minutes. */
  idleMs?: number
  /** How long a hand-off waits for the user. Default 30 minutes. */
  handoffMs?: number
  /** How long one browser step of a dot the user took over waits for it back. Default 20 s. */
  takenWaitMs?: number
  size?: { width: number; height: number }
}

interface Rec {
  display: number
  user?: string
  createdAt: number
  /** The sites it opened last (its start page's Recent), newest first. */
  recent?: StartSite[]
}

export type HandoffState = 'waiting' | 'done' | 'cancelled' | 'timeout' | 'stopped' | 'gone'

export interface Handoff {
  id: string
  dotId: string
  chatId: string
  what: string
  at: number
}

/** What the AI is told when a hand-off ends (the CLI prints it, the MCP tool returns it). */
export function handoffSay(state: HandoffState): string {
  switch (state) {
    case 'done':
      return `The user did it and handed your computer back (Tinihero already told them "${HANDOFF_THANKS}"). Carry on from where you paused: take a snapshot first, the page may have changed.`
    case 'cancelled':
      return 'The user pressed Cancel. Stop this step and ask them in one short line what they want you to do instead.'
    case 'timeout':
      return 'Nobody answered for 30 minutes. Stop here and say in one short line what you need from the user.'
    case 'stopped':
      return 'The chat was stopped.'
    case 'gone':
      return 'That hand-off is not waiting any more.'
    case 'waiting':
      return 'Still waiting for the user.'
  }
}

const FIRST_DISPLAY = 101
const USER_HOMES = '/var/lib/helm-dots/computers'

/** A Linux user name for a dot: `hd-` and its id, lower case (at most 32 characters). */
export const userOf = (dotId: string): string => `hd-${dotId.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 24) || 'dot'}`

export class DotComputers implements BrowserCommandRunner {
  private readonly file: string
  private records: Record<string, Rec> = {}
  private readonly computers = new Map<string, DotComputer>()
  private readonly waiting = new Map<string, Handoff>()
  private readonly ended = new Map<string, { dotId: string; state: HandoffState }>()
  private readonly waiters = new Map<string, ((s: HandoffState) => void)[]>()
  private readonly listeners = new Set<(h: Handoff, state: HandoffState) => void>()
  /** Dots the user took over (no hand-off): who holds each, and who waits for it back. */
  private readonly taken = new Map<string, object>()
  private readonly takenWaiters = new Map<string, (() => void)[]>()
  private readonly takeListeners = new Set<(dotId: string) => void>()
  private readonly terminalRuns = new Map<string, number>()
  private readonly idle: ReturnType<typeof setInterval>

  constructor(private readonly o: ComputersOptions) {
    this.file = join(o.dataDir, 'computers.json')
    try {
      this.records = JSON.parse(readFileSync(this.file, 'utf8')) as Record<string, Rec>
    } catch {
      this.records = {}
    }
    this.idle = setInterval(() => this.stopIdle(), 60_000)
    this.idle.unref?.()
  }

  /* ------------------------------------------------------------------ making them */

  /** Every dot has its computer (made now if new). */
  sync(dotIds: readonly string[]): void {
    for (const id of dotIds) if (!this.records[id]) this.provision(id)
  }

  /** A removed dot's computer goes, with its logins. */
  forget(dotId: string): void {
    if (this.records[dotId]) this.remove(dotId)
  }

  private provision(dotId: string): void {
    const used = new Set(Object.values(this.records).map((r) => r.display))
    let display = this.o.displayStart ?? FIRST_DISPLAY
    while (used.has(display)) display++
    const rec: Rec = { display, createdAt: Date.now() }
    if (this.o.users) {
      const user = userOf(dotId)
      const home = join(USER_HOMES, user)
      const ok =
        run('sudo', ['-n', 'mkdir', '-p', USER_HOMES]) &&
        run('sudo', ['-n', 'chmod', '755', '/var/lib/helm-dots', USER_HOMES]) &&
        (run('id', ['-u', user]) || run('sudo', ['-n', 'useradd', '--system', '--user-group', '--create-home', '--home-dir', home, '--shell', '/usr/sbin/nologin', user])) &&
        run('sudo', ['-n', 'chmod', '700', home])
      if (!ok) {
        this.o.log(`computer of ${dotId}: could not make its user ${user}`)
        return
      }
      rec.user = user
    } else {
      mkdirSync(this.profileOf(dotId, rec), { recursive: true, mode: 0o700 })
    }
    this.records[dotId] = rec
    this.save()
    this.o.log(`computer of ${dotId}: made (screen :${display}${rec.user ? `, user ${rec.user}` : ''})`)
  }

  private remove(dotId: string): void {
    const rec = this.records[dotId]
    this.computers.get(dotId)?.stop()
    this.computers.delete(dotId)
    for (const h of [...this.waiting.values()]) if (h.dotId === dotId) this.o.asks.respond(h.id, false, 'gone')
    const holder = this.taken.get(dotId)
    if (holder) this.giveBack(dotId, holder)
    delete this.records[dotId]
    this.save()
    if (rec?.user) {
      // Its logins go with it. Only users this program made (hd-…).
      const user = rec.user
      setTimeout(() => {
        run('sudo', ['-n', 'pkill', '-KILL', '-u', user])
        run('sudo', ['-n', 'userdel', '--remove', user])
      }, 5_000).unref?.()
    }
    this.o.log(`computer of ${dotId}: removed`)
  }

  private profileOf(dotId: string, rec: Rec): string {
    return rec.user ? join(USER_HOMES, rec.user, 'chromium') : join(this.o.dataDir, 'computers', dotId.replace(/[^\w-]/g, ''), 'chromium')
  }

  private save(): void {
    mkdirSync(this.o.dataDir, { recursive: true })
    const tmp = `${this.file}.tmp`
    writeFileSync(tmp, JSON.stringify(this.records, null, 2), { mode: 0o600 })
    renameSync(tmp, this.file)
  }

  available(dotId: string): { browser: boolean; terminal: boolean; desktop?: boolean } {
    const program = this.o.chromium()
    return { browser: this.has(dotId) && !!program && existsSync(program), terminal: !!this.records[dotId]?.user, ...(this.o.desktop && this.records[dotId]?.user ? { desktop: true } : {}) }
  }

  async terminal(chatId: string, command: unknown, ask: Parameters<typeof runDotTerminal>[3], signal: AbortSignal): Promise<unknown> {
    const dotId = this.dotOf(chatId)
    const user = this.records[dotId]?.user
    if (!user) throw new BadCommandError(`This ${DOT_NAME.Dot}’s Linux terminal is unavailable.`)
    const home = join(USER_HOMES, user)
    this.terminalRuns.set(dotId, (this.terminalRuns.get(dotId) ?? 0) + 1)
    try {
      await provisionTerminal(user, home)
      return await runDotTerminal(user, home, command, ask, signal)
    } finally {
      const remaining = this.terminalRuns.get(dotId)! - 1
      if (remaining > 0) this.terminalRuns.set(dotId, remaining)
      else this.terminalRuns.delete(dotId)
    }
  }

  has(dotId: string): boolean {
    return !!this.records[dotId]
  }

  /** The dot's computer (not started yet: `ensure()` starts it). */
  get(dotId: string): DotComputer {
    const have = this.computers.get(dotId)
    if (have) return have
    if (!this.records[dotId]) {
      if (!this.o.dot(dotId)) throw new BadCommandError(`That ${DOT_NAME.dot} is not on this computer.`)
      this.provision(dotId)
    }
    const rec = this.records[dotId]
    if (!rec) throw new Error(`The ${DOT_NAME.dot}'s computer could not be made (see the runner's log).`)
    const chromium = this.o.chromium()
    if (!chromium || !existsSync(chromium)) throw new Error(`Chromium is not installed on the ${DOT_NAME.dots} computer yet (run setup again).`)
    const size = this.o.size ?? (this.o.desktop && rec.user ? { width: 1440, height: 900 } : { width: 1280, height: 800 })
    const c = new DotComputer({
      dotId,
      profile: this.profileOf(dotId, rec),
      chromium,
      ...(this.o.screens ? { display: rec.display } : {}),
      ...(this.o.desktop && rec.user ? { desktop: true } : {}),
      ...(rec.user ? { user: rec.user } : {}),
      width: size.width,
      height: size.height,
      log: this.o.log,
      start: () => {
        const d = this.o.dot(dotId)
        return { name: d?.name ?? `Your ${DOT_NAME.dot}`, ...(d?.look ? { look: d.look } : {}), recent: this.records[dotId]?.recent ?? [] }
      },
      visited: (site) => {
        const r = this.records[dotId]
        if (!r) return
        r.recent = addRecent(r.recent ?? [], site)
        this.save()
      },
      ...(this.o.asks.ask ? { approve: (card) => this.o.asks.ask!(`dot_${dotId}`, card, AbortSignal.timeout(65_000)) } : {})
    })
    this.computers.set(dotId, c)
    return c
  }

  private stopIdle(): void {
    const limit = this.o.idleMs ?? 5 * 60_000
    for (const [dotId, c] of this.computers) {
      if (!c.running || c.inUse || this.terminalRuns.has(dotId) || this.taken.has(dotId) || this.pending(dotId)) continue
      if (Date.now() - c.lastUsed >= limit) c.stop()
    }
  }

  stopAll(): void {
    clearInterval(this.idle)
    for (const c of this.computers.values()) c.stop()
    for (const h of [...this.waiting.values()]) this.o.asks.respond(h.id, false, 'stopped')
    for (const [dotId, by] of [...this.taken]) this.giveBack(dotId, by)
  }

  /* ------------------------------------------------------------------ the AI's browser */

  private dotOf(chatId: string | null): string {
    const dotId = chatId ? dotIdOfChat(chatId) : null
    if (!dotId || !this.o.dot(dotId)) throw new BadCommandError(`Only a ${DOT_NAME.dot} has a computer here (HELM_BROWSER_CHAT is not a ${DOT_NAME.dot}’s chat).`)
    return dotId
  }

  async run(chatId: string | null, command: Command): Promise<unknown> {
    const dotId = this.dotOf(chatId)
    if (this.pending(dotId)) throw new BadCommandError('The user is using your computer right now (you handed it over). Wait for them.')
    // The user took it over: the step waits for it back (a short wait, never one long request).
    if (this.taken.has(dotId) && !(await this.untaken(dotId, this.o.takenWaitMs ?? 20_000))) throw new BadCommandError(TAKEN_SAY)
    return this.get(dotId).run(command)
  }

  releaseInput(dotId: string): void { this.computers.get(dotId)?.releaseInput() }

  async desktop(chatId: string, args: Record<string, unknown>, signal: AbortSignal): Promise<unknown> {
    const id = this.dotOf(chatId)
    return this.get(id).desktopTool(args, () => !signal.aborted && !this.pending(id) && !this.taken.has(id))
  }

  extra(chatId: string | null, name: string, args: unknown): Promise<unknown> | null {
    const a = (typeof args === 'object' && args !== null ? args : {}) as Record<string, unknown>
    if (name === 'needs_you') {
      return (async () => {
        const what = typeof a.what === 'string' ? a.what.replace(/\s+/g, ' ').trim().slice(0, 200) : ''
        if (!what) throw new BadCommandError('Say what the user should do, in a few words ("Log in to Gmail").')
        const h = this.start(chatId, what)
        return { id: h.id, state: 'waiting' }
      })()
    }
    if (name === 'needs_you_wait') {
      return (async () => {
        const id = typeof a.id === 'string' ? a.id : ''
        const ms = Math.max(0, Math.min(25_000, typeof a.wait_ms === 'number' ? a.wait_ms : 20_000))
        const dotId = this.dotOf(chatId)
        const owner = this.waiting.get(id)?.dotId ?? this.ended.get(id)?.dotId
        if (owner !== dotId) throw new BadCommandError(`That hand-off does not belong to this ${DOT_NAME.Dot}.`)
        const state = await this.waitFor(id, ms)
        return { state, say: handoffSay(state) }
      })()
    }
    return null
  }

  /* ------------------------------------------------------------------ hand-offs */

  /** The dot needs the user: the card goes up (one per dot at a time). */
  start(chatId: string | null, what: string): Handoff {
    const dotId = this.dotOf(chatId)
    const computer = this.get(dotId)
    const now = this.pending(dotId)
    if (now) return now
    const name = this.o.dot(dotId)?.name ?? `Your ${DOT_NAME.dot}`
    const card = this.o.asks.handoff(chatId!, { title: what, heading: handoffHeading(name) })
    const h: Handoff = { id: card.id, dotId, chatId: chatId!, what, at: Date.now() }
    this.waiting.set(h.id, h)
    const timer = setTimeout(() => this.o.asks.respond(h.id, false, 'timeout'), this.o.handoffMs ?? 30 * 60_000)
    timer.unref?.()
    // Show its screen at once, so Take control opens on a live page.
    void computer.ensure()
      .catch(() => undefined)
    void card.done.then((answer) => {
      clearTimeout(timer)
      const state: HandoffState = answer === true ? 'done' : answer === 'timeout' ? 'timeout' : answer === false ? 'cancelled' : answer === 'gone' ? 'gone' : 'stopped'
      this.waiting.delete(h.id)
      this.ended.set(h.id, { dotId, state })
      if (this.ended.size > 200) this.ended.delete(this.ended.keys().next().value as string)
      for (const w of this.waiters.get(h.id) ?? []) w(state)
      this.waiters.delete(h.id)
      for (const l of [...this.listeners]) l(h, state)
      this.o.log(`computer of ${dotId}: hand-off ${state}`)
    })
    for (const l of [...this.listeners]) l(h, 'waiting')
    return h
  }

  /** Resolves when the hand-off ends, or with 'waiting' after `ms`. */
  waitFor(id: string, ms: number): Promise<HandoffState> {
    const done = this.ended.get(id)
    if (done) return Promise.resolve(done.state)
    if (!this.waiting.has(id)) return Promise.resolve('gone')
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        const list = this.waiters.get(id) ?? []
        this.waiters.set(
          id,
          list.filter((w) => w !== finish)
        )
        resolve('waiting')
      }, ms)
      const finish = (s: HandoffState): void => {
        clearTimeout(t)
        resolve(s)
      }
      this.waiters.set(id, [...(this.waiters.get(id) ?? []), finish])
    })
  }

  /** For the fake brain (tests): hand over and wait until it ends. */
  async handOff(chatId: string, what: string): Promise<{ state: HandoffState; say: string }> {
    const h = this.start(chatId, what)
    let state: HandoffState = 'waiting'
    while (state === 'waiting') state = await this.waitFor(h.id, 25_000)
    return { state, say: handoffSay(state) }
  }

  /** The hand-off waiting for the user on this dot, if any (the user may then control its computer). */
  pending(dotId: string): Handoff | undefined {
    return [...this.waiting.values()].find((h) => h.dotId === dotId)
  }

  onHandoff(listener: (h: Handoff, state: HandoffState) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /* ------------------------------------------------------------------ taking over */

  /** The user takes over a dot's computer (one holder at a time; the same holder again is fine). */
  takeOver(dotId: string, by: object): boolean {
    const now = this.taken.get(dotId)
    if (now && now !== by) return false
    if (!now) {
      this.taken.set(dotId, by)
      this.o.log(`computer of ${dotId}: taken over`)
      for (const l of [...this.takeListeners]) l(dotId)
    }
    return true
  }

  /** The user gives it back (Done, or the user's screen closed): its waiting steps carry on. */
  giveBack(dotId: string, by: object): void {
    if (this.taken.get(dotId) !== by) return
    this.taken.delete(dotId)
    this.o.log(`computer of ${dotId}: given back`)
    for (const w of this.takenWaiters.get(dotId) ?? []) w()
    this.takenWaiters.delete(dotId)
    for (const l of [...this.takeListeners]) l(dotId)
  }

  /** Its browser is running right now (a thumbnail shows it live; an asleep one is never started for one). */
  awake(dotId: string): boolean {
    return !!this.computers.get(dotId)?.running
  }

  takenBy(dotId: string): object | undefined {
    return this.taken.get(dotId)
  }

  onTake(listener: (dotId: string) => void): () => void {
    this.takeListeners.add(listener)
    return () => this.takeListeners.delete(listener)
  }

  /** True once nobody holds it, false if the user still does after `ms`. */
  private untaken(dotId: string, ms: number): Promise<boolean> {
    if (!this.taken.has(dotId)) return Promise.resolve(true)
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(t)
        resolve(true)
      }
      const t = setTimeout(() => {
        this.takenWaiters.set(dotId, (this.takenWaiters.get(dotId) ?? []).filter((w) => w !== done))
        resolve(false)
      }, ms)
      this.takenWaiters.set(dotId, [...(this.takenWaiters.get(dotId) ?? []), done])
    })
  }

  /** Every dot's computer here, for the Dots computer page (only the ones `allows` lets the user see). */
  list(allows: (dotId: string) => boolean): ScreenComputer[] {
    return Object.keys(this.records)
      .filter((id) => this.o.dot(id) && allows(id))
      .map((dot) => {
        const h = this.pending(dot)
        return { dot, awake: this.awake(dot), ...(h ? { asks: h.what } : {}), ...(this.taken.has(dot) ? { taken: true } : {}) }
      })
  }
}

function run(cmd: string, args: string[]): boolean {
  const r = spawnSync(cmd, args, { stdio: 'ignore', timeout: 20_000 })
  return r.status === 0
}

/** Can this computer give each dot its own user and screen? (Linux, sudo without a password, Xvfb.) */
// A service's PATH often lacks /usr/sbin (useradd lives there); sudo finds it on its own secure path.
export function computerAbilities(platform = process.platform): { screens: boolean; users: boolean } {
  if (platform !== 'linux') return { screens: false, users: false }
  const screens = run('sh', ['-c', 'command -v Xvfb >/dev/null && command -v xauth >/dev/null'])
  const users = screens && run('sudo', ['-n', 'true']) && run('sh', ['-c', 'command -v useradd >/dev/null || test -x /usr/sbin/useradd'])
  return { screens, users }
}
