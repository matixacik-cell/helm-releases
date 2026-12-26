import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { APP_FILES, BUNDLE_ID, bundleVersion, helmPathsInDump, homeCandidates, installPaths, straysToForget } from './handoff'
import { parseWinFeed } from './win'

describe('reading versions and install paths', () => {
  it('reads the version from Info.plist, and tests can name the install paths', () => {
    const app = join(mkdtempSync(join(tmpdir(), 'helm-handoff-')), 'Helm.app')
    mkdirSync(join(app, 'Contents'), { recursive: true })
    writeFileSync(join(app, 'Contents', 'Info.plist'), '<dict>\n<key>CFBundleShortVersionString</key>\n\t<string>0.1.11-test.2</string>\n</dict>')
    expect(bundleVersion(app)).toBe('0.1.11-test.2')
    expect(bundleVersion('/nope/Helm.app')).toBeNull()
    expect(installPaths({ HELM_INSTALL_PATHS: '/a/Helm.app, /b/Helm.app' })).toEqual(['/a/Helm.app', '/b/Helm.app'])
    // Both file names, in each Applications folder: Tinihero.app, and Helm.app until it has been renamed.
    expect(APP_FILES).toEqual(['Tinihero.app', 'Helm.app'])
    expect(installPaths({})).toHaveLength(4)
  })
  it('another app under one of our names is never a home', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'helm-handoff-')))
    const app = (name: string, id: string) => {
      mkdirSync(join(root, name, 'Contents'), { recursive: true })
      writeFileSync(join(root, name, 'Contents', 'Info.plist'), `<dict><key>CFBundleIdentifier</key><string>${id}</string></dict>`)
      return join(root, name)
    }
    const other = app('Tinihero.app', 'com.example.other')
    const ours = app('Helm.app', BUNDLE_ID)
    const free = join(root, 'Free.app')
    expect(homeCandidates({ HELM_INSTALL_PATHS: [other, ours, free].join(',') })).toEqual([ours, free])
  })
})

describe('macOS forgets stray Tinihero copies', () => {
  const dump = [
    'path:                       /Applications/Helm.app (0xe650)',
    'identifier:                 com.matixacik.helm',
    '--------------------------------------------------------------------------------',
    'path:                       /Applications/Helm.app/Contents/Frameworks/Helm Helper.app (0xe680)',
    'identifier:                 com.matixacik.helm.helper',
    '--------------------------------------------------------------------------------',
    'path:                       /Users/x/Library/Application Support/Helm-backups.noindex/Helm-0.1.4-before-0.1.7.app (0xe69c)',
    'identifier:                 com.matixacik.helm',
    '--------------------------------------------------------------------------------',
    'path:                       /private/tmp/w/dist/mac-arm64/Helm.app (0xba2c)',
    'identifier:                 com.matixacik.helm',
    '--------------------------------------------------------------------------------',
    'path:                       /Applications/Other.app (0x1)',
    'identifier:                 com.other.app'
  ].join('\n')
  it('finds every registered copy with Tinihero’s id (not its helpers, not other apps)', () => {
    expect(helmPathsInDump(dump)).toEqual([
      '/Applications/Helm.app',
      '/Users/x/Library/Application Support/Helm-backups.noindex/Helm-0.1.4-before-0.1.7.app',
      '/private/tmp/w/dist/mac-arm64/Helm.app'
    ])
  })
  it('forgets all but the running copy and the install paths', () => {
    expect(straysToForget(helmPathsInDump(dump), '/Applications/Helm.app', ['/Applications/Helm.app'])).toEqual([
      '/Users/x/Library/Application Support/Helm-backups.noindex/Helm-0.1.4-before-0.1.7.app',
      '/private/tmp/w/dist/mac-arm64/Helm.app'
    ])
  })
})

describe('Windows feed (electron-builder latest.yml)', () => {
  const sha = 'A'.repeat(86) + '=='
  it('reads version, installer, sha512 and size', () => {
    const yml = `version: 0.1.12\nfiles:\n  - url: Helm-Setup-0.1.12.exe\n    sha512: ${sha}\n    size: 123456\npath: Helm-Setup-0.1.12.exe\nsha512: ${sha}\nreleaseDate: '2026-11-11T20:00:00.000Z'\n`
    expect(parseWinFeed(yml)).toEqual({ version: '0.1.12', file: 'Helm-Setup-0.1.12.exe', sha512: sha, size: 123456 })
  })
  it('refuses a feed with a path in the file name or no size', () => {
    expect(() => parseWinFeed(`version: 0.1.12\nfiles:\n  - url: ../evil.exe\n    sha512: ${sha}\n    size: 1\n`)).toThrow(/installer/)
    expect(() => parseWinFeed(`version: 0.1.12\nfiles:\n  - url: Helm-Setup-0.1.12.exe\n    sha512: ${sha}\n`)).toThrow(/size/)
  })
})
