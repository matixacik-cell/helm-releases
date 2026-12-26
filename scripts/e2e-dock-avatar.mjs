#!/usr/bin/env node
/**
 * The floating dock's profile button draws the user's saved character.
 *
 * Mac only, hidden, free, FakeEngine: a real window parked off every display (the floating dock
 * only exists beside a real window) on a scratch profile whose settings.json is an OLD save (no
 * avatarBody), then the dock window is read and shot.
 *
 *   node scripts/safe-run.mjs node scripts/e2e-dock-avatar.mjs [--dev] [--theme=dark|light] [--shot=<png>]
 *     (--dev uses out/ after `npm run build`; otherwise the packaged dist/mac-arm64/Helm.app)
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
const theme = argv.find((a) => a.startsWith('--theme='))?.slice(8) ?? 'dark'
const shot = argv.find((a) => a.startsWith('--shot='))?.slice(7) ?? null
const out = mkdtempSync(join(tmpdir(), 'helm-e2e-dock-avatar-'))

// An old save: written before characters had shapes (no avatarBody), colour only.
mkdirSync(join(out, 'userData'), { recursive: true })
writeFileSync(
  join(out, 'userData', 'settings.json'),
  JSON.stringify({ profile: { name: 'Morgan', accent: 'gray', photo: '', avatarColor: 'pink' }, appearance: { theme } })
)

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

const executablePath = dev ? undefined : join(root, 'dist', 'mac-arm64', 'Helm.app', 'Contents', 'MacOS', 'Helm')
if (executablePath && !existsSync(executablePath)) {
  console.error('No packaged app. Run `npm run package` first (or pass --dev).')
  process.exit(2)
}

let failed = false
const record = (name, pass, detail = '') => {
  if (!pass) failed = true
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  -- ${detail}` : ''}`)
}

const app = await _electron.launch({ ...(executablePath ? { executablePath, args: [] } : { args: [root] }), env, cwd: root, timeout: 60_000 })
try {
  await app.firstWindow()
  const deadline = Date.now() + 30_000
  let dock = null
  while (!dock && Date.now() < deadline) {
    dock = app.windows().find((w) => w.url().endsWith('/dock.html')) ?? null
    if (!dock) await new Promise((r) => setTimeout(r, 250))
  }
  record('the floating dock window exists', !!dock)
  if (dock) {
    const btn = dock.locator('[data-dock-item="profile"]')
    await btn.waitFor({ timeout: 20_000 })
    const bot = btn.locator('[data-blob]')
    const color = (await bot.count()) ? await bot.getAttribute('data-blob') : null
    const shape = (await bot.count()) ? await bot.getAttribute('data-blob-shape') : null
    const text = (await btn.innerText()).trim()
    record('profile button draws the user\'s bot', color === 'pink' && shape === 'circle', `color=${color} shape=${shape}`)
    record('no letter disc', text === '', `text=${JSON.stringify(text)}`)
    if (shot) {
      mkdirSync(dirname(resolve(shot)), { recursive: true })
      await dock.locator('.helm-dock').screenshot({ path: resolve(shot) })
      console.log(`shot: ${resolve(shot)}`)
    }
  }
} finally {
  await app.close().catch(() => undefined)
  rmSync(out, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
