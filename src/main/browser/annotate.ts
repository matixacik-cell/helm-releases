/**
 * Annotate in the built-in browser (main process).
 *
 * The panel's "Annotate" toggle calls `set(chatId, true)`: the overlay script
 * (annotate-agent.js) goes into that chat's page in an isolated world, and is put
 * back after every page load while the toggle stays on. Every 200 ms Helm takes
 * the annotations the user added, crops a screenshot of each element
 * (`webContents.capturePage(rect)`), saves it as a PNG next to Helm's other
 * attachments and pushes the annotation to the renderer, which shows it as a
 * chip in the composer.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { IpcMain, WebContents } from 'electron'
import type { Annotation } from '../../shared/annotate'
import { BROWSER_IPC } from '../../shared/browser'
import { CHAT_ID_PATTERN } from './control-server'
import ANNOTATE_AGENT from './annotate-agent.js?raw'

/** Its own isolated world (the AI's page agent uses 1771). */
const ANNOTATE_WORLD = 1772
const POLL_MS = 200

interface Raw {
  id: string
  url: string
  label: string
  comment: string
  selector: string
  html: string
  text: string
  rect: { x: number; y: number; width: number; height: number }
}

export interface AnnotatorOptions {
  webContentsFor(chatId: string): WebContents | null
  /** Where the crops go: <dir>/<chatId>/annotation-<id>.png */
  attachmentsDir: string
  emit(annotation: Annotation): void
  /** Annotate went on or off for a chat. forAi = Helm closed it because the AI is about to use the page (the panel's toggle follows). */
  onChange?(chatId: string, on: boolean, forAi: boolean): void
}

interface Live {
  wc: WebContents
  timer: ReturnType<typeof setInterval>
  onLoad: () => void
  busy: boolean
}

export class Annotator {
  private readonly live = new Map<string, Live>()

  constructor(private readonly o: AnnotatorOptions) {}

  isOn(chatId: string): boolean {
    return this.live.has(chatId)
  }

  /** Turn annotate mode on or off for a chat's page. Returns the new state. */
  async set(chatId: string, on: boolean): Promise<boolean> {
    if (!on) {
      await this.stop(chatId)
      return false
    }
    if (this.live.has(chatId)) return true
    const wc = this.o.webContentsFor(chatId)
    if (!wc || wc.isDestroyed()) throw new Error('Open a page in the browser first.')
    const onLoad = () => void this.inject(wc).catch(() => undefined)
    const live: Live = { wc, onLoad, busy: false, timer: setInterval(() => void this.poll(chatId), POLL_MS) }
    this.live.set(chatId, live)
    wc.on('did-finish-load', onLoad)
    wc.once('destroyed', () => void this.stop(chatId))
    await this.inject(wc)
    this.o.onChange?.(chatId, true, false)
    return true
  }

  /**
   * The AI is about to click, type or press a key on this chat's page. Annotate catches every click
   * (the AI was told "clicked" while Annotate's comment box opened instead), so it is closed first.
   * Comments the user already added are kept. True = it was open.
   */
  async closeForAi(chatId: string): Promise<boolean> {
    if (!this.live.has(chatId)) return false
    await this.poll(chatId)
    await this.stop(chatId, true)
    return true
  }

  async stop(chatId: string, forAi = false): Promise<void> {
    const live = this.live.get(chatId)
    if (!live) return
    this.live.delete(chatId)
    clearInterval(live.timer)
    if (live.wc.isDestroyed()) {
      this.o.onChange?.(chatId, false, forAi)
      return
    }
    live.wc.removeListener('did-finish-load', live.onLoad)
    await this.exec(live.wc, 'window.__helmAnnotate ? window.__helmAnnotate.off() : false').catch(() => undefined)
    this.o.onChange?.(chatId, false, forAi)
  }

  stopAll(): void {
    for (const id of [...this.live.keys()]) void this.stop(id)
  }

  private async inject(wc: WebContents): Promise<void> {
    if (wc.isDestroyed()) return
    await this.exec(wc, `${ANNOTATE_AGENT}\n;window.__helmAnnotate.on()`)
  }

  private exec<T>(wc: WebContents, code: string): Promise<T> {
    return wc.executeJavaScriptInIsolatedWorld(ANNOTATE_WORLD, [{ code }]) as Promise<T>
  }

  private async poll(chatId: string): Promise<void> {
    const live = this.live.get(chatId)
    if (!live || live.busy || live.wc.isDestroyed()) return
    live.busy = true
    try {
      const items = await this.exec<Raw[]>(live.wc, 'window.__helmAnnotate ? window.__helmAnnotate.take() : []').catch(() => [])
      for (const raw of Array.isArray(items) ? items : []) {
        const imagePath = await this.crop(chatId, live.wc, raw).catch(() => undefined)
        this.o.emit({
          id: String(raw.id),
          chatId,
          url: String(raw.url ?? ''),
          label: String(raw.label ?? 'Element'),
          comment: String(raw.comment ?? ''),
          selector: String(raw.selector ?? ''),
          html: String(raw.html ?? ''),
          text: String(raw.text ?? ''),
          ...(imagePath ? { imagePath } : {})
        })
      }
    } finally {
      live.busy = false
    }
  }

  private async crop(chatId: string, wc: WebContents, raw: Raw): Promise<string | undefined> {
    const r = raw.rect
    if (!r || !(r.width > 0) || !(r.height > 0)) return undefined
    const rect = { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) }
    const image = await wc.capturePage(rect)
    if (image.isEmpty()) return undefined
    const dir = join(this.o.attachmentsDir, chatId)
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `annotation-${String(raw.id).replace(/[^\w-]/g, '')}.png`)
    writeFileSync(file, image.toPNG())
    return file
  }
}

/** IPC: the panel's toggle (invoke) and the annotations pushed to the window. */
export function registerAnnotateIpc(ipc: IpcMain, annotator: Annotator): () => void {
  ipc.handle(BROWSER_IPC.annotate, (_e, req: { chatId: unknown; on: unknown }) => {
    const chatId = req?.chatId
    if (typeof chatId !== 'string' || !CHAT_ID_PATTERN.test(chatId)) throw new Error('Bad chat id')
    return annotator.set(chatId, req?.on === true)
  })
  return () => {
    ipc.removeHandler(BROWSER_IPC.annotate)
    annotator.stopAll()
  }
}
