#!/usr/bin/env node
/**
 * A Windows PC that has an older public release (it was called Helm) updates itself to this build. Afterwards a person
 * must see ONE app, called Tinihero: in the Start menu, on the desktop and in Windows' "Installed apps", with their
 * settings and saved secrets still there.
 *
 *   node scripts/ci/windows-rename-check.mjs --old=<Helm-Setup-x.exe> --feed=<folder with the newer Tinihero-Setup-y.exe + latest.yml> --out=<folder>
 *
 * Only on GitHub's throwaway Windows machine: it installs into the machine's own account and uses the app's real data
 * folder there, because exactly those places are the question. Hidden, on the fake engine, no AI call, no key.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { _electron } from '../lib/hidden-app.mjs'
import { publicKeyB64, writeWinSignature } from '../lib/update-sign.mjs'
import { serveFolder } from '../update-feed-server.mjs'

if (process.platform !== 'win32' || process.env.GITHUB_ACTIONS !== 'true') {
  console.error('This check installs the app into the account it runs in. It only runs on GitHub\'s Windows machine.')
  process.exit(2)
}
const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
const old = resolve(arg('old'))
const feed = resolve(arg('feed'))
const out = resolve(arg('out') ?? 'windows-check')
mkdirSync(join(out, 'pictures'), { recursive: true })
mkdirSync(join(out, 'logs'), { recursive: true })
const scratch = mkdtempSync(join(tmpdir(), 'hwr-'))
const next = readdirSync(feed).find((f) => /^Tinihero-Setup-.+\.exe$/.test(f))
const newer = /^Tinihero-Setup-(.+)\.exe$/.exec(next)[1]
const userData = join(process.env.APPDATA, 'Helm')

const powershell = (cmd) => execFileSync('powershell', ['-NoProfile', '-Command', cmd], { encoding: 'utf8', timeout: 60_000, windowsHide: true }).trim()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms, what) {
  const t0 = Date.now()
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() - t0 > ms) throw new Error(`waited ${ms / 1000} s: ${what}`)
    await sleep(250)
  }
}
let failed = 0
const record = (name, pass, detail = '') => {
  if (!pass) failed++
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  -- ${detail}` : ''}`)
}

/** Every "Installed apps" entry, and every shortcut in the Start menu and on the desktop, that belongs to this app under either name. */
const seen = () => JSON.parse(powershell(`
$apps = @(Get-ChildItem 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall','HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall' -ErrorAction SilentlyContinue | ForEach-Object { Get-ItemProperty $_.PSPath } | Where-Object { $_.DisplayName -match 'Helm|Tinihero' } | ForEach-Object { @{ name = $_.DisplayName; version = $_.DisplayVersion; uninstall = $_.UninstallString } })
$sh = New-Object -ComObject WScript.Shell
$links = @(Get-ChildItem ([Environment]::GetFolderPath('Programs')),([Environment]::GetFolderPath('CommonPrograms')),([Environment]::GetFolderPath('Desktop')),([Environment]::GetFolderPath('CommonDesktopDirectory')) -Recurse -Filter *.lnk -ErrorAction SilentlyContinue | ForEach-Object { @{ name = $_.BaseName; folder = $_.DirectoryName; target = $sh.CreateShortcut($_.FullName).TargetPath } } | Where-Object { $_.name -match 'Helm|Tinihero' -or $_.target -match '\\\\Helm\\.exe$' })
@{ apps = $apps; links = $links } | ConvertTo-Json -Depth 4 -Compress`))
const show = (s) => `apps: ${s.apps.map((a) => a.name).join(', ') || 'none'}; shortcuts: ${s.links.map((l) => `${l.name} (${/Desktop/i.test(l.folder) ? 'desktop' : 'Start menu'})`).join(', ') || 'none'}`

const key = generateKeyPairSync('ed25519').privateKey
writeWinSignature(join(feed, next), key, feed)
const server = await serveFolder(feed)
writeFileSync(join(scratch, 'empty.env'), '')
const env = { ...process.env }
for (const k of Object.keys(env)) if (/^(HELM_|ELECTRON_|ANTHROPIC_|OPENAI_|DEEPSEEK_)/.test(k)) delete env[k]
Object.assign(env, {
  HELM_HIDDEN: '1',
  HELM_FAKE_ENGINE: '1',
  // No HELM_USER_DATA on purpose: does the renamed app open the same data folder by itself?
  HELM_ENV_FILE: join(scratch, 'empty.env'),
  HELM_CHATS_DIR: join(scratch, 'Chats'),
  HELM_HOME: join(scratch, 'Home'),
  HELM_SKILLS_DIR: join(scratch, 'skills'),
  HELM_CLAUDE_DIR: join(scratch, 'claude'),
  HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
  HELM_AUTOMATIONS_OS: 'off',
  HELM_UPDATE_URL: server.url,
  HELM_UPDATE_PUBKEY: publicKeyB64(key),
  HELM_UPDATE_NO_RELAUNCH: '1'
})
const open = async (exe, delay) => {
  const app = await _electron.launch({ executablePath: exe, args: [], env: { ...env, HELM_UPDATE_DELAY_MS: String(delay) }, timeout: 60_000 })
  const page = await app.firstWindow()
  page.setDefaultTimeout(60_000)
  await page.waitForFunction(() => !!window.helm?.settings && !!window.helm?.update)
  return { app, page }
}
const settingOf = (page) => page.evaluate(async () => { const s = await window.helm.settings.get(); return (s.settings ?? s).profile.name })

try {
  // ---- 1. the public release, as a person installed it
  spawnSync(old, ['/S'], { timeout: 180_000, windowsHide: true })
  const before = await until(() => { const s = seen(); return s.apps.length && s.links.length ? s : null }, 60_000, 'the old installer left no app')
  const exe = before.links[0].target
  record('the public release installs as Helm', before.apps.length === 1 && existsSync(exe), `${show(before)}; ${exe}`)

  // ---- 2. it writes a setting and a secret
  let { app, page } = await open(exe, 600_000_000)
  const folder = await app.evaluate(({ app }) => app.getPath('userData'))
  const secret = await app.evaluate(({ safeStorage }) => safeStorage.encryptString('made-up secret').toString('base64'))
  await page.evaluate(async () => { const s = await window.helm.settings.get(); const v = s.settings ?? s; v.profile.name = 'Kettle Tester'; await window.helm.settings.save(v) })
  record('it saved a setting in its own data folder', (await settingOf(page)) === 'Kettle Tester' && folder === userData, folder)
  await app.close()

  // ---- 3. it finds the renamed version and installs it by itself
  ;({ app, page } = await open(exe, 300))
  await page.locator('[data-update="ready"]').waitFor({ timeout: 120_000 })
  const closed = app.waitForEvent('close', { timeout: 60_000 }).then(() => true).catch(() => false)
  await page.getByRole('button', { name: 'Restart to update' }).click()
  record('the installed Helm takes the renamed update and quits', await closed)
  await until(() => seen().apps.some((a) => a.version === newer), 180_000, `Windows never listed ${newer}: ${show(seen())}`)
  // The installer writes the list before it is done with the shortcuts.
  await until(() => !powershell(`Get-Process | Where-Object { $_.Path -like '*Tinihero-Setup*' -or $_.Path -like '*Un_*' } | ForEach-Object { $_.Id }`), 60_000, 'the installer is still running')
  const after = seen()
  console.log(JSON.stringify(after, null, 1))

  // ---- 4. what a person sees now
  record('one installed app, called Tinihero', after.apps.length === 1 && /^Tinihero\b/.test(after.apps[0].name), after.apps.map((a) => a.name).join(', '))
  const start = after.links.filter((l) => !/Desktop/i.test(l.folder))
  const desktop = after.links.filter((l) => /Desktop/i.test(l.folder))
  record('one Start menu entry, called Tinihero', start.length === 1 && start[0].name === 'Tinihero', start.map((l) => l.name).join(', '))
  record('one desktop shortcut, called Tinihero', desktop.length === 1 && desktop[0].name === 'Tinihero', desktop.map((l) => l.name).join(', '))
  record('no entry called Helm is left', ![...after.apps, ...after.links].some((x) => /helm/i.test(x.name)), show(after))
  record('the shortcuts open a program that is there', after.links.every((l) => existsSync(l.target)), [...new Set(after.links.map((l) => l.target))].join(', '))
  console.log(`Windows' own description of the program: ${powershell(`(Get-Item '${exe}').VersionInfo | Select-Object FileDescription, ProductName, ProductVersion | ConvertTo-Json -Compress`)}`)

  // ---- 5. it starts, with everything still there
  ;({ app, page } = await open(start[0]?.target ?? exe, 600_000_000))
  const now = await app.evaluate(({ app, BrowserWindow }) => ({ version: app.getVersion(), title: BrowserWindow.getAllWindows()[0].getTitle(), folder: app.getPath('userData') }))
  record('the app starts as the new version, and its window says Tinihero', now.version === newer && now.title === 'Tinihero', JSON.stringify(now))
  record('the setting is still there, in the same data folder', (await settingOf(page)) === 'Kettle Tester' && now.folder === userData)
  record('the secret still opens', (await app.evaluate(({ safeStorage }, b) => safeStorage.decryptString(Buffer.from(b, 'base64')), secret).catch((e) => String(e))) === 'made-up secret')
  await sleep(1500)
  writeFileSync(join(out, 'pictures', 'after-the-rename.png'), Buffer.from(await app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64')), 'base64'))
  await app.close()

  // ---- 6. and it leaves cleanly
  const dir = resolve(exe, '..')
  const un = readdirSync(dir).find((f) => /^Uninstall.*\.exe$/.test(f))
  spawnSync(join(dir, un), ['/currentuser', '/S'], { timeout: 60_000, windowsHide: true })
  await until(() => { const s = seen(); return !s.apps.length && !s.links.length }, 90_000, `still there after uninstalling: ${show(seen())}`)
  record('uninstalling takes the app and its shortcuts away', !existsSync(exe), un)

  // ---- 7. somebody who never had the old version
  spawnSync(join(feed, next), ['/S'], { timeout: 180_000, windowsHide: true })
  const fresh = await until(() => { const s = seen(); return s.apps.length && s.links.length ? s : null }, 60_000, 'the new installer left no app')
  const freshDir = resolve(fresh.links[0].target, '..')
  record('a new install goes into a folder called Tinihero', basename(freshDir) === 'Tinihero', freshDir)
  const helpers = [join('native', 'tinihero-tools.exe'), join('dictation', 'helm-dictation.exe'), join('dictation', 'helm-smart.exe')].map((f) => join(freshDir, 'resources', f))
  const said = helpers.map((f) => powershell(`(Get-Item '${f}').VersionInfo.FileDescription`))
  record('Task Manager has a name for every helper program', said.every((d) => /^Tinihero/.test(d)), said.join(', '))
  await until(() => !powershell(`Get-Process | Where-Object { $_.Path -like '*Tinihero-Setup*' } | ForEach-Object { $_.Id }`), 60_000, 'the installer is still running')
  spawnSync(join(freshDir, un), ['/currentuser', '/S'], { timeout: 60_000, windowsHide: true })
  await until(() => !seen().apps.length, 90_000, `still there after uninstalling: ${show(seen())}`)
} catch (e) {
  record('the whole way', false, e instanceof Error ? e.message : String(e))
} finally {
  const log = join(userData, 'update.log')
  if (existsSync(log)) writeFileSync(join(out, 'logs', 'rename-update.log'), readFileSync(log))
  await server.close()
}
console.log(failed ? `${failed} failed` : 'all passed')
process.exit(failed ? 1 : 0)
