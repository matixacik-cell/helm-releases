import { execFileSync, spawnSync } from 'node:child_process'
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { installPaths } from './handoff'
import { chooseHome, homeDecision, homeLine, parseRegInstallLocation, realish, WIN_APP_GUID } from './home'
import { APPLY_SCRIPT } from './mac'

const APPS = '/Applications/Helm.app'
const USER_APPS = '/Users/x/Applications/Helm.app'
const BACKUP = '/Users/x/Library/Application Support/Helm-backups.noindex/Helm-0.1.4-before-0.1.7.app'
const candidates = [APPS, USER_APPS]
const yes = () => true

describe('Tinihero has one home', () => {
  it('the newest installed copy is home; /Applications on a tie unless ~/Applications runs', () => {
    expect(chooseHome(BACKUP, candidates, (p) => ({ [APPS]: '0.1.11', [USER_APPS]: '0.1.12' })[p] ?? null, yes)).toBe(USER_APPS)
    expect(chooseHome(BACKUP, candidates, (p) => ({ [APPS]: '0.1.12', [USER_APPS]: '0.1.12' })[p] ?? null, yes)).toBe(APPS)
    expect(chooseHome(USER_APPS, candidates, (p) => ({ [APPS]: '0.1.12', [USER_APPS]: '0.1.12' })[p] ?? null, yes)).toBe(USER_APPS)
    // An old ~/Applications copy running while /Applications is newer: /Applications is home.
    expect(chooseHome(USER_APPS, candidates, (p) => ({ [APPS]: '0.1.12', [USER_APPS]: '0.1.4' })[p] ?? null, yes)).toBe(APPS)
  })
  it('nothing installed: /Applications, or ~/Applications when /Applications is not writable', () => {
    expect(chooseHome('/Volumes/Helm/Helm.app', candidates, () => null, yes)).toBe(APPS)
    expect(chooseHome('/Volumes/Helm/Helm.app', candidates, () => null, (d) => d !== '/Applications')).toBe(USER_APPS)
  })
})

describe('paths are compared resolved', () => {
  it('a home named through a symlink is the same home as the running copy’s resolved path', () => {
    const real = mkdtempSync(join(tmpdir(), 'helm-real-'))
    const link = `${real}-link`
    symlinkSync(real, link)
    mkdirSync(join(real, 'Applications', 'Helm.app'), { recursive: true })
    expect(realish(join(link, 'Applications', 'Helm.app'))).toBe(realpathSync(join(real, 'Applications', 'Helm.app')))
    // Not installed yet: the existing part is resolved, the rest kept.
    expect(realish(join(link, 'Nope', 'Helm.app'))).toBe(join(realpathSync(real), 'Nope', 'Helm.app'))
    expect(installPaths({ HELM_INSTALL_PATHS: join(link, 'Applications', 'Helm.app') })).toEqual([realpathSync(join(real, 'Applications', 'Helm.app'))])
  })
})

describe('what a starting copy does (the decision table)', () => {
  it('running from the home, or not from an .app: nothing', () => {
    expect(homeDecision(APPS, '0.1.12', APPS, '0.1.12')).toEqual({ kind: 'home' })
    expect(homeDecision(null, '0.1.12', APPS, '0.1.12')).toEqual({ kind: 'home' })
  })
  it('a stray copy (backup, Downloads, dmg, translocated) with the home the same or newer: open the home', () => {
    expect(homeDecision(BACKUP, '0.1.4', APPS, '0.1.11-test.6')).toEqual({ kind: 'open', home: APPS, homeVersion: '0.1.11-test.6' })
    expect(homeDecision('/Volumes/Helm/Helm.app', '0.1.12', APPS, '0.1.12')).toEqual({ kind: 'open', home: APPS, homeVersion: '0.1.12' })
  })
  it('a stray copy newer than the home: it installs itself into the home', () => {
    expect(homeDecision(BACKUP, '0.1.11-test.6', APPS, '0.1.11-test.2')).toEqual({ kind: 'replace', home: APPS, homeVersion: '0.1.11-test.2' })
    const tr = '/private/var/folders/ab/T/AppTranslocation/1234/d/Helm.app'
    expect(homeDecision(tr, '0.1.13', APPS, '0.1.12').kind).toBe('replace')
  })
  it('nothing installed yet: offer Move to Applications', () => {
    expect(homeDecision('/Users/x/Downloads/Helm.app', '0.1.12', APPS, null)).toEqual({ kind: 'offer-move', home: APPS })
  })
  it('one update.log line names where it runs, the home and its version', () => {
    expect(homeLine(BACKUP, '0.1.4', APPS, '0.1.12', 'opening the home instead')).toBe(`running 0.1.4 from ${BACKUP}, home is ${APPS} (0.1.12), opening the home instead`)
  })
})

describe('Windows home', () => {
  it('reads InstallLocation from reg query output', () => {
    const out = `\r\nHKEY_CURRENT_USER\\Software\\${WIN_APP_GUID}\r\n    InstallLocation    REG_SZ    C:\\Users\\x\\AppData\\Local\\Programs\\Helm\r\n\r\n`
    expect(parseRegInstallLocation(out)).toBe('C:\\Users\\x\\AppData\\Local\\Programs\\Helm')
    expect(parseRegInstallLocation('ERROR: The system was unable to find the specified registry key')).toBeNull()
  })
  it('the GUID is electron-builder’s own for appId com.matixacik.helm', async () => {
    const { UUID } = await import('builder-util-runtime')
    expect(UUID.v5('com.matixacik.helm', UUID.parse('50e065bc-3134-11e6-9bab-38c9862bdaf3'))).toBe(WIN_APP_GUID)
  })
})

describe.runIf(process.platform === 'darwin')('the install script on scratch folders', () => {
  const fakeApp = (dir: string, version: string) => {
    mkdirSync(join(dir, 'Contents'), { recursive: true })
    writeFileSync(join(dir, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>`)
  }
  const ver = (app: string) => execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', join(app, 'Contents', 'Info.plist')], { encoding: 'utf8' }).trim()

  it('copy: a stray newer copy goes into the home, the old home is kept as a zip, the stray stays', () => {
    const root = mkdtempSync(join(tmpdir(), 'helm-home-'))
    fakeApp(join(root, 'Applications', 'Helm.app'), '0.1.2')
    fakeApp(join(root, 'backups', 'Tinihero-old.app'), '0.1.6')
    const script = join(root, 'apply.sh')
    writeFileSync(script, APPLY_SCRIPT)
    const log = join(root, 'apply.log')
    spawnSync('/bin/sh', [script, '999999', join(root, 'Applications', 'Helm.app'), join(root, 'backups', 'Tinihero-old.app'), log, '0', '/nope', 'copy', join(root, 'kept')], { timeout: 30_000 })
    expect(readFileSync(log, 'utf8')).toMatch(/^ok 0\.1\.6$/m)
    expect(ver(join(root, 'Applications', 'Helm.app'))).toBe('0.1.6')
    expect(ver(join(root, 'backups', 'Tinihero-old.app'))).toBe('0.1.6')
    expect(readdirSync(join(root, 'kept')).some((f) => /^Tinihero-0\.1\.2-\d{8}-\d{6}\.zip$/.test(f))).toBe(true)
    expect(readdirSync(join(root, 'Applications'))).toEqual(['Helm.app'])
  })
  it('copy from a read-only folder (like the dmg or App Translocation): the home ends up whole and writable', () => {
    const root = mkdtempSync(join(tmpdir(), 'helm-home-'))
    fakeApp(join(root, 'ro', 'Helm.app'), '0.3.0')
    execFileSync('/bin/chmod', ['-R', 'a-w', join(root, 'ro')])
    const script = join(root, 'apply.sh')
    writeFileSync(script, APPLY_SCRIPT)
    const log = join(root, 'apply.log')
    spawnSync('/bin/sh', [script, '999999', join(root, 'Apps', 'Helm.app'), join(root, 'ro', 'Helm.app'), log, '0', '/nope', 'copy', ''], { timeout: 30_000 })
    execFileSync('/bin/chmod', ['-R', 'u+w', join(root, 'ro')])
    expect(readFileSync(log, 'utf8')).toMatch(/^ok 0\.3\.0$/m)
    expect(ver(join(root, 'Apps', 'Helm.app'))).toBe('0.3.0')
    expect(() => accessSync(join(root, 'Apps', 'Helm.app', 'Contents'), constants.W_OK)).not.toThrow()
  })
  it('move into a home that does not exist yet (first install)', () => {
    const root = mkdtempSync(join(tmpdir(), 'helm-home-'))
    fakeApp(join(root, 'staged', 'Helm.app'), '0.2.0')
    const script = join(root, 'apply.sh')
    writeFileSync(script, APPLY_SCRIPT)
    const log = join(root, 'apply.log')
    spawnSync('/bin/sh', [script, '999999', join(root, 'Apps', 'Helm.app'), join(root, 'staged', 'Helm.app'), log, '0', '/nope', 'move', ''], { timeout: 30_000 })
    expect(readFileSync(log, 'utf8')).toMatch(/^ok 0\.2\.0$/m)
    expect(existsSync(join(root, 'staged', 'Helm.app'))).toBe(false)
    expect(ver(join(root, 'Apps', 'Helm.app'))).toBe('0.2.0')
  })
})
