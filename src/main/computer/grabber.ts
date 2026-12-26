import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ComputerResult } from '@shared/computer'
import { PRIVATE_VIEW as PRIVATE, pinBox, regionPart, shortName, tidyPart, type Cut, type Held } from './held'
import type { Placement } from './overlay/handles'
import type { Item } from './overlay/items'
import type { OverlayLayer } from './overlay/layer'
import type { AppInfo } from './safety'
import { isFrame, type Frame } from './shot-map'

type Call = <T = Record<string, unknown>>(cmd: string, args: Record<string, unknown>, app?: AppInfo) => Promise<T>
interface Host {
  call: Call
  app(name: string): Promise<AppInfo>
  /** Why this app may not be read or used, or null. Asks the user where the user's settings say so. */
  permit(chat: string, app: AppInfo | string): Promise<string | null>
  /** Saved details Helm filled in are still in view. */
  protected(app: AppInfo | null): Promise<boolean>
  ready(chat: string): boolean
  exclude(): number[]
  overlays?: OverlayLayer
  /** Where a saved picture may go. Tests give their own. */
  folders?: Record<string, string>
}
const done = (text: string, title: string): ComputerResult => ({ text, title, isError: false })
const no = (text: string): ComputerResult => ({ text, title: 'Couldn’t do that with the picture', isError: true })

/** Grab, hold, place. The pictures stay in the helper's memory, this keeps their names. */
export class Grabber {
  private chats = new Map<string, Held[]>()
  /** Never given twice in a call: "the mail one" must not turn into another picture. */
  private used = new Map<string, string[]>()
  constructor(private host: Host) {}

  held(chat: string): Held[] {
    const up = this.host.overlays?.list(chat) ?? []
    // What the user took off the screen themselves is not pinned any more.
    return (this.chats.get(chat) ?? []).map(h => {
      if (!h.pinned) return { ...h }
      const mark = up.find(m => m.name === h.name)
      const { pinned, ...rest } = h
      return mark ? { ...rest, pinned: { ...pinned, spot: mark.where } } : rest
    })
  }
  private find(chat: string, name: string) { return this.chats.get(chat)?.find(h => h.name === name) }
  private key = (chat: string, name: string) => chat + '/' + name

  forget(chat: string) {
    const all = this.chats.get(chat)
    this.chats.delete(chat)
    this.used.delete(chat)
    for (const h of all ?? []) void this.host.call('held', { op: 'drop', name: this.key(chat, h.name) }).catch(() => {})
  }

  async grab(chat: string, what: Cut, words: string, turn: number, from?: string): Promise<ComputerResult & { name?: string }> {
    if (!this.host.ready(chat)) return no('I can’t take a picture right now.')
    const app = from ? await this.host.app(from) : null
    if (what.kind !== 'screen' && !app?.pid) return no('I don’t see that window.')
    const refused = await this.host.permit(chat, app ?? 'your screen')
    if (refused) return no(refused)
    if (await this.host.protected(app)) return no(PRIVATE)
    // The window the user sees, so a second one of the same app is not cut out instead.
    const tree = app && await this.host.call<{ window?: string }>('tree', { app: String(app.pid), max_nodes: 1 }, app).catch(() => undefined)
    const name = shortName(words, this.used.get(chat) ?? [])
    const args: Record<string, unknown> = { name: this.key(chat, name) }
    if (what.kind === 'screen') Object.assign(args, { screen: true, exclude_windows: this.host.exclude(), ...(what.display !== undefined && { display: what.display }) })
    else {
      Object.assign(args, { app: String(app!.pid), ...(tree?.window && { window: tree.window }) })
      if (what.kind === 'part') {
        const rect = await this.part(what, app!)
        if (!rect) return no('I can’t find that part in the window.')
        args.rect = rect
      }
    }
    // Asking may have taken a while.
    if (!this.host.ready(chat)) return no('I can’t take a picture right now.')
    let r: { width: number; height: number }
    try { r = await this.host.call('grab', args, app ?? undefined) } catch (e) {
      // The helper looks for password fields itself, in every window the picture would show.
      if (e instanceof Error && e.message === 'SECURE_IN_VIEW') return no(PRIVATE)
      if (e instanceof Error && e.message === 'SECURE_UNKNOWN') return no('I couldn’t check that view for passwords in time, so I took no picture.')
      if (e instanceof Error && e.message === 'That part is not in view.') return no('That part isn’t in view.')
      throw e
    }
    this.used.set(chat, [...this.used.get(chat) ?? [], name])
    const item: Held = { name, kind: what.kind, width: r.width, height: r.height, app: app?.name ?? 'Screen', ...(tree?.window && { title: tree.window }), turn }
    const all = [...this.chats.get(chat) ?? [], item]
    for (const old of all.splice(0, Math.max(0, all.length - 8)))
      void this.host.call('held', { op: 'drop', name: this.key(chat, old.name) }).catch(() => {})
    this.chats.set(chat, all)
    return { ...done('Got it.', 'Took a picture of ' + (app?.name ?? 'the screen')), name }
  }

  private async part(what: Extract<Cut, { kind: 'part' }>, app: AppInfo): Promise<Frame | undefined> {
    if ('box' in what) {
      const frame = await this.window(app), [x, y, w, h] = what.box
      if (!frame || ![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > 100.5 || y + h > 100.5) return
      return [frame[0] + frame[2] * x / 100, frame[1] + frame[3] * y / 100, frame[2] * w / 100, frame[3] * h / 100]
    }
    if ('region' in what) {
      const frame = await this.window(app)
      return frame && regionPart(what.region, frame)
    }
    const { chain } = await this.host.call<{ chain: { role: string; frame: Frame }[] }>('around', { element: what.id }, app)
      // The page has changed since it was read.
      .catch(e => { if (e instanceof Error && /^Unknown id /.test(e.message)) return { chain: [] }; throw e })
    const window = chain.find(c => c.role === 'AXWindow')?.frame
    return window && (what.exact ? tidyPart(chain.slice(0, 1), window, 0) : tidyPart(chain, window))
  }

  /** Over an app's window, see-through if the user says so. The same marks as everything else up: it can be moved and removed by
* name. */
  async pin(chat: string, name: string, over: string, to: Placement = {}): Promise<ComputerResult> {
    const item = this.find(chat, name), layer = this.host.overlays
    if (!item || !layer) return no('I don’t have that picture any more.')
    if (!this.host.ready(chat)) return no('I can’t put anything on the screen right now.')
    const app = await this.host.app(over)
    if (!app.pid) return no(over + ' has no window to pin it on.')
    const frame = await this.window(app)
    if (!frame) return no(app.name + ' has no window to pin it on.')
    const { png } = await this.host.call<{ png: string }>('held', { op: 'show', name: this.key(chat, name) })
    const opacity = Math.max(.1, Math.min(1, to.opacity ?? 1))
    const pin: Item = { key: 'pin', type: 'picture', title: name.replace(/-/g, ' '), src: 'data:image/png;base64,' + png, opacity,
      target: { percent: pinBox(item, { w: frame[2], h: frame[3] }, to.region, to.size) } }
    if (!await layer.live(chat, app, undefined, [pin], () => this.host.ready(chat), { name })) return no('It didn’t go up on ' + app.name + '.')
    item.pinned = { app: app.name, spot: to.region ?? 'center', opacity }
    return done('It’s on ' + app.name + '.', 'Pinned a picture over ' + app.name)
  }

  /** The app's frontmost window, in screen points. */
  private async window(app: AppInfo): Promise<Frame | undefined> {
    const { windows } = await this.host.call<{ windows?: { x: number; y: number; w: number; h: number }[] }>('windows', { app: String(app.pid) }, app)
    const w = windows?.[0], frame = w && [w.x, w.y, w.w, w.h]
    return isFrame(frame) ? frame : undefined
  }

  async copy(chat: string, name: string): Promise<ComputerResult> {
    if (!this.find(chat, name)) return no('I don’t have that picture any more.')
    await this.host.call('held', { op: 'copy', name: this.key(chat, name) })
    return done('Copied.', 'Copied a picture')
  }

  async save(chat: string, name: string, folder: string): Promise<ComputerResult> {
    if (!this.find(chat, name)) return no('I don’t have that picture any more.')
    const places = this.host.folders ?? Object.fromEntries(['Desktop', 'Downloads', 'Documents', 'Pictures'].map(f => [f.toLowerCase(), join(homedir(), f)]))
    const dir = Object.hasOwn(places, folder.toLowerCase()) ? places[folder.toLowerCase()] : undefined
    if (!dir) return no('I can save it to the desktop, downloads, documents or pictures.')
    for (let n = 1; n < 50; n++) {
      const file = name + (n > 1 ? '-' + n : '') + '.png'
      try {
        await this.host.call('held', { op: 'save', name: this.key(chat, name), path: join(dir, file) })
        this.placed(chat, name, folder)
        return done('Saved as ' + file + '.', 'Saved a picture')
      } catch (e) { if (!(e instanceof Error) || !/exists already/.test(e.message)) throw e }
    }
    return no('I couldn’t find a free name there.')
  }

  /** Into the field the user is writing in, `field` when one was named. Done only when the picture can be seen there. Never sends
* anything. */
  async paste(chat: string, name: string, into: string, field?: string): Promise<ComputerResult> {
    if (!this.find(chat, name)) return no('I don’t have that picture any more.')
    if (!this.host.ready(chat)) return no('I can’t use the keyboard right now.')
    const app = await this.host.app(into)
    const refused = await this.host.permit(chat, app)
    if (refused) return no(refused)
    if (!this.host.ready(chat)) return no('I can’t use the keyboard right now.')
    try {
      const r = await this.host.call<{ pasted: boolean; seen: boolean }>('held', { op: 'paste', name: this.key(chat, name), app: String(app.pid), ...(field && { field }) }, app)
      if (!r.pasted) return no(app.name + ' didn’t take the picture. Nothing was sent.')
      // Something read it, which a clipboard manager does too. A second try could put it there twice.
      if (!r.seen) return no('I pasted it into ' + app.name + ' but can’t see it there. Have a look before I go on. Nothing was sent.')
    } catch (e) {
      const why = e instanceof Error ? e.message : ''
      if (why === 'SECURE_FIELD') return no('There’s no place to write in ' + app.name + ' right now.')
      if (why === 'OTHER_FIELD') return no('The cursor is in another field of ' + app.name + ', so I didn’t paste it.')
      if (why === 'NOT_IN_FRONT') return no(app.name + ' isn’t in front any more.')
      throw e
    }
    this.placed(chat, name, app.name)
    return done('It’s in ' + app.name + '.', 'Put a picture into ' + app.name)
  }
  private placed(chat: string, name: string, where: string) {
    const item = this.find(chat, name)
    if (item) item.placed = [...(item.placed ?? []).filter(p => p !== where), where]
  }
}
