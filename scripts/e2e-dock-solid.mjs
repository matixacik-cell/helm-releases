#!/usr/bin/env node
/**
 * The dock floating outside Helm's window is a solid surface. Its window is transparent, and a page's blur cannot
 * reach the desktop behind it, so every pixel inside the pill must be fully opaque.
 *
 * Mac only, hidden, free, FakeEngine: a real window parked off every display (the floating dock only
 * exists beside a real window), one launch per look, the dock window shot with its transparency kept.
 *
 *   node scripts/safe-run.mjs node scripts/e2e-dock-solid.mjs [--dev] [--looks=codex:dark,codex:light,...] [--shots=<dir>]
 *     (--dev uses out/ after `npm run build`; otherwise the packaged dist/mac-arm64/Helm.app)
 *     A look is <colorway>:<theme>, optionally :outline for the Helm outline look.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from './lib/hidden-app.mjs'
import { guardRun } from './lib/safe-run.mjs'

if (process.platform !== 'darwin') {
  console.log('Mac only: the floating dock is a Mac window.')
  process.exit(0)
}
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const dev = argv.includes('--dev')
const looks = (argv.find((a) => a.startsWith('--looks='))?.slice(8) ?? 'codex:dark,codex:light,mono:dark,mono:light,ember:dark,ember:light,liquid-glass:dark,liquid-glass:light,codex:dark:outline,codex:light:outline').split(',')
const shots = argv.find((a) => a.startsWith('--shots='))?.slice(8) ?? null
const executablePath = dev ? undefined : join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm')
if (executablePath && !existsSync(executablePath)) {
  console.error('No packaged app. Run `npm run package` first (or pass --dev).')
  process.exit(2)
}
if (shots) mkdirSync(resolve(shots), { recursive: true })

let failed = false
const record = (name, pass, detail = '') => {
  if (!pass) failed = true
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  -- ${detail}` : ''}`)
}

/** RGBA pixels of a PNG, through ffmpeg (a temp file each way, never a pipe of the image). */
function rgba(png, out) {
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', png, '-f', 'rawvideo', '-pix_fmt', 'rgba', out], { timeout: 30_000 })
  const probe = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', png], { timeout: 30_000 }).toString().trim()
  const [w, h] = probe.split(',').map(Number)
  return { w, h, px: readFileSync(out) }
}

for (const look of looks) {
  const [colorway, theme, identity] = look.split(':')
  const out = mkdtempSync(join(tmpdir(), 'helm-e2e-dock-solid-'))
  mkdirSync(join(out, 'userData'), { recursive: true })
  writeFileSync(join(out, 'userData', 'settings.json'), JSON.stringify({ appearance: { theme, colorway, layout: 'codex', look: identity === 'outline' ? 'helm-outline' : 'codex' } }))
  const env = { ...process.env }
  for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[k]
  Object.assign(env, {
    HELM_HIDDEN: '1',
    HELM_TEST_PARKED_WINDOW: '1',
    HELM_TEST_DOCK_ROOM: '1',
    HELM_TEST_LAYOUT: 'codex',
    HELM_FAKE_ENGINE: '1',
    HELM_USER_DATA: join(out, 'userData'),
    HELM_ENV_FILE: join(out, 'empty.env'),
    HELM_CHATS_DIR: join(out, 'chats'),
    HELM_WORKTREES_DIR: join(out, 'worktrees'),
    HELM_HOME: join(out, 'Helm'),
    HELM_SKILLS_DIR: join(out, 'skills'),
    HELM_CLAUDE_DIR: join(out, 'claude'),
    HELM_AUTOMATIONS_OS: 'off'
  })
  guardRun(env, { scratch: out, cwd: root })
  const app = await _electron.launch({ ...(executablePath ? { executablePath, args: [] } : { args: [root] }), env, cwd: root, timeout: 60_000 })
  try {
    await app.firstWindow()
    let dock = null
    const deadline = Date.now() + 30_000
    while (!dock && Date.now() < deadline) {
      dock = app.windows().find((w) => w.url().endsWith('/dock.html')) ?? null
      if (!dock) await new Promise((r) => setTimeout(r, 250))
    }
    if (!dock) {
      record(`${look}: the floating dock window exists`, false)
      continue
    }
    const pill = dock.locator('.helm-dock')
    await pill.waitFor({ timeout: 20_000 })
    await dock.waitForTimeout(400)
    const png = join(out, 'dock.png')
    await pill.screenshot({ path: png, omitBackground: true })
    const { w, h, px } = rgba(png, join(out, 'dock.rgba'))
    // Inside the pill, clear of its round ends (radius = half its width) and its 1 px edge.
    const r = Math.ceil(w / 2)
    let worst = 255
    for (let y = r; y < h - r; y++) for (let x = 3; x < w - 3; x++) worst = Math.min(worst, px[(y * w + x) * 4 + 3])
    record(`${look}: the outside dock is solid`, worst === 255, `lowest alpha inside the pill ${worst}/255`)
    if (shots) execFileSync('cp', [png, join(resolve(shots), `dock-${look.replace(/:/g, '-')}.png`)])
  } finally {
    await app.close().catch(() => undefined)
    rmSync(out, { recursive: true, force: true })
  }
}
process.exit(failed ? 1 : 0)
