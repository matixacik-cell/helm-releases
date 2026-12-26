/**
 * Settings > Phone ("Reach this Mac from my phone"), main's side: follows the setting, finds the
 * Tailscale address (checked again every few seconds: Tailscale may start later or change), runs
 * the server only there, and carries messages between the phones and the window, which owns the
 * chats (features/phone/). Off by default; off = nothing listens.
 *
 * Test knobs (hidden runs only): HELM_PHONE_HOST (listen here instead of the Tailscale address,
 * e.g. 127.0.0.1), HELM_PHONE_PORT, HELM_PHONE_BONJOUR (the Bonjour service type to advertise
 * while a code is live; hidden runs advertise nothing without it).
 */
import { execFile } from 'node:child_process'
import { homedir, hostname } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { IpcMain } from 'electron'
import { pairLink, PHONE_DEFAULT_PORT, PHONE_IPC, type PairingOffer, type PhoneImageRef, type PhoneIn, type PhoneLinkState, type PhoneLinkStatus, type PhoneOut } from '@shared/phone-link'
import { BONJOUR_TYPE, BonjourAdvert } from './bonjour'
import { PhoneDevices } from './devices'
import { listFolders, newProjectFolder, resolveFolder } from './folders'
import { PreviewProxies } from './preview-proxy'
import { PhoneServer } from './server'
import { tailscaleAddress } from './tailscale'

export interface PhoneLinkOpts {
  ipcMain: IpcMain
  dataDir: string
  enabled: () => boolean
  push: (channel: string, payload: unknown) => void
  /** HELM_HIDDEN: the test knobs count. */
  hidden: boolean
  /** Helm's own Projects folder (a new project from the phone goes here). */
  projectsDir: () => string
  /** The site Tinihero runs on this port right now (null = none): only those get a preview. */
  siteOn: (port: number) => string | null
  env?: NodeJS.ProcessEnv
  pollMs?: number
}

export interface PhoneLink {
  /** The setting may have changed. */
  apply(): void
  /** A site stopped (or is about to): its previews close now. */
  siteDown(site: string): void
  stop(): Promise<void>
  status(): PhoneLinkStatus
}

export function computerName(): Promise<string> {
  const fallback = hostname()
    .replace(/\.local$/i, '')
    .replace(/-/g, ' ')
  if (process.platform !== 'darwin') return Promise.resolve(fallback)
  return new Promise((resolve) => {
    execFile('/usr/sbin/scutil', ['--get', 'ComputerName'], { timeout: 2000 }, (err, out) => resolve(!err && out.trim() ? out.trim().slice(0, 80) : fallback))
  })
}

export function startPhoneLink(opts: PhoneLinkOpts): PhoneLink {
  const env = opts.env ?? process.env
  const testHost = opts.hidden ? env.HELM_PHONE_HOST : undefined
  const testPort = opts.hidden && env.HELM_PHONE_PORT ? Number(env.HELM_PHONE_PORT) : undefined
  const devices = new PhoneDevices(join(opts.dataDir, 'phone-link.json'))
  const bonjourType = opts.hidden ? env.HELM_PHONE_BONJOUR : BONJOUR_TYPE
  const advert = new BonjourAdvert()
  const previews = new PreviewProxies()
  /** chat + item -> the picture's file, for chats a phone has open (the window says which). Newest 500. */
  const images = new Map<string, string>()
  let mac = hostname().replace(/\.local$/i, '')
  void computerName().then((n) => {
    mac = n
  })
  let state: PhoneLinkState = 'off'
  let error: string | undefined
  let busy: Promise<void> = Promise.resolve()
  let poll: ReturnType<typeof setInterval> | null = null
  let stopped = false

  const status = (): PhoneLinkStatus => ({
    state,
    ...(server.listening && server.host ? { host: server.host, port: server.port ?? undefined } : {}),
    mac,
    ...(error ? { error } : {}),
    devices: devices.list().map((d) => ({
      id: d.id,
      name: d.name,
      pairedAt: d.pairedAt,
      ...(d.lastSeen ? { lastSeen: d.lastSeen } : {}),
      online: server.online(d.id)
    }))
  })
  let lastPushed = ''
  const changed = () => {
    const s = status()
    const json = JSON.stringify(s)
    if (json === lastPushed) return
    lastPushed = json
    opts.push(PHONE_IPC.statusChanged, s)
  }

  const server = new PhoneServer({
    devices,
    macName: () => mac,
    onMessage: (device, msg: PhoneIn) => opts.push(PHONE_IPC.message, { device, msg }),
    onChange: changed,
    onPaired: (device, name) => {
      advert.stop()
      opts.push(PHONE_IPC.paired, { device, name })
    },
    image: (chat, item) => images.get(`${chat}\n${item}`) ?? null,
    // Photos the user sends from the phone (each message names its own; a week later they go).
    uploads: join(opts.dataDir, 'phone-uploads')
  })
  void server.pruneUploads()

  /** Listen where it should, or stop. One run at a time. */
  const sync = (): Promise<void> => {
    busy = busy.then(async () => {
      if (stopped) return
      if (!opts.enabled()) {
        if (server.listening) await server.close()
        devices.cancelCode()
        advert.stop()
        previews.closeAll()
        state = 'off'
        error = undefined
        return changed()
      }
      const host = testHost ?? tailscaleAddress()
      if (!host) {
        if (server.listening) await server.close()
        advert.stop()
        previews.closeAll()
        state = 'no-tailscale'
        error = undefined
        return changed()
      }
      if (server.listening && server.host === host) return
      previews.closeAll()
      try {
        const port = await server.listen(host, testPort ?? devices.port ?? PHONE_DEFAULT_PORT)
        if (!testPort) devices.port = port
        state = 'on'
        error = undefined
      } catch (err) {
        state = 'failed'
        error = err instanceof Error ? err.message : String(err)
      }
      changed()
    })
    return busy
  }

  const apply = () => {
    void sync()
    if (opts.enabled() && !poll) {
      poll = setInterval(() => void sync(), opts.pollMs ?? 5000)
      poll.unref?.()
    } else if (!opts.enabled() && poll) {
      clearInterval(poll)
      poll = null
    }
  }

  opts.ipcMain.handle(PHONE_IPC.status, () => status())
  opts.ipcMain.handle(PHONE_IPC.pair, async (): Promise<PairingOffer | null> => {
    await sync()
    if (!server.listening || !server.host || !server.port) return null
    const { code, expiresAt } = devices.newCode()
    if (bonjourType) advert.start({ name: mac, type: bonjourType, host: server.host, port: server.port, mac }, expiresAt)
    return {
      code,
      expiresAt,
      link: pairLink({ host: server.host, port: server.port, code, mac })
    }
  })
  opts.ipcMain.handle(PHONE_IPC.cancelPair, () => {
    advert.stop()
    devices.cancelCode()
  })
  opts.ipcMain.handle(PHONE_IPC.remove, (_e, id: unknown) => {
    if (typeof id !== 'string') return
    devices.remove(id)
    server.drop(id)
    previews.close({ device: id })
    changed()
  })
  opts.ipcMain.handle(PHONE_IPC.images, (_e, refs: unknown) => {
    if (!Array.isArray(refs)) return
    for (const r of refs.slice(0, 200) as Partial<PhoneImageRef>[]) {
      if (typeof r?.chat !== 'string' || typeof r.item !== 'string' || typeof r.path !== 'string' || !isAbsolute(r.path)) continue
      const key = `${r.chat}\n${r.item}`
      images.delete(key)
      images.set(key, r.path)
    }
    while (images.size > 500) images.delete(images.keys().next().value as string)
  })
  opts.ipcMain.handle(PHONE_IPC.previewUrl, async (_e, req: { device?: unknown; port?: unknown }) => {
    const { device, port } = req ?? {}
    if (typeof device !== 'string' || !devices.list().some((d) => d.id === device)) return null
    const site = typeof port === 'number' ? opts.siteOn(port) : null
    if (!site || !server.listening || !server.host) return null
    return previews.open(server.host, { device, site, target: port as number })
  })
  // The user's folders, for a project made from the phone (folders.ts keeps it under the user's home).
  opts.ipcMain.handle(PHONE_IPC.folders, (_e, path: unknown) => (typeof path === 'string' ? listFolders(homedir(), path, opts.projectsDir()) : { why: 'No folder.' }))
  opts.ipcMain.handle(PHONE_IPC.resolveFolder, (_e, path: unknown) => (typeof path === 'string' ? resolveFolder(homedir(), path) : null))
  opts.ipcMain.handle(PHONE_IPC.newFolder, async (_e, name: unknown) => (typeof name === 'string' ? newProjectFolder(opts.projectsDir(), name) : { why: 'Give the project a name.' }))
  opts.ipcMain.handle(PHONE_IPC.send, (_e, req: { device?: unknown; msg?: unknown }) => {
    if (typeof req?.device !== 'string' || typeof req.msg !== 'object' || req.msg === null) return false
    return server.send(req.device, req.msg as PhoneOut)
  })

  apply()
  return {
    apply,
    status,
    siteDown: (site) => previews.close({ site }),
    stop: async () => {
      stopped = true
      advert.stop()
      previews.closeAll()
      if (poll) clearInterval(poll)
      await busy
      await server.close()
    }
  }
}
