/**
 * One viewer of a dot's computer (shared/dot-screen.ts), on the link's `/v1/screen` socket: after
 * `watch`, the dot's page as JPEG pictures while it changes, `screen` when what is shown changes,
 * and the user's input, only while the user is in control: a hand-off of that dot waits for the user and the user
 * came to take control, or the user took it over (`take`, given back with `give` or when this socket closes).
 * A viewer that falls behind (slow Wi-Fi) skips pictures instead of seeing the past; a thumbnail
 * (`fps`) gets at most that many pictures a second, always the newest.
 * `list` answers with every dot's computer here and the machine's load (the Dots computer page).
 */
import { cpus, freemem, hostname, loadavg, totalmem, uptime } from 'node:os'
import { SCREEN_BACKLOG_BYTES, isScreenIn, type ScreenHost, type ScreenOut } from '@shared/dot-screen'
import type { WsConn } from '../../main/phone/ws'
import type { DotComputers } from './computers'
import { DOT_NAME } from '@shared/edition'

/** The dots computer's own numbers (cheap: the OS keeps them). */
export function hostNow(name = hostname()): ScreenHost {
  const cores = Math.max(1, cpus().length)
  const total = totalmem()
  return { name, cpu: Math.round((loadavg()[0]! / cores) * 100) / 100, memUsed: total - freemem(), memTotal: total, uptime: Math.round(uptime()) }
}

export function openScreen(
  conn: WsConn,
  computers: DotComputers,
  log: (line: string) => void,
  allows: (dot: string) => boolean = () => true,
  host: () => ScreenHost = () => hostNow()
): { message(m: unknown): void } {
  let dotId: string | null = null
  let wantsControl = false
  let stop: (() => void)[] = []
  let sentInfo = ''
  /** This viewer, as the holder of a dot it took over. */
  const me = {}

  const send = (m: ScreenOut): void => void conn.send(JSON.stringify(m))
  const tookIt = (): boolean => !!dotId && computers.takenBy(dotId) === me
  const control = (): boolean => !!dotId && tookIt() && (!wantsControl || !!computers.pending(dotId))

  const info = (): void => {
    if (!dotId) return
    let c
    try {
      c = computers.get(dotId)
    } catch {
      return
    }
    if (!c.running) return
    const h = computers.pending(dotId)
    const i = c.info
    const m: ScreenOut = { k: 'screen', dot: dotId, w: i.w, h: i.h, url: i.url, title: i.title, control: control(), ...(h ? { asks: h.what } : {}), ...(c.fullDesktop ? { desktop: true } : i.tabs.length > 1 ? { tabs: i.tabs } : {}) }
    const text = JSON.stringify(m)
    if (text === sentInfo) return
    sentInfo = text
    conn.send(text)
  }

  const giveBack = (): void => {
    if (dotId) computers.giveBack(dotId, me)
  }

  const close = (): void => {
    if (dotId && tookIt()) computers.releaseInput(dotId)
    giveBack()
    for (const s of stop) s()
    stop = []
  }
  conn.on('close', close)

  const watch = async (dot: string, asControl: boolean, maxWidth: number, wake: boolean, fps: number): Promise<void> => {
    close()
    dotId = null
    if (!allows(dot)) { send({ k: 'closed', why: `That ${DOT_NAME.Dot} does not belong to this connection.` }); return }
    dotId = dot
    wantsControl = asControl
    sentInfo = ''
    if (!wake && !computers.awake(dot)) {
      send({ k: 'asleep', dot })
      return
    }
    let c
    try {
      c = computers.get(dot)
      await c.ensure()
    } catch (e) {
      send({ k: 'closed', why: e instanceof Error ? e.message : String(e) })
      return
    }
    if (dotId !== dot || !conn.open) return
    if (asControl && computers.pending(dot)) {
      if (!computers.takeOver(dot, me)) {
        send({ k: 'closed', why: 'Someone else is using this computer right now.' })
        return
      }
      await c.focusBrowser().catch(() => undefined)
    }
    if (dotId !== dot || !conn.open) return
    stop.push(c.onInfo(info))
    stop.push(
      computers.onHandoff((h, state) => {
        if (h.dotId !== dot) return
        if (state !== 'waiting' && wantsControl) {
          if (tookIt()) {
            c.releaseInput()
            giveBack()
          }
          send({ k: 'control', on: false, why: state === 'done' ? 'done' : 'cancelled' })
        }
        info()
      })
    )
    stop.push(computers.onTake((id) => id === dot && info()))
    info()
    let lastW = 0
    let lastH = 0
    // A thumbnail: at most `fps` pictures a second, the newest one when its turn comes.
    const gap = fps > 0 ? 1000 / fps : 0
    let lastAt = 0
    let held: Buffer | null = null
    let timer: ReturnType<typeof setTimeout> | null = null
    const out = (jpeg: Buffer): void => {
      if (!conn.open || conn.backlog > SCREEN_BACKLOG_BYTES) return
      lastAt = Date.now()
      conn.sendBinary(jpeg)
    }
    stop.push(() => timer && clearTimeout(timer))
    stop.push(
      c.watch((f) => {
        if (f.w !== lastW || f.h !== lastH) {
          lastW = f.w
          lastH = f.h
          info()
        }
        if (!gap) return out(f.jpeg)
        const wait = lastAt + gap - Date.now()
        if (wait <= 0 && !timer) return out(f.jpeg)
        held = f.jpeg
        timer ??= setTimeout(() => {
          timer = null
          if (held) out(held)
          held = null
        }, Math.max(0, wait))
      }, maxWidth, wake || asControl)
    )
    // A page that stands still sends no picture of its own: one now.
    const still = c.fullDesktop ? null : await c.still()
    if (still && conn.open && dotId === dot) out(still.jpeg)
  }

  return {
    message(m: unknown): void {
      if (!isScreenIn(m)) return
      if (m.k === 'watch') {
        const fps = m.fps && m.fps > 0 ? Math.min(30, m.fps) : 0
        void watch(m.dot, m.control === true, m.maxWidth ?? 1280, m.wake !== false, fps).catch((e: unknown) => log(`screen: ${e instanceof Error ? e.message : String(e)}`))
        return
      }
      if (m.k === 'list') {
        send({ k: 'computers', host: host(), dots: computers.list(allows) })
        return
      }
      if (m.k === 'take') {
        if (dotId && allows(dotId) && !computers.takeOver(dotId, me)) send({ k: 'closed', why: 'Someone else is using this computer right now.' })
        info()
        return
      }
      if (m.k === 'give') {
        const had = tookIt()
        giveBack()
        if (had && dotId) {
          computers.releaseInput(dotId)
          send({ k: 'control', on: false, why: 'done' })
        }
        info()
        return
      }
      // Watch never moves the dot's mouse: only a waiting hand-off the user came to take, or a take-over.
      if (!dotId || !allows(dotId) || !control()) return
      const watched = dotId
      const c = computers.get(watched)
      const allowed = () => conn.open && dotId === watched && control()
      if (m.k === 'clipboard-read') {
        void c.readClipboard().then((text) => { if (allowed()) send({ k: 'clipboard', text }) }).catch(() => undefined)
      } else {
        void c.input(m, allowed).catch(() => log('screen: desktop input failed'))
      }
    }
  }
}
