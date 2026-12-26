/**
 * Turns the logo SVGs (scripts/logo/tinihero-logo.mjs writes them) into every raster
 * the app needs, HIDDEN (offscreen Electron, no dock icon, no window on screen):
 *   build/icon.png       1024 px, light (Dock icon while Helm runs light, electron-builder fallback)
 *   build/icon-dark.png  1024 px, dark  (Dock icon while Helm runs dark)
 *   build/icon.icns      macOS, all 10 slots of an iconset (iconutil); the fallback for macOS < 26
 *   build/icon.ico       Windows, 16 24 32 48 64 128 256 (light only: Windows taskbar icons don't switch)
 *   src/main/chrome/extension/icon-{16,48,128}.png   Tinihero for Chrome (light)
 *   build/mac/Assets.car build/Helm.icon compiled by `xcrun actool`: light, dark and tinted
 *                        looks, so the CLOSED app follows the Mac's appearance (macOS 26+)
 * Each size is drawn straight from the vector at that size (no downscaling a big
 * PNG): real 16 px uses icon-16.svg, 24-48 px use icon-32.svg, 64+ use icon.svg.
 * Run: npm run icon
 */
const { app, BrowserWindow } = require('electron')
const { readFileSync, writeFileSync, mkdirSync, rmSync } = require('node:fs')
const { execFileSync } = require('node:child_process')
const { join } = require('node:path')
const { tmpdir } = require('node:os')

const root = join(__dirname, '..')
const build = join(root, 'build')
const art = (px, x = '') => (px <= 16 ? `icon${x}-16.svg` : px <= 48 ? `icon${x}-32.svg` : `icon${x}.svg`)

app.dock?.hide()
app.disableHardwareAcceleration()
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 64, height: 64, show: false, webPreferences: { offscreen: true } })
  win.webContents.setAudioMuted(true)
  await win.loadURL('data:text/html,<html><body></body></html>')
  const sizes = [16, 24, 32, 48, 64, 128, 256, 512, 1024]
  const draw = async (file, px) => {
    const src = 'data:image/svg+xml;base64,' + readFileSync(join(build, file)).toString('base64')
    const url = await win.webContents.executeJavaScript(`new Promise((ok, bad) => {
      const i = new Image(); i.onerror = bad
      i.onload = () => { const c = document.createElement('canvas'); c.width = c.height = ${px}
        const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(i, 0, 0, ${px}, ${px}); ok(c.toDataURL('image/png')) }
      i.src = ${JSON.stringify(src)}
    })`)
    return Buffer.from(url.split(',')[1], 'base64')
  }
  const png = {}
  for (const px of sizes) png[px] = await draw(art(px), px)
  writeFileSync(join(build, 'icon.png'), png[1024])
  writeFileSync(join(build, 'icon-dark.png'), await draw(art(1024, '-dark'), 1024))
  for (const px of [16, 48, 128]) writeFileSync(join(root, 'src', 'main', 'chrome', 'extension', `icon-${px}.png`), png[px])

  // macOS: an .iconset folder -> iconutil -> .icns
  const set = join(tmpdir(), `helm-${process.pid}.iconset`)
  rmSync(set, { recursive: true, force: true })
  mkdirSync(set)
  for (const [name, px] of [['16x16', 16], ['16x16@2x', 32], ['32x32', 32], ['32x32@2x', 64], ['128x128', 128],
    ['128x128@2x', 256], ['256x256', 256], ['256x256@2x', 512], ['512x512', 512], ['512x512@2x', 1024]]) {
    writeFileSync(join(set, `icon_${name}.png`), png[px])
  }
  execFileSync('/usr/bin/iconutil', ['-c', 'icns', set, '-o', join(build, 'icon.icns')])
  rmSync(set, { recursive: true, force: true })

  // Windows: an .ico holding PNG images (Windows Vista and later read these).
  const ico = [16, 24, 32, 48, 64, 128, 256]
  const head = Buffer.alloc(6 + 16 * ico.length)
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(ico.length, 4)
  let offset = head.length
  ico.forEach((px, i) => {
    const e = 6 + 16 * i
    head.writeUInt8(px >= 256 ? 0 : px, e); head.writeUInt8(px >= 256 ? 0 : px, e + 1)
    head.writeUInt8(0, e + 2); head.writeUInt8(0, e + 3)
    head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6)
    head.writeUInt32LE(png[px].length, e + 8); head.writeUInt32LE(offset, e + 12)
    offset += png[px].length
  })
  writeFileSync(join(build, 'icon.ico'), Buffer.concat([head, ...ico.map((px) => png[px])]))
  process.stdout.write(`icon: build/icon.png + icon-dark.png 1024, build/icon.icns (10 slots), build/icon.ico (${ico.join(' ')})\n`)

  // macOS 26+: compile the Icon Composer document into an asset catalog. Needs Xcode 26+
  // (actool); without it the old Assets.car stays and packaging still works.
  if (process.platform === 'darwin') {
    const out = join(build, 'mac'), tmp = join(tmpdir(), `helm-actool-${process.pid}`)
    rmSync(tmp, { recursive: true, force: true })
    mkdirSync(tmp)
    try {
      execFileSync('/usr/bin/xcrun', ['actool', join(build, 'Helm.icon'), '--compile', tmp, '--app-icon', 'Helm',
        '--platform', 'macosx', '--target-device', 'mac', '--minimum-deployment-target', '12.0',
        '--output-partial-info-plist', join(tmp, 'partial.plist'), '--output-format', 'human-readable-text'], { stdio: 'pipe' })
      mkdirSync(out, { recursive: true })
      writeFileSync(join(out, 'Assets.car'), readFileSync(join(tmp, 'Assets.car')))
      process.stdout.write('icon: build/mac/Assets.car (Helm.icon: light, dark, tinted)\n')
    } catch (err) {
      process.stderr.write(`icon: actool could not compile build/Helm.icon (needs Xcode 26+), Assets.car left as it was: ${err.message}\n`)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  }
  app.exit(0)
})
