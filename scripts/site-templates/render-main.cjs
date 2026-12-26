/**
 * Electron main for render.mjs: opens each template page in a hidden offscreen
 * 1280 x 800 window (no dock icon, muted) and writes
 *   <out>/<id>.webp       the first screen, 640 x 400 (gallery card)
 *   <out>/<id>-full.webp  the whole page, 880 wide (Preview sheet)
 * (JPEG when cwebp is missing.)
 * Args (after --): <pagesDir> <outDir> [id ...]
 */
const { app, BrowserWindow } = require('electron')
const { readdirSync, writeFileSync, statSync, rmSync, mkdtempSync } = require('node:fs')
const { join, basename } = require('node:path')
const { tmpdir } = require('node:os')
const { execFileSync } = require('node:child_process')

/** WebP through cwebp (Homebrew `webp`): about half the size of a JPEG at the same look. */
function cwebp() {
  for (const p of ['/opt/homebrew/bin/cwebp', '/usr/local/bin/cwebp', '/usr/bin/cwebp']) {
    try {
      statSync(p)
      return p
    } catch {}
  }
  return null
}
const CWEBP = cwebp()
const tmp = mkdtempSync(join(tmpdir(), 'helm-covers-'))

/** Write `<name>.webp` (or `.jpg` without cwebp); removes the other format so only one ships. */
function save(img, name, q) {
  for (const ext of ['.webp', '.jpg']) rmSync(join(outDir, name + ext), { force: true })
  if (!CWEBP) return writeFileSync(join(outDir, `${name}.jpg`), img.toJPEG(q + 10)), `${name}.jpg`
  const png = join(tmp, `${name}.png`)
  writeFileSync(png, img.toPNG())
  execFileSync(CWEBP, ['-quiet', '-q', String(q), '-m', '6', '-sharp_yuv', png, '-o', join(outDir, `${name}.webp`)])
  return `${name}.webp`
}

const args = process.argv.slice(process.argv.indexOf('--') + 1)
const [pagesDir, outDir, ...only] = args
const W = 1280
const H = 800

app.disableHardwareAcceleration()
app.dock?.hide()

const wait = (ms) => new Promise((r) => setTimeout(r, ms))

/** One hidden window for every page (a second window's first load fails with ERR_FAILED offscreen). */
let win = null
async function load(file) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await win.loadFile(file)
    } catch (e) {
      if (attempt >= 2) throw e
      await wait(300)
    }
  }
}

async function renderOne(file) {
  const id = basename(file, '.html')
  win ??= new BrowserWindow({ show: false, width: W, height: H, useContentSize: true, webPreferences: { offscreen: true, javascript: true } })
  win.webContents.setAudioMuted(true)
  win.webContents.setFrameRate(30)
  win.setContentSize(W, H)
  await load(file)
  await wait(400)
  const card = (await win.webContents.capturePage({ x: 0, y: 0, width: W, height: H })).resize({ width: 640, height: 400, quality: 'best' })
  const cardFile = save(card, id, 74)
  const h = Math.min(4000, await win.webContents.executeJavaScript('Math.max(document.documentElement.scrollHeight, document.body.scrollHeight)'))
  win.setContentSize(W, h)
  await wait(500)
  const full = (await win.webContents.capturePage({ x: 0, y: 0, width: W, height: h })).resize({ width: 880, quality: 'best' })
  const fullFile = save(full, `${id}-full`, 46)
  const kb = (f) => Math.round(statSync(join(outDir, f)).size / 1024)
  console.log(`${id}: card ${kb(cardFile)} KB, full ${kb(fullFile)} KB (page ${h}px)`)
}

app.whenReady().then(async () => {
  try {
    const files = readdirSync(pagesDir)
      .filter((f) => f.endsWith('.html'))
      .filter((f) => only.length === 0 || only.includes(basename(f, '.html')))
      .sort()
    for (const f of files) await renderOne(join(pagesDir, f))
  } catch (e) {
    console.error(e)
    process.exitCode = 1
  }
  rmSync(tmp, { recursive: true, force: true })
  app.quit()
})
