import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const { describeExe, renameMacProgram } = require('../../scripts/lib/app-names.cjs') as {
  describeExe(file: string, description: string, version: string): void
  renameMacProgram(app: string, from: string, to: string): void
}
const { sealApp, sealProblem } = require('../../scripts/lib/mac-seal.cjs') as { sealApp(app: string): string[]; sealProblem(app: string): string | null }
const root = join(__dirname, '..', '..')

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'helm-names-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it.runIf(process.platform === 'darwin')('the Mac program gets the new name; the old path still starts it and the seal holds', () => {
  const app = join(dir, 'Helm.app')
  mkdirSync(join(app, 'Contents', 'MacOS'), { recursive: true })
  copyFileSync('/bin/echo', join(app, 'Contents', 'MacOS', 'Helm'))
  writeFileSync(join(app, 'Contents', 'Info.plist'), '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>test.names</string><key>CFBundleExecutable</key><string>Helm</string></dict></plist>')
  renameMacProgram(app, 'Helm', 'Tinihero')
  sealApp(app)
  expect(sealProblem(app)).toBeNull()
  expect(readlinkSync(join(app, 'Contents', 'MacOS', 'Helm'))).toBe('Tinihero')
  expect(execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleExecutable', 'raw', '-o', '-', join(app, 'Contents', 'Info.plist')], { encoding: 'utf8' }).trim()).toBe('Tinihero')
  expect(spawnSync(join(app, 'Contents', 'MacOS', 'Helm'), ['hi'], { encoding: 'utf8' }).stdout).toBe('hi\n')
})

it('Task Manager gets a description for the committed Windows programs, and their code stays the same', () => {
  const { NtExecutable, NtExecutableResource, Resource } = require('resedit') as typeof import('resedit')
  for (const name of ['helm-dictation.exe', 'helm-dictation-avx2.exe', 'helm-smart.exe']) {
    const file = join(dir, name)
    copyFileSync(join(root, 'build', 'dictation-win', name), file)
    const code = (f: string) => {
      const exe = NtExecutable.from(readFileSync(f))
      const parts = exe.getAllSections().filter((s) => s.info.name !== '.rsrc')
      return { entry: exe.newHeader.optionalHeader.addressOfEntryPoint, parts: parts.map((s) => [s.info.name, s.info.virtualAddress, s.data ? createHash('sha256').update(new Uint8Array(s.data)).digest('hex') : null]) }
    }
    const before = code(file)
    describeExe(file, 'Tinihero Dictation', '1.2.3')
    expect(code(file)).toEqual(before)
    const info = Resource.VersionInfo.fromEntries(NtExecutableResource.from(NtExecutable.from(readFileSync(file))).entries)[0]!
    expect(info.getStringValues(info.getAllLanguagesForStringValues()[0]!)).toMatchObject({ FileDescription: 'Tinihero Dictation', ProductName: 'Tinihero' })
  }
})

describe('what the packager is told', () => {
  const read = (f: string) => readFileSync(join(root, f), 'utf8')
  it('names the program and the helpers before the seal, for the standard edition only', () => {
    const pack = read('scripts/after-pack.cjs')
    const named = pack.indexOf('renameMacProgram(')
    expect(named).toBeGreaterThan(0)
    expect(named).toBeLessThan(pack.indexOf('sealApp(app)'))
    expect(read('config/electron-builder.yml')).not.toMatch(/Helm (Computer|Dictation)/)
  })
  it('a new Windows install gets its own folder and the uninstaller clears both task folders', () => {
    const nsh = read('build/installer.nsh')
    expect(nsh).toContain('!define APP_FILENAME "Tinihero"')
    expect(nsh).toContain(`!define TASK_FOLDERS "'Tinihero','Helm'"`)
  })
})
