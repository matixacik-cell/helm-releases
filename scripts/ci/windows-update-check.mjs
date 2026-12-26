/**
 * The update, as a person on Windows gets it (used by windows-check.mjs): install the older installer silently, let it
 * find a newer one on a local feed, download it, check its signature, install it, and start the new version.
 * Then a wrongly signed one, which must be refused. The signing key is made here and thrown away; no real key is read.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { publicKeyB64, writeWinSignature } from '../lib/update-sign.mjs'
import { guardRun } from '../lib/safe-run.mjs'
import { serveFolder } from '../update-feed-server.mjs'

const powershell = (cmd) => execFileSync('powershell', ['-NoProfile', '-Command', cmd], { encoding: 'utf8', timeout: 60_000, windowsHide: true }).trim()

export async function updateCheck({ installer, feed, scratch, pics, logs, check, must, until, root, noUpdates }) {
  const dir = join(scratch, 'update')
  const appDir = join(dir, 'app')
  const helmExe = join(appDir, 'Helm.exe')
  mkdirSync(dir, { recursive: true })
  const next = readdirSync(feed).find((f) => /^Tinihero-Setup-.*\.exe$/.test(f))
  const newer = /^Tinihero-Setup-(.+)\.exe$/.exec(next)[1]
  /** What Windows' "Installed apps" list says about this copy. */
  const installed = () => powershell(`Get-ChildItem 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall' -ErrorAction SilentlyContinue | ForEach-Object { Get-ItemProperty $_.PSPath } | Where-Object { $_.QuietUninstallString -and $_.QuietUninstallString.Contains('${appDir}') } | ForEach-Object { $_.DisplayVersion }`)
  const key = generateKeyPairSync('ed25519').privateKey
  const wrongKey = generateKeyPairSync('ed25519').privateKey

  /** The installed Helm, hidden, looking at the local feed; "Restart to update" is pressed by Helm's own test switch. */
  const start = (name, url) => {
    const run = join(dir, name)
    mkdirSync(run, { recursive: true })
    writeFileSync(join(run, 'empty.env'), '')
    const env = { ...process.env }
    for (const k of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL']) delete env[k]
    Object.assign(env, {
      HELM_HIDDEN: '1',
      HELM_FAKE_ENGINE: '1',
      HELM_TEST_LAYOUT: 'codex',
      HELM_USER_DATA: join(run, 'profile'),
      HELM_ENV_FILE: join(run, 'empty.env'),
      HELM_CHATS_DIR: join(run, 'Chats'),
      HELM_HOME: join(run, 'Helm'),
      HELM_SKILLS_DIR: join(run, 'skills'),
      HELM_WORKTREES_DIR: join(run, 'worktrees'),
      HELM_AUTOMATIONS_OS: 'off',
      HELM_UPDATE_URL: url,
      HELM_UPDATE_PUBKEY: publicKeyB64(key),
      HELM_UPDATE_DELAY_MS: '300',
      HELM_UPDATE_NO_RELAUNCH: '1',
      HELM_UPDATE_LOG: join(run, 'states.jsonl'),
      HELM_UPDATE_SHOT: join(pics, `update-${name}.png`),
      HELM_UPDATE_TEST_INSTALL: '1'
    })
    guardRun(env, { scratch: run })
    const child = spawn(helmExe, [], { env, cwd: run, stdio: 'ignore', windowsHide: true })
    const read = (f) => (existsSync(f) ? readFileSync(f, 'utf8') : '')
    return {
      child,
      states: () => read(join(run, 'states.jsonl')).split('\n').filter(Boolean).map((l) => JSON.parse(l)),
      log: () => read(join(run, 'profile', 'update.log'))
    }
  }

  let older
  const ok = await check('Update: the older Tinihero installs', async () => {
    // NSIS wants /D last and without quotes.
    spawnSync(installer, ['/S', `/D=${appDir}`], { timeout: 180_000, windowsHide: true, windowsVerbatimArguments: true })
    must(existsSync(helmExe), 'the installer left no Helm.exe')
    older = installed()
    must(older && older !== newer, `Windows lists version "${older}"`)
    return `version ${older}`
  })
  if (!ok) return

  await check('Update: a wrongly signed installer is refused', async () => {
    writeWinSignature(join(feed, next), wrongKey, feed)
    const server = await serveFolder(feed)
    const helm = start('refused', server.url)
    try {
      await until(() => helm.states().some((s) => s.state === 'error' || s.state === 'ready'), 90_000, 'Tinihero never answered the feed')
      const said = helm.states()
      must(!said.some((s) => s.state === 'ready'), 'it was accepted')
      must(installed() === older, `the version changed to ${installed()}`)
      // Refused for its signature, not because something else about the feed was wrong.
      must(/sign/i.test(helm.log()), `it was refused for another reason: ${helm.log().trim().split('\n').at(-1)}`)
      return said.at(-1).detail ?? said.at(-1).failure
    } finally {
      writeFileSync(join(logs, 'update-refused.log'), helm.log())
      spawnSync('taskkill', ['/PID', String(helm.child.pid), '/T', '/F'], { windowsHide: true })
      await server.close()
    }
  })

  await check(`Update: Tinihero finds, checks and installs the newer version`, async () => {
    writeWinSignature(join(feed, next), key, feed)
    const server = await serveFolder(feed)
    const helm = start('ready', server.url)
    try {
      await until(() => helm.states().some((s) => s.state === 'ready'), 120_000, `the update never got ready: ${JSON.stringify(helm.states().at(-1))}`)
      await until(() => helm.child.exitCode !== null, 60_000, 'the old Tinihero did not quit')
      await until(() => installed() === newer, 120_000, `Windows still lists ${installed()}`)
      return `${older} -> ${installed()}`
    } finally {
      writeFileSync(join(logs, 'update-ready.log'), helm.log())
      if (helm.child.exitCode === null) spawnSync('taskkill', ['/PID', String(helm.child.pid), '/T', '/F'], { windowsHide: true })
      await server.close()
    }
  })

  await check('Update: the new version starts', async () => {
    const server = await serveFolder(feed)
    const helm = start('after', server.url)
    try {
      // The feed holds this very version now, so a Helm that knows its own version offers nothing.
      await until(() => helm.log().includes(newer) || helm.states().length > 0, 60_000, 'it never looked for updates')
      must(!helm.states().some((s) => ['downloading', 'ready', 'error'].includes(s.state)), `it says ${JSON.stringify(helm.states().at(-1))}`)
      must(helm.child.exitCode === null, `it closed by itself (${helm.child.exitCode})`)
      return helm.log().trim().split('\n').at(-1)
    } finally {
      writeFileSync(join(logs, 'update-after.log'), helm.log())
      spawnSync('taskkill', ['/PID', String(helm.child.pid), '/T', '/F'], { windowsHide: true })
      await server.close()
    }
  })

  // The terminal needs files outside the app's archive: seen here in the copy a person really has, installed and updated.
  for (const [name, script, args] of [
    ['the mouse works in its terminal', 'e2e-terminal', ['--only=w']],
    ['its shells run and end', 'e2e-pty', ['--prefix=installed']]
  ]) {
    await check(`The installed Tinihero: ${name}`, async () => {
      const r = spawnSync(process.execPath, ['scripts/safe-run.mjs', 'node', `scripts/${script}.mjs`, `--exe=${helmExe}`, `--shots=${join(pics, 'installed')}`, ...args], { cwd: root, env: { ...process.env, HELM_UPDATE_URL: noUpdates }, encoding: 'utf8', timeout: 240_000, killSignal: 'SIGKILL', windowsHide: true })
      const text = `${r.stdout ?? ''}${r.stderr ?? ''}`
      writeFileSync(join(logs, `installed-${script}.log`), text)
      must(r.status === 0, text.split('\n').filter((l) => /^FAIL/.test(l)).join(' || ') || `it stopped: ${text.trim().split('\n').at(-1)}`)
      return text.trim().split('\n').at(-1)
    })
  }

  await check('Update: Tinihero uninstalls', async () => {
    const un = readdirSync(appDir).find((f) => /^Uninstall.*\.exe$/.test(f))
    must(un, 'there is no uninstaller')
    // It hands over to a copy of itself, so it is done only when the file is gone.
    spawnSync(join(appDir, un), ['/currentuser', '/S'], { timeout: 60_000, windowsHide: true })
    await until(() => !existsSync(helmExe), 90_000, 'Helm.exe is still there')
    // The uninstaller takes itself off Windows' list last.
    await until(() => !installed(), 60_000, `Windows still lists Tinihero ${installed()}`)
  })
}
