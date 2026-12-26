/**
 * Takes one picture of a site's first page in a hidden offscreen window: never on screen, never in
 * the Dock, muted. The page may load from its own address only, opens nothing (no pop-ups, dialogs,
 * downloads, permissions) and leaves nothing behind (its own in-memory session, emptied after).
 */
import { BrowserWindow, session, type NativeImage, type Session } from 'electron'
import { mayLoad } from './pictures'

const PAGE = { width: 1280, height: 720 }
/** Twice the size a card draws it at. */
const PICTURE_WIDTH = 640
const QUALITY = 86
/** A dev server's first page can take a while to build. */
const LOAD_MS = 30_000
/** An offscreen page hands Helm a full bitmap per frame: at the usual 60 a second that is hundreds of MB. */
const FRAMES_PER_SECOND = 5
/** Entrance motion and web fonts. */
const SETTLE_MS = 1_200
/** No `allow-modals`, `allow-popups`, `allow-downloads` or `allow-forms`: alert(), print() and the rest do nothing. */
const SANDBOX = 'sandbox allow-scripts allow-same-origin'

let own: Session | null = null
/** host:port of the site being photographed; nothing else is reachable. */
let allowedHost = ''

/** Open while a picture is taken: they get none of Helm's events, and never keep Helm alive. */
const windows = new Set<BrowserWindow>()
export const isPictureWindow = (win: BrowserWindow): boolean => windows.has(win)
export function closePictureWindows(): void {
  for (const win of windows) if (!win.isDestroyed()) win.destroy()
}

function pictureSession(): Session {
  if (own) return own
  own = session.fromPartition('helm-site-pictures', { cache: false })
  own.setPermissionRequestHandler((_wc, _permission, done) => done(false))
  own.setPermissionCheckHandler(() => false)
  own.on('will-download', (e) => e.preventDefault())
  own.webRequest.onBeforeRequest((details, done) => done({ cancel: !mayLoad(details.url, allowedHost) }))
  own.webRequest.onHeadersReceived((details, done) => {
    if (details.resourceType !== 'mainFrame' && details.resourceType !== 'subFrame') return done({})
    const headers = { ...details.responseHeaders }
    const name = Object.keys(headers).find((k) => k.toLowerCase() === 'content-security-policy') ?? 'Content-Security-Policy'
    headers[name] = [...(headers[name] ?? []), SANDBOX]
    done({ responseHeaders: headers })
  })
  return own
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

export async function takeSitePicture(url: string, signal: AbortSignal): Promise<Buffer | null> {
  if (signal.aborted) return null
  allowedHost = new URL(url).host
  const ses = pictureSession()
  const win = new BrowserWindow({
    show: false,
    ...PAGE,
    useContentSize: true,
    skipTaskbar: true,
    focusable: false,
    webPreferences: { session: ses, offscreen: { deviceScaleFactor: 1 }, sandbox: true, contextIsolation: true, nodeIntegration: false, disableDialogs: true, spellcheck: false, backgroundThrottling: false }
  })
  windows.add(win)
  win.on('closed', () => windows.delete(win))
  const close = () => {
    if (!win.isDestroyed()) win.destroy()
  }
  signal.addEventListener('abort', close)
  try {
    const wc = win.webContents
    wc.setAudioMuted(true)
    wc.setFrameRate(FRAMES_PER_SECOND)
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    let status = 0
    let ready = false
    wc.on('did-navigate', (_e, _url, code) => { status = code })
    wc.on('dom-ready', () => { ready = true })
    const loaded = wc.loadURL(url).then(() => true, () => false)
    // A page that never finishes loading is photographed as it is.
    const ok = await Promise.race([loaded, wait(LOAD_MS).then(() => ready)])
    if (!ok || win.isDestroyed() || status >= 400) return null
    for (const more of [SETTLE_MS, SETTLE_MS * 2]) {
      await wait(more)
      if (win.isDestroyed()) return null
      const image = await Promise.race([wc.capturePage(), wait(10_000).then(() => null)])
      if (image && !image.isEmpty() && !isBlank(image)) return image.resize({ width: PICTURE_WIDTH, quality: 'best' }).toJPEG(QUALITY)
    }
    return null
  } finally {
    signal.removeEventListener('abort', close)
    close()
    allowedHost = ''
    await ses.clearStorageData().catch(() => undefined)
  }
}

/** One flat colour: the page has drawn nothing yet, or has nothing to draw. */
function isBlank(image: NativeImage): boolean {
  const px = image.resize({ width: 64, height: 36, quality: 'good' }).toBitmap()
  for (let i = 4; i < px.length; i++) if (i % 4 !== 3 && Math.abs(px[i]! - px[i % 4]!) > 4) return false
  return true
}
