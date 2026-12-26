/**
 * The dots computer's link: the phone link's own server (src/main/phone/server.ts, the same
 * pairing, tokens and WebSocket), listening only on this computer's Tailscale address. Phones
 * get exactly what a Mac sends them (the publisher of features/phone/), here with no chats of its
 * own, only dots. Helm on the user's Mac is a paired device too, and may also subscribe to the dots and
 * their whole chats and call the dots' service (shared/dots-link.ts).
 *
 * A local admin socket (`<data>/admin.sock`, only this user) hands out pairing codes:
 * `helm-dots pair` over ssh.
 */
import { createServer, type Server } from 'node:http'
import { chmodSync, existsSync, rmSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { BRAIN_READY, normalizeChoice, parseEffort } from '@shared/models'
import { dotChatId } from '@shared/dots'
import { DESKTOP_FRAME_MAX, isDesktopIn, mirrorOps, type DesktopIn, type DesktopOut } from '@shared/dots-link'
import type { PhoneImageRef, PhoneOut } from '@shared/phone-link'
import { PairRequests, tailnetPeer } from '../main/phone/dot-pair-requests'
import { PhoneDevices } from '../main/phone/devices'
import { PhoneServer } from '../main/phone/server'
import { turnDiff } from '../main/checkpoints'
import { PhonePublisher } from '../renderer/src/features/phone/publisher'
import { choiceOf, newDotChat } from '../renderer/src/state/store'
import type { Chat } from '../renderer/src/types'
import type { HeadlessHelm } from './headless'
import type { RunnerDots } from './dots'
import { importBundle } from './import'
import type { WsConn } from '../main/phone/ws'
import type { DotComputers } from './computer/computers'
import type { EngineEvent } from '@shared/engine'
import type { GuardAsks } from '../main/dots/asks'
import type { LocalDotComputers } from './computer/local-dots'
import { hostNow, openScreen } from './computer/screen'
import { DOT_NAME } from '@shared/edition'

export interface RunnerLinkOptions {
  dataDir: string
  /** Where dot folders go (a moved dot's folder lands here). */
  dotsRoot: string
  name: string
  helm: HeadlessHelm
  dots: RunnerDots
  runNow(automationId: string): Promise<unknown>
  /** Save schedules that came with moved dots. */
  saveAutomation(raw: unknown): unknown
  log(line: string): void
  /** Reload the dots after an import. */
  reloadDots(): void
  /** Each dot's computer (Watch, Take control over `/v1/screen`). */
  computers?: DotComputers
  pairingPeer?: (address: string, local: string) => Promise<boolean>
  localComputers?: LocalDotComputers
  asks?: GuardAsks
}

interface Mirrored {
  rev: number
  items: string[]
  head: string
  chat: Chat
}

const itemJson = new WeakMap<object, string>()
const jsonOf = (item: object): string => {
  let s = itemJson.get(item)
  if (s === undefined) {
    s = JSON.stringify(item)
    itemJson.set(item, s)
  }
  return s
}

export class RunnerLink {
  readonly devices: PhoneDevices
  readonly pairing: PairRequests
  readonly server: PhoneServer
  readonly publisher: PhonePublisher
  private readonly desktops = new Set<string>()
  private readonly mirror = new Map<string, Mirrored>()
  private readonly images = new Map<string, string>()
  private mirrorTimer: ReturnType<typeof setTimeout> | null = null
  private admin: Server | null = null

  constructor(private readonly o: RunnerLinkOptions) {
    this.devices = new PhoneDevices(join(o.dataDir, 'link.json'))
    this.pairing = new PairRequests({ dataDir: o.dataDir, devices: this.devices, verify: o.pairingPeer ?? tailnetPeer })
    this.server = new PhoneServer({
      pairingRequests: this.pairing,
      devices: this.devices,
      macName: () => o.name,
      onMessage: (device, msg) => this.publisher.onMessage(device, msg),
      onChange: () => this.online(),
      onPaired: (_device, name) => o.log(`paired: ${name}`),
      image: (chat, item) => this.images.get(`${chat}\n${item}`) ?? null,
      isExtra: isDesktopIn,
      onExtra: (device, msg) => void this.onDesktop(device, msg as DesktopIn),
      maxFrame: DESKTOP_FRAME_MAX,
      ...(o.computers ? { screen: (device: string, conn: WsConn) => openScreen(conn, o.computers!, o.log, (id) => !!o.dots.dot(id) || !!o.localComputers?.owns(device, id), () => hostNow(o.name)) } : {})
    })
    const helm = o.helm
    const dots = o.dots
    this.publisher = new PhonePublisher({
      send: (device, msg) => Promise.resolve(this.server.send(device, msg)),
      // The dots computer has no chats of its own: only its dots (their chats open like chats).
      chats: () => [],
      workspaceOf: () => '',
      choiceOf: (chat) => choiceOf(helm.state, chat),
      hasDir: (chat) => !!chat.dir,
      prompt: (chat, text, steer) => (steer ? void helm.steer(chat.id, text) : helm.say(chat.id, text)),
      respond: (chat, request, allow) => helm.respond(chat.id, request, allow),
      setModel: (chat, brain, model) => {
        if (!BRAIN_READY[brain]) return `That AI is not set up on your ${DOT_NAME.dots} computer.`
        if (normalizeChoice(brain, { model }).model !== model) return `Your ${DOT_NAME.dots} computer does not know that model.`
        helm.dispatch({ type: 'chat/set-model', id: chat.id, brain, model })
        return null
      },
      setEffort: (chat, effort) => {
        const now = helm.chat(chat.id) ?? chat
        const cur = choiceOf(helm.state, now)
        const level = parseEffort(now.brain, effort, cur.model)
        if (!level) return 'That model has no such effort level.'
        helm.dispatch({ type: 'chat/set-effort', id: chat.id, effort: level })
        return null
      },
      stop: (chat) => helm.cancel(chat.id),
      diff: async (chat, turn, path) => (chat.dir ? turnDiff(chat.dir, chat.id, turn, path) : null),
      preview: async () => ({ why: `Previews of a ${DOT_NAME.dot}’s site are not on the ${DOT_NAME.dots} computer yet.` }),
      workspaces: () => [],
      newChat: () => ({ why: `This is your ${DOT_NAME.dots} computer: start a chat on your Mac, or message a ${DOT_NAME.dot}.` }),
      // No chats or projects of its own: the chat menu and projects live on the user's Mac.
      chatMenu: () => 'Pin, Rename and Archive are for chats on your Mac.',
      folders: async () => ({ why: `Projects live on your Mac, not on your ${DOT_NAME.dots} computer.` }),
      addProject: async () => ({ why: `Projects live on your Mac, not on your ${DOT_NAME.dots} computer.` }),
      newProject: async () => ({ why: `Projects live on your Mac, not on your ${DOT_NAME.dots} computer.` }),
      allowImages: (refs: PhoneImageRef[]) => {
        for (const r of refs.slice(0, 200)) {
          if (!isAbsolute(r.path)) continue
          const key = `${r.chat}\n${r.item}`
          this.images.delete(key)
          this.images.set(key, r.path)
        }
        while (this.images.size > 500) this.images.delete(this.images.keys().next().value as string)
      },
      dots: () => dots.phoneDots(),
      dotChats: () => helm.dotChats().filter((c) => dots.dotName(c.id)),
      dotName: (chatId) => dots.dotName(chatId),
      setAccess: (chat, access) => {
        helm.setAccess(chat.id, access)
        return null
      },
      dotSay: (dot, text) => dots.deliver(dot, text),
      callCheckpoint: (dot, device, checkpoint, at) => {
        const v = dots.dot(dot)
        if (!v) return `That ${DOT_NAME.dot} is not on this computer any more.`
        const id = dotChatId(dot)
        helm.dispatch({ type: 'chat/dot-call', id, checkpoint, device, at, ...(helm.chat(id) ? {} : { create: newDotChat(v) }) })
        return null
      },
      sendCallTurn: (chat, text) => helm.send(chat.id, text),
      dotLook: async (dot, look, name) => dots.setLook(dot, look, name),
      dotPin: async (dot, pinned) => dots.setPinned(dot, pinned),
      dotMenu: (dot, action) => dots.menu(dot, action),
      newDot: async (name, look) => dots.newDot(name, look),
      pick: (chat, item, card, answer) => dots.pick(chat, item, card, answer),
      change: (chat, request, text) => dots.change(chat, request, text),
      notes: (dot) => dots.notes(dot),
      saveNote: (dot, file, text) => dots.saveNote(dot, file, text)
    })
  }

  async listen(host: string, port: number): Promise<number> {
    const got = await this.server.listen(host, port)
    this.devices.port = got
    return got
  }

  get host(): string | null {
    return this.server.host
  }

  get port(): number | null {
    return this.server.port
  }

  /** Phones and desktops that are connected now. */
  private online(): void {
    const on = this.devices
      .list()
      .filter((d) => this.server.online(d.id))
      .map((d) => d.id)
    for (const d of [...this.desktops]) {
      if (on.includes(d)) continue
      this.desktops.delete(d)
      if (this.o.asks) this.o.localComputers?.disconnect(d, this.o.asks)
    }
    this.publisher.setOnline(on)
  }

  /** Anything changed: the phones' list and open chats, the desktops' dots. */
  changed(): void {
    this.publisher.changed()
    if (this.desktops.size && !this.mirrorTimer) {
      this.mirrorTimer = setTimeout(() => {
        this.mirrorTimer = null
        this.sendMirror()
      }, 120)
    }
  }

  /* ------------------------------------------------------------------ desktops */

  private sendTo(device: string, msg: DesktopOut): boolean {
    return this.server.sendAny(device, msg)
  }

  private headOf(chat: Chat): string {
    const { timeline: _t, ...head } = chat
    return JSON.stringify(head)
  }

  /** What changed in the dots' chats since the last send, to every subscribed desktop. */
  private sendMirror(): void {
    const live = new Set<string>()
    for (const chat of this.o.helm.dotChats()) {
      live.add(chat.id)
      const prev = this.mirror.get(chat.id)
      if (prev?.chat === chat) continue
      const items = prev?.chat.timeline === chat.timeline ? prev.items : chat.timeline.map(jsonOf)
      const head = this.headOf(chat)
      if (!prev) {
        const m = { rev: 1, items, head, chat }
        this.mirror.set(chat.id, m)
        for (const d of this.desktops) this.sendTo(d, { k: 'dot-chat', chat: chat.id, rev: m.rev, head: JSON.parse(head) as Record<string, unknown>, items: chat.timeline })
        continue
      }
      const ops = prev.items === items ? null : mirrorOps(prev.items, items)
      prev.chat = chat
      if (!ops && head === prev.head) continue
      prev.rev++
      prev.items = items
      prev.head = head
      for (const d of this.desktops) this.sendTo(d, { k: 'dot-chat', chat: chat.id, rev: prev.rev, head: JSON.parse(head) as Record<string, unknown>, ...(ops ? { ops } : {}) })
    }
    for (const id of [...this.mirror.keys()]) {
      if (live.has(id)) continue
      this.mirror.delete(id)
      for (const d of this.desktops) this.sendTo(d, { k: 'dot-chat-gone', chat: id })
    }
  }

  /** A new subscriber: everything, whole. */
  private sendAll(device: string): void {
    this.sendTo(device, { k: 'dots-state', state: this.o.dots.state() })
    for (const [id, m] of this.mirror) {
      this.sendTo(device, { k: 'dot-chat', chat: id, rev: m.rev, head: JSON.parse(m.head) as Record<string, unknown>, items: m.chat.timeline })
    }
  }

  /** The dots' list changed: to every desktop at once. */
  dotsChanged(): void {
    for (const d of this.desktops) this.sendTo(d, { k: 'dots-state', state: this.o.dots.state() })
  }

  forwardComputerEvent(event: EngineEvent): boolean {
    return this.o.localComputers?.forward(event, (device, e) => this.sendTo(device, { k: 'dots-computer-event', event: e })) ?? false
  }

  private async onDesktop(device: string, msg: DesktopIn): Promise<void> {
    if (msg.k === 'dots-sub') {
      this.sendMirror()
      this.desktops.add(device)
      return this.sendAll(device)
    }
    if (msg.k === 'dots-import') {
      try {
        const r = importBundle(msg.bundle, {
          dataDir: this.o.dataDir,
          dotsRoot: this.o.dotsRoot,
          helm: this.o.helm,
          saveAutomation: (raw) => this.o.saveAutomation(raw)
        })
        this.o.reloadDots()
        this.o.log(`moved here: ${r.moved} dot(s)`)
        this.sendTo(device, { k: 'dots-result', id: msg.id, ok: true, result: r })
      } catch (e) {
        this.sendTo(device, { k: 'dots-result', id: msg.id, ok: false, why: e instanceof Error ? e.message : String(e) })
      }
      return
    }
    try {
      let result: unknown
      if (msg.k === 'dots-computer') {
        const { computers, localComputers, asks } = this.o
        if (!computers || !localComputers || !asks) throw new Error(`This runner does not offer a ${DOT_NAME.Dots} computer.`)
        this.desktops.add(device)
        result = await localComputers.call(device, msg.dot, msg.operation, msg.args, computers, asks)
      } else result = await this.o.dots.call(msg.method, msg.args, { runNow: (id) => this.o.runNow(id) })
      this.sendTo(device, { k: 'dots-result', id: msg.id, ok: true, ...(result !== undefined ? { result } : {}) })
    } catch (e) {
      this.sendTo(device, { k: 'dots-result', id: msg.id, ok: false, why: e instanceof Error ? e.message : String(e) })
    }
  }

  /* ------------------------------------------------------------------ admin (this computer only) */

  /** `helm-dots pair` asks here for a code; `status` for what runs. */
  startAdmin(sock: string, status: () => unknown, refresh: () => Promise<void> = async () => undefined): Promise<void> {
    if (existsSync(sock)) rmSync(sock, { force: true })
    this.admin = createServer((req, res) => {
      const json = (body: unknown) => {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(body))
      }
      if (req.url === '/pair' && req.method === 'POST') {
        const { code, expiresAt } = this.devices.newCode()
        return json({ code, expiresAt, host: this.server.host, port: this.server.port, name: this.o.name })
      }
      if (req.method === 'GET' && req.url === '/requests') return json(this.pairing.list())
      const approve = req.method === 'POST' ? /^\/approve\/([a-f0-9]{10})$/.exec(req.url ?? '') : null
      if (approve) {
        try {
          const ok = this.pairing.approve(approve[1]!, 'VM operator')
          return json(ok ? { ok } : { ok, why: 'That request has expired or was already approved.' })
        } catch { return json({ ok: false, why: 'Could not save the approval log.' }) }
      }
      if (req.url === '/refresh' && req.method === 'POST') return void refresh().then(() => json({ ok: true }), () => json({ ok: false }))
      if (req.url === '/status') return json(status())
      if (req.url === '/devices') return json(this.devices.list().map((d) => ({ id: d.id, name: d.name, pairedAt: d.pairedAt, lastSeen: d.lastSeen, online: this.server.online(d.id) })))
      res.writeHead(404)
      res.end()
    })
    return new Promise((resolve, reject) => {
      this.admin!.once('error', reject)
      this.admin!.listen(sock, () => {
        try {
          chmodSync(sock, 0o600)
        } catch {
          // the folder is the user's own anyway
        }
        resolve()
      })
    })
  }

  async close(): Promise<void> {
    if (this.mirrorTimer) clearTimeout(this.mirrorTimer)
    this.publisher.stop()
    await this.server.close()
    await new Promise<void>((r) => (this.admin ? this.admin.close(() => r()) : r()))
  }

  /** Send a phone message to every connected device (tests). */
  broadcast(msg: PhoneOut): void {
    for (const d of this.devices.list()) this.server.send(d.id, msg)
  }

  static dotChat(id: string): string {
    return dotChatId(id)
  }
}
