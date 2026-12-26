import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { launchdPlist, launchdScheduler, type OsEntry } from '../automations/os'
import { nodeRunnerPath } from '../platform'
import { BUNDLE_ID, bundleVersion } from './handoff'
import { chooseHome, realish } from './home'
import { APPLY_SCRIPT } from './mac'
import { RENAME_SCRIPT, finishRename, linkOldName, renameBlocked, renamedNow, renameNeeded, renameResult, repairDockFile } from './rename'

const plist = (version: string, id: string) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${id}</string><key>CFBundleExecutable</key><string>Helm</string><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>`

function fakeApp(app: string, version = '1.0.0', id = BUNDLE_ID): string {
  mkdirSync(join(app, 'Contents', 'MacOS'), { recursive: true })
  writeFileSync(join(app, 'Contents', 'Info.plist'), plist(version, id))
  writeFileSync(join(app, 'Contents', 'MacOS', 'Helm'), '#!/bin/sh\necho "ran $*"\n')
  chmodSync(join(app, 'Contents', 'MacOS', 'Helm'), 0o755)
  return app
}

function scratch() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'helm-rename-')))
  const apps = join(root, 'Applications')
  const workDir = join(root, 'updates')
  mkdirSync(apps)
  mkdirSync(workDir)
  return { root, apps, workDir, from: join(apps, 'Helm.app'), to: join(apps, 'Tinihero.app') }
}
type Scratch = ReturnType<typeof scratch>

/** A stand-in for `open`: writes down each path, and fails for the ones that contain `fails`. */
function fakeOpen(s: Scratch, fails = '\u0001'): { command: string; opened: () => string[] } {
  const command = join(s.root, 'open.sh')
  const list = join(s.root, 'opened')
  writeFileSync(command, `#!/bin/sh\ncase "$2" in *"${fails}"*) exit 1 ;; esac\n[ -d "$2/Contents" ] || exit 1\necho "$2" >> "${list}"\n`)
  chmodSync(command, 0o755)
  return { command, opened: () => (existsSync(list) ? readFileSync(list, 'utf8').trim().split('\n') : []) }
}

/** The script as startRename starts it, on a process that is gone already. No lsregister. */
function runScript(s: Scratch, o: { open?: string; tries?: number; script?: string } = {}) {
  const file = join(s.root, 'rename.sh')
  writeFileSync(file, o.script ?? RENAME_SCRIPT)
  const r = spawnSync('/bin/sh', [file, '999999', s.from, s.to, join(s.workDir, 'app-rename.log'), BUNDLE_ID, '/nope', o.open ?? '', String(o.tries ?? 3)], { encoding: 'utf8', timeout: 30_000 })
  return { code: r.status, result: renameResult(s.workDir) }
}

describe('when the app renames itself', () => {
  const APP = '/Applications/Helm.app'
  it.skipIf(process.platform === 'win32')('only the home, only under the old name, never the other edition', () => {
    expect(renameNeeded(APP, APP)).toEqual({ from: APP, to: '/Applications/Tinihero.app' })
    expect(renameNeeded('/Users/x/Applications/Helm.app', '/Users/x/Applications/Helm.app')?.to).toBe('/Users/x/Applications/Tinihero.app')
    expect(renameNeeded('/Applications/Tinihero.app', '/Applications/Tinihero.app')).toBeNull()
    expect(renameNeeded('/Users/x/Downloads/Helm.app', APP)).toBeNull()
    expect(renameNeeded(null, APP)).toBeNull()
    expect(renameNeeded('/Applications/Example Helm.app', '/Applications/Example Helm.app', { old: 'Example Helm.app', now: 'Example Helm.app' })).toBeNull()
  })
  it.skipIf(process.platform === 'win32')('the name stays when the new one is taken, the folder is read-only or the app is not ours', () => {
    const s = scratch()
    fakeApp(s.from)
    expect(renameBlocked(s, '1.0.0', s.workDir)).toBeNull()
    fakeApp(s.to, '1.0.0', 'com.example.other')
    expect(renameBlocked(s, '1.0.0', s.workDir)).toMatch(/already exists/)
    rmSync(s.to, { recursive: true })
    chmodSync(s.apps, 0o555)
    expect(renameBlocked(s, '1.0.0', s.workDir)).toMatch(/not writable/)
    chmodSync(s.apps, 0o755)
    fakeApp(s.from, '1.0.0', 'com.example.other')
    expect(renameBlocked(s, '1.0.0', s.workDir)).toMatch(/not this app/)
  })
  it('a failed attempt is not repeated by the same version, the next version tries again', () => {
    const s = scratch()
    fakeApp(s.from)
    writeFileSync(join(s.workDir, 'app-rename.json'), JSON.stringify({ from: s.from, to: s.to, version: '1.0.0' }))
    writeFileSync(join(s.workDir, 'app-rename.log'), 'kept: the rename failed\n')
    expect(renameBlocked(s, '1.0.0', s.workDir)).toBe('already tried by 1.0.0 (kept: the rename failed)')
    expect(renameBlocked(s, '1.0.1', s.workDir)).toBeNull()
  })
})

describe.runIf(process.platform === 'darwin')('the rename script on fake bundles', () => {
  it('renames in place, keeps the signature and opens the new path once', () => {
    const s = scratch()
    fakeApp(s.from)
    const open = fakeOpen(s)
    const sign = (app: string) => execFileSync('/bin/sh', ['-c', 'codesign --verify --strict "$1" && codesign -dvvv "$1" 2>&1', 'sh', app], { encoding: 'utf8' })
    copyFileSync('/bin/sleep', join(s.from, 'Contents', 'MacOS', 'Helm'))
    execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', s.from], { stdio: 'ignore' })
    const cdhash = /CDHash=(\w+)/.exec(sign(s.from))?.[1]
    const inode = statSync(s.from).ino
    expect(runScript(s, { open: open.command })).toEqual({ code: 0, result: 'ok' })
    expect(readdirSync(s.apps)).toEqual(['Tinihero.app'])
    expect(statSync(s.to).ino).toBe(inode)
    expect(cdhash).toBeTruthy()
    expect(/CDHash=(\w+)/.exec(sign(s.to))?.[1]).toBe(cdhash)
    expect(open.opened()).toEqual([s.to])
  })
  it('name taken, by an app or a link: nothing changes and the old path opens', () => {
    for (const make of [(s: Scratch) => void fakeApp(s.to, '9.0.0', 'com.example.other'), (s: Scratch) => execFileSync('/bin/ln', ['-s', '/nowhere', s.to])]) {
      const s = scratch()
      fakeApp(s.from)
      make(s)
      const open = fakeOpen(s)
      expect(runScript(s, { open: open.command })).toEqual({ code: 1, result: `kept: ${s.to} already exists` })
      expect(readdirSync(s.apps)).toEqual(['Helm.app', 'Tinihero.app'])
      expect(open.opened()).toEqual([s.from])
    }
  })
  it('the name is taken just before the rename: the app comes back out', () => {
    const s = scratch()
    fakeApp(s.from)
    const open = fakeOpen(s)
    const raced = RENAME_SCRIPT.replace('/bin/mv "$OLD" "$NEW"', 'mkdir "$NEW"; /bin/mv "$OLD" "$NEW"')
    expect(runScript(s, { open: open.command, script: raced }).result).toBe(`kept: ${s.to} already exists`)
    expect(bundleVersion(s.from)).toBe('1.0.0')
    expect(open.opened()).toEqual([s.from])
  })
  it('a read-only folder: nothing changes and the old path opens', () => {
    const s = scratch()
    fakeApp(s.from)
    const open = fakeOpen(s)
    chmodSync(s.apps, 0o555)
    const r = runScript(s, { open: open.command })
    chmodSync(s.apps, 0o755)
    expect(r).toEqual({ code: 1, result: 'kept: the rename failed' })
    expect(readdirSync(s.apps)).toEqual(['Helm.app'])
    expect(open.opened()).toEqual([s.from])
  })
  it('the new path does not open: the old name comes back and opens', () => {
    const s = scratch()
    fakeApp(s.from)
    const open = fakeOpen(s, 'Tinihero.app')
    expect(runScript(s, { open: open.command })).toEqual({ code: 1, result: `kept: ${s.to} did not open` })
    expect(readdirSync(s.apps)).toEqual(['Helm.app'])
    expect(open.opened()).toEqual([s.from])
  })
  it('another app at the old path is left alone', () => {
    const s = scratch()
    fakeApp(s.from, '1.0.0', 'com.example.other')
    expect(runScript(s).result).toBe(`kept: ${s.from} is another app`)
    expect(readdirSync(s.apps)).toEqual(['Helm.app'])
  })
  it('a process still running from the bundle keeps the old name', async () => {
    const s = scratch()
    fakeApp(s.from)
    const exe = join(s.from, 'Contents', 'MacOS', 'worker')
    copyFileSync('/bin/sleep', exe)
    execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', exe], { stdio: 'ignore' })
    const child = spawn(exe, ['20'], { stdio: 'ignore' })
    try {
      await new Promise((r) => setTimeout(r, 300))
      expect(child.exitCode ?? child.signalCode).toBeNull()
      expect(runScript(s).result).toBe(`kept: something still runs from ${s.from}`)
    } finally {
      child.kill('SIGKILL')
    }
    expect(readdirSync(s.apps)).toEqual(['Helm.app'])
  })
})

describe.runIf(process.platform === 'darwin')('after the rename', () => {
  const renamed = () => {
    const s = scratch()
    fakeApp(s.from)
    writeFileSync(join(s.workDir, 'app-rename.json'), JSON.stringify({ from: s.from, to: s.to, version: '1.0.0' }))
    expect(runScript(s).result).toBe('ok')
    return s
  }
  it('the first start under the new name finishes it once and leaves a hidden link', async () => {
    const s = renamed()
    const log: string[] = []
    expect(renamedNow(s.from, s.workDir)).toBeNull()
    const r = renamedNow(s.to, s.workDir)
    expect(r).toEqual({ from: s.from, to: s.to })
    await finishRename(r!, { workDir: s.workDir, dock: false, log: (l) => log.push(l) })
    expect(readlinkSync(s.from)).toBe('Tinihero.app')
    expect(execFileSync('/bin/ls', ['-lO', s.apps], { encoding: 'utf8' })).toMatch(/hidden.*Helm\.app ->/)
    expect(log).toEqual([`rename: hidden link left at ${s.from}`])
    expect(renamedNow(s.to, s.workDir)).toBeNull()
  })
  it('the link never replaces an app at the old path', async () => {
    const s = renamed()
    fakeApp(s.from, '0.9.0')
    expect(await linkOldName(s)).toBe(false)
    expect(lstatSync(s.from).isSymbolicLink()).toBe(false)
  })
  it('the next update lands in the new path, with and without the link', async () => {
    for (const link of [false, true]) {
      const s = renamed()
      if (link) await linkOldName(s)
      const home = chooseHome(s.to, [s.to, s.from].map(realish), bundleVersion, () => true)
      expect(home).toBe(s.to)
      expect(renameNeeded(s.to, home)).toBeNull()
      const staged = fakeApp(join(s.root, 'staged', 'Helm.app'), '1.1.0')
      const script = join(s.root, 'apply.sh')
      const log = join(s.root, 'apply.log')
      writeFileSync(script, APPLY_SCRIPT)
      spawnSync('/bin/sh', [script, '999999', home, staged, log, '0', '/nope', 'move', '', BUNDLE_ID], { timeout: 30_000 })
      expect(readFileSync(log, 'utf8')).toMatch(/^ok 1\.1\.0$/m)
      expect(bundleVersion(s.to)).toBe('1.1.0')
      expect(readdirSync(s.apps)).toEqual(link ? ['Helm.app', 'Tinihero.app'] : ['Tinihero.app'])
      if (link) expect(bundleVersion(s.from)).toBe('1.1.0')
    }
  })
  it('an update never replaces another app that took the path', () => {
    const s = scratch()
    fakeApp(s.to, '3.0.0', 'com.example.other')
    const staged = fakeApp(join(s.root, 'staged', 'Helm.app'), '1.1.0')
    const script = join(s.root, 'apply.sh')
    const log = join(s.root, 'apply.log')
    writeFileSync(script, APPLY_SCRIPT)
    spawnSync('/bin/sh', [script, '999999', s.to, staged, log, '0', '/nope', 'move', '', BUNDLE_ID], { timeout: 30_000 })
    expect(readFileSync(log, 'utf8')).toContain(`failed: ${s.to} is another app`)
    expect(bundleVersion(s.to)).toBe('3.0.0')
  })
  it('scheduled tasks get the new path at the next start, and one still on the old path runs through the link', async () => {
    const s = renamed()
    const dir = join(s.root, 'LaunchAgents')
    const entry: OsEntry = { id: 'a1', name: 'Morning', spec: { minutes: [0], hours: [9], dom: null, months: null, dow: null } }
    const exe = (app: string) => join(app, 'Contents', 'MacOS', 'Helm')
    await launchdScheduler({ dir, exe: exe(s.from) }).sync([entry])
    const file = join(dir, readdirSync(dir)[0]!)
    expect(readFileSync(file, 'utf8')).toContain(exe(s.from))
    // The old agent as launchd would start it, through the link.
    await linkOldName(s)
    const args = (JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' })) as { ProgramArguments: string[] }).ProgramArguments
    expect(spawnSync(args[0]!, args.slice(1), { encoding: 'utf8' }).stdout).toBe('ran --run-automation a1\n')
    expect(existsSync(file)).toBe(true)
    await launchdScheduler({ dir, exe: exe(s.to) }).sync([entry])
    expect(readFileSync(file, 'utf8')).toBe(launchdPlist(entry, exe(s.to), file))
    expect(readFileSync(file, 'utf8')).not.toContain(s.from)
  })
  it('the tools run on the helper inside the renamed bundle', () => {
    const s = renamed()
    const helper = join(s.to, 'Contents', 'Frameworks', 'Tinihero Helper.app', 'Contents', 'MacOS', 'Tinihero Helper')
    mkdirSync(join(helper, '..'), { recursive: true })
    writeFileSync(helper, '#!/bin/sh\n')
    chmodSync(helper, 0o755)
    expect(nodeRunnerPath(join(s.to, 'Contents', 'MacOS', 'Helm'), 'darwin')).toBe(helper)
  })
})

describe.runIf(process.platform === 'darwin')('pinned Dock tiles', () => {
  /** base64 bookmark of a path, as the Dock keeps one per tile. */
  const bookmark = (path: string) =>
    execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', "ObjC.import('Foundation'); function run(a) { return ObjC.unwrap($.NSURL.fileURLWithPath(a[0]).bookmarkDataWithOptionsIncludingResourceValuesForKeysRelativeToURLError(0, $(), $(), null).base64EncodedStringWithOptions(0)) }", path], { encoding: 'utf8' }).trim()
  const tile = (path: string, label: string, book: string) =>
    `<dict><key>GUID</key><integer>7</integer><key>tile-data</key><dict><key>book</key><data>${book}</data><key>bundle-identifier</key><string>${BUNDLE_ID}</string><key>file-data</key><dict><key>_CFURLString</key><string>file://${path}/</string><key>_CFURLStringType</key><integer>15</integer></dict><key>file-label</key><string>${label}</string></dict><key>tile-type</key><string>file-tile</string></dict>`
  const dockFile = (s: Scratch, tiles: string[]) => {
    const file = join(s.root, 'dock.plist')
    writeFileSync(file, `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>autohide</key><true/><key>persistent-apps</key><array>${tiles.join('')}</array></dict></plist>`)
    return file
  }
  const xml = (file: string) => execFileSync('/usr/bin/plutil', ['-convert', 'xml1', '-o', '-', file], { encoding: 'utf8' })

  it('a tile saved for this copy follows the rename by itself: the file is not changed', async () => {
    const s = scratch()
    fakeApp(s.from)
    const file = dockFile(s, [tile(s.from, 'Helm', bookmark(s.from))])
    const before = readFileSync(file, 'utf8')
    renameSync(s.from, s.to)
    expect(await repairDockFile(file, s)).toBe(0)
    expect(readFileSync(file, 'utf8')).toBe(before)
  })
  it('a tile saved before an update has lost the app: it gets the new path and name, the others stay', async () => {
    const s = scratch()
    fakeApp(s.from, '0.9.0')
    const other = fakeApp(join(s.apps, 'Other.app'), '1.0.0', 'com.example.other')
    const file = dockFile(s, [tile(other, 'Other', bookmark(other)), tile(s.from, 'Helm', bookmark(s.from))])
    // An update: a new bundle at the same path. Then the rename.
    renameSync(s.from, join(s.root, 'old'))
    fakeApp(s.from, '1.0.0')
    rmSync(join(s.root, 'old'), { recursive: true })
    renameSync(s.from, s.to)
    expect(await repairDockFile(file, s)).toBe(1)
    const after = xml(file)
    expect(after).toContain(`<string>file://${s.to}/</string>`)
    expect(after).toContain('<string>Tinihero</string>')
    expect(after).not.toContain(s.from)
    expect(after).toContain(`<string>file://${other}/</string>`)
    expect(after.match(/<key>book<\/key>/g)).toHaveLength(1)
    expect(after).toContain('<key>autohide</key>')
    expect(await repairDockFile(file, s)).toBe(0)
  })
  it('a Dock without the app, or a file that is no plist: nothing', async () => {
    const s = scratch()
    expect(await repairDockFile(dockFile(s, []), s)).toBe(0)
    writeFileSync(join(s.root, 'dock.plist'), 'not a plist')
    expect(await repairDockFile(join(s.root, 'dock.plist'), s)).toBe(0)
    expect(await repairDockFile(join(s.root, 'missing.plist'), s)).toBe(0)
  })
})
