/**
 * Setting up the Heroes' own computer (shared/hero-computer.ts has the contract, docs/HANDOFF-hero-computer.md the
 * whole story). One setup at a time. Every step looks first and only does what is missing, so Continue, a restart of
 * the app and a dropped line all go the same way: run the steps again from the top.
 *
 * On disk: `<userData>/hero-computer.json` holds where it is (addresses, the pinned fingerprint, the rented
 * computer's id), never a secret. Our key and DigitalOcean's access sit in the encrypted store. A password is an
 * argument that is used once and dropped.
 */
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { SERVER_SUBSCRIPTIONS, isHeroComputerAction, type HeroComputerAction, type HeroComputerState, type ServerKey, type ServerSubscription, type ServerSubscriptionId, type SetupHow, type SetupStepId } from '@shared/hero-computer'
import type { ClientChannel } from 'ssh2'
import type { KeyStorage } from '../api-key-store'
import { DigitalOcean, DoError, nearby, type DoTokens, type Droplet } from './digitalocean'
import { ENV_SCRIPT, HERO_USER, LOOK, appendScript, followScript, haveScript, installProgress, installScript, judge, lastWords, prepareScript, readLook, runnerEnv, unpackScript } from './scripts'
import { allowedPage, cleanCode, readSignIn } from './signin'
import { SshError, connect, fingerprintOf, makeKey, parseTarget, readHostKey, type SshSession, type SshTarget } from './ssh'
import { HeroTunnel } from './tunnel'

interface Secrets {
  key?: { private: string; public: string }
  digitalocean?: DoTokens
}

/** The computer the Heroes live on, once it works. Outlives the setup: the tunnel needs it. */
interface Home {
  target: SshTarget
  hostKey: string
  /** Which program is installed there (its archive's checksum). */
  sha: string
  how: SetupHow
  rented?: { name: string; monthly: number }
}

interface Saved {
  v: 1
  phase: 'start' | 'working' | 'problem' | 'subscriptions' | 'done'
  how?: SetupHow
  /** Who we sign in as first; afterwards always HERO_USER. */
  target?: SshTarget
  hostKey?: string
  /** The `heroes` account there knows our key. */
  prepared?: boolean
  problem?: string
  /** Saved BEFORE the order goes out: the name is how a lost answer is found again, so there is never a second one. */
  order?: { name: string; size: string; place: string; monthly: number; sent?: number }
  droplet?: { id: number; address?: string }
  updating?: boolean
  home?: Home
}

export interface HeroComputerDeps {
  /** <userData>/hero-computer.json */
  file: string
  storage(): Promise<KeyStorage<Secrets>>
  /** The Heroes' program as one file (scripts/dots-vm/pack.mjs), or null when this build has none. */
  archive(): string | null
  /** The person's name, for the Heroes there. */
  owner(): string
  openUrl(url: string): void
  push(s: HeroComputerState): void
  log(line: string): void
  /** DigitalOcean's id for this app; empty = the button does not show. */
  clientId: string
  digitalocean?: { api: string; oauth: string }
  /** What is connected on this computer: names only for subscriptions, never their logins. */
  subscriptions(): Promise<{ id: ServerSubscriptionId; label: string }[]>
  keys(): { id: string; label: string; tail: string }[]
  keyValue(id: string): string | undefined
  remote: {
    /** Pair through the tunnel with the program's one-time code. */
    pairThrough(address: string, code: string): Promise<void>
    /** Paired with this very address, and the token is still there. */
    pairedThrough(address: string): boolean
  }
  /** Tests: shorter waits, the program's port, a rented computer's SSH port. */
  waits?: Partial<Waits>
  port?: number
  sshPort?: number
}

interface Waits {
  /** Between looks at something that takes a while. */
  poll: number
  /** First wait after a dropped line; doubles up to ten times this. */
  retry: number
  /** How long a dropped line may stay away before the setup stops and says so. */
  offline: number
  /** How long to look for an order whose answer got lost. */
  lookup: number
}

const WAITS: Waits = { poll: 3_000, retry: 3_000, offline: 10 * 60_000, lookup: 90_000 }
const SIGNIN_MS = 15 * 60_000
/** Where each step starts, in percent. Installing is by far the longest. */
const FROM: Record<SetupHow, Record<SetupStepId, [number, number]>> = {
  own: { create: [0, 0], check: [0, 6], copy: [6, 22], install: [22, 94], connect: [94, 100] },
  rent: { create: [0, 12], check: [12, 20], copy: [20, 32], install: [32, 95], connect: [95, 100] }
}

const ownView = (t: SshTarget, hostKey: string, publicKey: string): NonNullable<HeroComputerState['own']> => ({
  address: t.port === 22 ? t.host : `${t.host}:${t.port}`, user: t.user, fingerprint: fingerprintOf(hostKey), publicKey
})

/** Said to the person as it is. */
class Stop extends Error {}

/** The computer's own last words, if it left any. */
const said = (...logs: string[]): string => {
  const last = logs.map(lastWords).find(Boolean)
  return last ? ` The computer said: ${last}` : ''
}

const sleep = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms) })

export class HeroComputer {
  private saved: Saved
  private secrets: Secrets = {}
  private store: Promise<KeyStorage<Secrets>> | undefined
  private live: Partial<HeroComputerState> = {}
  private readonly ocean: DigitalOcean | undefined
  private readonly waits: Waits
  private busy = false
  private working = false
  private stopped = false
  private signin: AbortController | undefined
  private session: Promise<SshSession> | undefined
  private readonly logins = new Map<ServerSubscriptionId, { ch?: ClientChannel; url?: string; stopped?: boolean }>()
  private pack: { file: string; sha: string } | undefined
  readonly tunnel: HeroTunnel

  constructor(private readonly d: HeroComputerDeps) {
    this.saved = this.load()
    this.waits = { ...WAITS, ...d.waits }
    this.tunnel = new HeroTunnel(async () => {
      const home = this.saved.home
      if (!home) throw new SshError('offline', 'The Heroes’ computer is not set up.')
      return connect({ ...home.target, user: HERO_USER }, { key: (await this.key()).private }, home.hostKey)
    }, d.port)
    if (d.clientId) {
      this.ocean = new DigitalOcean({
        clientId: d.clientId, ...(d.digitalocean ?? {}), openUrl: (u) => d.openUrl(u),
        tokens: { get: () => this.secrets.digitalocean, set: (t) => this.keep({ digitalocean: t }) }
      })
    }
  }

  /** After a restart: a setup that was running goes on by itself. */
  async resume(): Promise<void> {
    const s = this.saved
    if (s.phase === 'working') {
      if (s.prepared || s.order) void this.work()
      // The password is gone with the restart, so that sign-in has to happen again.
      else this.save({ phase: 'start', how: undefined, target: undefined, hostKey: undefined })
    } else if (s.phase === 'subscriptions') await this.offerSubscriptions().catch(() => undefined)
  }

  stop(): void {
    this.stopped = true
    this.signin?.abort()
    for (const l of this.logins.values()) l.ch?.destroy()
    void this.session?.then((s) => s.end(), () => undefined)
    this.tunnel.close()
  }

  /* ------------------------------------------------------------------ what the window sees */

  state(): HeroComputerState {
    const s = this.saved
    const m = s.order ?? (s.phase === 'done' || s.phase === 'subscriptions' ? s.home?.rented : undefined)
    const uncertain = !!s.order?.sent && !s.droplet
    return {
      phase: s.phase, canRent: !!this.ocean,
      ...(s.how ? { how: s.how } : {}),
      ...(s.problem ? { problem: s.problem } : {}),
      ...(m && (s.droplet || uncertain || !s.order) ? { machine: { name: m.name, monthly: m.monthly, ...(s.droplet?.address ? { address: s.droplet.address } : {}), ...(uncertain ? { unsure: true } : {}) } } : {}),
      ...(this.updateReady() ? { update: true } : {}),
      ...(s.home?.rented && this.d.remote.pairedThrough(s.home.target.host) ? { rented: s.home.rented } : {}),
      ...this.live,
      ...(this.busy ? { busy: true } : {})
    }
  }

  /** This Tinihero brings a newer program than the one running there. */
  private updateReady(): boolean {
    const { phase, home } = this.saved
    if (phase !== 'start' || !home || !this.d.remote.pairedThrough(home.target.host)) return false
    const sha = this.archive()?.sha
    return !!sha && sha !== home.sha
  }

  private show(live: Partial<HeroComputerState> = {}): void {
    this.live = { ...this.live, ...live }
    if (!this.stopped) this.d.push(this.state())
  }

  private go(saved: Partial<Saved>, live: Partial<HeroComputerState> = {}): void {
    this.live = live
    this.save(saved)
    this.show()
  }

  /* ------------------------------------------------------------------ what the person does */

  async act(a: unknown): Promise<HeroComputerState> {
    if (!isHeroComputerAction(a)) throw new Error('Unknown step.')
    switch (a.do) {
      // These may come while something else waits.
      case 'open-page': {
        const url = a.id ? this.logins.get(a.id)?.url : this.live.signInUrl
        if (url) this.d.openUrl(url)
        return this.state()
      }
      case 'subscription':
        void this.signInThere(a.id)
        return this.state()
      case 'subscription-code': {
        const code = cleanCode(a.code)
        if (code) this.logins.get(a.id)?.ch?.write(`${code}\r`)
        this.patchSub(a.id, code ? { problem: undefined } : { problem: 'That does not look like the code from the page.' })
        return this.state()
      }
      case 'subscription-stop': {
        const l = this.logins.get(a.id)
        if (l) l.stopped = true
        l?.ch?.write('\x03')
        l?.ch?.destroy()
        return this.state()
      }
      case 'start-over':
        this.signin?.abort()
        if (!this.working) this.startOver()
        return this.state()
      default:
    }
    if (this.busy || this.working) return this.state()
    this.busy = true
    this.show({ problem: undefined })
    try {
      await this.step(a)
    } catch (e) {
      const why = this.plain(e)
      // Where a person can simply try again the screen stays; the saved state did not change.
      if (this.saved.phase === 'problem') this.save({ problem: why })
      this.live = { ...this.live, problem: why }
    } finally {
      this.busy = false
      this.show()
    }
    return this.state()
  }

  private async step(a: HeroComputerAction): Promise<void> {
    switch (a.do) {
      case 'own-find': {
        const target = parseTarget(a.address, a.user)
        const key = await this.key()
        const hostKey = await readHostKey(target)
        this.save({ how: 'own', target, hostKey, prepared: false, problem: undefined })
        this.live = { phase: 'own', own: ownView(target, hostKey, key.public) }
        return
      }
      case 'own-connect': {
        const { target, hostKey } = this.saved
        if (this.live.phase !== 'own' || !target || !hostKey) throw new Stop('Start with the address of the computer.')
        const auth = a.password ? { password: a.password } : { key: (await this.key()).private }
        const first = await connect(target, auth, hostKey)
        void this.work({ session: first, ...(a.password ? { password: a.password } : {}) })
        return
      }
      case 'rent-signin': {
        if (!this.ocean) throw new Stop('Renting is not part of this version.')
        if (!(await this.signedInHere())) return
        this.live = { phase: 'offer', how: 'rent', offer: await this.ocean.offer(nearby()) }
        return
      }
      case 'rent-buy':
        return this.buy(a)
      case 'continue':
        if (this.saved.phase !== 'problem') return
        // Until the rented computer has an address, DigitalOcean is still needed.
        if (this.saved.order && !this.saved.droplet?.address && !(await this.signedInHere())) return
        void this.work()
        return
      case 'update':
        if (!this.saved.home) return
        this.save({ how: this.saved.home.how, target: this.saved.home.target, hostKey: this.saved.home.hostKey, prepared: true, updating: true })
        void this.work()
        return
      case 'delete-machine':
        return this.deleteMachine()
      case 'key': {
        const key = this.d.keys().some((k) => k.id === a.id) ? this.d.keyValue(a.id) : undefined
        if (!key || !/^[a-z][a-z0-9-]{1,40}$/.test(a.id)) throw new Stop('That key is not here anymore.')
        const r = await (await this.there()).exec(`exec helm-dots key ${a.id}`, { stdin: key })
        if (r.code !== 0) throw new Stop('The key did not arrive. Try again.')
        this.show({ keys: this.live.keys?.map((k) => (k.id === a.id ? { ...k, saved: true } : k)) })
        return
      }
      case 'finish':
        for (const l of this.logins.values()) l.ch?.destroy()
        void this.session?.then((s) => s.end(), () => undefined)
        this.session = undefined
        await this.ocean?.signOut()
        this.go({ phase: 'done', order: undefined, droplet: undefined, target: undefined, hostKey: undefined, prepared: undefined, problem: undefined })
        return
      default:
    }
  }

  private startOver(): void {
    // A computer that exists (or may exist) costs money: it is deleted or finished first, never forgotten.
    if (this.saved.droplet || this.saved.order?.sent) return
    void this.session?.then((s) => s.end(), () => undefined)
    this.session = undefined
    this.go({ phase: 'start', how: undefined, order: undefined, target: undefined, hostKey: undefined, prepared: undefined, problem: undefined, updating: undefined })
  }

  /* ------------------------------------------------------------------ renting */

  private async buy(a: { size: string; place: string; monthly: number }): Promise<void> {
    if (!this.ocean || this.live.phase !== 'offer' || this.saved.order) throw new Stop('Choose a computer first.')
    const { public: publicKey } = await this.key()
    // The price on the button must be the price right now.
    const offer = await this.ocean.offer(nearby())
    const size = offer.sizes.find((s) => s.id === a.size)
    if (!size || !size.places.includes(a.place)) {
      this.live = { ...this.live, offer }
      throw new Stop('That computer was just taken. Nothing was ordered. Choose again.')
    }
    if (size.monthly !== a.monthly) {
      this.live = { ...this.live, offer: { ...offer, size: size.id, place: a.place } }
      throw new Stop('DigitalOcean just changed the price. Nothing was ordered. Look at the new one first.')
    }
    await this.ocean.prepareKey(publicKey)
    this.save({ how: 'rent', order: { name: `tinihero-heroes-${randomBytes(5).toString('hex')}`, size: size.id, place: a.place, monthly: size.monthly }, droplet: undefined, target: undefined, hostKey: undefined, prepared: undefined, updating: undefined })
    void this.work()
  }

  /** Signed in to DigitalOcean, through its page if need be. False = the person cancelled. */
  private async signedInHere(): Promise<boolean> {
    await this.secretsReady()
    if (this.ocean!.signedIn) return true
    const before = this.live
    const stop = (this.signin = new AbortController())
    this.live = { ...before, phase: 'signin', how: 'rent', problem: undefined }
    try {
      await this.ocean!.signIn(stop.signal, (signInUrl) => this.show({ signInUrl }))
      return true
    } catch (e) {
      if (stop.signal.aborted) return false
      throw e
    } finally {
      this.signin = undefined
      this.live = before
    }
  }

  /** The one place that orders. `order.sent` is on disk before the order leaves, so a crash in between is noticed. */
  private async create(): Promise<string> {
    const ocean = this.ocean
    const order = this.saved.order
    if (!ocean || !order) throw new Stop('There is no order.')
    // Our own account on it works: DigitalOcean is not needed for the rest.
    if (this.saved.droplet?.address && this.saved.prepared) return this.saved.droplet.address
    await this.secretsReady()
    let mine: Droplet | null = this.saved.droplet ? await ocean.get(this.saved.droplet.id) : null
    if (this.saved.droplet && !mine) {
      this.save({ droplet: undefined, order: undefined })
      throw new Stop('The rented computer is gone from your DigitalOcean account. Start over to make a new one.')
    }
    if (!mine && order.sent) mine = await this.lookFor(order.name, order.sent)
    if (!mine) {
      const keyId = await ocean.prepareKey((await this.key()).public)
      this.save({ order: { ...order, sent: Date.now() } })
      try {
        mine = await ocean.order({ name: order.name, size: order.size, place: order.place, keyId })
      } catch (e) {
        if (!(e instanceof DoError) || e.kind === 'unsure') {
          mine = await this.lookFor(order.name, Date.now()).catch(() => null)
          if (!mine) throw new Stop('DigitalOcean did not say whether the order went through. Continue looks again and never orders a second one while the first may exist.')
        } else {
          // A clear no: nothing was made.
          this.save({ order: { ...order, sent: undefined } })
          throw e
        }
      }
    }
    this.save({ droplet: { id: mine.id, ...(mine.address ? { address: mine.address } : {}) } })
    this.show()
    const until = Date.now() + 10 * 60_000
    while (!(mine.status === 'active' && mine.address)) {
      if (Date.now() > until) throw new Stop('DigitalOcean is taking very long to start the computer.')
      await this.pause(this.waits.poll)
      const now = await ocean.get(mine.id)
      if (!now) throw new Stop('The rented computer disappeared from your DigitalOcean account.')
      mine = now
    }
    this.save({ droplet: { id: mine.id, address: mine.address! } })
    return mine.address!
  }

  /** Our order by its own name. Looks for a while: a fresh one may show up late. */
  private async lookFor(name: string, sent: number): Promise<Droplet | null> {
    const until = Math.max(Date.now(), sent) + this.waits.lookup
    for (;;) {
      const found = await this.ocean!.named(name)
      if (found.length) {
        // Cannot happen with one order at a time; if it ever does, nobody pays for the empty twin.
        for (const extra of found.slice(1)) await this.ocean!.remove(extra.id)
        return found[0]!
      }
      if (Date.now() > until) return null
      await this.pause(this.waits.poll)
    }
  }

  private async deleteMachine(): Promise<void> {
    const ocean = this.ocean
    const { order, droplet } = this.saved
    if (!ocean || !order) return
    if (!(await this.signedInHere())) return
    void this.session?.then((s) => s.end(), () => undefined)
    this.session = undefined
    const ids = new Set([...(droplet ? [droplet.id] : []), ...(await ocean.named(order.name)).map((x) => x.id)])
    for (const id of ids) await ocean.remove(id)
    // "Deleted" is only said once DigitalOcean no longer lists it.
    const until = Date.now() + this.waits.lookup
    for (const id of ids) {
      while (await ocean.get(id)) {
        if (Date.now() > until) throw new Stop('DigitalOcean still lists the computer. Wait a minute and press Delete again, or delete it on DigitalOcean’s page.')
        await this.pause(this.waits.poll)
      }
    }
    await ocean.signOut()
    this.go({ phase: 'start', how: undefined, order: undefined, droplet: undefined, target: undefined, hostKey: undefined, prepared: undefined, problem: undefined })
  }

  /* ------------------------------------------------------------------ the work */

  private at(step: SetupStepId, part: number, line: string): void {
    const [from, to] = FROM[this.saved.how ?? 'own'][step]
    this.show({ step, percent: Math.round((from + (to - from) * Math.min(1, Math.max(0, part))) * 10) / 10, line })
  }

  /** All steps, from the top. A dropped line is waited out; anything else stops with words. */
  private async work(first?: { session: SshSession; password?: string }): Promise<void> {
    if (this.working) return
    this.working = true
    this.go({ phase: 'working', problem: undefined }, { percent: this.live.percent ?? 0, line: 'Starting' })
    let since = 0
    let wait = this.waits.retry
    let best = ''
    try {
      for (;;) {
        try {
          if (this.saved.how === 'rent' && !this.saved.updating) {
            this.at('create', 0.1, 'DigitalOcean is making the computer')
            const host = await this.create()
            if (this.saved.target?.host !== host) this.save({ target: { host, port: this.d.sshPort ?? 22, user: 'root' }, hostKey: undefined, prepared: false })
          }
          this.at('check', 0.2, 'Looking at the computer')
          await this.prepare(first)
          first = undefined
          const s = await this.there()
          await this.copy(s)
          await this.install(s)
          await this.join(s)
          break
        } catch (e) {
          const dropped = (e instanceof SshError && e.kind === 'offline') || (e instanceof DoError && e.kind === 'unsure')
          if (!dropped || this.stopped) throw e
          // Got further than last time: the clock starts again.
          const now = `${this.live.step} ${this.live.percent}`
          if (!since || now !== best) [since, wait, best] = [Date.now(), this.waits.retry, now]
          if (Date.now() - since > this.waits.offline) throw e
          // A password sign-in cannot be repeated (the password is gone).
          if (first && !this.saved.prepared && first.session.closed && first.password) throw e
          this.show({ line: 'Waiting for the connection' })
          await this.pause(wait)
          wait = Math.min(wait * 2, this.waits.retry * 10)
        }
      }
      this.working = false
      if (this.saved.updating) return this.startOver()
      this.save({ phase: 'subscriptions' })
      await this.offerSubscriptions()
    } catch (e) {
      this.working = false
      if (this.stopped) return
      const why = this.plain(e)
      this.d.log(`heroes computer: stopped at ${this.live.step ?? 'the start'}`)
      const { step, percent } = this.live
      const { how, prepared, target, hostKey } = this.saved
      if (how === 'own' && !prepared && target && hostKey) {
        // Not ours yet, and the password is gone: back to that screen, with the reason.
        const { public: publicKey } = await this.key()
        return this.go({ phase: 'start', problem: undefined }, { phase: 'own', own: ownView(target, hostKey, publicKey), problem: why })
      }
      this.go({ phase: 'problem', problem: why }, { ...(step ? { step } : {}), ...(percent !== undefined ? { percent } : {}) })
    } finally {
      first?.session.end()
    }
  }

  private async pause(ms: number): Promise<void> {
    await sleep(ms)
    if (this.stopped) throw new Stop('Stopped.')
  }

  /** The first sign-in: is this computer good enough, and our own account on it. Skipped once that account is there. */
  private async prepare(first?: { session: SshSession; password?: string }): Promise<void> {
    if (this.saved.prepared) return
    const key = await this.key()
    let session = first?.session
    if (!session || session.closed) {
      const { target } = this.saved
      if (!target) throw new Stop('Start over with the address of the computer.')
      if (!this.saved.hostKey) {
        // Only a computer rented a moment ago gets here: its address came from DigitalOcean over https, so the first key it shows is taken and pinned.
        this.save({ hostKey: await readHostKey(target) })
      }
      try {
        session = await connect(target, { key: key.private }, this.saved.hostKey!)
      } catch (e) {
        // A new computer answers before it has learned our key.
        if (this.saved.how === 'rent' && e instanceof SshError && e.kind === 'auth') throw new SshError('offline', e.message)
        throw e
      }
    }
    try {
      const look = readLook((await session.exec(LOOK)).out)
      const wrong = judge(look, !!first?.password)
      if (wrong) throw new Stop(wrong)
      this.at('check', 0.6, 'Making room for your Heroes')
      const asRoot = look!.root ? 'root' : look!.free ? 'sudo' : 'sudo-password'
      const r = await session.exec(prepareScript(key.public), { asRoot, timeoutMs: 15 * 60_000, ...(asRoot === 'sudo-password' ? { stdin: `${first!.password}\n` } : {}) })
      if (r.code === 21) throw new Stop(`That computer already has a user called “${HERO_USER}” that Tinihero did not make. Tinihero left it alone.`)
      if (r.code !== 0 || !/^prepared$/m.test(r.out)) {
        if (asRoot === 'sudo-password' && r.code === 1 && !r.out) throw new Stop('This user may not install programs there, or its password for that is a different one. Use the root user instead.')
        throw new Stop(`The computer could not be prepared.${said(r.err, r.out)}`)
      }
      this.save({ prepared: true })
    } finally {
      session.end()
    }
  }

  /** Signed in as the `heroes` account. */
  private there(): Promise<SshSession> {
    if (this.session) return this.session
    const target = this.saved.target ?? this.saved.home?.target
    const hostKey = this.saved.hostKey ?? this.saved.home?.hostKey
    const p = (async () => {
      if (!target || !hostKey) throw new Stop('Start over with the address of the computer.')
      try {
        return await connect({ ...target, user: HERO_USER }, { key: (await this.key()).private }, hostKey)
      } catch (e) {
        if (e instanceof SshError && e.kind === 'auth') throw new Stop(`That computer does not let the user “${HERO_USER}” sign in. Its SSH settings may allow only some users.`)
        throw e
      }
    })()
    this.session = p
    const drop = (): void => { if (this.session === p) this.session = undefined }
    p.then((s) => s.whenClosed(drop), drop)
    return p
  }

  private archive(): { file: string; sha: string } | undefined {
    if (this.pack) return this.pack
    const file = this.d.archive()
    if (!file) return undefined
    try {
      return (this.pack = { file, sha: createHash('sha256').update(readFileSync(file)).digest('hex') })
    } catch {
      return undefined
    }
  }

  private async copy(s: SshSession): Promise<void> {
    const pack = this.archive()
    if (!pack) throw new Stop('This copy of Tinihero does not hold the Heroes’ program. Install the newest Tinihero.')
    this.at('copy', 0, 'Bringing Tinihero over')
    const have = (await this.ok(s, haveScript(pack.sha))).trim()
    if (have !== 'have') {
      const bytes = readFileSync(pack.file)
      const from = Number(have) || 0
      const at = from <= bytes.length ? from : 0
      if (at < bytes.length) await this.send(s, appendScript(pack.sha, at), bytes.subarray(at), (sent) => this.at('copy', (at + sent) / bytes.length, 'Bringing Tinihero over'))
      const r = await s.exec(unpackScript(pack.sha), { timeoutMs: 5 * 60_000 })
      if (r.code === 22) throw new SshError('offline', 'The copy arrived damaged.')
      if (r.code !== 0) throw new Stop(`The program could not be unpacked there.${said(r.err)}`)
    }
    await this.ok(s, ENV_SCRIPT, runnerEnv(this.d.owner()))
  }

  private async send(s: SshSession, script: string, bytes: Buffer, progress: (sent: number) => void): Promise<void> {
    const ch = await s.open(script)
    ch.resume()
    ch.stderr.resume()
    const closed = new Promise<number>((ok) => {
      let code = 255
      ch.on('exit', (c: number | null) => { code = c ?? 255 })
      ch.on('close', () => ok(code))
      ch.on('error', () => ok(255))
      s.whenClosed(() => ok(255))
    })
    let gone = false
    void closed.then(() => { gone = true })
    const size = 64 * 1024
    for (let i = 0; i < bytes.length && !gone; i += size) {
      // The channel says when it is full; waiting for that keeps the progress honest.
      if (!ch.write(bytes.subarray(i, i + size))) await Promise.race([new Promise((r) => ch.once('drain', r)), closed])
      progress(Math.min(bytes.length, i + size))
    }
    ch.end()
    if ((await closed) !== 0) throw new SshError('offline', 'The connection dropped while copying.')
  }

  private async install(s: SshSession): Promise<void> {
    const { sha } = this.archive()!
    this.at('install', 0, 'Starting the installer')
    let log = ''
    let bytes = 0
    let starts = 0
    for (;;) {
      const how = (await this.ok(s, installScript(sha))).trim()
      if (how === 'installed') return
      if (++starts > 2) throw new Stop('The installer stopped twice without saying why. Is that computer short of memory?')
      log = ''
      bytes = 0
      for (;;) {
        const r = await s.exec(followScript(bytes))
        const nl = r.out.indexOf('\n')
        const [state, code] = r.out.slice(0, nl).split(' ')
        if (r.code !== 0 || nl < 0) throw new SshError('offline', 'The computer did not answer.')
        const more = r.out.slice(nl + 1)
        log = (log + more).slice(-400_000)
        bytes += Buffer.byteLength(more)
        const now = installProgress(log)
        this.at('install', now.part, now.line)
        if (state === 'idle' && code === '0') return
        if (state === 'idle' && code !== '-') throw new Stop(`Installing stopped at “${now.line}”.${said(log)}`)
        // Idle without an exit code: it was cut off (a restart of that computer). Start it once more.
        if (state === 'idle') break
        await this.pause(this.waits.poll)
      }
    }
  }

  /** The program's own one-time code, then pairing through the tunnel. */
  private async join(s: SshSession): Promise<void> {
    this.at('connect', 0.1, 'Connecting')
    const { target, hostKey, how, order } = this.saved
    if (!target || !hostKey) throw new Stop('Start over with the address of the computer.')
    const address = target.host
    const { sha } = this.archive()!
    // The same address with another fingerprint is a reinstalled computer: the old pairing means nothing there.
    const same = this.saved.home?.hostKey === hostKey && this.saved.home.target.host === address
    const known = same && this.d.remote.pairedThrough(address)
    if (!same) this.tunnel.close()
    this.save({ home: { target, hostKey, sha, how: how ?? 'own', ...(order ? { rented: { name: order.name, monthly: order.monthly } } : this.saved.updating && this.saved.home?.rented ? { rented: this.saved.home.rented } : {}) } })
    if (known) return
    const until = Date.now() + 90_000
    for (;;) {
      const r = await s.exec('exec helm-dots pair', { timeoutMs: 20_000 })
      const code = /^Pairing code: (\d{6})\b/m.exec(r.out)?.[1]
      if (code) {
        try {
          return await this.d.remote.pairThrough(address, code)
        } catch (e) {
          if (this.tunnel.why?.includes('AllowTcpForwarding')) throw new Stop(this.tunnel.why)
          if (Date.now() > until) throw e
        }
      } else if (Date.now() > until) throw new Stop(`The Heroes’ program does not start there.${said(r.err, r.out)}`)
      await this.pause(this.waits.poll)
    }
  }

  private async ok(s: SshSession, script: string, stdin?: string): Promise<string> {
    const r = await s.exec(script, stdin === undefined ? {} : { stdin })
    if (r.code !== 0) throw new Stop(`That computer could not do the next step.${said(r.err)}`)
    return r.out
  }

  /* ------------------------------------------------------------------ subscriptions there */

  private async offerSubscriptions(): Promise<void> {
    const here = await this.d.subscriptions().catch(() => [])
    const keys: ServerKey[] = this.d.keys().map((k) => ({ ...k, saved: false }))
    this.live = { subscriptions: here.filter((x) => SERVER_SUBSCRIPTIONS.includes(x.id)).map((x) => ({ id: x.id, label: x.label, state: 'off' })), keys }
    this.show()
    const on = await this.signedInThere().catch(() => null)
    if (on) this.show({ subscriptions: this.live.subscriptions?.map((x) => (on.subs.has(x.id) && x.state === 'off' ? { ...x, state: 'on' } : x)), keys: this.live.keys?.map((k) => ({ ...k, saved: k.saved || on.keys.has(k.id) })) })
  }

  private async signedInThere(): Promise<{ subs: Set<string>; keys: Set<string> }> {
    const r = await (await this.there()).exec('exec helm-dots signed-in', { timeoutMs: 90_000 })
    const j = JSON.parse(r.out) as { subscriptions?: unknown; keys?: unknown }
    const set = (v: unknown): Set<string> => new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
    return { subs: set(j.subscriptions), keys: set(j.keys) }
  }

  private patchSub(id: ServerSubscriptionId, p: { [K in keyof ServerSubscription]?: ServerSubscription[K] | undefined }): void {
    this.show({ subscriptions: this.live.subscriptions?.map((x) => (x.id === id ? (Object.fromEntries(Object.entries({ ...x, ...p }).filter(([, v]) => v !== undefined)) as unknown as ServerSubscription) : x)) })
  }

  private async signInThere(id: ServerSubscriptionId): Promise<void> {
    if (this.saved.phase !== 'subscriptions' || this.logins.has(id) || !this.live.subscriptions?.some((x) => x.id === id && x.state === 'off')) return
    const me: { ch?: ClientChannel; url?: string; stopped?: boolean } = {}
    this.logins.set(id, me)
    this.patchSub(id, { state: 'starting', problem: undefined })
    let timer: ReturnType<typeof setTimeout> | undefined
    let problem: string | undefined
    try {
      const ch = await (await this.there()).open(`exec helm-dots sign-in ${id}`, { pty: true })
      me.ch = ch
      if (me.stopped) ch.destroy()
      timer = setTimeout(() => ch.destroy(), SIGNIN_MS)
      await new Promise<void>((done) => {
        let out = ''
        const read = (d: Buffer): void => {
          out = (out + d.toString('utf8')).slice(-64_000)
          const { url, code } = readSignIn(id, out)
          if (!url || (id !== 'claude' && id !== 'kimi' && !code)) return
          const fresh = me.url !== url
          me.url = url
          this.patchSub(id, { state: 'waiting', url, code, wantsCode: id === 'claude' ? true : undefined })
          if (fresh && allowedPage(id, url)) this.d.openUrl(url)
        }
        ch.on('data', read)
        ch.stderr.on('data', read)
        ch.on('close', () => done())
        ch.on('error', () => done())
      })
      if (!me.stopped) {
        const on = (await this.signedInThere()).subs.has(id)
        if (on) return this.patchSub(id, { state: 'on', url: undefined, code: undefined, wantsCode: undefined, problem: undefined })
        problem = 'The sign-in did not finish. Try it again.'
      }
    } catch (e) {
      problem = this.plain(e)
    } finally {
      clearTimeout(timer)
      this.logins.delete(id)
      if (this.live.subscriptions?.some((x) => x.id === id && x.state !== 'on')) this.patchSub(id, { state: 'off', url: undefined, code: undefined, wantsCode: undefined, problem })
    }
  }

  /* ------------------------------------------------------------------ on disk */

  /** Known sentences as they are; anything unexpected becomes one plain line (its details could hold anything). */
  private plain(e: unknown): string {
    if (e instanceof Stop || e instanceof SshError || e instanceof DoError) return e.message
    if (e instanceof Error && e.constructor === Error && e.message.length < 300) return e.message
    this.d.log(`heroes computer: ${e instanceof Error ? e.name : 'error'}`)
    return 'Something unexpected went wrong. Try again.'
  }

  private async secretsReady(): Promise<KeyStorage<Secrets>> {
    this.store ??= this.d.storage().then((s) => {
      this.secrets = { ...s.read() }
      return s
    })
    try {
      const s = await this.store
      if (await s.available()) return s
    } catch {
      this.store = undefined
    }
    throw new Stop('Tinihero could not open the secure storage of this computer, so it cannot keep its key safe.')
  }

  private async keep(p: { [K in keyof Secrets]?: Secrets[K] | undefined }): Promise<void> {
    const store = await this.secretsReady()
    this.secrets = Object.fromEntries(Object.entries({ ...this.secrets, ...p }).filter(([, v]) => v !== undefined)) as Secrets
    await store.write(this.secrets)
  }

  private async key(): Promise<{ private: string; public: string }> {
    await this.secretsReady()
    if (!this.secrets.key) await this.keep({ key: await makeKey() })
    return this.secrets.key!
  }

  private load(): Saved {
    try {
      const j = JSON.parse(readFileSync(this.d.file, 'utf8')) as Saved
      if (j?.v === 1 && typeof j.phase === 'string') return j
    } catch {
      // first time
    }
    return { v: 1, phase: 'start' }
  }

  private save(p: { [K in keyof Saved]?: Saved[K] | undefined }): void {
    this.saved = JSON.parse(JSON.stringify({ ...this.saved, ...p })) as Saved
    const tmp = `${this.d.file}.tmp`
    writeFileSync(tmp, JSON.stringify(this.saved), { mode: 0o600 })
    chmodSync(tmp, 0o600)
    renameSync(tmp, this.d.file)
  }
}
