/**
 * Shared chats, main side: who in a shared workspace's room may see this person's chats of THAT
 * workspace, and the sealed line between two such Helms that carries everything about a chat
 * (shared/together-chats.ts). Electron-free.
 *
 * The rule is "whoever has the workspace's code is in that workspace", and the code itself is the
 * proof. Its secret never travels (the room name is a one-way hash of it):
 *   hello   each Helm says its id, two public keys and this start's session id, signed, plus an
 *           HMAC over all of that keyed from the code's secret (code.ts roomProofKey). Without the
 *           code nobody can make one, and a code of another workspace makes one that fails here.
 *   sealed  every message is encrypted for that one Helm, signed and numbered (seal.ts). Its key
 *           comes from the two Helms' X25519 secret AND the code's secret, both sessions and the
 *           room. A frame that is not from a proven Helm, not for this session, or not newer than
 *           the last one is dropped.
 * Nothing about one workspace is ever said in another workspace's room, and a workspace that is
 * not shared has no room at all. A typed message ("prompt") runs code on this Mac, so main also
 * checks the person's own switch (Settings > Together) before the window ever sees it.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { join } from 'node:path'
import { FRESH_MS, type Person } from '@shared/together'
import { CHAT_SHARE_EVENT, CHAT_SHARE_VERSION, FRIEND_CHATS_IPC, isFriendMsg, type FriendEvent, type FriendLink, type FriendMsg, type SendResult, type TrustedFriend } from '@shared/together-chats'
import { Identity, canon, isKeyText, isWireId, publicSignKey, verifySig, type PublicKeyText } from './identity'
import { isFrame, openFrame, sealMessage, sessionKey, type OpenSession, type SendSession } from './seal'
import type { KeyObject } from 'node:crypto'

/** One shared project's room, as the Together service hands it over. */
export interface RoomPort {
  workspace: string
  room: string
  /** Made from the code's secret (code.ts roomProofKey): proves a Helm holds this workspace's code. */
  proof: Buffer
  /** Everyone presence lists right now (me first). */
  people(): Person[]
  online(): boolean
  /** A broadcast to everyone else in the room (dropped while offline). */
  send(event: string, payload: Record<string, unknown>): void
}

export interface ChatShareDeps {
  /** <userData>: together-chats.json lives here. */
  dataDir: string
  me(): { id: string; name: string }
  /** Settings > Together > "Let friends type into my chats". */
  friendsCanType(): boolean
  /** Main -> window. */
  push(channel: string, payload: unknown): void
  now?: () => number
  /** How long a person may be in the room without a hello before their Helm counts as too old. */
  graceMs?: number
  /** Frames per second this Helm sends at most (all rooms together). */
  framesPerSecond?: number
}

interface Peer {
  id: string
  name: string
  sign: PublicKeyText
  box: PublicKeyText
  sid: string
  /** Their clock when they said hello (a replayed older hello never replaces a newer one). */
  helloAt: number
  /** When this Helm first heard of this session (ms, my clock). */
  born: number
  /** Presence has listed them since. */
  wasHere: boolean
  signKey: KeyObject
  shared: Buffer | null
  out: SendSession | null
  inn: OpenSession | null
  /** A sealed frame from them opened here: they know this Helm too, so chats can flow. */
  heard: boolean
}

interface Room {
  port: RoomPort
  peers: Map<string, Peer>
  /** When each person in the room was first seen without a hello. */
  seen: Map<string, number>
  /** How often each of them was asked. */
  asked: Map<string, number>
  helloAt: number
  helloTimer: ReturnType<typeof setTimeout> | null
  helloAsk: boolean
  /** People whose Helm still speaks the old three-word check: "needs to update". */
  old: Set<string>
}

/** Things a sealed line says to main itself (never shown to the window). */
type LineMsg = { k: 'hi'; re?: boolean }

const HELLO_GAP_MS = 1500
const HELLO_RETRY_MS = 3000
const PRESENCE_WAIT_MS = 15_000
const BURST_MS = 1000
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/[\r\n\t]+/g, ' ').slice(0, max) : '')
const sleep = (ms: number) =>
  new Promise<void>((r) => {
    const t = setTimeout(r, ms)
    t.unref?.()
  })

export class ChatShare {
  private readonly identity: Identity
  private readonly rooms = new Map<string, Room>()
  /** New every start: frames sealed for an older start of this Helm open nothing. */
  private readonly sid = randomBytes(12).toString('base64url')
  private readonly now: () => number
  private readonly graceMs: number
  private readonly gapMs: number
  private nextAt = 0
  private chain: Promise<unknown> = Promise.resolve()
  private emitTimer: ReturnType<typeof setTimeout> | null = null
  /** Why frames were dropped (tests and the e2e read it; nothing else does). */
  readonly dropped: Record<string, number> = {}

  constructor(private readonly deps: ChatShareDeps) {
    this.identity = new Identity(join(deps.dataDir, 'together-chats.json'))
    this.now = deps.now ?? Date.now
    this.graceMs = deps.graceMs ?? 8000
    this.gapMs = 1000 / (deps.framesPerSecond ?? 12)
  }

  /* ------------------------------------------------------------------ rooms (called by the Together service) */

  roomOpened(port: RoomPort): void {
    if (this.rooms.has(port.workspace)) return
    this.rooms.set(port.workspace, { port, peers: new Map(), seen: new Map(), asked: new Map(), helloAt: 0, helloTimer: null, helloAsk: false, old: new Set() })
    this.emit()
  }

  roomClosed(workspace: string): void {
    const room = this.rooms.get(workspace)
    if (!room) return
    this.rooms.delete(workspace)
    if (room.helloTimer) clearTimeout(room.helloTimer)
    this.emit()
  }

  roomStatus(workspace: string, online: boolean): void {
    const room = this.rooms.get(workspace)
    if (!room) return
    if (online) this.hello(room)
    else {
      // The socket is gone: nobody can be reached, and they will say hello again when it is back.
      room.peers.clear()
      room.seen.clear()
      room.asked.clear()
    }
    this.emit()
  }

  /** Presence changed: greet whoever is new, forget whoever left. */
  roomPeople(workspace: string): void {
    const room = this.rooms.get(workspace)
    if (!room) return
    const now = this.now()
    const here = new Set(room.port.people().filter((p) => !p.me && now - p.at < FRESH_MS).map((p) => p.id))
    let greet = false
    for (const id of here) {
      if (room.seen.has(id)) continue
      room.seen.set(id, now)
      if (!room.peers.has(id)) greet = true
      const t = setTimeout(() => this.emit(), this.graceMs + 50)
      t.unref?.()
    }
    for (const id of [...room.seen.keys()]) {
      if (here.has(id)) continue
      room.seen.delete(id)
      room.asked.delete(id)
      room.old.delete(id)
    }
    // Gone from the room (a hello can arrive a moment before presence shows them: that is not "gone").
    for (const peer of [...room.peers.values()]) {
      if (here.has(peer.id)) {
        peer.wasHere = true
        continue
      }
      if (!peer.wasHere && now - peer.born < PRESENCE_WAIT_MS) continue
      room.peers.delete(peer.id)
    }
    if (greet) this.hello(room)
    this.emit()
  }

  roomMessage(workspace: string, event: string, payload: Record<string, unknown>): void {
    if (event !== CHAT_SHARE_EVENT) return
    const room = this.rooms.get(workspace)
    if (!room) return
    try {
      if (payload.t === 'hello') this.onHello(room, payload)
      else if (payload.t === 'sas1' || payload.t === 'sas2' || payload.t === 'sas3') this.onOld(room, payload.f)
      else if (payload.t === 'm') this.onFrame(room, payload)
    } catch {
      // Whatever a stranger sends, it must never take the room down.
      this.drop('error')
    }
  }

  stop(): void {
    for (const w of [...this.rooms.keys()]) this.roomClosed(w)
    if (this.emitTimer) clearTimeout(this.emitTimer)
    this.emitTimer = null
  }

  private drop(why: string): void {
    this.dropped[why] = (this.dropped[why] ?? 0) + 1
  }

  /* ------------------------------------------------------------------ hello */

  private side(): { id: string; sign: PublicKeyText; box: PublicKeyText } {
    return { id: this.deps.me().id, sign: this.identity.signPub, box: this.identity.boxPub }
  }

  /** Say who this Helm is (at most every 1.5 s per room). `ask` = answer even if you know me. */
  private hello(room: Room, ask = false): void {
    room.helloAsk ||= ask
    if (room.helloTimer) return
    const wait = Math.max(0, room.helloAt + HELLO_GAP_MS - this.now())
    room.helloTimer = setTimeout(() => {
      room.helloTimer = null
      if (!this.rooms.has(room.port.workspace)) return
      room.helloAt = this.now()
      const me = this.deps.me()
      const name = str(me.name, 60) || 'Someone'
      const body = { v: CHAT_SHARE_VERSION, id: me.id, name, sign: this.identity.signPub, box: this.identity.boxPub, sid: this.sid, at: room.helloAt }
      const fields = helloFields(room.port.room, body)
      const sig = this.identity.sign(canon(['helm-cs-hello2', ...fields]))
      const mac = helloProof(room.port.proof, fields)
      room.port.send(CHAT_SHARE_EVENT, { t: 'hello', ...body, ...(room.helloAsk ? { ask: 1 } : {}), sig, mac })
      room.helloAsk = false
      // Someone in the room who has not answered yet: ask again, a few times.
      const quiet = [...room.seen.keys()].filter((id) => !room.peers.has(id) && (room.asked.get(id) ?? 0) < 3)
      if (quiet.length) {
        for (const id of quiet) room.asked.set(id, (room.asked.get(id) ?? 0) + 1)
        const t = setTimeout(() => {
          if ([...room.seen.keys()].some((id) => !room.peers.has(id))) this.hello(room, true)
        }, HELLO_RETRY_MS)
        t.unref?.()
      }
    }, wait)
    room.helloTimer.unref?.()
  }

  private onHello(room: Room, m: Record<string, unknown>): void {
    const me = this.deps.me()
    const id = m.id
    const sid = m.sid
    // A Helm from before codes were the proof (it starts the three-word check): it has to update.
    if (m.v === 1) return this.onOld(room, id)
    if (!isWireId(id) || id === me.id || !isWireId(sid) || !isKeyText(m.sign) || !isKeyText(m.box) || typeof m.v !== 'number' || m.v < 2 || typeof m.at !== 'number' || typeof m.name !== 'string' || m.name.length > 60) return this.drop('hello-shape')
    const fields = helloFields(room.port.room, { v: m.v, id, name: m.name, sign: m.sign, box: m.box, sid, at: m.at })
    // The code is the proof: no proof, or one made with another workspace's code, and they are not in.
    if (!checkProof(room.port.proof, fields, m.mac)) return this.drop('hello-proof')
    if (!verifySig(m.sign, canon(['helm-cs-hello2', ...fields]), m.sig)) return this.drop('hello-signature')
    const name = str(m.name, 60).trim() || 'Someone'
    room.old.delete(id)
    const old = room.peers.get(id)
    const sameKeys = old?.sign === m.sign && old?.box === m.box
    if (old && sameKeys && old.sid === sid) {
      old.name = name
      if (m.ask) this.hello(room)
      return
    }
    // A hello that was recorded earlier must not put an old session back.
    if (old && sameKeys && m.at <= old.helloAt) return this.drop('hello-old')
    // Two Helms claim one person: whoever is here first stays, until presence says they left.
    if (old && !sameKeys) return this.drop('hello-other-keys')
    const peer: Peer = {
      id,
      name,
      sign: m.sign,
      box: m.box,
      sid,
      helloAt: m.at,
      born: this.now(),
      wasHere: room.seen.has(id),
      signKey: publicSignKey(m.sign),
      shared: null,
      out: null,
      inn: null,
      heard: false
    }
    room.peers.set(id, peer)
    this.identity.remember(room.port.workspace, id, name, this.now())
    // They learn (or hear again) that this Helm is here; their answer opens the line both ways.
    void this.sendLine(room, peer, { k: 'hi' })
    // New to me: they may not know me yet either.
    this.hello(room)
    this.emit()
  }

  /** Someone whose Helm still uses the three-word check. Only shown for people presence lists here. */
  private onOld(room: Room, id: unknown): void {
    if (!isWireId(id) || id === this.deps.me().id || room.peers.has(id)) return this.drop('old-helm')
    if (!room.old.has(id)) {
      room.old.add(id)
      this.emit()
    }
    this.drop('old-helm')
  }

  /* ------------------------------------------------------------------ the sealed line */

  private sessions(room: Room, peer: Peer): { out: SendSession; inn: OpenSession } {
    const me = this.deps.me().id
    // Both secrets: the pair's own (only these two Helms) and the code's (only this workspace).
    peer.shared ??= Buffer.concat([this.identity.sharedSecret(peer.box), room.port.proof])
    peer.out ??= { room: room.port.room, from: me, to: peer.id, fromSid: this.sid, toSid: peer.sid, key: sessionKey(peer.shared, room.port.room, me, peer.id, this.sid, peer.sid), n: 0 }
    peer.inn ??= { room: room.port.room, from: peer.id, to: me, fromSid: peer.sid, toSid: this.sid, key: sessionKey(peer.shared, room.port.room, peer.id, me, peer.sid, this.sid), signKey: peer.signKey, last: 0, parts: new Map() }
    return { out: peer.out, inn: peer.inn }
  }

  /** Seal and send, paced. Only ever to a Helm that proved it holds this workspace's code. */
  private sendLine(room: Room, peer: Peer, msg: FriendMsg | LineMsg): Promise<SendResult> {
    const run = async (): Promise<SendResult> => {
      if (room.peers.get(peer.id) !== peer) return { ok: false, why: 'not-ready' }
      if (!room.port.online()) return { ok: false, why: 'offline' }
      const frames = sealMessage(this.sessions(room, peer).out, msg, (d) => this.identity.sign(d))
      if (!frames) return { ok: false, why: 'too-big' }
      for (const frame of frames) {
        const now = Date.now()
        this.nextAt = Math.max(this.nextAt, now - BURST_MS)
        const wait = this.nextAt - now
        this.nextAt += this.gapMs
        if (wait > 0) await sleep(wait)
        room.port.send(CHAT_SHARE_EVENT, frame as unknown as Record<string, unknown>)
      }
      return { ok: true }
    }
    // One at a time, in order: frames of two messages never mix, numbers only go up.
    const next = this.chain.then(run, run)
    this.chain = next.catch(() => undefined)
    return next
  }

  private onFrame(room: Room, m: Record<string, unknown>): void {
    const me = this.deps.me().id
    if (m.to !== me) return
    if (!isFrame(m)) return this.drop('shape')
    const peer = room.peers.get(m.f)
    if (!peer) {
      // Someone sealed a frame for me before I heard their hello: ask for it.
      this.hello(room, true)
      return this.drop('unknown-sender')
    }
    if (m.r !== this.sid || m.s !== peer.sid) {
      // An older start of one of us: say hello so both sides have the current one.
      this.hello(room, true)
      return this.drop('session')
    }
    const res = openFrame(this.sessions(room, peer).inn, m, this.now())
    if (!res.ok) return this.drop(res.why)
    // Anything they sealed for me proves they know this Helm: the line works both ways.
    if (!peer.heard) {
      peer.heard = true
      this.emit()
    }
    if (res.message === undefined) return
    const msg = res.message as { k?: unknown; re?: unknown }
    if (msg?.k === 'hi') {
      if (!msg.re) void this.sendLine(room, peer, { k: 'hi', re: true })
      return
    }
    if (!isFriendMsg(msg)) return this.drop('message-shape')
    // This runs code on this Mac: the person's own switch decides, here, before the window hears of it.
    if (msg.k === 'prompt' && !this.deps.friendsCanType()) {
      this.drop('typing-off')
      void this.sendLine(room, peer, { k: 'ack', id: msg.id, ok: false, why: 'typing-off' })
      return
    }
    const event: FriendEvent = { type: 'msg', workspace: room.port.workspace, from: peer.id, msg }
    this.deps.push(FRIEND_CHATS_IPC.event, event)
  }

  /* ------------------------------------------------------------------ the window's side */

  /** The window sends a chat message to one friend in one shared workspace. */
  async send(req: { workspace: string; to: string; msg: FriendMsg }): Promise<SendResult> {
    const room = this.rooms.get(String(req?.workspace ?? ''))
    const peer = room?.peers.get(String(req?.to ?? ''))
    if (!room || !peer) return { ok: false, why: 'offline' }
    if (!isFriendMsg(req.msg)) return { ok: false, why: 'too-big' }
    if (!peer.heard) return { ok: false, why: 'not-ready' }
    return this.sendLine(room, peer, req.msg)
  }

  /** Everyone met in any shared workspace (names for the window; who may do what is per room). */
  friends(): TrustedFriend[] {
    const byId = new Map<string, TrustedFriend>()
    for (const m of this.identity.met()) byId.set(m.id, { id: m.id, name: m.name, at: m.at })
    return [...byId.values()]
  }

  links(): FriendLink[] {
    const now = this.now()
    const out: FriendLink[] = []
    for (const room of this.rooms.values()) {
      const workspace = room.port.workspace
      const listed = new Set<string>()
      for (const peer of room.peers.values()) {
        listed.add(peer.id)
        out.push({ workspace, id: peer.id, name: peer.name, online: true, state: peer.heard ? 'ready' : 'connecting' })
      }
      for (const p of room.port.people()) {
        if (p.me || listed.has(p.id) || now - p.at >= FRESH_MS) continue
        const seen = room.seen.get(p.id)
        // An old Helm said so; else no hello for a while: a Helm too old to share chats.
        if (!room.old.has(p.id) && (seen === undefined || now - seen < this.graceMs)) continue
        listed.add(p.id)
        out.push({ workspace, id: p.id, name: p.name, online: true, state: 'outdated' })
      }
      for (const m of this.identity.met(workspace)) {
        if (listed.has(m.id)) continue
        listed.add(m.id)
        out.push({ workspace, id: m.id, name: m.name, online: false, state: 'ready' })
      }
    }
    return out
  }

  private emit(): void {
    if (this.emitTimer) return
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null
      const event: FriendEvent = { type: 'links', links: this.links(), friends: this.friends() }
      this.deps.push(FRIEND_CHATS_IPC.event, event)
    }, 30)
    this.emitTimer.unref?.()
  }
}

/** What a hello's signature and proof cover, in order. */
function helloFields(room: string, b: { v: number; id: string; name: string; sign: string; box: string; sid: string; at: number }): (string | number)[] {
  return [b.v, room, b.id, b.name, b.sign, b.box, b.sid, b.at]
}

/** The HMAC that says "I hold this workspace's code", over who I am in this room right now. */
export function helloProof(proof: Buffer, fields: readonly (string | number)[]): string {
  return createHmac('sha256', proof).update(canon(['helm-cs-hello2-proof', ...fields])).digest('base64url')
}

function checkProof(proof: Buffer, fields: readonly (string | number)[], mac: unknown): boolean {
  if (typeof mac !== 'string' || mac.length !== 43) return false
  const want = Buffer.from(helloProof(proof, fields), 'base64url')
  const got = Buffer.from(mac, 'base64url')
  return got.length === want.length && timingSafeEqual(got, want)
}
