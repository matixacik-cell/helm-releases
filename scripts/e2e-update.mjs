#!/usr/bin/env node
/**
 * Auto-update, end to end on this Mac, hidden (no window, no sound, never /Applications,
 * never the user's userData):
 *
 *   1. builds two packaged copies: OLD 0.0.90 and NEW 0.0.91 (scratch output folders)
 *   2. copies OLD into a scratch "Applications" folder
 *   3. serves NEW's zip + a latest-mac.json signed with the REAL update key on a local,
 *      THROTTLED feed (a slow line, so progress and resume can be watched)
 *   4. refusals first: a tampered zip, a wrong-key signature, an unsigned feed and a bad
 *      sha512 must never reach "ready"; the bad hash shows its plain sentence
 *   5. download with progress: states with received/total climb, the card shows % + MB
 *      (screenshot -> test-output/screenshots/update-progress-mac.png)
 *   6. quit mid-download -> next start RESUMES with a Range request (update.log says so)
 *   7. a crash after the download -> next start uses the verified zip, no second download
 *   8. "Restart to update" -> OLD quits, the scratch Helm.app becomes 0.0.91; starting it
 *      logs "installed: 0.0.90 -> 0.0.91, relaunched from <that path>" and it IS 0.0.91
 *   9. an OLD copy started from elsewhere hands over to the newer installed one and quits
 *  10. Helm's one home (HELM_INSTALL_PATHS = a scratch "Applications"):
 *      a. a stray copy (backup folder) with an OLDER home installs itself into the home
 *         (the old home kept as a zip), then the update from the home lands in the home
 *      b. a stray copy with no home and "Not now": "Restart to update" still installs
 *         into the home, never into the stray's folder
 *      c. started from a read-only folder (like App Translocation / the dmg), nothing
 *         installed: Move to Applications copies it into the home
 *      d. HELM_TEST_RENAME=1: the home Helm.app renames itself to Tinihero.app, starts there, leaves
 *         a hidden link at the old path, and the next update lands in Tinihero.app
 *  11. every scratch Helm.app is unregistered from LaunchServices (lsregister -u)
 *
 *   node scripts/e2e-update.mjs [--no-build] [--keep] [--home-only]
 */
import './lib/forget-dist-on-exit.mjs'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { generateKeyPairSync } from 'node:crypto'
import { _electron } from './lib/hidden-app.mjs'
import { serveFolder } from './update-feed-server.mjs'
import { SIGNING_KEY_PATH, loadSigningKey, publicKeyB64, writeMacFeed } from './lib/update-sign.mjs'
import { forgetApps } from './ls-forget.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const OLD = '0.0.90'
const NEW = '0.0.91'
// Resolved (/var -> /private/var): a running Helm reports resolved paths, and so do the update.log lines checked below.
const scratch = (() => {
  const d = process.env.E2E_OUT || mkdtempSync(join(tmpdir(), 'helm-update-'))
  mkdirSync(d, { recursive: true })
  return realpathSync(d)
})()
const builds = join(scratch, 'builds')
const results = []
const record = (name, pass, detail = '') => {
  results.push({ name, pass })
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  -- ${detail}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const plistVersion = (app) =>
  execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', join(app, 'Contents', 'Info.plist')], { encoding: 'utf8' }).trim()

// ---------------------------------------------------------------- 1. two builds
function build(version) {
  const outDir = join(builds, version)
  const r = spawnSync(
    'npx',
    [
      'electron-builder', '--config', 'config/electron-builder.yml', '--mac', 'zip', '--arm64', '--publish', 'never',
      `-c.extraMetadata.version=${version}`, `-c.directories.output=${outDir}`, '-c.mac.artifactName=Tinihero-${version}-arm64-mac.zip'
    ],
    { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' } }
  )
  if (r.status !== 0) {
    console.error(r.stdout, r.stderr)
    throw new Error(`electron-builder failed for ${version}`)
  }
  return { app: join(outDir, 'mac-arm64', 'Helm.app'), zip: join(outDir, `Tinihero-${version}-arm64-mac.zip`) }
}
if (!args.includes('--no-build')) {
  console.log('building (electron-vite once, then two packaged copies)…')
  execFileSync('npm', ['run', 'build'], { cwd: root, stdio: 'ignore' })
  if (!existsSync(join(root, 'build', 'pi'))) execFileSync('node', ['scripts/stage-pi.mjs'], { cwd: root, stdio: 'ignore' })
}
const oldB = existsSync(join(builds, OLD, 'mac-arm64', 'Helm.app')) && args.includes('--no-build') ? { app: join(builds, OLD, 'mac-arm64', 'Helm.app') } : build(OLD)
const newB = existsSync(join(builds, NEW, `Tinihero-${NEW}-arm64-mac.zip`)) && args.includes('--no-build') ? { zip: join(builds, NEW, `Tinihero-${NEW}-arm64-mac.zip`) } : build(NEW)
record(`built ${OLD} and ${NEW}`, plistVersion(oldB.app) === OLD && existsSync(newB.zip))

// ---------------------------------------------------------------- 2. feeds
// The real key when it is here; inside safe-run's cage (no real files) a throwaway key, and the app is told its public half.
const realKey = existsSync(SIGNING_KEY_PATH)
const key = realKey ? loadSigningKey() : generateKeyPairSync('ed25519').privateKey
const testPubKey = realKey ? null : publicKeyB64(key)
console.log(realKey ? 'signing with the real update key' : 'signing with a throwaway key (HELM_UPDATE_PUBKEY)')
const feeds = {}
function feedDir(name) {
  const d = join(scratch, `feed-${name}`)
  rmSync(d, { recursive: true, force: true })
  mkdirSync(d, { recursive: true })
  copyFileSync(newB.zip, join(d, `Tinihero-${NEW}-arm64-mac.zip`))
  return d
}
// Good: signed with the real key.
feeds.good = feedDir('good')
writeMacFeed(join(feeds.good, `Tinihero-${NEW}-arm64-mac.zip`), NEW, feeds.good, key)
// Tampered: signature of the real zip, then the zip changes (sha512/size updated to match, so only the signature can catch it).
feeds.tampered = feedDir('tampered')
{
  const zip = join(feeds.tampered, `Tinihero-${NEW}-arm64-mac.zip`)
  const sig = JSON.parse(JSON.stringify(writeMacFeed(zip, NEW, feeds.tampered, key))).signature
  appendFileSync(zip, Buffer.from('evil'))
  const f = writeMacFeed(zip, NEW, feeds.tampered, key)
  writeFileSync(join(feeds.tampered, 'latest-mac.json'), JSON.stringify({ ...f, signature: sig }, null, 2))
}
// Wrong key: a valid signature, but not by Helm's key.
feeds.wrongkey = feedDir('wrongkey')
writeMacFeed(join(feeds.wrongkey, `Tinihero-${NEW}-arm64-mac.zip`), NEW, feeds.wrongkey, generateKeyPairSync('ed25519').privateKey)
// Unsigned.
feeds.unsigned = feedDir('unsigned')
{
  const f = writeMacFeed(join(feeds.unsigned, `Tinihero-${NEW}-arm64-mac.zip`), NEW, feeds.unsigned, key)
  delete f.signature
  writeFileSync(join(feeds.unsigned, 'latest-mac.json'), JSON.stringify(f, null, 2))
}

// Bad hash: the feed's sha512 is not the zip's (a broken or swapped file on the server).
feeds.badhash = feedDir('badhash')
{
  const f = writeMacFeed(join(feeds.badhash, `Tinihero-${NEW}-arm64-mac.zip`), NEW, feeds.badhash, key)
  const wrong = Buffer.from(f.sha512, 'base64')
  wrong[0] ^= 0xff
  writeFileSync(join(feeds.badhash, 'latest-mac.json'), JSON.stringify({ ...f, sha512: wrong.toString('base64') }, null, 2))
}

// ---------------------------------------------------------------- 3. run the old app against a feed
const emptyEnv = join(scratch, 'empty.env')
writeFileSync(emptyEnv, '')
const madeApps = []
function baseEnv(userData, feedUrl) {
  const env = { ...process.env }
  for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'HELM_UPDATE_PUBKEY', 'HELM_INSTALL_PATHS']) delete env[k]
  return Object.assign(env, {
    HELM_HIDDEN: '1',
    HELM_SCALE: '2',
    HELM_USER_DATA: userData,
    HELM_ENV_FILE: emptyEnv,
    HELM_CHATS_DIR: join(scratch, 'chats'),
    HELM_HOME: join(scratch, 'helm-home'),
    HELM_SKILLS_DIR: join(scratch, 'skills'),
    HELM_WORKTREES_DIR: join(scratch, 'worktrees'),
    HELM_UPDATE_URL: feedUrl,
    HELM_UPDATE_DELAY_MS: '300',
    HELM_UPDATE_RETRY_MS: '1500',
    HELM_UPDATE_NO_RELAUNCH: '1',
    ...(testPubKey ? { HELM_UPDATE_PUBKEY: testPubKey } : {})
  })
}
function freshApps(name) {
  const apps = join(scratch, `apps-${name}`)
  rmSync(apps, { recursive: true, force: true })
  mkdirSync(apps, { recursive: true })
  execFileSync('/usr/bin/ditto', [oldB.app, join(apps, 'Helm.app')])
  madeApps.push(join(apps, 'Helm.app'))
  return apps
}
async function start(apps, userData, server) {
  const app = await _electron.launch({ executablePath: join(apps, 'Helm.app', 'Contents', 'MacOS', 'Helm'), args: [], env: baseEnv(userData, server.url), timeout: 60_000 })
  const page = await app.firstWindow()
  await page.waitForFunction(() => !!window.helm?.update)
  await page.evaluate(() => {
    window.__upd = []
    window.helm.update.onState((s) => window.__upd.push(s))
    void window.helm.update.get().then((s) => window.__upd.push(s))
  })
  return { app, page }
}
async function launch(name, feed, opts = {}) {
  const apps = freshApps(name)
  const server = await serveFolder(feed, opts)
  const userData = join(scratch, `userData-${name}`)
  return { ...(await start(apps, userData, server)), server, apps, userData }
}
async function waitStates(page, until, ms) {
  const t0 = Date.now()
  for (;;) {
    const states = await page.evaluate(() => window.__upd).catch(() => [])
    if (states.some(until) || Date.now() - t0 > ms) return states
    await sleep(150)
  }
}
const updateLog = (userData) => (existsSync(join(userData, 'update.log')) ? readFileSync(join(userData, 'update.log'), 'utf8') : '')
const zipGets = (server) => server.hits.filter((h) => h.startsWith('GET') && h.includes('.zip'))

const homeOnly = args.includes('--home-only')
for (const name of homeOnly ? [] : ['tampered', 'wrongkey', 'unsigned', 'badhash']) {
  const run = await launch(name, feeds[name])
  const states = await waitStates(run.page, (s) => s.state === 'error' || s.state === 'ready', 90_000)
  const popup = await run.page.locator('[data-update="ready"]').count()
  const err = states.find((s) => s.state === 'error')
  record(`refuses a ${name} update`, !states.some((s) => s.state === 'ready') && !!err && popup === 0, err?.detail ?? JSON.stringify(states))
  if (name === 'badhash') {
    const card = (await run.page.locator('[data-update="error"]').textContent({ timeout: 5000 }).catch(() => '')) ?? ''
    record('bad hash: the card says it in one plain sentence, with Try again + Download from GitHub', /could not be downloaded/.test(card) && card.includes('Try again') && card.includes('Download from GitHub'), card)
    record('bad hash: update.log names the checksum', /checksum/.test(updateLog(run.userData)), updateLog(run.userData).split('\n').slice(-4).join(' | '))
  }
  await run.app.close().catch(() => undefined)
  await run.server.close()
  record(`${name}: the app on disk is still ${OLD}`, plistVersion(join(run.apps, 'Helm.app')) === OLD)
}

// ---------------------------------------------------------------- 5-8. the good update on a slow line
if (!homeOnly) {
  const zipSize = JSON.parse(readFileSync(join(feeds.good, 'latest-mac.json'), 'utf8')).size
  // About 25 s for the whole zip: slow enough to watch, quit half way and resume.
  const server = await serveFolder(feeds.good, { bytesPerSec: Math.ceil(zipSize / 25) })
  const apps = freshApps('good')
  const userData = join(scratch, 'userData-good')

  // 5. progress
  let run = await start(apps, userData, server)
  let states = await waitStates(run.page, (s) => s.state === 'downloading' && s.received / s.total > 0.3, 120_000)
  const dl = states.filter((s) => s.state === 'downloading' && typeof s.received === 'number')
  record('downloads in the background at once, with progress (bytes climb)', dl.length >= 3 && dl.at(-1).received > dl[0].received && dl.at(-1).total === zipSize, `${dl.length} progress states, last ${dl.at(-1)?.received}/${dl.at(-1)?.total}`)
  const card = run.page.locator('[data-update="downloading"]')
  const cardText = (await card.textContent({ timeout: 5000 }).catch(() => '')) ?? ''
  record('the card shows percent + MB, no Restart button yet', /\d+% · \d+ of \d+ MB/.test(cardText) && !cardText.includes('Restart'), cardText)
  const b64 = await run.app.evaluate(async () => (await globalThis.__helmTest.captureWithBrowser()).toString('base64'))
  mkdirSync(join(root, 'test-output', 'screenshots'), { recursive: true })
  writeFileSync(join(root, 'test-output', 'screenshots', 'update-progress-mac.png'), Buffer.from(b64, 'base64'))
  record('no "ready" before the download is complete', !states.some((s) => s.state === 'ready'))

  // 6. quit mid-download, start again: it resumes
  await run.app.close().catch(() => undefined)
  const partBytes = existsSync(join(userData, 'updates', `Tinihero-${NEW}-arm64-mac.zip.part`)) ? readFileSync(join(userData, 'updates', `Tinihero-${NEW}-arm64-mac.zip.part`)).length : 0
  record('quit mid-download keeps the part and says so in update.log', partBytes > 0 && /quit while downloading/.test(updateLog(userData)), `${partBytes} bytes kept`)
  const hitsBefore = server.hits.length
  server.setRate(Math.ceil(zipSize / 6))
  run = await start(apps, userData, server)
  states = await waitStates(run.page, (s) => s.state === 'ready' || s.state === 'error', 120_000)
  const newHits = server.hits.slice(hitsBefore).filter((h) => h.includes('.zip'))
  record('the next start resumes with a Range request (not from zero)', newHits.length === 1 && /bytes=\d+-/.test(newHits[0]) && Number(/bytes=(\d+)-/.exec(newHits[0])?.[1]) > 0, newHits.join(', '))
  record('update.log: "download resumes at …"', /download resumes at/.test(updateLog(userData)))
  record('resumed download verifies and is ready', states.some((s) => s.state === 'ready' && s.version === NEW), JSON.stringify(states.map((s) => s.state)))

  // 7. a crash after the download: no second download
  const pid = await run.app.evaluate(() => process.pid)
  process.kill(pid, 'SIGKILL')
  await sleep(1500)
  const zipGetsBefore = zipGets(server).length
  run = await start(apps, userData, server)
  states = await waitStates(run.page, (s) => s.state === 'ready' || s.state === 'error', 60_000)
  record('after a crash the verified zip is used again (no new download)', states.some((s) => s.state === 'ready') && zipGets(server).length === zipGetsBefore, `zip GETs ${zipGetsBefore} -> ${zipGets(server).length}`)
  record('update.log: "already here … not downloaded again"', /already here and still matches its checksum/.test(updateLog(userData)))

  // 8. Restart to update
  const popup = run.page.locator('[data-update="ready"]')
  await popup.waitFor({ timeout: 10_000 }).catch(() => undefined)
  const text = (await popup.textContent().catch(() => '')) ?? ''
  record(`popup shows "Tinihero ${NEW} is ready" + Restart to update`, text.includes(`Tinihero ${NEW} is ready`) && text.includes('Restart to update'), text)
  const closed = run.app.waitForEvent('close', { timeout: 30_000 }).then(() => true).catch(() => false)
  await popup.getByRole('button', { name: 'Restart to update' }).click()
  record('Restart quits the old app', await closed)
  const applyLog = join(userData, 'updates', 'apply-update.log')
  for (let i = 0; i < 100 && !(existsSync(applyLog) && /^(ok |failed)/m.test(readFileSync(applyLog, 'utf8'))); i++) await sleep(200)
  const apply = existsSync(applyLog) ? readFileSync(applyLog, 'utf8').trim() : '(no log)'
  record('the swap script finished', apply.split('\n').some((l) => l === `ok ${NEW}`), apply.replace(/\n/g, ' | '))
  record(`the scratch Helm.app on disk is now ${NEW}`, plistVersion(join(apps, 'Helm.app')) === NEW)
  record('no leftover old copy next to it', !execFileSync('/bin/ls', [apps], { encoding: 'utf8' }).includes('helm-old'))
  const log1 = updateLog(userData)
  record('update.log has every step up to the quit', ['check: found', 'download start', 'download 10%', 'download done', 'verify ok', 'staged', 'Restart to update pressed', 'installing', 'swap script started'].every((k) => log1.includes(k)), log1.split('\n').slice(-6).join(' | '))
  // The relaunch (hidden runs never reopen by themselves): start the swapped app as the swap script would.
  run = await start(apps, userData, server)
  const version = await run.app.evaluate(({ app }) => app.getVersion())
  for (let i = 0; i < 30 && !/installed: /.test(updateLog(userData).split('installing')[1] ?? ''); i++) await sleep(200)
  const after = updateLog(userData)
  record(`the relaunched Tinihero is ${NEW}`, version === NEW, version)
  record('update.log: installed + relaunched from the exact install path', after.includes(`installed: ${OLD} -> ${NEW}, relaunched from ${join(apps, 'Helm.app')}`), after.split('\n').slice(-4).join(' | '))
  await run.app.close().catch(() => undefined)

  // 9. an old copy somewhere else hands over to the installed newer one
  const elsewhere = join(scratch, 'old-backup', 'Helm.app')
  mkdirSync(dirname(elsewhere), { recursive: true })
  execFileSync('/usr/bin/ditto', [oldB.app, elsewhere])
  madeApps.push(elsewhere)
  const hoData = join(scratch, 'userData-handoff')
  const child = spawn(join(elsewhere, 'Contents', 'MacOS', 'Helm'), [], { env: { ...baseEnv(hoData, server.url), HELM_INSTALL_PATHS: join(apps, 'Helm.app') }, stdio: 'ignore' })
  const code = await Promise.race([new Promise((r) => child.on('exit', (c) => r(c))), sleep(30_000).then(() => 'timeout')])
  if (code === 'timeout') child.kill('SIGKILL')
  record('an old copy elsewhere hands over to the newer installed one and quits', code === 0 && updateLog(hoData).includes(`home is ${join(apps, 'Helm.app')} (${NEW}), the home is the same or newer`), `${code}: ${updateLog(hoData).trim()}`)
  await server.close()
}

// ---------------------------------------------------------------- 10. Helm's one home
{
  const server = await serveFolder(feeds.good)
  /** A stray copy of OLD at `dir`/Helm.app, run hidden with the scratch home named. */
  const strayAt = (dir) => {
    mkdirSync(dir, { recursive: true })
    execFileSync('/usr/bin/ditto', [oldB.app, join(dir, 'Helm.app')])
    madeApps.push(join(dir, 'Helm.app'))
    return join(dir, 'Helm.app')
  }
  const homeEnv = (userData, home, extra = {}) => ({ ...baseEnv(userData, server.url), HELM_INSTALL_PATHS: home, ...extra })
  const runToExit = async (app, env) => {
    const child = spawn(join(app, 'Contents', 'MacOS', 'Helm'), [], { env, stdio: 'ignore' })
    const code = await Promise.race([new Promise((r) => child.on('exit', (c) => r(c))), sleep(60_000).then(() => 'timeout')])
    if (code === 'timeout') child.kill('SIGKILL')
    return code
  }
  const waitApply = async (userData) => {
    const f = join(userData, 'updates', 'apply-update.log')
    for (let i = 0; i < 300 && !(existsSync(f) && /^(ok |failed)/m.test(readFileSync(f, 'utf8'))); i++) await sleep(200)
    return existsSync(f) ? readFileSync(f, 'utf8').trim() : '(no log)'
  }
  const launchHidden = async (app, env) => {
    const run = await _electron.launch({ executablePath: join(app, 'Contents', 'MacOS', 'Helm'), args: [], env, timeout: 60_000 })
    const page = await run.firstWindow()
    await page.waitForFunction(() => !!window.helm?.update)
    await page.evaluate(() => {
      window.__upd = []
      window.helm.update.onState((s) => window.__upd.push(s))
      void window.helm.update.get().then((s) => window.__upd.push(s))
    })
    return { app: run, page }
  }
  /** "Restart to update" on a hidden run; resolves when the old app has quit. */
  const restartToUpdate = async (run) => {
    const states = await waitStates(run.page, (s) => s.state === 'ready' || s.state === 'error', 120_000)
    const closed = run.app.waitForEvent('close', { timeout: 30_000 }).then(() => true).catch(() => false)
    await run.page.locator('[data-update="ready"]').getByRole('button', { name: 'Restart to update' }).click({ timeout: 10_000 }).catch(() => undefined)
    return { ready: states.some((s) => s.state === 'ready'), closed: await closed }
  }

  // a. stray OLD copy, home OLDER (0.0.89): it installs itself into the home, then updates land there.
  {
    const base = join(scratch, 'home-a')
    const home = join(base, 'Applications', 'Helm.app')
    mkdirSync(dirname(home), { recursive: true })
    execFileSync('/usr/bin/ditto', [oldB.app, home])
    madeApps.push(home)
    execFileSync('/usr/bin/plutil', ['-replace', 'CFBundleShortVersionString', '-string', '0.0.89', join(home, 'Contents', 'Info.plist')])
    // The changed Info.plist broke the app's seal: seal it again, like a real older build.
    execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', home])
    const stray = strayAt(join(base, 'Helm-backups.noindex', 'Helm-0.0.90-backup'))
    const userData = join(base, 'Helm')
    const code = await runToExit(stray, homeEnv(userData, home))
    const apply = await waitApply(userData)
    const log = updateLog(userData)
    record('home a: a stray copy newer than the home quits and installs itself into the home', code === 0 && apply.includes(`ok ${OLD}`) && plistVersion(home) === OLD, `${code}; ${apply.replace(/\n/g, ' | ')}`)
    record('home a: update.log names running from, home + version, installing into', log.includes(`running ${OLD} from ${stray}, home is ${home} (0.0.89), installing ${OLD} into ${home}`), log.trim().split('\n').at(-1))
    const kept = existsSync(join(base, 'Tinihero-backups.noindex')) ? execFileSync('/bin/ls', [join(base, 'Tinihero-backups.noindex')], { encoding: 'utf8' }) : ''
    record('home a: the old home is kept as a zip, the stray copy is untouched', /Helm-0\.0\.89-\d{8}-\d{6}\.zip/.test(kept) && plistVersion(stray) === OLD, kept.replace(/\n/g, ' '))
    // The home (now OLD) gets the update: it lands in the home.
    const run = await launchHidden(home, homeEnv(userData, home))
    const r = await restartToUpdate(run)
    const apply2 = await waitApply(userData)
    record(`home a: the update from the home lands in the home (${NEW}), the stray stays ${OLD}`, r.ready && r.closed && apply2.includes(`ok ${NEW}`) && plistVersion(home) === NEW && plistVersion(stray) === OLD, apply2.replace(/\n/g, ' | '))
    record('home a: update.log says "installing into" the home', updateLog(userData).includes(`installing into ${home}`) && updateLog(userData).includes(`swap script started: ${NEW} goes into ${home}`))
  }

  // b. stray OLD copy, no home, "Not now": Restart to update installs into the home, not the stray's folder.
  {
    const base = join(scratch, 'home-b')
    const home = join(base, 'Applications', 'Helm.app')
    const stray = strayAt(join(base, 'Downloads'))
    const userData = join(base, 'Helm')
    const run = await launchHidden(stray, homeEnv(userData, home, { HELM_TEST_MOVE: 'no' }))
    const r = await restartToUpdate(run)
    const apply = await waitApply(userData)
    madeApps.push(home)
    record(`home b: "Not now", then Restart to update: ${NEW} goes into the home, the stray stays ${OLD}`, r.ready && r.closed && apply.includes(`ok ${NEW}`) && existsSync(home) && plistVersion(home) === NEW && plistVersion(stray) === OLD, apply.replace(/\n/g, ' | '))
    record('home b: update.log: Not now + swap into the home', updateLog(userData).includes('Move to Applications: not now') && updateLog(userData).includes(`swap script started: ${NEW} goes into ${home}`))
  }

  // c. a read-only folder (like App Translocation or the dmg), nothing installed: Move to Applications.
  {
    const base = join(scratch, 'home-c')
    const home = join(base, 'Applications', 'Helm.app')
    const ro = join(base, 'AppTranslocation', 'X', 'd')
    const stray = strayAt(ro)
    execFileSync('/bin/chmod', ['-R', 'a-w', ro])
    const userData = join(base, 'Helm')
    const code = await runToExit(stray, homeEnv(userData, home))
    const apply = await waitApply(userData)
    madeApps.push(home)
    execFileSync('/bin/chmod', ['-R', 'u+w', ro])
    record('home c: started from a read-only folder, it moves itself into the home', code === 0 && apply.includes(`ok ${OLD}`) && existsSync(home) && plistVersion(home) === OLD, `${code}; ${apply.replace(/\n/g, ' | ')}`)
    record('home c: update.log: Move to Applications into the home', updateLog(userData).includes(`home is ${home} (not installed), Move to Applications: installing into ${home}`), updateLog(userData).trim())
    // Its next start (from the home) logs the install.
    const run = await launchHidden(home, homeEnv(userData, home))
    for (let i = 0; i < 30 && !/installed: /.test(updateLog(userData)); i++) await sleep(200)
    record('home c: the home starts and logs "installed … relaunched from" the home', updateLog(userData).includes(`installed: none -> ${OLD}, relaunched from ${home}`), updateLog(userData).trim().split('\n').slice(-3).join(' | '))
    await run.app.close().catch(() => undefined)
  }

  // d. the installed Helm.app takes its new file name, then an update lands there.
  {
    const base = join(scratch, 'home-d')
    const old = strayAt(join(base, 'Applications'))
    const now = join(base, 'Applications', 'Tinihero.app')
    const userData = join(base, 'Helm')
    const env = homeEnv(userData, `${now},${old}`, { HELM_TEST_RENAME: '1' })
    const cdhash = (app) => /CDHash=(\w+)/.exec(spawnSync('/usr/bin/codesign', ['-dvvv', app], { encoding: 'utf8' }).stderr)?.[1]
    const before = cdhash(old)
    const code = await runToExit(old, env)
    const renameLog = join(userData, 'updates', 'app-rename.log')
    for (let i = 0; i < 100 && !(existsSync(renameLog) && /^(ok|kept: )/m.test(readFileSync(renameLog, 'utf8'))); i++) await sleep(200)
    madeApps.push(now)
    const result = existsSync(renameLog) ? readFileSync(renameLog, 'utf8').trim() : '(no log)'
    record('home d: Helm.app quits and becomes Tinihero.app, same signature', code === 0 && /^ok$/m.test(result) && !existsSync(old) && existsSync(now) && !!before && cdhash(now) === before, `${code}; ${result.replace(/\n/g, ' | ')}`)
    const run = await launchHidden(now, env)
    for (let i = 0; i < 50 && !existsSync(old); i++) await sleep(200)
    record('home d: it starts under the new name and leaves a link at the old path', existsSync(old) && readlinkSync(old) === 'Tinihero.app', updateLog(userData).trim().split('\n').at(-1))
    const r = await restartToUpdate(run)
    const apply = await waitApply(userData)
    record(`home d: the next update (${NEW}) lands in Tinihero.app`, r.ready && r.closed && apply.includes(`ok ${NEW}`) && plistVersion(now) === NEW && readlinkSync(old) === 'Tinihero.app', apply.replace(/\n/g, ' | '))
  }
  await server.close()
}

// ---------------------------------------------------------------- 11. leave nothing launchable registered
forgetApps([...madeApps, oldB.app, join(builds, NEW, 'mac-arm64', 'Helm.app')])

const failed = results.filter((r) => !r.pass)
console.log(`\n${results.length - failed.length}/${results.length} passed${failed.length ? `; failed: ${failed.map((f) => f.name).join('; ')}` : ''}`)
if (!args.includes('--keep')) rmSync(scratch, { recursive: true, force: true })
else console.log(`scratch kept: ${scratch}`)
process.exit(failed.length ? 1 : 0)
