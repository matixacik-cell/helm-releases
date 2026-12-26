import { execFileSync } from 'node:child_process'
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const { MAC_HELPERS, sealApp, sealProblem, signedParts } = createRequire(import.meta.url)('../../scripts/lib/mac-seal.cjs') as {
  MAC_HELPERS: { app: string; pinned: string }[]
  sealApp(app: string): string[]
  sealProblem(app: string): string | null
  signedParts(app: string): string[]
}

const cdhash = (path: string) => /CDHash=([0-9a-f]+)/.exec(execFileSync('/bin/sh', ['-c', 'codesign -dvvv "$1" 2>&1', 'sh', path], { encoding: 'utf8' }))?.[1]

function bundle(path: string, id: string, program: string) {
  mkdirSync(join(path, 'Contents', 'MacOS'), { recursive: true })
  mkdirSync(join(path, 'Contents', 'Resources'), { recursive: true })
  copyFileSync('/usr/bin/true', join(path, 'Contents', 'MacOS', program))
  writeFileSync(
    join(path, 'Contents', 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${id}</string><key>CFBundleExecutable</key><string>${program}</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>`
  )
}

describe.runIf(process.platform === 'darwin')('the seal over the packed Mac app', () => {
  let dir: string
  let app: string
  const inApp = (...p: string[]) => join(app, 'Contents', ...p)

  // Like Electron's: programs with a signature of their own, bundles with no seal over their files.
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'helm-seal-'))
    app = join(dir, 'Fake.app')
    bundle(app, 'test.fake', 'Fake')
    writeFileSync(inApp('Resources', 'app.txt'), 'the app')
    bundle(inApp('Frameworks', 'Fake Helper.app'), 'test.fake.helper', 'Fake Helper')
    const versions = inApp('Frameworks', 'Kit.framework', 'Versions')
    mkdirSync(join(versions, 'A', 'Resources'), { recursive: true })
    copyFileSync('/usr/bin/true', join(versions, 'A', 'Kit'))
    writeFileSync(
      join(versions, 'A', 'Resources', 'Info.plist'),
      '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>test.kit</string><key>CFBundleExecutable</key><string>Kit</string></dict></plist>'
    )
    symlinkSync('A', join(versions, 'Current'))
    symlinkSync('Versions/Current/Kit', join(dirname(versions), 'Kit'))
    symlinkSync('Versions/Current/Resources', join(dirname(versions), 'Resources'))
    copyFileSync('/usr/bin/true', inApp('Resources', 'tool'))
    execFileSync('codesign', ['--remove-signature', inApp('Resources', 'tool')])
    for (const h of MAC_HELPERS) {
      bundle(inApp('Resources', h.app), `test.${h.app.replaceAll(' ', '')}`, 'helper')
      execFileSync('codesign', ['--force', '--sign', '-', inApp('Resources', h.app)], { stdio: 'ignore' })
    }
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('refuses an app that nobody sealed, and says why', () => {
    expect(sealProblem(app)).toMatch(/Fake\.app is not validly sealed.*damaged/)
    expect(sealProblem(join(dir, 'None.app'))).toMatch(/there is no app/)
  })

  it('seals from the inside out and leaves the two helper apps alone', () => {
    const before = MAC_HELPERS.map((h) => cdhash(inApp('Resources', h.app)))
    const parts = signedParts(app)
    expect(parts.at(-1)).toBe(app)
    expect(parts.filter((p) => MAC_HELPERS.some((h) => p.includes(h.app)))).toEqual([])

    const signed = sealApp(app).map((p) => p.slice(app.length + 1))
    expect(signed).toEqual(['Contents/Frameworks/Fake Helper.app', 'Contents/Frameworks/Kit.framework', 'Contents/Resources/tool', ''])
    expect(sealProblem(app)).toBeNull()
    expect(MAC_HELPERS.map((h) => cdhash(inApp('Resources', h.app)))).toEqual(before)
  })

  it('notices a file changed, added or removed after sealing', () => {
    sealApp(app)
    appendFileSync(inApp('Resources', 'app.txt'), '!')
    expect(sealProblem(app)).toMatch(/sealed resource/)
    sealApp(app)
    writeFileSync(inApp('Resources', 'late.yml'), 'x')
    expect(sealProblem(app)).toMatch(/sealed resource/)
    sealApp(app)
    rmSync(inApp('Resources', 'late.yml'))
    expect(sealProblem(app)).toMatch(/sealed resource/)
  })

  it('stops the build when a helper app is damaged, and never signs it again', () => {
    const helper = inApp('Resources', MAC_HELPERS[0]!.app)
    const before = cdhash(helper)
    appendFileSync(join(helper, 'Contents', 'Info.plist'), ' ')
    expect(() => sealApp(app)).toThrow(/Tinihero Computer\.app is not validly sealed/)
    expect(cdhash(helper)).toBe(before)
  })
})

describe('where the seal is made', () => {
  it('is the last thing after-pack.cjs does to the Mac app', () => {
    const text = readFileSync(join(__dirname, '..', '..', 'scripts', 'after-pack.cjs'), 'utf8')
    const seal = text.indexOf('sealApp(app)')
    expect(seal).toBeGreaterThan(0)
    expect(text.slice(seal)).not.toMatch(/\b(chmodSync|cpSync|rmSync|writeFileSync)\(/)
  })
})
