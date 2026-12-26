import type { EngineEvent } from '@shared/engine'
/**
 * Helm on the Mac, linked to the user's dots computer (src/shared/dots-link.ts, the runner in src/runner).
 *
 * Settings > Dots: "Dots run on: This Mac / My dots computer". After pairing, the token stays in <userData>/dots-remote.json (0600),
 * never in settings or the window. While the dots run there:
 *   - the Dots screens get the dots computer's dots (DOTS_IPC.changed) and each dot's chat as a
 *     mirrored chat (DOTS_REMOTE_IPC.chat), never the Mac's own;
 *   - every dots call (create, setup cards, schedules, memory...) and every chat action (say,
 *     answer a card, stop) goes to the dots computer (`route`, `call`).
 * The Mac always starts the connection (the dots computer cannot reach the Mac) and retries it.
 */
import { chmodSync, existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DOTS_IPC, type Dot, type DotWatchState, type DotsState } from '@shared/dots'
import { DOTS_REMOTE_IPC, applyMirrorOps, type DesktopOut, type DotsCall, type DotsHome, type DotsRemoteStatus, type DotsThumb, type RemoteChatPush } from '@shared/dots-link'
import { SCREEN_PATH, THUMB_FPS, THUMB_WIDTH, isScreenIn, type ScreenComputer, type ScreenHost, type ScreenIn, type ScreenOut } from '@shared/dot-screen'

import { MEMORY_FILE } from '@shared/dot-memory'
import { DotMemory } from './memory'

import { DOTS_PAIR, type DotsPairRequest, type DotsPairTarget } from '@shared/dots-pairing'
import { findDotsPairTarget, pairBase } from './discover'
import { DOT_NAME } from '@shared/edition'

interface Stored {
  home: DotsHome
  host?: string
  port?: number
  token?: string
  /** Its name, as it said when pairing. */
  name?: string
  /** Reached through Tinihero's own SSH sign-in (main/hero-computer/tunnel.ts), not Tailscale. */
  ssh?: boolean
}

export interface DotsBundleOut {
  v: 1
  dots: Dot[]
  watchState: Record<string, Record<string, DotWatchState>>
  files: Record<string, { file: string; text: string }[]>
  chats: unknown[]
  automations: Record<string, unknown>[]
  /** The owner profile (dot-owner.json) every dot reads. */
  owner?: string
}

export interface RemoteDotsDeps {
  /** <userData>/dots-remote.json */
  file: string
  /** This Mac's name, shown on the dots computer. */
  name: string
  push(channel: string, payload: unknown): void
  /** The Mac's own dots (to show again when the user switches back; to move). */
  local: {
    state(): DotsState
    exportAll(): { dots: Dot[]; watchState: Record<string, Record<string, DotWatchState>> }
    /** The owner profile all the user's dots share (moves with them). */
    ownerMemory?(): string | undefined
    automations(): Record<string, unknown>[]
    remove(id: string): Promise<void>
    hello(): void
  }
  log?(line: string): void
  computerEvent?(event: EngineEvent): void
  computerOffline?(): void
  fetchImpl?: typeof fetch
  pairingTarget?: () => DotsPairTarget | undefined
  /** The way to a computer that was set up in the app: a port on 127.0.0.1 here. */
  tunnel?: { local(): Promise<number>; readonly why: string | undefined; close(): void }
  WebSocketImpl?: typeof WebSocket
  /** Reconnect waits (ms): first, then doubled up to the max. */
  retryMs?: [number, number]
}

const CALL_MS = 60_000
const IMPORT_MS = 5 * 60_000

/** A dot's text files: its job and its notes (what the dots computer accepts, import.ts). */
export function dotFiles(dir: string): { file: string; text: string }[] {
  const out: { file: string; text: string }[] = []
  const read = (rel: string) => {
    try {
      const text = readFileSync(join(dir, rel), 'utf8')
      if (text.length <= 2_000_000) out.push({ file: rel, text })
    } catch {
      // not there
    }
  }
  read('instructions.md')
  const memory = new DotMemory(dir).export()
  if (memory) out.push({ file: MEMORY_FILE, text: memory })
  try {
    for (const f of readdirSync(join(dir, 'notes'))) if (/^[\w .-]{1,80}\.md$/.test(f)) read(`notes/${f}`)
  } catch {
    // no notes yet
  }
  return out
}

export class RemoteDots {
  private stored: Stored
  private ws: WebSocket | null = null
  private state: DotsRemoteStatus['state'] = 'off'
  private why: string | undefined
  private retry: ReturnType<typeof setTimeout> | null = null
  private wait: number
  private n = 0
  private readonly pending = new Map<string, { done(v: unknown): void; fail(e: Error): void; timer: ReturnType<typeof setTimeout> }>()
  private dots: DotsState | null = null
  private readonly chats = new Map<string, { rev: number; head: Record<string, unknown>; items: unknown[] }>()
  private resyncing = false
  private stopped = false
  private pairing: { view: DotsPairRequest; proof: string; target: DotsPairTarget } | undefined
  private pairTimer: ReturnType<typeof setTimeout> | undefined
  private name: string
  /** The tunnel's port here, once it is open. */
  private tunnelPort: number | undefined

  constructor(private readonly d: RemoteDotsDeps) {
    this.stored = this.load()
    this.name = d.name
    this.wait = d.retryMs?.[0] ?? 2_000
    this.connect()
  }

  /** This Mac's own name (the system's Computer Name), for the next pairing. */
  setName(name: string): void {
    this.name = name
  }

  /** The dots run on the dots computer (and it is paired): the screens show its dots. */
  get active(): boolean {
    return this.stored.home === 'remote' && !!this.stored.token
  }

  status(): DotsRemoteStatus {
    const s = this.stored
    return {
      home: s.home,
      ...(s.host ? { host: s.host } : {}),
      ...(s.port ? { port: s.port } : {}),
      ...(s.name ? { name: s.name } : {}),
      ...(s.ssh ? { ssh: true } : {}),
      state: !s.token ? (s.host ? 'not-paired' : 'off') : this.state,
      ...(this.why ? { why: this.why } : {}),
      ...(this.pairing ? { request: this.pairing.view } : {})
    }
  }

  /** Pair with the code `helm-dots pair` shows on the dots computer, then connect. */
  async pair(req: { host: string; port: number; code: string }): Promise<DotsRemoteStatus> {
    const host = String(req.host ?? '').trim()
    const port = Number(req.port) || 47861
    const code = String(req.code ?? '').replace(/\D/g, '')
    if (!/^[\w.:-]{1,255}$/.test(host)) throw new Error('That address does not look right.')
    if (code.length !== 6) throw new Error('The code has 6 digits.')
    const j = await this.redeem({ host, port }, code, `Tinihero could not reach ${host}:${port}. Is the ${DOT_NAME.dots} computer on, and Tailscale on here?`)
    this.finishPair({ host, port }, j.token, j.mac)
    return this.status()
  }

  /** Paired with this computer through Tinihero's own SSH sign-in. */
  pairedThrough(address: string): boolean {
    return this.stored.ssh === true && this.stored.host === address && !!this.stored.token
  }

  /** The app set that computer up and read the code itself (main/hero-computer/service.ts). */
  async pairThrough(address: string, code: string): Promise<void> {
    if (!this.d.tunnel) throw new Error('This version cannot connect that way.')
    this.tunnelPort = await this.d.tunnel.local()
    const j = await this.redeem({ host: '127.0.0.1', port: this.tunnelPort }, code, `The ${DOT_NAME.Dots} program there does not answer yet.`)
    this.finishPair({ host: address, port: 22 }, j.token, j.mac, true)
  }

  /** Where the program answers right now; null = not known (yet). */
  private place(): DotsPairTarget | null {
    const { host, port = 47861, ssh } = this.stored
    if (!host) return null
    if (!ssh) return { host, port }
    return this.tunnelPort ? { host: '127.0.0.1', port: this.tunnelPort } : null
  }

  private async redeem({ host, port }: DotsPairTarget, code: string, unreachable: string): Promise<{ token: string; mac?: string }> {
    const f = this.d.fetchImpl ?? fetch
    let j: { ok?: boolean; token?: string; mac?: string; why?: string }
    try {
      const r = await f(`http://${hostPart(host)}:${port}/v1/pair`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code, name: this.name }),
        signal: AbortSignal.timeout(15_000)
      })
      j = (await r.json()) as typeof j
    } catch {
      throw new Error(unreachable)
    }
    if (!j.ok || typeof j.token !== 'string') throw new Error(j.why === 'too-many' ? 'Too many tries. Wait a minute, then try again.' : 'That code did not work. Make a new one with helm-dots pair.')
    return { token: j.token, ...(j.mac ? { mac: j.mac } : {}) }
  }

  findPairingTarget(): Promise<DotsPairTarget> {
    if (this.stored.ssh) return Promise.reject(new Error(`The iPhone app cannot reach this ${DOT_NAME.Dots} computer yet.`))
    const known = this.d.pairingTarget?.() ?? (this.stored.host ? { host: this.stored.host, port: this.stored.port ?? 47861 } : undefined)
    return findDotsPairTarget(known, this.d.fetchImpl)
  }

  async requestPair(): Promise<DotsRemoteStatus> {
    if (this.pairing || this.stored.token) return this.status()
    const target = await this.findPairingTarget()
    const { id, name, address, expiresAt, proof } = await this.pairingJson(target, DOTS_PAIR.request, { name: this.name })
    if (typeof id !== 'string' || !/^[a-f0-9]{10}$/.test(id) || typeof proof !== 'string' || !/^[\w-]{43}$/.test(proof) ||
        typeof name !== 'string' || typeof address !== 'string' || typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) {
      throw new Error(`The ${DOT_NAME.Dots} computer returned an incomplete pairing request.`)
    }
    this.pairing = { view: { id, name, address, expiresAt }, proof, target }
    this.why = undefined
    this.emitStatus()
    this.queuePairPoll()
    return this.status()
  }

  private cancelPairPoll(): void {
    clearTimeout(this.pairTimer)
    this.pairTimer = undefined
    this.pairing = undefined
  }

  private queuePairPoll(): void {
    this.pairTimer = setTimeout(() => void this.pollPair(), 1500)
    this.pairTimer.unref?.()
  }

  private async pollPair(): Promise<void> {
    const pending = this.pairing
    if (!pending) return
    if (Date.now() >= pending.view.expiresAt) {
      this.cancelPairPoll()
      this.why = 'The pairing request expired. Try Pair it again.'
      this.emitStatus()
      return
    }
    try {
      const result = await this.pairingJson(pending.target, DOTS_PAIR.status, { id: pending.view.id, proof: pending.proof })
      if (this.pairing !== pending) return
      if (result.state === 'approved' && typeof result.token === 'string') {
        this.finishPair(pending.target, result.token, typeof result.mac === 'string' ? result.mac : undefined)
        return
      }
      if (result.state === 'expired') {
        this.cancelPairPoll()
        this.why = 'The pairing request expired. Try Pair it again.'
        this.emitStatus()
        return
      }
    } catch { /* A temporary connection failure can recover while the request is valid. */ }
    if (this.pairing === pending) this.queuePairPoll()
  }

  private finishPair(target: DotsPairTarget, token: string, name?: string, ssh = false): void {
    const { ssh: _, ...before } = this.stored
    const stored: Stored = { ...before, ...target, token, ...(name ? { name } : {}), ...(ssh ? { ssh } : {}) }
    this.save(stored)
    this.stored = stored
    this.cancelPairPoll()
    this.reconnect()
  }

  private async pairingJson(target: DotsPairTarget, path: string, body?: object, token?: string): Promise<Record<string, unknown>> {
    const response = await (this.d.fetchImpl ?? fetch)(`${pairBase(target)}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: 'error', signal: AbortSignal.timeout(5000)
    })
    const obj = await response.json() as Record<string, unknown>
    if (!response.ok && obj.state !== 'expired') throw new Error(typeof obj.why === 'string' ? obj.why : `The ${DOT_NAME.Dots} computer did not answer.`)
    return obj
  }

  async pendingPairs(): Promise<DotsPairRequest[]> {
    const { host, port = 47861, token, ssh } = this.stored
    if (!host || !token || ssh) return []
    const result = await this.pairingJson({ host, port }, DOTS_PAIR.pending, undefined, token)
    return Array.isArray(result.requests) ? result.requests as DotsPairRequest[] : []
  }

  async approvePair(id: string): Promise<void> {
    const { host, port = 47861, token } = this.stored
    if (!host || !token) throw new Error('Pair this Mac first.')
    await this.pairingJson({ host, port }, DOTS_PAIR.approve, { id }, token)
  }

  /** Where the dots run. The screens switch at once. */
  setHome(home: DotsHome): DotsRemoteStatus {
    if (home !== 'mac' && home !== 'remote') throw new Error('Unknown place.')
    if (home === 'remote' && !this.stored.token) throw new Error(`Pair with your ${DOT_NAME.dots} computer first.`)
    const was = this.active
    this.stored = { ...this.stored, home }
    this.save()
    if (this.active && !was) this.showRemote()
    else if (!this.active && was) this.showLocal()
    this.emitStatus()
    return this.status()
  }

  /** Forget the dots computer (its token); the dots show from this Mac again. */
  forget(): void {
    this.cancelPairPoll()
    const was = this.active
    this.stored = { home: 'mac', ...(this.stored.host && !this.stored.ssh ? { host: this.stored.host, port: this.stored.port } : {}) }
    this.save()
    this.close()
    this.d.tunnel?.close()
    if (was) this.showLocal()
    this.dots = null
    this.chats.clear()
    this.emitStatus()
  }

  /** How many dots this Mac has (Settings offers Move only with some). */
  localCount(): number {
    return this.d.local.state().dots.length
  }

  /**
   * Move this Mac's dots to the dots computer: their files, chats (`chats` = the window's dot
   * chats) and schedules. Only once it says they arrived are they removed here (their folders stay).
   */
  async move(chats: unknown[]): Promise<{ moved: number; skipped: number }> {
    if (this.state !== 'online') throw new Error(`The ${DOT_NAME.dots} computer is not connected.`)
    const { dots, watchState } = this.d.local.exportAll()
    if (!dots.length) return { moved: 0, skipped: 0 }
    const ids = new Set(dots.map((x) => x.id))
    const bundle: DotsBundleOut = {
      v: 1,
      dots,
      watchState,
      files: Object.fromEntries(dots.map((x) => [x.id, dotFiles(x.dir)])),
      chats: (Array.isArray(chats) ? chats : []).filter((c) => {
        const id = (c as { id?: unknown })?.id
        return typeof id === 'string' && ids.has(id.replace(/^dot_/, ''))
      }),
      automations: this.d.local.automations().filter((a) => typeof a.dot === 'string' && ids.has(a.dot))
    }
    const owner = this.d.local.ownerMemory?.()
    if (owner) bundle.owner = owner
    const r = (await this.request({ k: 'dots-import', id: this.nextId(), bundle }, IMPORT_MS)) as { moved: number; skipped: number }
    for (const x of dots) await this.d.local.remove(x.id).catch(() => undefined)
    this.d.log?.(`${DOT_NAME.dots} moved to the ${DOT_NAME.dots} computer: ${r.moved} (${r.skipped} already there)`)
    if (this.stored.home !== 'remote') this.setHome('remote')
    return r
  }

  /** A dots call on the dots computer. */
  call(method: DotsCall, args: unknown[]): Promise<unknown> {
    if (this.state !== 'online') return Promise.reject(new Error(`Your ${DOT_NAME.dots} computer is not connected right now.`))
    return this.request({ k: 'dots-call', id: this.nextId(), method, args }, CALL_MS)
  }

  get supportsLocalComputer(): boolean {
    return this.state === 'online' && this.dots?.localComputers === true
  }

  computerCall(dot: string, operation: string, args: unknown = {}): Promise<unknown> {
    if (this.state !== 'online') return Promise.reject(new Error(`Your ${DOT_NAME.dots} computer is not connected right now.`))
    return this.request({ k: 'dots-computer', id: this.nextId(), dot, operation, args }, 90_000)
  }

  /** startDots' router: while the dots run there, a dots IPC call goes there (null = run it here). */
  route(method: DotsCall, args: unknown[]): Promise<unknown> | null {
    return this.active ? this.call(method, args) : null
  }

  /** The window asks for the dots (its first draw): what the dots computer last said. */
  hello(): void {
    if (this.active) this.showRemote()
    else this.d.local.hello()
  }

  /* ------------------------------------------------------------------ a dot's computer on screen */

  private screen: WebSocket | null = null

  /**
   * Show a dot's computer (one at a time, shared/dot-screen.ts): Watch, or Take control from its
   * "needs you" card. Its own socket, the same token; pictures and what is shown go to the window.
   */
  openScreen(dot: string, control: boolean, maxWidth: number): void {
    this.closeScreen()
    const closed = (why: string): void => this.d.push(DOTS_REMOTE_IPC.screenInfo, { k: 'closed', why } satisfies ScreenOut)
    const { token } = this.stored
    const place = this.place()
    if (!token || !place) return closed(`Your ${DOT_NAME.dots} computer is not paired.`)
    const W = this.d.WebSocketImpl ?? WebSocket
    let ws: WebSocket
    try {
      ws = new W(`${pairBase(place).replace('http:', 'ws:')}${SCREEN_PATH}`)
    } catch (e) {
      return closed(e instanceof Error ? e.message : String(e))
    }
    ws.binaryType = 'arraybuffer'
    this.screen = ws
    ws.onopen = () => ws.send(JSON.stringify({ k: 'hello', token, v: 1, name: this.name }))
    ws.onmessage = (e) => {
      if (this.screen !== ws) return
      if (typeof e.data !== 'string') {
        this.d.push(DOTS_REMOTE_IPC.screenFrame, new Uint8Array(e.data as ArrayBuffer))
        return
      }
      let m: { k?: string }
      try {
        m = JSON.parse(e.data) as { k?: string }
      } catch {
        return
      }
      if (m.k === 'hello') ws.send(JSON.stringify({ k: 'watch', dot, control, maxWidth: Math.round(maxWidth) }))
      else this.d.push(DOTS_REMOTE_IPC.screenInfo, m)
    }
    ws.onclose = () => {
      if (this.screen !== ws) return
      this.screen = null
      closed(`The connection to your ${DOT_NAME.dots} computer dropped.`)
    }
    ws.onerror = () => undefined
  }

  /** The user's mouse and keys (the dots computer only acts on them while a hand-off waits for the user). */
  screenInput(m: unknown): void {
    if (!isScreenIn(m) || m.k === 'watch') return
    if (this.screen?.readyState === 1) this.screen.send(JSON.stringify(m))
  }

  closeScreen(): void {
    const ws = this.screen
    this.screen = null
    ws?.close()
  }

  /* ------------------------------------------------------------------ the Dots computer page */

  private readonly thumbs = new Map<string, WebSocket>()
  private listing?: { target: Stored; result: ReturnType<RemoteDots['fetchComputers']> }

  /** One more socket to the screen endpoint: the hello, then `first`; null when not paired. */
  private screenSocket(first: ScreenIn, on: { text(m: ScreenOut): void; frame?(jpeg: Uint8Array): void; close(): void }): WebSocket | null {
    const { token } = this.stored
    const place = this.place()
    if (!token || !place) return null
    const W = this.d.WebSocketImpl ?? WebSocket
    let ws: WebSocket
    try {
      ws = new W(`${pairBase(place).replace('http:', 'ws:')}${SCREEN_PATH}`)
    } catch {
      return null
    }
    ws.binaryType = 'arraybuffer'
    ws.onopen = () => ws.send(JSON.stringify({ k: 'hello', token, v: 1, name: this.name }))
    ws.onmessage = (e) => {
      if (typeof e.data !== 'string') return on.frame?.(new Uint8Array(e.data as ArrayBuffer))
      let m: ScreenOut | { k: 'hello' }
      try {
        m = JSON.parse(e.data) as ScreenOut | { k: 'hello' }
      } catch {
        return
      }
      if (m.k === 'hello') ws.send(JSON.stringify(first))
      else on.text(m)
    }
    ws.onclose = () => on.close()
    ws.onerror = () => undefined
    return ws
  }

  /** Every dot's computer there and the machine's load (ids as the dots computer names them). */
  listComputers(timeoutMs = 8_000): Promise<{ host: ScreenHost; dots: ScreenComputer[] }> {
    if (this.listing?.target === this.stored) return this.listing.result
    const result = this.fetchComputers(timeoutMs).finally(() => {
      if (this.listing?.result === result) this.listing = undefined
    })
    this.listing = { target: this.stored, result }
    return result
  }

  private fetchComputers(timeoutMs: number): Promise<{ host: ScreenHost; dots: ScreenComputer[] }> {
    return new Promise((resolve, reject) => {
      let done = false
      const finish = (f: () => void): void => {
        if (done) return
        done = true
        clearTimeout(t)
        ws?.close()
        f()
      }
      const t = setTimeout(() => finish(() => reject(new Error(`Your ${DOT_NAME.dots} computer did not answer. It may need the newest Tinihero.`))), timeoutMs)
      const ws = this.screenSocket({ k: 'list' }, {
        text: (m) => {
          if (m.k === 'computers') finish(() => resolve({ host: m.host, dots: m.dots }))
          else if (m.k === 'closed') finish(() => reject(new Error(m.why)))
        },
        close: () => finish(() => reject(new Error(`The connection to your ${DOT_NAME.dots} computer dropped.`)))
      })
      if (!ws) finish(() => reject(new Error(`Your ${DOT_NAME.dots} computer is not paired.`)))
    })
  }

  /** Small live pictures of these dots' screens (`[local id, its id there]`); the others stop. */
  openThumbs(dots: readonly (readonly [string, string])[]): void {
    const want = new Map(dots)
    for (const [dot, ws] of this.thumbs) if (!want.has(dot)) { this.thumbs.delete(dot); ws.close() }
    for (const [dot, target] of want) {
      if (this.thumbs.has(dot)) continue
      const ws = this.screenSocket({ k: 'watch', dot: target, wake: false, fps: THUMB_FPS, maxWidth: THUMB_WIDTH }, {
        frame: (jpeg) => this.thumbs.get(dot) === ws && this.d.push(DOTS_REMOTE_IPC.thumb, { dot, jpeg } satisfies DotsThumb),
        text: (m) => {
          if (this.thumbs.get(dot) !== ws) return
          if (m.k === 'asleep') this.d.push(DOTS_REMOTE_IPC.thumb, { dot, asleep: true } satisfies DotsThumb)
          else if (m.k === 'closed') this.d.push(DOTS_REMOTE_IPC.thumb, { dot, closed: m.why } satisfies DotsThumb)
        },
        close: () => {
          if (this.thumbs.get(dot) === ws) this.thumbs.delete(dot)
        }
      })
      if (ws) this.thumbs.set(dot, ws)
    }
  }

  closeThumbs(): void {
    for (const ws of this.thumbs.values()) ws.close()
    this.thumbs.clear()
  }

  stop(): void {
    this.cancelPairPoll()
    this.closeScreen()
    this.closeThumbs()
    this.stopped = true
    this.close()
  }

  /* ------------------------------------------------------------------ the link */

  private connect(): void {
    if (this.stopped || !this.stored.token || !this.stored.host || this.ws) return
    const W = this.d.WebSocketImpl ?? WebSocket
    this.state = 'connecting'
    this.emitStatus()
    if (this.stored.ssh) {
      const { token } = this.stored
      const tunnel = this.d.tunnel?.local() ?? Promise.reject(new Error('This version cannot connect that way.'))
      void tunnel.then((port) => {
        this.tunnelPort = port
        if (!this.stopped && !this.ws && this.stored.token === token) this.dial(W)
      }, (e: unknown) => this.lost(e instanceof Error ? e.message : String(e)))
      return
    }
    this.dial(W)
  }

  private dial(W: typeof WebSocket): void {
    const place = this.place()
    if (!place) return
    let ws: WebSocket
    try {
      ws = new W(`${pairBase(place).replace('http:', 'ws:')}/v1/link`)
    } catch (e) {
      this.lost(e instanceof Error ? e.message : String(e))
      return
    }
    this.ws = ws
    this.resyncing = false
    let helloSeen = false
    ws.onopen = () => {
      if (this.ws === ws) ws.send(JSON.stringify({ k: 'hello', token: this.stored.token, v: 1, name: this.name }))
    }
    ws.onmessage = (e) => {
      if (this.ws !== ws) return
      let msg: DesktopOut | { k: string }
      try {
        msg = JSON.parse(typeof e.data === 'string' ? e.data : String(e.data)) as DesktopOut
      } catch {
        return
      }
      if (msg.k === 'hello') {
        helloSeen = true
        this.state = 'online'
        this.why = undefined
        this.wait = this.d.retryMs?.[0] ?? 2_000
        this.emitStatus()
        ws.send(JSON.stringify({ k: 'dots-sub' }))
        return
      }
      this.onMessage(msg as DesktopOut)
    }
    ws.onclose = (e) => {
      if (this.ws !== ws) return
      this.ws = null
      // Turned away before hello: the dots computer forgot this Mac (Remove, or a fresh install).
      if (!helloSeen && (e.code === 4401 || e.code === 4403)) {
        this.stored = { home: 'mac', ...(this.stored.host && !this.stored.ssh ? { host: this.stored.host, port: this.stored.port } : {}) }
        this.save()
        this.why = `The ${DOT_NAME.dots} computer does not know this Mac anymore. Pair again.`
        this.state = 'off'
        this.showLocal()
        this.emitStatus()
        return
      }
      this.lost(helloSeen ? 'The connection dropped.' : (this.stored.ssh && this.d.tunnel?.why) || `Tinihero could not reach your ${DOT_NAME.dots} computer.`)
    }
    ws.onerror = () => undefined
  }

  private lost(why: string): void {
    this.state = 'offline'
    this.d.computerOffline?.()
    this.why = why
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer)
      p.fail(new Error(`Your ${DOT_NAME.dots} computer went offline.`))
      this.pending.delete(id)
    }
    this.emitStatus()
    if (this.stopped || !this.stored.token) return
    if (this.retry) clearTimeout(this.retry)
    this.retry = setTimeout(() => {
      this.retry = null
      this.connect()
    }, this.wait)
    this.wait = Math.min(this.wait * 2, this.d.retryMs?.[1] ?? 30_000)
  }

  private close(): void {
    if (this.retry) clearTimeout(this.retry)
    this.retry = null
    const ws = this.ws
    this.ws = null
    try {
      ws?.close()
    } catch {
      // already closed
    }
    this.state = 'off'
    this.d.computerOffline?.()
  }

  private reconnect(): void {
    this.close()
    this.wait = this.d.retryMs?.[0] ?? 2_000
    this.connect()
  }

  private onMessage(msg: DesktopOut): void {
    switch (msg.k) {
      case 'dots-state':
        this.resyncing = false
        this.dots = msg.state
        if (this.active) this.d.push(DOTS_IPC.changed, msg.state)
        else this.d.local.hello()
        return
      case 'dot-chat': {
        const prev = this.chats.get(msg.chat)
        let items: unknown[]
        if (msg.items) items = msg.items
        else if (prev && msg.rev === prev.rev + 1) items = msg.ops ? applyMirrorOps(prev.items, msg.ops) : prev.items
        else {
          // A burst of gaps shares one snapshot request.
          if (!this.resyncing) {
            this.resyncing = true
            this.ws?.send(JSON.stringify({ k: 'dots-sub' }))
          }
          return
        }
        const next = { rev: msg.rev, head: msg.head, items }
        this.chats.set(msg.chat, next)
        if (this.active) {
          if (msg.items) this.pushChat(msg.chat, next)
          else this.d.push(DOTS_REMOTE_IPC.chat, { chat: msg.chat, head: msg.head, ops: msg.ops ?? [] } satisfies RemoteChatPush)
        }
        return
      }
      case 'dot-chat-gone':
        this.chats.delete(msg.chat)
        if (this.active) this.d.push(DOTS_REMOTE_IPC.chat, { chat: msg.chat, gone: true } satisfies RemoteChatPush)
        return
      case 'dots-computer-event':
        this.d.computerEvent?.(msg.event)
        return
      case 'dots-result': {
        const p = this.pending.get(msg.id)
        if (!p) return
        this.pending.delete(msg.id)
        clearTimeout(p.timer)
        if (msg.ok) p.done(msg.result ?? null)
        else p.fail(new Error(msg.why ?? `The ${DOT_NAME.dots} computer said no.`))
        return
      }
    }
  }

  private pushChat(chat: string, c: { head: Record<string, unknown>; items: unknown[] }): void {
    this.d.push(DOTS_REMOTE_IPC.chat, { chat, head: c.head, items: c.items } satisfies RemoteChatPush)
  }

  private showRemote(): void {
    this.d.push(DOTS_IPC.changed, this.dots ?? { dots: [] })
    for (const [id, c] of this.chats) this.pushChat(id, c)
  }

  private showLocal(): void {
    for (const id of this.chats.keys()) this.d.push(DOTS_REMOTE_IPC.chat, { chat: id, gone: true } satisfies RemoteChatPush)
    const state = this.d.local.state()
    this.d.push(DOTS_IPC.changed, this.supportsLocalComputer ? { ...state, computers: true } : state)
  }

  private request(msg: { k: string; id: string } & Record<string, unknown>, ms: number): Promise<unknown> {
    const ws = this.ws
    if (!ws || this.state !== 'online') return Promise.reject(new Error(`Your ${DOT_NAME.dots} computer is not connected right now.`))
    return new Promise((done, fail) => {
      const timer = setTimeout(() => {
        this.pending.delete(msg.id)
        fail(new Error(`The ${DOT_NAME.dots} computer did not answer in time.`))
      }, ms)
      this.pending.set(msg.id, { done, fail, timer })
      ws.send(JSON.stringify(msg))
    })
  }

  private nextId(): string {
    return `m${Date.now().toString(36)}${++this.n}`
  }

  private emitStatus(): void {
    this.d.push(DOTS_REMOTE_IPC.statusChanged, this.status())
  }

  private load(): Stored {
    try {
      if (!existsSync(this.d.file)) return { home: 'mac' }
      const j = JSON.parse(readFileSync(this.d.file, 'utf8')) as Partial<Stored>
      return {
        home: j.home === 'remote' ? 'remote' : 'mac',
        ...(typeof j.host === 'string' ? { host: j.host } : {}),
        ...(typeof j.port === 'number' ? { port: j.port } : {}),
        ...(typeof j.token === 'string' ? { token: j.token } : {}),
        ...(typeof j.name === 'string' ? { name: j.name } : {}),
        ...(j.ssh === true ? { ssh: true } : {})
      }
    } catch {
      return { home: 'mac' }
    }
  }

  private save(stored = this.stored): void {
    const tmp = `${this.d.file}.tmp`
    writeFileSync(tmp, JSON.stringify(stored), { mode: 0o600 })
    chmodSync(tmp, 0o600)
    renameSync(tmp, this.d.file)
  }
}

/** An IPv6 address goes in brackets in a URL. */
const hostPart = (h: string) => (h.includes(':') && !h.startsWith('[') ? `[${h}]` : h)
