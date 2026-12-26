#!/usr/bin/env node
/**
 * npm run shots [-- <scenario> [<scenario>...]] [--no-build] [--sizes=2560x1440,1440x900] [--scale=2] [--frames=16x250] [--platform=win32]
 * (`<scenario>--win` or --platform=win32 renders the Windows look: Ctrl shortcuts, no traffic-light gap, Segoe UI)
 *
 * Builds the app, then launches Electron HIDDEN (offscreen rendering, no window,
 * no dock icon) once per scenario and saves PNGs to test-output/screenshots/
 * named <scenario>-<width>x<height>.png (or ...@2x.png with --scale=2, Retina pixels).
 */
import { spawnSync } from 'node:child_process'
import { existsSync, rmSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)

const args = process.argv.slice(2)
const flags = args.filter((a) => a.startsWith('--'))
const scenarios = args.filter((a) => !a.startsWith('--'))
if (scenarios.length === 0) scenarios.push(process.env.HELM_SCENARIO || 'default')
const sizesFlag = flags.find((f) => f.startsWith('--sizes='))?.slice('--sizes='.length)
const scaleFlag = flags.find((f) => f.startsWith('--scale='))?.slice('--scale='.length)
const platformFlag = flags.find((f) => f.startsWith('--platform='))?.slice('--platform='.length)
// --frames=16x250: also capture 16 live frames, 250 ms apart (motion proof), into test-output/screenshots/<scenario>-frames/
const framesFlag = flags.find((f) => f.startsWith('--frames='))?.slice('--frames='.length)
const [frameCount, frameMs] = framesFlag ? framesFlag.split('x').map(Number) : [0, 0]
const scale = scaleFlag ? Number(scaleFlag) : 1
if (!(scale >= 1 && scale <= 3)) {
  console.error(`shots: bad --scale=${scaleFlag}, expected 1 to 3`)
  process.exit(1)
}
const suffix = scale !== 1 ? `@${scale}x` : ''
const outDir = join(root, 'test-output', 'screenshots')

if (!flags.includes('--no-build')) {
  const build = spawnSync('npx', ['electron-vite', 'build', '--config', 'config/electron.vite.config.ts'], { cwd: root, stdio: 'inherit' })
  if (build.status !== 0) process.exit(build.status ?? 1)
}

const electronBin = require('electron') // absolute path to the Electron binary
let failed = false
for (const scenario of scenarios) {
  console.log(`shots: scenario "${scenario}"`)
  for (const s of (sizesFlag ?? '2560x1440,1440x900,1100x720').split(',')) {
    rmSync(join(outDir, `${scenario}-${s}${suffix}.png`), { force: true }) // no stale passes
  }
  const env = {
    ...process.env,
    HELM_SHOTS: '1',
    HELM_SCENARIO: scenario,
    HELM_SHOTS_DIR: outDir,
    ...(sizesFlag ? { HELM_SHOTS_SIZES: sizesFlag } : {}),
    ...(scale !== 1 ? { HELM_SHOTS_SCALE: String(scale) } : {}),
    ...(frameCount ? { HELM_SHOTS_FRAMES: String(frameCount), HELM_SHOTS_FRAME_MS: String(frameMs || 250) } : {}),
    // The Windows look on this Mac (fake engine only): `<scenario>--win` or --platform=win32.
    ...(platformFlag === 'win32' || /--win(--|$)/.test(scenario) ? { HELM_FAKE_PLATFORM: 'win32' } : {})
  }
  // Never let a test run bill an API key.
  delete env.ANTHROPIC_API_KEY
  delete env.ANTHROPIC_AUTH_TOKEN
  delete env.ELECTRON_RUN_AS_NODE
  const run = spawnSync(electronBin, [root], { cwd: root, env, stdio: 'inherit', timeout: 120_000 })
  if (run.status !== 0) {
    console.error(`shots: scenario "${scenario}" failed (exit ${run.status ?? run.signal})`)
    failed = true
  }
}

if (!failed) {
  for (const scenario of scenarios) {
    const sizes = (sizesFlag ?? '2560x1440,1440x900,1100x720').split(',')
    for (const s of sizes) {
      const f = join(outDir, `${scenario}-${s}${suffix}.png`)
      if (!existsSync(f) || statSync(f).size < 1000) {
        console.error(`shots: missing or tiny file ${f}`)
        failed = true
      }
    }
  }
}
process.exit(failed ? 1 : 0)
