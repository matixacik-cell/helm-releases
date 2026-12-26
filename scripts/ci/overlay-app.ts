/**
 * A small Electron app around Helm's own computer use (startComputer: the service, the cursor, the notes on screen),
 * without a brain. windows-overlay-check.mjs builds it, starts it on GitHub's Windows desktop and asks it things
 * through `globalThis.check`. HELM_CHECK_HIDDEN=1 (a rehearsal on any computer) shows nothing.
 */
import { app, BrowserWindow, globalShortcut, ipcMain, nativeImage, screen } from 'electron'
import { join } from 'node:path'
import { startComputer } from '../../src/main/computer'
import { cursorTheme } from '../../src/main/computer/cursor-html'
import { setHelmTools } from '../../src/main/native-tools'

const hidden = process.env.HELM_CHECK_HIDDEN === '1'
if (!hidden && (process.platform !== 'win32' || process.env.GITHUB_ACTIONS !== 'true')) app.exit(2)
const data = process.env.HELM_CHECK_DATA!
app.setPath('userData', data)
if (hidden) app.dock?.hide()
app.on('window-all-closed', () => undefined)

type Box = [number, number, number, number]
/** How much of a box differs between two pictures of the screen (0 to 1). */
function changed(a: string, b: string, [x, y, w, h]: Box): number {
  const [p, q] = [a, b].map((f) => nativeImage.createFromPath(f))
  const size = p!.getSize()
  const [m, n] = [p!.toBitmap(), q!.toBitmap()]
  if (m.length !== n.length) return 1
  let hits = 0
  let all = 0
  for (let v = Math.max(0, Math.round(y)); v < Math.min(size.height, y + h); v++) {
    for (let u = Math.max(0, Math.round(x)); u < Math.min(size.width, x + w); u++) {
      const i = (v * size.width + u) * 4
      all++
      // More than a JPEG makes up by itself.
      if (Math.abs(m[i]! - n[i]!) + Math.abs(m[i + 1]! - n[i + 1]!) + Math.abs(m[i + 2]! - n[i + 2]!) > 45) hits++
    }
  }
  return all ? Math.round((hits / all) * 1000) / 1000 : 0
}

void app.whenReady().then(async () => {
  setHelmTools(process.env.HELM_TOOLS_BIN)
  const computer = await startComputer({
    ipcMain, emit: () => undefined, enabled: () => true, accessOf: () => 'full', showCursor: () => true, fast: () => false, edgeGlow: () => true,
    appPath: process.cwd(), packaged: false, resourcesPath: data, nodePath: process.execPath, shotsDir: join(data, 'shots'), hidden,
    cursorTheme: () => cursorTheme(undefined, false), openExternal: async () => undefined, self: { pid: process.pid, bundleIds: ['helm', 'electron'] },
    broadcast: () => undefined, dataDir: data, tools: { state: () => 'ok', check: async () => 'ok', recheck: () => undefined }
  })
  const overlay = () => BrowserWindow.getAllWindows().find((w) => w.getBounds().x === screen.getPrimaryDisplay().bounds.x && w.webContents.getURL().startsWith('data:'))
  Object.assign(globalThis, {
    check: {
      computer,
      changed,
      run: (input: unknown) => computer.service.run('chat-overlay', 'claude', input),
      /** Pictures can see Helm's own windows only while this is off. */
      protect: (on: boolean) => BrowserWindow.getAllWindows().forEach((w) => w.setContentProtection(on)),
      /** For a cover that has the wrong size: which way of making one has the right size here? In real pixels. */
      probe: async () => {
        const b = screen.getPrimaryDisplay().bounds
        const base = { ...b, show: false, frame: false, transparent: true, resizable: false, enableLargerThanScreen: true, focusable: false, type: 'toolbar' } as const
        const ways = { base, sizable: { ...base, resizable: true }, plain: { ...base, type: undefined }, opaque: { ...base, transparent: false }, focus: { ...base, focusable: true } }
        const out: Record<string, unknown> = { display: b, scale: screen.getPrimaryDisplay().scaleFactor }
        for (const [name, how] of Object.entries(ways)) {
          const w = new BrowserWindow(how as Electron.BrowserWindowConstructorOptions)
          w.setIgnoreMouseEvents(true)
          await w.loadURL('data:text/html,')
          const size = () => w.webContents.executeJavaScript('[Math.round(innerWidth*devicePixelRatio),Math.round(innerHeight*devicePixelRatio),devicePixelRatio]')
          const sizes = [await size()]
          for (const step of [() => w.setBounds(b), () => w.showInactive(), () => w.setBounds(b), () => w.setBounds({ ...b, width: b.width - 1 }), () => w.setBounds(b)]) {
            step()
            await new Promise((r) => setTimeout(r, 120))
            sizes.push(await size())
          }
          out[name] = [JSON.stringify(sizes), w.getBounds()]
          w.destroy()
        }
        return out
      },
      page: (js: string) => overlay()?.webContents.executeJavaScript(js),
      state: () => ({
        ...computer.cursor.state,
        notes: (computer.cursor as unknown as { notes: unknown[] }).notes.length,
        esc: globalShortcut.isRegistered('Escape'),
        display: { ...screen.getPrimaryDisplay().bounds, scale: screen.getPrimaryDisplay().scaleFactor },
        windows: BrowserWindow.getAllWindows().map((w) => ({ visible: w.isVisible(), focused: w.isFocused(), focusable: w.isFocusable(), protected: w.isContentProtected(), onTop: w.isAlwaysOnTop(), ...w.getBounds() }))
      })
    }
  })
})
