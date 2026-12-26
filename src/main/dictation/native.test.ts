import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
// @ts-expect-error untyped build script
import { HELPERS, sourceHash } from '../../../scripts/dictation/build.mjs'

describe.runIf(process.platform === 'darwin')('the committed dictation helper', () => {
  it('was built from the sources in the repo (a change means macOS asks for the mic again)', () => {
    expect(readFileSync(join(process.cwd(), 'build/dictation/source.sha256'), 'utf8').trim()).toBe(sourceHash())
  })
  it('shows people the new name', () => {
    const plist = readFileSync(join(process.cwd(), 'build/dictation', HELPERS.helm.app, 'Contents/Info.plist'), 'utf8')
    expect(plist).toContain('<string>Tinihero Dictation</string>')
    expect(plist).not.toMatch(/\bHelm\b/)
  })
})
